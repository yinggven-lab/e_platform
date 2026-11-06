import { dateAt } from './dates.js';

export const SUPPLY_BUFFER_DAYS = 2;

// Evaluate both demand views over the same window. They share stock and must not be added.
export function assessSupplyRisk(row, supply, day) {
  const monitorEnd = dateAt(row.product.leadDays + SUPPLY_BUFFER_DAYS, day);
  const affected = supply.filter(s => s.gap > 0 && s.order.dueAt.slice(0, 10) <= monitorEnd);
  const overdue = affected.filter(s => s.order.dueAt.slice(0, 10) <= day);
  const timeline = row.timeline.filter(t => t.date <= monitorEnd);
  const firstForecast = timeline.find(t => t.stock < 0);
  const peak = timeline.filter(t => t.stock < 0).sort((a, b) => a.stock - b.stock || a.date.localeCompare(b.date))[0];
  const orderDay = affected.map(s => s.order.dueAt.slice(0, 10) < day ? day : s.order.dueAt.slice(0, 10)).sort()[0];
  const dueOrders = orderDay ? supply.filter(s => (s.order.dueAt.slice(0, 10) < day ? day : s.order.dueAt.slice(0, 10)) === orderDay) : [];
  const total = (rows, fn) => rows.reduce((n, r) => n + fn(r), 0);
  const orderGap = orderDay ? { date: orderDay, quantity: total(dueOrders, s => s.gap), demand: total(dueOrders, s => s.need), supply: total(dueOrders, s => s.need - s.gap) } : null;
  const forecastGap = firstForecast ? { date: firstForecast.date, quantity: -firstForecast.stock } : null;
  const riskDate = [orderGap?.date, forecastGap?.date].filter(Boolean).sort()[0];
  const latestStart = riskDate ? dateAt(-row.product.leadDays, riskDate) : null;
  const severity = !riskDate ? 0 : overdue.length || riskDate <= day || latestStart <= day ? 2 : 1;
  const risk = riskDate ? {
    type: orderGap ? 'order' : 'forecast',
    label: orderGap ? '确认订单缺口' : '预测缺货风险',
    level: severity === 2 ? '紧急' : '高风险', severity, date: riskDate,
    latestStart, monitorEnd,
    reason: overdue.length ? '已影响到期订单' : riskDate <= day ? '当前需求已无法覆盖' : latestStart <= day ? '按正常补货周期已无剩余准备时间' : '尚有补货窗口，需在最晚启动日前安排',
    primaryGap: orderGap || forecastGap, orderGap, forecastGap,
  } : null;
  return { risk, affected, overdue, severity, monitorEnd, alert: !!forecastGap,
    maxGap: peak ? -peak.stock : 0, peakGap: peak ? { date: peak.date, quantity: -peak.stock } : null };
}

export const supplyRules = [
  { id: 'supply-window', label: '预警范围', text: '从库存快照日起，监测各商品正常补货提前期加 2 天；确认订单缺口与预测缺货使用同一范围。' },
  { id: 'supply-demand', label: '需求规则', text: '常规商品每日测算需求 = max（当日待交确认订单需求，近 28 天日均订单需求）；逾期待交需求仅在期初计入一次。季节备货仅计确认订单。' },
  { id: 'supply-priority', label: '优先级规则', text: '已影响到期订单，或距首次缺口不超过正常补货周期，列为紧急；监测期内仍有准备时间的缺口列为高风险。同级先看处理期限，再看是否涉及确认订单，最后看业务重要性。' },
  { id: 'supply-allocation', label: '分配规则', text: '同一仓库按订单承诺时间依次分配，批次按先到期先使用；库存及确认来货只分配一次，跨仓库存不自动视为可调拨。预计入库可用日不是发货承诺。' },
];
