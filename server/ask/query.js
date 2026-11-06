import { AS_OF, DATA_START, metrics, dimensions, products, warehouses } from './catalog.js';
import { clarifyPlan } from './plan.js';
import { auditQuery } from './validation.js';
import { salesCostColumn } from '../data/sales-cost.js';

const salesDims = { region: 's.region', product: 'p.name', sku: 'p.id', product_line: 'p.product_line', month: "substr(s.date,1,7)" };
const inventoryDims = { region: 'w.region', product: 'p.name', sku: 'p.id', warehouse: 'w.name', product_line: 'p.product_line' };
const financeDims = { region: 'f.region', product_line: 'f.product_line', month: 'f.month' };
const formulas = {
  sales_qty: 'SUM(s.qty)',
  sales_amount: 'SUM(s.sales_amount_cents) / 100.0',
  net_revenue: 'SUM(s.net_revenue_cents) / 100.0',
  gross_profit: methods => `CASE WHEN COUNT(s.${salesCostColumn(methods)})=COUNT(*) THEN (SUM(s.net_revenue_cents)-SUM(s.${salesCostColumn(methods)}))/100.0 END`,
  gross_margin: methods => `CASE WHEN SUM(s.net_revenue_cents)>0 AND COUNT(s.${salesCostColumn(methods)})=COUNT(*) THEN (SUM(s.net_revenue_cents) - SUM(s.${salesCostColumn(methods)})) * 100.0 / SUM(s.net_revenue_cents) END`,
  on_hand: 'SUM(COALESCE(i.balance,0))', in_transit: 'SUM(COALESCE(b.qty,0))',
  revenue: 'SUM(f.revenue_cents) / 100.0', expense: 'SUM(f.expense_cents) / 100.0', expense_ratio: 'SUM(f.expense_cents) * 100.0 / NULLIF(SUM(f.revenue_cents),0)',
};
export function compileQuery(plan) {
  if (clarifyPlan(plan)) throw new Error('Query plan has unresolved conditions');
  const params = [], where = [], dimMap = plan.domain === 'sales' ? salesDims : plan.domain === 'inventory' ? inventoryDims : financeDims;
  const add = (column, value) => { if (value != null) { where.push(`${column} = ?`); params.push(value); } };
  let from, prefix = '', count;
  if (plan.domain === 'sales') {
    from = 'fact_sales s JOIN dim_product p ON p.id = s.product_id';
    where.push('s.date BETWEEN ? AND ?'); params.push(plan.time.start, plan.time.end); count = 'COUNT(*)';
    add('s.region', plan.filters.region); add('p.id', plan.filters.product); add('p.product_line', plan.filters.product_line);
  } else if (plan.domain === 'finance') {
    from = 'fact_finance f'; count = 'COUNT(*)';
    where.push('f.month BETWEEN ? AND ?'); params.push(plan.time.start.slice(0, 7), plan.time.end.slice(0, 7));
    add('f.region', plan.filters.region); add('f.product_line', plan.filters.product_line);
  } else {
    // Aggregate the two fact tables BEFORE joining. Each side is unique per SKU/warehouse.
    prefix = `WITH stock AS (SELECT product_id, warehouse_id, SUM(balance) AS balance, COUNT(*) AS n FROM inventory_lots WHERE snapshot_date = ? GROUP BY product_id, warehouse_id),\ninbound AS (SELECT product_id, warehouse_id, SUM(qty) AS qty, COUNT(*) AS n FROM inbound_plans WHERE snapshot_date = ? GROUP BY product_id, warehouse_id)\n`;
    params.push(plan.time.start, plan.time.start);
    from = 'dim_product p CROSS JOIN dim_warehouse w\nLEFT JOIN stock i ON i.product_id = p.id AND i.warehouse_id = w.id\nLEFT JOIN inbound b ON b.product_id = p.id AND b.warehouse_id = w.id';
    count = 'SUM(COALESCE(i.n,0)+COALESCE(b.n,0))';
    add('p.id', plan.filters.product); add('p.product_line', plan.filters.product_line); add('w.id', plan.filters.warehouse); add('w.region', plan.filters.region);
  }
  const group = plan.dimensions.map(k => dimMap[k]);
  const columns = [...plan.dimensions.map(key => ({ key, label: dimensions[key], unit: '', type: 'text' })), ...plan.metrics.map(key => ({ key, label: metrics[key].label, unit: metrics[key].unit, type: 'number' }))];
  const select = [...plan.dimensions.map(k => `${dimMap[k]} AS ${k}`), ...plan.metrics.map(k => `${typeof formulas[k] === 'function' ? formulas[k](plan.methods) : formulas[k]} AS ${k}`), `${count} AS source_count`];
  if (plan.domain === 'inventory') select.push('COUNT(*) AS scope_count');
  const sql = `${prefix}SELECT ${select.join(',\n       ')}\nFROM ${from}${where.length ? '\nWHERE ' + where.join(' AND ') : ''}${group.length ? '\nGROUP BY ' + group.join(', ') + '\nORDER BY ' + group.join(', ') : ''}\nLIMIT 501`;
  return { sql, params, columns, tables: plan.domain === 'sales' ? ['fact_sales', 'dim_product'] : plan.domain === 'finance' ? ['fact_finance'] : ['inventory_lots', 'inbound_plans', 'dim_product', 'dim_warehouse'] };
}
export function coverageIssue(plan) {
  if (plan.time.start < DATA_START || plan.time.end > AS_OF) return '查不到这段时间的完整数据，无法给出可靠的结果。可以换一个时间段再查。';
  return null;
}
export function queryDatabase(db, plan) {
  const query = compileQuery(plan); const raw = db.prepare(query.sql).all(...query.params);
  const totalQuery = plan.dimensions.length ? compileQuery({ ...plan, dimensions: [] }) : query;
  const total = plan.dimensions.length ? db.prepare(totalQuery.sql).get(...totalQuery.params) : raw[0];
  const hasRows = plan.domain === 'inventory' ? (total?.scope_count || 0) > 0 : (total?.source_count || 0) > 0;
  const clean = r => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'source_count' && k !== 'scope_count'));
  const rows = hasRows ? raw.slice(0, 500).map(clean) : [];
  const totals = total && hasRows ? Object.fromEntries(plan.metrics.map(k => [k, total[k]])) : {};
  for (const r of [...rows, totals]) for (const value of Object.values(r)) if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite query result');
  const result = { ...query, rows, totals, sourceRows: total?.source_count || 0, truncated: raw.length > 500, totalQuery: plan.dimensions.length ? { sql: totalQuery.sql, params: totalQuery.params } : null };
  return { ...result, validation: auditQuery(db, plan, result) };
}
export function scopeText(plan) {
  const f = plan.filters;
  return [plan.domain === 'inventory' ? plan.time.start + ' 快照' : `${plan.time.start} 至 ${plan.time.end}`, f.region || '全部地区', f.product ? products.find(p => p.id === f.product)?.name : f.product_line ? f.product_line + '类目' : plan.domain === 'finance' ? '全部类目' : '全部商品', f.warehouse ? warehouses.find(w => w.id === f.warehouse)?.name : ''].filter(Boolean).join(' · ');
}
