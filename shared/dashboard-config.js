import { AS_OF, START, DAY, dateAt } from './dates.js';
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
export function previousPeriod(f) {
  const days = Math.round((Date.parse(f.end) - Date.parse(f.start)) / DAY) + 1;
  const previous = { ...f, start: dateAt(-days, f.start), end: dateAt(-1, f.start), days };
  return previous.start >= START ? previous : null;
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

