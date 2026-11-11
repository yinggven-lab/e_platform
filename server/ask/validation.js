import { salesCostColumn } from '../data/sales-cost.js';
export const close = (a, b, tolerance = 0.000001) => a === null || b === null ? a === b : typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance + Number.EPSILON * 8 * Math.max(Math.abs(a), Math.abs(b));
export const check = (label, passed, detail) => ({ label, passed: Boolean(passed), ...(detail ? { detail } : {}) });
const total = (rows, key) => rows.reduce((n, r) => n + (r[key] ?? 0), 0);

// Independently reconcile source records rather than re-running the generated aggregate SQL.
export function auditQuery(db, plan, result) {
  const f = plan.filters, args = [], conditions = [];
  const where = (column, value) => { if (value != null) { conditions.push(`${column}=?`); args.push(value); } };
  let records;
  if (plan.domain === 'sales') {
    conditions.push('s.date BETWEEN ? AND ?'); args.push(plan.time.start, plan.time.end);
    where('s.region', f.region); where('p.id', f.product); where('p.product_line', f.product_line);
    records = db.prepare(`SELECT s.*,p.id AS sku,p.name AS product,p.product_line,substr(s.date,1,7) AS month FROM fact_sales s JOIN dim_product p ON p.id=s.product_id WHERE ${conditions.join(' AND ')}`).all(...args);
  } else if (plan.domain === 'finance') {
    conditions.push('month BETWEEN ? AND ?'); args.push(plan.time.start.slice(0,7), plan.time.end.slice(0,7));
    where('region', f.region); where('product_line', f.product_line);
    records = db.prepare(`SELECT * FROM fact_finance WHERE ${conditions.join(' AND ')}`).all(...args);
  } else {
    conditions.push("json_extract(p.body,'$.launchedAt')<=?");args.push(plan.time.start);
    where('p.id', f.product); where('p.product_line', f.product_line); where('w.id', f.warehouse); where('w.region', f.region);
    records = db.prepare(`SELECT p.id,p.id AS sku,p.name AS product,p.product_line,w.id AS wid,w.name AS warehouse,w.region FROM dim_product p CROSS JOIN dim_warehouse w ${conditions.length ? 'WHERE '+conditions.join(' AND ') : ''}`).all(...args);
    const stock = db.prepare('SELECT product_id,warehouse_id,balance FROM inventory_lots WHERE snapshot_date=?').all(plan.time.start);
    const incoming = db.prepare('SELECT product_id,warehouse_id,qty FROM inbound_plans WHERE snapshot_date=?').all(plan.time.start);
    const quantity=(source,r,key)=>{
      const matches=source.filter(s=>s.product_id===r.id&&s.warehouse_id===r.wid);
      return matches.some(s=>s[key]==null)?null:total(matches,key);
    };
    records = records.map(r => ({ ...r, on_hand: quantity(stock,r,'balance'), in_transit: quantity(incoming,r,'qty') }));
  }
  const expected = (rows, id) => {
    if (!rows.length) return null;
    const costKey = salesCostColumn(plan.methods);
    const fields = {sales_qty:'qty',sales_amount:'sales_amount_cents',net_revenue:'net_revenue_cents',revenue:'revenue_cents',
      expense:'expense_cents',on_hand:'on_hand',in_transit:'in_transit'};
    const inputs=fields[id]?[fields[id]]:id==='expense_ratio'?['expense_cents','revenue_cents']:['net_revenue_cents',costKey];
    if(rows.some(r=>inputs.some(k=>r[k]==null)))return null;
    const revenue = total(rows, 'net_revenue_cents'), cost = total(rows, costKey);
    if (id === 'sales_qty') return total(rows,'qty');
    if (id === 'gross_profit') return rows.some(r => r[costKey] == null) ? null : (revenue - cost) / 100;
    if (id === 'gross_margin') return revenue <= 0 || rows.some(r => r[costKey] == null) ? null : (revenue - cost) * 100 / revenue;
    if (id === 'expense_ratio') { const base = total(rows, 'revenue_cents'); return base ? total(rows, 'expense_cents') * 100 / base : null; }
    return total(rows, fields[id]) / (['on_hand','in_transit'].includes(id) ? 1 : 100);
  };
  const key = row => JSON.stringify(plan.dimensions.map(d => row[d]));
  const grouped = new Map();
  for (const row of records) { const k = key(row); if (!grouped.has(k)) grouped.set(k, []); grouped.get(k).push(row); }
  const detailCorrect = result.rows.every(row => { const source = grouped.get(key(row)); return source && plan.metrics.every(id => close(row[id], expected(source, id))); });
  const expectedCount = records.length ? (plan.dimensions.length ? grouped.size : 1) : 0;
  return [check('合计与来源记录独立汇总一致', plan.metrics.every(id => records.length ? close(result.totals[id], expected(records, id)) : result.totals[id] === undefined)),
    check('各组数值与对应明细一致', detailCorrect),
    check('分组无遗漏或重复', result.rows.length === Math.min(500, expectedCount) && new Set(result.rows.map(key)).size === result.rows.length && result.truncated === (expectedCount > 500)),
    check('比率按同范围合计计算', plan.metrics.filter(id => ['gross_margin','expense_ratio'].includes(id)).every(id => !records.length || close(result.totals[id], expected(records,id))))];
}

export function auditAnswer(answer) {
  const checks = [...(answer.validation || [])], invalid = [];
  for (const [i,row] of (answer.rows || []).entries()) for (const c of answer.columns || []) {
    if (row[c.key] === undefined || c.type === 'number' && row[c.key] !== null && (typeof row[c.key] !== 'number' || !Number.isFinite(row[c.key]))) invalid.push(`${i}:${c.key}`);
  }
  checks.push(check('明细字段完整且数值有效', !invalid.length));
  checks.push(check('定义、规则与统计范围齐备', !!answer.scope && !!(answer.definitions?.length || answer.rules?.length)));
  checks.push(check('已执行对应业务核对', !!answer.validation?.length));
  const missing = (answer.columns || []).filter(c => c.type === 'number' && answer.rows.some(r => r[c.key] === null)).map(c => c.label);
  return { checks, passed: checks.every(c => c.passed), warnings: missing.length ? [`${missing.join('、')}存在无法计算的值，已保留空值，未替换为零。`] : [], note: '核对覆盖来源汇总、数值关系和事实引用；不能证明未提供的业务原因。' };
}
