import { AS_OF, START, dateAt, dayCount, wholeMonthCount } from './dates.js';
import { SUPPLY_BUFFER_DAYS } from './supply-risk.js';
export { AS_OF, START };
export const TOPICS = {
  finance: { name: '经营情况', description: '收入、毛利与结构变化', metrics: ['net_revenue', 'gross_profit', 'gross_margin'] },
  fulfillment: { name: '订单履约', description: '交付表现与供给影响', metrics: ['fulfillment', 'average_cycle', 'overdue_orders'] },
  inventory: { name: '库存与供应', description: '供给缺口、效期与周转', metrics: ['shortage_skus', 'turnover_days', 'half_life_cost', 'slow_stock_cost'] },
};
export const DEFAULT_FILTERS = { start: dateAt(-6, AS_OF), end: AS_OF, region: '全部区域' };
import { DATA_PROFILE } from './data-profile.js';
export const REGIONS = ['全部区域', ...DATA_PROFILE.regions];
export const POLICIES = { marginFloor: 20, marginJump: 5, fulfillmentFloor: 95, cycleRise: 1, bufferDays: SUPPLY_BUFFER_DAYS, slowAge: 90 };
export function validFilters(f) {
  const date = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
  return f && date(f.start) && date(f.end) && f.start <= f.end && f.start >= START && f.end <= AS_OF && REGIONS.includes(f.region);
}
export function warehouseAnalysisIssue(metric, subject, warehouse) {
  if (!warehouse) return null;
  if (subject === 'abc') return 'ABC 分类按区域销售收入计算。当前无法按单仓分类，请选择要分析的区域。';
  return ['shortage_skus', 'half_life_cost', 'slow_stock_cost'].includes(metric)
    ? null : '该分析尚不支持按仓库计算，请改为区域或商品范围。';
}
export function previousPeriod(period, grain = 'day') {
  const months = wholeMonthCount(period);
  if (grain === 'month' && !months) return null;

  const end = dateAt(-1, period.start);
  let start;
  if (months) {
    const [year, month] = period.start.split('-').map(Number);
    start = new Date(Date.UTC(year, month - 1 - months, 1)).toISOString().slice(0, 10);
  } else {
    start = dateAt(-dayCount(period), period.start);
  }
  return start < START ? null : { ...period, start, end, days: dayCount({ start, end }) };
}
export function periodPreset(value) {
  if (value === '7') return { start: dateAt(-6, AS_OF), end: AS_OF };
  if (value === '30') return { start: dateAt(-29, AS_OF), end: AS_OF };
  if (value === 'year') return { start: AS_OF.slice(0,4)+'-01-01', end: AS_OF };
  if (value === 'lastyear') return { start: String(+AS_OF.slice(0,4)-1)+'-01-01', end: String(+AS_OF.slice(0,4)-1)+'-12-31' };
  if (value === 'all') return { start: START, end: AS_OF };
  if (value === 'month') return { start: AS_OF.slice(0, 7) + '-01', end: AS_OF };
  return { start: '2026-09-01', end: '2026-09-30' };
}
const metricTopic = id => Object.keys(TOPICS).find(k => TOPICS[k].metrics.includes(id));
export { metricTopic };

export function dashboardMetricPeriod({ metric, filters, snapshotDate }) {
  if (metricTopic(metric) === 'inventory' && metric !== 'turnover_days') {
    const day = snapshotDate ?? filters.end;
    return { start: day, end: day };
  }
  return { start: filters.start, end: filters.end };
}

