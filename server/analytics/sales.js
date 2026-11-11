export { salesRecords } from '../data/repository.js';
import { salesCostColumn } from '../data/sales-cost.js';
export function salesTotals(rows, methods = {}) {
  const costKey = salesCostColumn(methods);
  const total = key => rows.some(r=>r[key]==null)?null:rows.reduce((n,r)=>n+r[key],0);
  const amount = n=>n==null||!rows.length?null:n/100;
  const revenue = total('net_revenue_cents'), cost = total(costKey);
  return {
    sales_amount: amount(total('sales_amount_cents')),
    net_revenue: amount(revenue),
    // Zero-quantity credits change profit, but are not an observed sale price.
    adjustmentRevenue: rows.reduce((n,r)=>n+(r.qty===0?r.net_revenue_cents:0),0)/100,
    gross_profit: revenue!=null&&cost!=null?amount(revenue-cost):null,
    gross_margin: revenue>0&&cost!=null?(revenue-cost)*100/revenue:null,
    qty: total('qty'), cost: amount(cost), sourceCount: rows.length,
  };
}
