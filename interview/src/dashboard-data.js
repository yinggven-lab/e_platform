// 面试原型的预置样例；所有看板切换均由同一组记录计算，不调用真实 API。
import { metricTopic } from '../../shared/dashboard-config.js';

export const initialDashboardState = { filters: { start: '2026-10-01', end: '2026-10-28', region: '华东' }, topic: 'overview', metric: 'fulfillment', range: null, focus: null, methods: { sales_cost: 'actual' } };
export const catalog = {
  products: [{ id: '0104139900', name: '榛子风味酱' }, { id: 'CH-001', name: '芝士奶盖粉' }, { id: 'BA-001', name: '烘焙预拌粉' }, { id: 'ST-001', name: '草莓果酱' }, { id: 'VS-001', name: '香草风味糖浆' }, { id: 'VA-001', name: '香草风味酱' }],
  warehouses: [{ id: 'E', name: '华东仓', region: '华东' }],
  customers: [{ id: 'C1', name: '杭州青禾食品' }, { id: 'C2', name: '苏州麦香烘焙' }, { id: 'C3', name: '宁波拾光茶饮' }],
};
export const productName = id => catalog.products.find(p => p.id === id)?.name || id;
export const customerName = id => catalog.customers.find(p => p.id === id)?.name || id;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const shiftDate = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const monthOf = filters => filters.start.startsWith('2026-09') ? '2026-09' : '2026-10';
const preset = month => ({ start: `${month}-01`, end: `${month}-28`, region: '华东' });

export const demoOrders = [
  { id: 'DM-2026100701', sku: '0104139900', qty: 12, customerId: 'C1', warehouseId: 'E', ordered: '2026-10-05', due: '2026-10-07', shipped: '2026-10-07', pending: 0, lotId: 'B-260901-HZ' },
  { id: 'DM-2026101402', sku: 'CH-001', qty: 8, customerId: 'C2', warehouseId: 'E', ordered: '2026-10-12', due: '2026-10-14', shipped: '2026-10-14', pending: 0, lotId: 'B-260901-CH' },
  { id: 'DM-2026102703', sku: 'VA-001', qty: 3, customerId: 'C3', warehouseId: 'E', ordered: '2026-10-24', due: '2026-10-27', shipped: null, pending: 3, lotId: null },
];
const priorOrders = demoOrders.map((order, index) => ({ ...order, id: order.id.replace('202610', '202609'), ordered: ['2026-09-06', '2026-09-12', '2026-09-25'][index], due: ['2026-09-07', '2026-09-14', '2026-09-27'][index], shipped: ['2026-09-07', '2026-09-14', '2026-09-27'][index], pending: 0, lotId: 'B-260801-OK' }));

export const supplyCard = {
  name: '榛子风味酱', warehouse: '华东仓', sku: '0104139900', stock: 4.5, backlog: 0, daily: 1.5, coverage: 3, affectedCount: 1, leadDays: 3,
  risk: { type: 'order', severity: 2, level: '紧急', label: '确认订单缺口', reason: '确认来货晚于承诺发货日', monitorEnd: '2026-10-31', primaryGap: { quantity: 7, date: '2026-10-30' } },
  gap: { date: '2026-10-30', demand: 11.5, supply: 4.5, quantity: 7 }, peakGap: { date: '2026-10-30', quantity: 7 },
  timeline: [
    { date: '2026-10-28', opening: 4.5, incoming: 0, demand: 0, excluded: 0, stock: 4.5 },
    { date: '2026-10-29', opening: 4.5, incoming: 0, demand: 0, excluded: 0, stock: 4.5 },
    { date: '2026-10-30', opening: 4.5, incoming: 0, demand: 11.5, excluded: 0, stock: -7 },
    { date: '2026-10-31', opening: -7, incoming: 7, demand: 0, excluded: 0, stock: 0 },
  ],
  orders: [{ id: 'HRXC0000031230', customer: '杭州青禾食品', due: '2026-10-30', gap: 7, expectedAt: '2026-10-31' }],
  incoming: [{ id: 'PO-20261031-HZ', date: '2026-10-31', qty: 7 }],
  selection: { kind: 'dashboard', scenarioId: 'fulfillment', stage: 'supply', metric: 'shortage_skus', filters: preset('2026-10'), sku: '0104139900', warehouseId: 'E', snapshotDate: '2026-10-28', methods: {} },
};
const overdueSupplyCard = {
  ...supplyCard, name: '香草风味酱', sku: 'VA-001', stock: 0, backlog: 3, daily: 1, coverage: 0, leadDays: 2,
  risk: { type: 'order', severity: 2, level: '紧急', label: '逾期待发缺口', reason: '承诺日已过，仍无可用库存', monitorEnd: '2026-10-30', primaryGap: { quantity: 3, date: '2026-10-27' } },
  gap: { date: '2026-10-27', demand: 3, supply: 0, quantity: 3 }, peakGap: { date: '2026-10-28', quantity: 3 },
  timeline: [{ date: '2026-10-28', opening: 0, incoming: 0, demand: 3, excluded: 0, stock: -3 }, { date: '2026-10-29', opening: -3, incoming: 3, demand: 0, excluded: 0, stock: 0 }],
  orders: [{ id: 'DM-2026102703', customer: '宁波拾光茶饮', due: '2026-10-27', gap: 3, expectedAt: '2026-10-29' }], incoming: [{ id: 'PO-20261029-VA', date: '2026-10-29', qty: 3 }],
  selection: { ...supplyCard.selection, sku: 'VA-001' },
};

const products = [
  { sku: '0104139900', revenue: 520000, previousRevenue: 480000, margin: 20, previousMargin: 25, stock: 170000, previousStock: 150000 },
  { sku: 'CH-001', revenue: 440000, previousRevenue: 420000, margin: 27.2, previousMargin: 29, stock: 100000, previousStock: 90000 },
  { sku: 'BA-001', revenue: 320000, previousRevenue: 300000, margin: 29.3, previousMargin: 31.8, stock: 70000, previousStock: 60000 },
];
const weights = [0.2, 0.25, 0.25, 0.3];
const ends = ['07', '14', '21', '28'];
const starts = ['01', '08', '15', '22'];
const saleRecords = ['2026-09', '2026-10'].flatMap(month => products.flatMap((p, productIndex) => weights.map((weight, week) => {
  const previous = month === '2026-09';
  const revenue = (previous ? p.previousRevenue : p.revenue) * weight;
  const margin = previous ? p.previousMargin : p.margin + [3, 1, -1, -2][week];
  return { id: `${month}-${productIndex}-${week}`, sku: p.sku, date: `${month}-${ends[week]}`, net_revenue: revenue, gross_profit: revenue * margin / 100, cost: revenue * (1 - margin / 100), qty: revenue / 1000, orderId: `SX-${month.replace('-', '')}-${productIndex + 1}${week + 1}`, customerId: `C${productIndex + 1}`, shipmentId: `CK-${month.replace('-', '')}-${productIndex + 1}${week + 1}`, type: '销售确认' };
})));
function financial(filters) {
  const records = saleRecords.filter(row => row.date >= filters.start && row.date <= filters.end);
  const current = { net_revenue: sum(records, 'net_revenue'), gross_profit: sum(records, 'gross_profit'), cost: sum(records, 'cost') };
  current.gross_margin = current.net_revenue ? current.gross_profit / current.net_revenue * 100 : null;
  const prior = filters.start.startsWith('2026-10') ? { ...filters, start: filters.start.replace('2026-10', '2026-09'), end: filters.end.replace('2026-10', '2026-09') } : null;
  const previousRecords = prior ? saleRecords.filter(row => row.date >= prior.start && row.date <= prior.end) : [];
  const previous = { net_revenue: previousRecords.length ? sum(previousRecords, 'net_revenue') : null, gross_profit: previousRecords.length ? sum(previousRecords, 'gross_profit') : null };
  previous.gross_margin = previous.net_revenue ? previous.gross_profit / previous.net_revenue * 100 : null;
  const groups = products.map(p => {
    const own = records.filter(r => r.sku === p.sku), old = previousRecords.filter(r => r.sku === p.sku);
    const revenue = sum(own, 'net_revenue'), profit = sum(own, 'gross_profit'), oldRevenue = sum(old, 'net_revenue'), oldProfit = sum(old, 'gross_profit');
    const margin = revenue ? profit / revenue * 100 : null, oldMargin = oldRevenue ? oldProfit / oldRevenue * 100 : null;
    const qty = sum(own, 'qty'), oldQty = sum(old, 'qty');
    const volumeEffect = oldQty ? (qty - oldQty) * oldProfit / oldQty : null;
    return { id: p.sku, sku: p.sku, name: productName(p.sku), warehouseId: 'E', current: { net_revenue: revenue, gross_profit: profit, gross_margin: margin, qty }, previous: { net_revenue: oldRevenue, gross_profit: oldProfit, gross_margin: oldMargin }, contribution: previous.net_revenue ? profit / current.net_revenue * 100 - oldProfit / previous.net_revenue * 100 : null, status: margin < 20 ? '低毛利' : oldMargin !== null && margin - oldMargin <= -5 + 1e-8 ? '毛利下滑' : '正常', priceEffect: oldQty ? 0 : null, volumeEffect, costEffect: oldQty ? profit - oldProfit - volumeEffect : null, records: own };
  }).filter(group => group.current.net_revenue);
  return { current, previous, groups, records };
}

function ordersIn(filters, metric) {
  const source = monthOf(filters) === '2026-09' ? priorOrders : demoOrders;
  return source.filter(order => (metric === 'overdue_orders' || order.due >= filters.start) && order.due <= filters.end).map(order => ({ ...order, orderId: order.id, name: customerName(order.customerId), skus: [order.sku], pendingProducts: order.pending ? [{ sku: order.sku, qty: order.pending }] : [], cycle: order.shipped ? daysBetween(order.ordered, order.shipped) : null, late: order.pending > 0 && order.due < filters.end, status: order.pending ? '待发货' : '已完成' })).filter(order => metric !== 'overdue_orders' || order.late).filter(order => metric !== 'average_cycle' || order.cycle !== null);
}
function fulfillment(filters) {
  const rows = ordersIn(filters), complete = rows.filter(order => order.cycle !== null);
  return { rate: rows.length ? rows.filter(order => !order.pending && order.shipped <= order.due).length / rows.length * 100 : null, total: rows.length, onTime: rows.filter(order => !order.pending && order.shipped <= order.due).length, averageCycle: complete.length ? sum(complete, 'cycle') / complete.length : null, completed: complete, rows, overdue: rows.filter(order => order.late) };
}
const batches = [
  { id: 'B-260615-ST', sku: 'ST-001', producedAt: '2026-06-15', expiresAt: '2026-12-12', receivedAt: '2026-06-25', balance: 32, cost: 1200, abc: 'A' },
  { id: 'B-260716-CH', sku: 'CH-001', producedAt: '2026-07-16', expiresAt: '2027-01-12', receivedAt: '2026-07-26', balance: 24, cost: 1000, abc: 'A' },
  { id: 'B-260716-VA', sku: 'VS-001', producedAt: '2026-07-16', expiresAt: '2027-02-01', receivedAt: '2026-07-26', balance: 18, cost: 800, abc: 'B' },
];
function inventory(date) {
  const week = Math.min(3, Math.max(0, Math.ceil(Number(date.slice(-2)) / 7) - 1));
  const monthOffset = date.startsWith('2026-09') ? 4 : 0;
  const lots = batches.map((batch, index) => {
    const balance = batch.balance + (3 - week + monthOffset) * [4, 2, 2][index];
    const age = daysBetween(batch.receivedAt, date), lifeRatio = daysBetween(batch.producedAt, date) / daysBetween(batch.producedAt, batch.expiresAt);
    const slowQty = index === 0 && age >= 90 ? Math.min(balance, 12 + (3 - week)) : 0;
    return { ...batch, name: productName(batch.sku), warehouseId: 'E', balance, quantity: balance, lifeRatio, halfLife: lifeRatio > 0.5, expired: false, age, projectedUnsold: slowQty, slowQty, value: balance * batch.cost };
  });
  const cards = date >= '2026-10-28' ? [supplyCard, overdueSupplyCard] : [];
  const shortages = cards.map(card => ({ id: `${card.sku}-E`, sku: card.sku, name: card.name, product: { name: card.name }, warehouseId: 'E', abc: 'A', onHand: card.stock, coverage: card.coverage, severity: card.risk.severity, risk: card.risk, affected: card.orders.map(order => ({ order })), card }));
  return { lots, shortages, halfCost: sum(lots.filter(lot => lot.halfLife), 'value'), slowCost: lots.reduce((n, lot) => n + lot.slowQty * lot.cost, 0), abc: { version: date.slice(0, 7) } };
}
function turnover(filters) {
  if (filters.start < '2026-09-01') return { rows: [], value: null };
  const finance = financial(filters), days = daysBetween(filters.start, filters.end) + 1;
  const rows = finance.groups.map(group => {
    const p = products.find(item => item.sku === group.sku);
    let stockSum = 0;
    for (let day = 0; day < days; day += 1) stockSum += shiftDate(filters.start, day).startsWith('2026-09') ? p.previousStock : p.stock;
    const averageStock = stockSum / days;
    const cost = group.current.net_revenue - group.current.gross_profit;
    return { id: group.sku, sku: group.sku, name: group.name, warehouseId: 'E', value: cost ? averageStock / cost * days : null, detail: { averageStock, cost, days, value: cost ? averageStock / cost * days : null } };
  });
  return { rows, value: finance.current.cost ? rows.reduce((n, row) => n + row.detail.averageStock, 0) / finance.current.cost * days : null };
}
export function getDashboardData(state) {
  const filters = state.filters, month = monthOf(filters), localFilters = state.range ? { ...filters, ...state.range } : filters;
  const finance = financial(filters), selectedFinance = financial(localFilters), current = fulfillment(filters), previous = month === '2026-10' ? fulfillment(preset('2026-09')) : null;
  const stock = inventory(filters.end), selectedStock = inventory(localFilters.end), cycle = turnover(filters), selectedCycle = turnover(localFilters);
  const card = (id, value, before, status = 'normal', note = '', time = 'period') => ({ id, value, before, status, note, time });
  const cards = [
    card('net_revenue', finance.current.net_revenue, finance.previous.net_revenue),
    card('gross_profit', finance.current.gross_profit, finance.previous.gross_profit),
    card('gross_margin', finance.current.gross_margin, finance.previous.gross_margin, finance.groups.some(g => g.status !== '正常') ? 'warn' : 'normal', `${finance.groups.filter(g => g.status !== '正常').length} 款商品毛利异常`),
    card('fulfillment', current.rate, previous?.rate, current.rate < 95 ? 'bad' : 'normal', `${current.onTime} / ${current.total} 单完成约定`),
    card('average_cycle', current.averageCycle, previous?.averageCycle, 'normal', `${current.completed.length} 笔完成订单`),
    card('overdue_orders', current.overdue.length, null, current.overdue.length ? 'bad' : 'normal', `截至 ${filters.end}`, 'end'),
    card('shortage_skus', stock.shortages.length, null, stock.shortages.length ? 'bad' : 'normal', `A 类 ${stock.shortages.length} 款`, 'snapshot'),
    card('turnover_days', cycle.value, month === '2026-10' ? turnover(preset('2026-09')).value : null, 'normal', '日均库存成本 / 日均销售成本'),
    card('half_life_cost', stock.halfCost, null, stock.halfCost ? 'warn' : 'normal', '已过半效期 · 按批次成本', 'snapshot'),
    card('slow_stock_cost', stock.slowCost, null, stock.slowCost ? 'warn' : 'normal', '入库满 90 天且后续难消化', 'snapshot'),
  ];
  const topic = metricTopic(state.metric);
  let rows = topic === 'finance' ? selectedFinance.groups.map(group => ({ ...group, value: group.current[state.metric], margin: group.current.gross_margin }))
    : topic === 'fulfillment' ? ordersIn(localFilters, state.metric)
      : state.metric === 'shortage_skus' ? selectedStock.shortages
        : state.metric === 'turnover_days' ? selectedCycle.rows
          : selectedStock.lots.filter(lot => state.metric === 'half_life_cost' ? lot.halfLife : lot.slowQty > 0).map(lot => state.metric === 'slow_stock_cost' ? { ...lot, quantity: lot.slowQty, value: lot.slowQty * lot.cost } : lot);
  if (state.focus) rows = rows.filter(row => row.sku === state.focus || row.skus?.includes(state.focus));
  const trend = ends.map((end, week) => {
    const f = { ...filters, start: `${month}-${starts[week]}`, end: `${month}-${end}` };
    let value, before = null;
    if (topic === 'finance') { const result = financial(f); value = result.current[state.metric]; before = result.previous[state.metric]; }
    else if (topic === 'fulfillment') {
      const result = fulfillment(f), old = month === '2026-10' ? fulfillment({ ...f, start: f.start.replace('2026-10', '2026-09'), end: f.end.replace('2026-10', '2026-09') }) : null;
      value = state.metric === 'fulfillment' ? result.rate : state.metric === 'average_cycle' ? result.averageCycle : result.overdue.length;
      before = state.metric === 'fulfillment' ? old?.rate : state.metric === 'average_cycle' ? old?.averageCycle : null;
    } else if (state.metric === 'turnover_days') { f.start = shiftDate(f.end, -27); value = turnover(f).value; }
    else { const result = inventory(f.end); value = state.metric === 'shortage_skus' ? result.shortages.length : state.metric === 'half_life_cost' ? result.halfCost : result.slowCost; }
    const snapshot = topic === 'inventory' && state.metric !== 'turnover_days' || state.metric === 'overdue_orders';
    return { date: f.end, start: snapshot ? f.end : f.start, end: f.end, value, before };
  });
  return { cards, rows, trend, finance, selectedFinance, inventory: stock, selectedInventory: selectedStock, fulfillment: { current, previous, attribution: current.overdue.map(order => ({ id: order.id, sku: order.sku, warehouseId: 'E', points: 100 / current.total, current: [order] })) }, filters, methods: { sales_cost: 'actual' } };
}
