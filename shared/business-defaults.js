import { AS_OF, dateAt } from './dates.js';

export const DEFAULTS_CONTRACT = 'business-defaults-v1';
export const INITIAL_DEFAULTS = Object.freeze({ salesDays: 30, fulfillmentDays: 7, turnoverDays: 7, salesCost: 'actual' });
export const defaultFields = {
  salesDays: { label: '取值期间', group: '销售与毛利', metrics: ['sales_amount', 'net_revenue', 'gross_profit', 'gross_margin'], type: 'days' },
  fulfillmentDays: { label: '取值期间', group: '订单履约', metrics: ['fulfillment', 'average_cycle', 'overdue_orders'], type: 'days' },
  turnoverDays: { label: '取值期间', group: '库存周转', metrics: ['turnover_days'], type: 'days' },
  salesCost: { label: '成本口径', group: '毛利额与毛利率', metrics: ['gross_profit', 'gross_margin'], type: 'cost', options: { actual: '实际成本', standard: '标准成本' } },
};
export const snapshotMetrics = ['on_hand', 'in_transit', 'shortage_skus', 'half_life_cost', 'slow_stock_cost', 'order_gap_qty', 'supply_gap_qty', 'coverage_days', 'risk_inventory_cost'];
export const daysLabel = n => ({ 7: '最近七天', 30: '最近三十天' })[n] || `最近 ${n} 天`;
export function timeDefault(metricIds, domain, values = INITIAL_DEFAULTS, asOf = AS_OF) {
  if (domain === 'inventory' || metricIds.length && metricIds.every(id => snapshotMetrics.includes(id))) return { start: asOf, end: asOf };
  const fields = Object.entries(defaultFields).filter(([, f]) => f.type === 'days' && metricIds.some(id => f.metrics.includes(id)));
  const key = fields.length === 1 ? fields[0][0] : domain === 'sales' ? 'salesDays' : null;
  return key ? { start: dateAt(1 - values[key], asOf), end: asOf } : null;
}
export function defaultRows(metric, values = INITIAL_DEFAULTS) {
  const rows = Object.entries(defaultFields).filter(([, f]) => f.metrics.includes(metric.id)).map(([key, f]) => ({ key, label: f.label, value: values[key], text: f.type === 'days' ? daysLabel(values[key]) : f.options[values[key]], group: f.group, type: f.type, options: f.options }));
  if (snapshotMetrics.includes(metric.id)) rows.unshift({ label: '库存日期', text: '最新库存', ruleId: 'query-dates' });
  if (metric.domain === 'finance') rows.unshift({ label: '取值期间', text: '需要选择月份', ruleId: 'query-dates' });
  if (['gross_margin', 'gross_profit', 'net_revenue', 'fulfillment', 'average_cycle', 'overdue_orders', 'turnover_days'].includes(metric.id)) rows.push({ label: '对比方式', text: '较前期', ruleId: 'query-comparison' });
  rows.push({ label: '查询范围', text: '全部区域', ruleId: 'query-scope' });
  return rows;
}
export function defaultRules(asOf = AS_OF) {
  return [
    { id: 'query-dates', label: '取值日期', text: `明确问“近 N 天”时，从提问当天（北京时间）往前数，含当天。数据更新到 ${asOf}；未覆盖的日期会提示缺失。未指定期间时，默认天数从数据更新日往前数。库存使用最新一次记录；费用需要选择月份。` },
    { id: 'query-comparison', label: '变化比较', text: '本期覆盖完整自然月时，前期取紧邻的相同月数。其他日级期间取紧邻的相同天数。库存快照对比前一天。费用按月记录，未满整月时只给本期值。比较使用相同区域、对象和计算口径，展示两段实际日期；前期覆盖不足时无法计算变化。' },
    { id: 'query-scope', label: '查询范围', text: '未限定区域时查询全部区域；工作区限制了区域时，先选择已开放的区域。商品不明确时确认商品，不扩大为全部商品。' },
    { id: 'query-priority', label: '条件使用顺序', text: '本次指定优先；延续同一任务时保留未修改的条件，从看板进入时沿用看板范围，其余使用默认取值。新任务不继承无关条件。' },
    { id: 'query-missing', label: '缺失数据', text: '缺少成本、比较期或必要记录时提示资料不足，不填零、不换用其他成本，不用部分日期冒充完整期间。' },
  ];
}
export function defaultsInput(values = INITIAL_DEFAULTS) {
  return { values, dataUpdatedTo: AS_OF, ranges: Object.fromEntries(Object.entries(defaultFields).filter(([, f]) => f.type === 'days').map(([key]) => [key, { start: dateAt(1 - values[key], AS_OF), end: AS_OF }])), inventoryDate: AS_OF, financePeriod: '需要选择月份', comparison: '较前期', costOptions: defaultFields.salesCost.options };
}
