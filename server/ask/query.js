import { AS_OF, DATA_START, metrics, dimensions, products, warehouses } from './catalog.js';
import { clarifyPlan } from './plan.js';
import { auditQuery } from './validation.js';
import { salesCostColumn } from '../data/sales-cost.js';
import {dateAt} from '../../shared/dates.js';
import {metricTopic} from '../../shared/dashboard-config.js';
import {recentDays} from './question-period.js';
import {inventoryGaps,inventoryGapText} from '../data/inventory-coverage.js';

const salesDims = { region: 's.region', product: 'p.name', sku: 'p.id', product_line: 'p.product_line', month: "substr(s.date,1,7)" };
const inventoryDims = { region: 'w.region', product: 'p.name', sku: 'p.id', warehouse: 'w.name', product_line: 'p.product_line' };
const financeDims = { region: 'f.region', product_line: 'f.product_line', month: 'f.month' };
const completeSum=field=>`(CASE WHEN COUNT(${field})=COUNT(*) THEN SUM(${field}) END)`;
const formulas = {
  sales_qty: completeSum('s.qty'),
  sales_amount: completeSum('s.sales_amount_cents')+' / 100.0',
  net_revenue: completeSum('s.net_revenue_cents')+' / 100.0',
  gross_profit: methods => `(${completeSum('s.net_revenue_cents')}-${completeSum('s.'+salesCostColumn(methods))})/100.0`,
  gross_margin: methods => `CASE WHEN ${completeSum('s.net_revenue_cents')}>0 THEN (SUM(s.net_revenue_cents)-${completeSum('s.'+salesCostColumn(methods))}) * 100.0 / SUM(s.net_revenue_cents) END`,
  on_hand: 'SUM(COALESCE(i.balance,0))', in_transit: completeSum('CASE WHEN b.n IS NULL THEN 0 ELSE b.qty END'),
  revenue:completeSum('f.revenue_cents')+' / 100.0',expense:completeSum('f.expense_cents')+' / 100.0',
  expense_ratio:completeSum('f.expense_cents')+' * 100.0 / NULLIF('+completeSum('f.revenue_cents')+',0)',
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
    prefix = `WITH stock AS (SELECT product_id, warehouse_id, SUM(balance) AS balance, COUNT(*) AS n FROM inventory_lots WHERE snapshot_date = ? GROUP BY product_id, warehouse_id),\ninbound AS (SELECT product_id, warehouse_id, ${completeSum('qty')} AS qty, COUNT(*) AS n FROM inbound_plans WHERE snapshot_date = ? GROUP BY product_id, warehouse_id)\n`;
    params.push(plan.time.start, plan.time.start);
    from = 'dim_product p CROSS JOIN dim_warehouse w\nLEFT JOIN stock i ON i.product_id = p.id AND i.warehouse_id = w.id\nLEFT JOIN inbound b ON b.product_id = p.id AND b.warehouse_id = w.id';
    count = 'SUM(COALESCE(i.n,0)+COALESCE(b.n,0))';
    where.push("json_extract(p.body,'$.launchedAt')<=?");params.push(plan.time.start);
    add('p.id', plan.filters.product); add('p.product_line', plan.filters.product_line); add('w.id', plan.filters.warehouse); add('w.region', plan.filters.region);
  }
  const group = plan.dimensions.map(k => dimMap[k]);
  const columns = [...plan.dimensions.map(key => ({ key, label: dimensions[key], unit: '', type: 'text' })), ...plan.metrics.map(key => ({ key, label: metrics[key].label, unit: metrics[key].unit, type: 'number' }))];
  const select = [...plan.dimensions.map(k => `${dimMap[k]} AS ${k}`), ...plan.metrics.map(k => `${typeof formulas[k] === 'function' ? formulas[k](plan.methods) : formulas[k]} AS ${k}`), `${count} AS source_count`];
  if (plan.domain === 'inventory') select.push('COUNT(*) AS scope_count');
  const sql = `${prefix}SELECT ${select.join(',\n       ')}\nFROM ${from}${where.length ? '\nWHERE ' + where.join(' AND ') : ''}${group.length ? '\nGROUP BY ' + group.join(', ') + '\nORDER BY ' + group.join(', ') : ''}\nLIMIT 501`;
  return { sql, params, columns, tables: plan.domain === 'sales' ? ['fact_sales', 'dim_product'] : plan.domain === 'finance' ? ['fact_finance'] : ['inventory_lots', 'inbound_plans', 'dim_product', 'dim_warehouse'] };
}
export function dateCoverage({start,end},subject,question='') {
  if(start>=DATA_START&&end<=AS_OF)return null;
  const recent=recentDays(question),range=(a,b)=>a===b?a:a+' 至 '+b;
  const period=recent&&recent.time.start===start&&recent.time.end===end?'近 '+recent.count+' 天（'+range(start,end)+'）':range(start,end);
  const coverage=start<DATA_START?'现有数据覆盖 '+DATA_START+' 至 '+AS_OF:'数据只更新到 '+AS_OF;
  if(start>AS_OF||end<DATA_START)return period+'的'+subject+'缺失，'+coverage+'。';
  const gaps=[];
  if(start<DATA_START)gaps.push(range(start,dateAt(-1,DATA_START)));
  if(end>AS_OF)gaps.push(range(dateAt(1,AS_OF),end));
  return period+'的'+subject+'不完整：缺少 '+gaps.join('、')+' 的记录。'+coverage+'，无法给出整个期间的结果。';
}
export function coverageIssue(plan,question='') {
  const orders=metricTopic(plan.analysis?.metric)==='fulfillment',f=plan.filters||{};
  const subject=[warehouses.find(w=>w.id===f.warehouse)?.name||f.region,products.find(p=>p.id===f.product)?.name||f.product_line,
    orders?'订单':({sales:'销售',finance:'费用',inventory:'库存'})[plan.domain]||'业务'].filter(Boolean).join('')+'数据';
  const text=dateCoverage(plan.time,subject,question);
  return text&&text+(orders&&plan.analysis.focus==='orders'?'无法判断这段时间有哪些延迟订单。':'');
}
export function queryDatabase(db, plan) {
  const query = compileQuery(plan);
  const queryEvidence=[];
  if(plan.domain==='inventory'){
    const gaps=inventoryGaps(db,plan.time.start,plan.filters,queryEvidence);
    if(gaps.length)return {...query,rows:[],totals:{},sourceRows:0,truncated:false,totalQuery:null,queryEvidence,
      missingData:inventoryGapText(plan.time.start,gaps),validation:[{label:'所选商品和仓库的库存数据有缺口，未发布合计',passed:true}]};
  }
  const raw = db.prepare(query.sql).all(...query.params);
  const totalQuery = plan.dimensions.length ? compileQuery({ ...plan, dimensions: [] }) : query;
  const total = plan.dimensions.length ? db.prepare(totalQuery.sql).get(...totalQuery.params) : raw[0];
  const hasRows = plan.domain === 'inventory' ? (total?.scope_count || 0) > 0 : (total?.source_count || 0) > 0;
  const clean = r => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'source_count' && k !== 'scope_count'));
  const rows = hasRows ? raw.slice(0, 500).map(clean) : [];
  const totals = total && hasRows ? Object.fromEntries(plan.metrics.map(k => [k, total[k]])) : {};
  for (const r of [...rows, totals]) for (const value of Object.values(r)) if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite query result');
  const result = { ...query, rows, totals, sourceRows: total?.source_count || 0, queryEvidence, truncated: raw.length > 500, totalQuery: plan.dimensions.length ? { sql: totalQuery.sql, params: totalQuery.params } : null };
  return { ...result, validation: auditQuery(db, plan, result) };
}
export function scopeText(plan) {
  const f = plan.filters;
  return [plan.domain === 'inventory' ? plan.time.start + ' 快照' : `${plan.time.start} 至 ${plan.time.end}`, f.region || '全部地区', f.product ? products.find(p => p.id === f.product)?.name : f.product_line ? f.product_line + '类目' : plan.domain === 'finance' ? '全部类目' : '全部商品', f.warehouse ? warehouses.find(w => w.id === f.warehouse)?.name : ''].filter(Boolean).join(' · ');
}
