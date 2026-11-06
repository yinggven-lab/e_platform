export { salesRecords } from '../data/repository.js';
import { salesCostColumn } from '../data/sales-cost.js';
export function salesTotals(rows, methods = {}) {
  const costKey = salesCostColumn(methods);
  const total = key => rows.reduce((n, r) => n + (r[key] ?? 0), 0);
  const revenue = total('net_revenue_cents'), cost = total(costKey);
  const costMissing = rows.some(r => r[costKey] == null);
  return {
    sales_amount: rows.length ? total('sales_amount_cents') / 100 : null,
    net_revenue: rows.length ? revenue / 100 : null,
    // Zero-quantity credits change profit, but are not an observed sale price.
    adjustmentRevenue: rows.reduce((n,r)=>n+(r.qty===0?r.net_revenue_cents:0),0)/100,
    gross_profit: rows.length && !costMissing ? (revenue - cost) / 100 : null,
    gross_margin: revenue > 0 && !costMissing ? (revenue - cost) * 100 / revenue : null,
    qty: total('qty'), cost: costMissing ? null : cost / 100, sourceCount: rows.length,
  };
}
