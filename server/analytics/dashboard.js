import { repository, warehouses } from '../data/repository.js';
import { mergeQueryEvidence } from '../data/query-evidence.js';
import { AS_OF, START, DAY, stamp, dateAt, dayCount } from '../../shared/dates.js';
import { snapshot, performance, sum, shippedQty, pendingQty, receiptETA } from './model.js';
import { salesTotals } from './sales.js';
import { salesCostColumn } from '../data/sales-cost.js';
import { resolveMethods } from '../../shared/calculation-methods.js';
import { assessSupplyRisk, SUPPLY_BUFFER_DAYS } from '../../shared/supply-risk.js';

export { AS_OF, START };
import { TOPICS, DEFAULT_FILTERS, REGIONS, POLICIES, validFilters, previousPeriod, periodPreset, metricTopic } from '../../shared/dashboard-config.js';
export { TOPICS, DEFAULT_FILTERS, REGIONS, POLICIES, validFilters, previousPeriod, periodPreset, metricTopic };
const between = (d, start, end) => d.slice(0, 10) >= start && d.slice(0, 10) <= end;
const regionOf = id => warehouses.find(w => w.id === id)?.region;
const inRegion = (r, region) => region === '全部区域' || (r.region || regionOf(r.warehouseId)) === region;

export function classifyABC(day = AS_OF, region = '全部区域', source = repository()) {
  const { products, salesRecords } = source;
  const month = day.slice(0, 7) + '-01';
  const start = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 4, 1)).toISOString().slice(0, 10);
  const end = dateAt(-1, month);
  const queryEvidence=[];
  const sales = salesRecords(end,start,region,null,null,q=>queryEvidence.push(q));
  const rows = products.map(p => ({ ...p, revenue: sum(sales.filter(r => r.sku === p.id), r => r.net_revenue_cents) / 100 }));
  const total = sum(rows, r => Math.max(0, r.revenue)); let cumulative = 0;
  rows.sort((a, b) => b.revenue - a.revenue || a.id.localeCompare(b.id));
  const complete = start >= START;
  for (const r of rows) {
    // The item crossing a boundary stays in the class it entered. No fractional SKUs.
    r.abc = complete && total > 0 && r.revenue > 0 ? cumulative < 0.8 ? 'A' : cumulative < 0.95 ? 'B' : 'C' : '未分级';
    r.share = total > 0 ? Math.max(0, r.revenue) / total : 0;
    cumulative += r.share; r.cumulative = cumulative;
  }
  return { version: day.slice(0, 7), start, end, region, complete, rows, queryEvidence };
}

function scopedData(day, region, source) {
  const data = source.createDataset(day);
  return { ...data, orders: data.orders.filter(r => inRegion(r, region)) };
}
export function financialAnalysis(f, sku, methods = {}, productLine = null, source = repository()) {
  const { products } = source;
  const prev = previousPeriod(f);
  const allowed = productLine ? new Set(products.filter(p=>p.category===productLine).map(p=>p.id)) : null;
  const matches = r => (!sku || r.sku===sku) && (!allowed || allowed.has(r.sku));
  const reads=[];
  const capture=q=>reads.push(q);
  const read=t=>source.salesRecords(t.end,t.start,t.region,sku,productLine,capture).filter(matches);
  const currentRows = read(f);
  const previousRows = prev ? read(prev) : [];
  const current = salesTotals(currentRows, methods), previous = salesTotals(previousRows, methods);
  const groups = products.filter(p => !sku || p.id === sku).map(p => {
    const a = salesTotals(currentRows.filter(r => r.sku === p.id), methods);
    const b = salesTotals(previousRows.filter(r => r.sku === p.id), methods);
    const comparable = current.net_revenue > 0 && previous.net_revenue > 0 && current.gross_profit != null && previous.gross_profit != null;
    const cShare = comparable ? (a.net_revenue || 0) / current.net_revenue : 0;
    const pShare = comparable ? (b.net_revenue || 0) / previous.net_revenue : 0;
    // Measure the SKU against the prior overall margin. Moving revenue between
    // products with that same margin must contribute zero to the overall rate.
    const shareChange = cShare - pShare;
    const contribution = comparable
      ? ((a.gross_profit || 0) / current.net_revenue - (b.gross_profit || 0) / previous.net_revenue) * 100
        - shareChange * previous.gross_margin
      : null;
    const change = a.gross_margin != null && b.gross_margin != null ? a.gross_margin - b.gross_margin : null;
    // A credit-only or empty period has no defined product margin. Keep its
    // contribution explicit rather than silently treating the missing rate as zero.
    const comparableRates = comparable && a.gross_margin != null && b.gross_margin != null;
    const rateEffect = comparableRates ? cShare * (a.gross_margin - b.gross_margin) : null;
    const mixEffect = comparableRates ? shareChange * (b.gross_margin - previous.gross_margin) : null;
    const nonComparableEffect = comparable ? comparableRates ? 0 : contribution : null;
    const missingCost = currentRows.filter(r => r.sku === p.id).some(r => r[salesCostColumn(methods)] == null);
    const status = missingCost ? '成本待核对' : a.gross_margin != null && a.gross_margin < POLICIES.marginFloor ? '低毛利' : change != null && change >= POLICIES.marginJump ? '毛利突增' : change != null && change <= -POLICIES.marginJump ? '毛利下滑' : '正常';
    const impact = a.net_revenue > 0 && b.gross_margin != null ? a.net_revenue * (a.gross_margin - b.gross_margin) / 100 : null;
    const priceEffect = a.qty > 0 && b.qty > 0 ? a.qty * (a.net_revenue / a.qty - b.net_revenue / b.qty) : null;
    const costEffect = a.qty > 0 && b.qty > 0 ? -a.qty * (a.cost / a.qty - b.cost / b.qty) : null;
    const volumeEffect = a.qty > 0 && b.qty > 0 ? (a.qty - b.qty) * (b.net_revenue - b.cost) / b.qty : null;
    return { id: p.id, sku: p.id, name: p.name, current: a, previous: b, contribution, rateEffect, mixEffect, nonComparableEffect, change, impact, status, priceEffect, costEffect, volumeEffect };
  }).filter(g => g.current.sourceCount || g.previous.sourceCount).sort((a, b) => Number(b.status !== '正常') - Number(a.status !== '正常') || (a.contribution || 0) - (b.contribution || 0));
  return { current, previous, rows: currentRows, groups, previousPeriod: prev, queryEvidence:mergeQueryEvidence(reads) };
}

export function fulfillmentAnalysis(f, sku, source = repository(), warehouseId = null) {
  const scoped = day => {
    const d = scopedData(day, f.region, source);
    return { ...d, orders: d.orders.filter(o => (!sku || o.lines.some(l => l.sku === sku)) && (!warehouseId || o.warehouseId === warehouseId)) };
  };
  const data = scoped(f.end), prev = previousPeriod(f), reads=[];
  function measure(period) {
    const records = source.orderRecords({day:period.end, start:period.start, sku, warehouseId,
      regions:f.region && f.region !== '全部区域' ? [f.region] : null});
    reads.push(...records.queryEvidence);
    return performance(records, period.end, period.start);
  }
  const current = measure(f);
  const previous = prev ? measure(prev) : null;
  const overdue = data.orders.filter(o => o.status === '有效' && o.dueAt <= data.asOf && o.lines.some(l => pendingQty(data, o, l) > 0));
  const groups = new Map(), failuresByOrder=new Map();
  const late=new Map(current.late.map(o=>[o.id,o]));
  const proof=source.deadlineFailures(f,sku,warehouseId);
  for(const r of proof.records){
    const o=late.get(r.orderId),line=o?.lines.find(l=>l.id===r.orderLineId&&l.sku===r.sku);
    if(!line||o.warehouseId!==r.warehouseId||o.dueAt!==r.at||!r.sourceId||!r.reason||!(r.qty>0)||shippedQty(data,o.id,line.sku,o.dueAt,line.id)>=line.qty)continue;
    if(!failuresByOrder.has(o.id))failuresByOrder.set(o.id,[]);
    failuresByOrder.get(o.id).push(r);
  }
  for (const [key, perf] of [['current', current], ['previous', previous]]) for (const o of perf?.late || []) {
    const line = o.lines.find(l => shippedQty(data, o.id, l.sku, o.dueAt,l.id) < l.qty);
    const id = `${line.sku}:${o.warehouseId}`;
    if (!groups.has(id)) groups.set(id, { id, sku: line.sku, warehouseId: o.warehouseId, current: [], previous: [] });
    groups.get(id)[key].push(o);
  }
  const attribution = [...groups.values()].map(g => ({ ...g,
    points: current.total && previous?.total ? (g.current.length / current.total - g.previous.length / previous.total) * 100 : null,
    name:source.products.find(p=>p.id===g.sku).name,
    warehouse:source.warehouses.find(w=>w.id===g.warehouseId).name,
    failures: g.current.flatMap(o=>(failuresByOrder.get(o.id)||[]).filter(r=>r.sku===g.sku)),
    changes: data.receipts.filter(r => r.sku === g.sku && r.warehouseId === g.warehouseId).flatMap(r => r.revisions.filter(e => e.at <= data.asOf).map(e => ({ ...e, receiptId: r.id }))),
  })).sort((a, b) => (b.points || 0) - (a.points || 0));
  // Overdue backlog includes orders from before the start date, and uses the
  // full end-of-period snapshot. Keep its lineage separate from the rate SQL.
  const backlogEvidence=data.queryEvidence.filter(q=>q.tables.some(t=>['orders','shipments','dim_warehouse'].includes(t)));
  return { data, current, previous, overdue, attribution, failuresByOrder, backlogEvidence, queryEvidence:mergeQueryEvidence(reads,[proof.queryEvidence]) };
}

export function inventoryAnalysis(day = AS_OF, region = '全部区域', sku, source = repository()) {
  const view = snapshot(day, source), abc = classifyABC(day, region, source);
  const rows = view.inventory.filter(r => inRegion(r, region) && (!sku || r.sku === sku)).map(r => {
    const supply = view.supply.filter(s => s.sku === r.sku && s.warehouseId === r.warehouseId);
    return { ...r, abc: abc.rows.find(p => p.id === r.sku).abc, ...assessSupplyRisk(r, supply, day),
      halfCost: sum(r.risks, l => l.expiryQty * l.cost),
      slowCost: sum(r.risks, l => l.slowQty * l.cost),
    };
  }).sort((a, b) => b.severity - a.severity || (a.risk?.latestStart || '9999').localeCompare(b.risk?.latestStart || '9999') || Number(!!b.affected.length) - Number(!!a.affected.length) || ['A', 'B', 'C', '未分级'].indexOf(a.abc) - ['A', 'B', 'C', '未分级'].indexOf(b.abc));
  const snapshotEvidence=view.data.queryEvidence.filter(q=>q.tables.some(t=>['orders','shipments','receipts','dim_product','dim_warehouse','inventory_lots'].includes(t)));
  return { data: view.data, rows, abc, shortages: rows.filter(r => r.risk), queryEvidence:mergeQueryEvidence(snapshotEvidence, abc.queryEvidence),
    stockCost: sum(rows, r => sum(r.lots, l => l.balance * l.cost)),
    onHand: sum(rows, r => r.onHand),
    halfCost: sum(rows, r => r.halfCost), slowCost: sum(rows, r => r.slowCost),
    unionRiskCost: sum(rows, r => r.riskCost),
    expiredCost: sum(rows, r => sum(r.risks.filter(l => l.expired), l => l.balance * l.cost)),
  };
}
export function turnover(f, sku, source = repository()) {
  const days = Math.round((Date.parse(f.end) - Date.parse(f.start)) / DAY) + 1;
  const reads=[],capture=q=>reads.push(q);
  const daily=Array.from({length:days},(_,i)=>source.stockValue(dateAt(i,f.start),f.region,sku,capture));
  const averageStock=daily.every(Number.isFinite)?sum(daily)/days:null;
  const cost = salesTotals(source.salesRecords(f.end,f.start,f.region,sku,null,capture).filter(r => !sku || r.sku === sku)).cost;
  return { value: averageStock!==null && cost > 0 ? averageStock * days / cost : null, averageStock, cost, days,queryEvidence:mergeQueryEvidence(reads) };
}
const caches = new WeakMap();
export function buildDashboard(filters = DEFAULT_FILTERS, selectedMethods = {}, source = repository()) {
  if (!caches.has(source)) caches.set(source, new Map());
  const cache = caches.get(source);
  if (!validFilters(filters)) throw new Error('请选择数据范围内的日期和区域。');
  const methods = resolveMethods(['gross_margin', 'gross_profit'], selectedMethods);
  const key = JSON.stringify({ filters, methods });
  if (cache.has(key)) return cache.get(key);
  const finance = financialAnalysis(filters, undefined, methods, null, source), fulfillment = fulfillmentAnalysis(filters, undefined, source);
  const inventory = inventoryAnalysis(filters.end, filters.region, undefined, source), yesterday = filters.end>START?inventoryAnalysis(dateAt(-1, filters.end), filters.region, undefined, source):null;
  const prev = previousPeriod(filters), cycle = turnover(filters, undefined, source), prevCycle = prev ? turnover(prev, undefined, source) : null;
  const financeAnomalies = finance.groups.filter(g => g.status !== '正常');
  const card = (id, value, before, status = 'normal', note = '', time = 'period') => ({ id, value, before, status, note, time });
  const f = fulfillment.current, p = fulfillment.previous;
  const cards = [
    card('net_revenue', finance.current.net_revenue, finance.previous.net_revenue),
    card('gross_profit', finance.current.gross_profit, finance.previous.gross_profit, finance.current.gross_profit < 0 ? 'bad' : 'normal'),
    card('gross_margin', finance.current.gross_margin, finance.previous.gross_margin, finance.current.gross_margin != null && finance.current.gross_margin < POLICIES.marginFloor ? 'bad' : financeAnomalies.length ? 'warn' : 'normal', `${financeAnomalies.length} 款商品毛利异常`),
    card('fulfillment', f.rate, p?.rate, f.rate != null && (f.rate < POLICIES.fulfillmentFloor || p?.rate - f.rate >= 5) ? 'bad' : 'normal', `${f.onTime} / ${f.total} 单完成约定`),
    card('average_cycle', f.averageCycle, p?.averageCycle, f.averageCycle - (p?.averageCycle ?? f.averageCycle) > POLICIES.cycleRise ? 'warn' : 'normal', `${f.completed.length} 笔完成订单`),
    card('overdue_orders', fulfillment.overdue.length, null, fulfillment.overdue.length ? 'bad' : 'normal', `截至 ${filters.end}`, 'end'),
    card('shortage_skus', new Set(inventory.shortages.map(r => r.sku)).size, yesterday?new Set(yesterday.shortages.map(r => r.sku)).size:null, inventory.shortages.some(r => r.severity === 2) ? 'bad' : inventory.shortages.length ? 'warn' : 'normal', `A 类 ${new Set(inventory.shortages.filter(r => r.abc === 'A').map(r => r.sku)).size} 款 · 紧急 ${inventory.shortages.filter(r => r.severity === 2).length} 处`, 'snapshot'),
    card('turnover_days', cycle.value, prevCycle?.value, prevCycle?.value != null && cycle.value > prevCycle.value * 1.2 ? 'warn' : 'normal', '日均库存成本 / 日均销售成本'),
    card('half_life_cost', inventory.halfCost, yesterday?.halfCost, inventory.expiredCost > 0 ? 'bad' : inventory.halfCost > 0 ? 'warn' : 'normal', '已过半效期 · 按批次成本', 'snapshot'),
    card('slow_stock_cost', inventory.slowCost, yesterday?.slowCost, inventory.slowCost > 0 ? 'warn' : 'normal', '入库满 90 天且后续难消化', 'snapshot'),
  ];
  const queryEvidence=mergeQueryEvidence(finance.queryEvidence,fulfillment.queryEvidence,fulfillment.backlogEvidence,inventory.queryEvidence,yesterday?.queryEvidence,cycle.queryEvidence,prevCycle?.queryEvidence);
  const value = { filters, methods, previous: prev, finance, fulfillment, inventory, cycle, cards, asOf: filters.end,queryEvidence };
  cache.set(key, value); if (cache.size > 4) cache.delete(cache.keys().next().value);
  return value;
}

export function metricTrend(view, id, source = repository()) {
  const { filters, methods } = view;
  const topic = metricTopic(id);
  const previous = topic === 'inventory' || id === 'overdue_orders' ? null : view.previous;
  const days = Math.max(dayCount(filters), previous?.days ?? 0);
  const bucket = Math.ceil(days / 31);
  function interval(period, offset) {
    if (!period) return null;
    const start = dateAt(offset, period.start);
    if (start > period.end) return null;
    const end = dateAt(Math.min(offset + bucket, dayCount(period)) - 1, period.start);
    return { start, end, region: period.region };
  }
  function value(scope) {
    if (!scope) return null;
    if (topic === 'finance') return financialAnalysis(scope, undefined, methods, null, source).current[id];
    if (topic === 'fulfillment') {
      const a = fulfillmentAnalysis(scope, undefined, source);
      if (id === 'overdue_orders') return a.overdue.length;
      return id === 'fulfillment' ? a.current.rate : a.current.averageCycle;
    }
    if (id === 'turnover_days') return turnover(scope, undefined, source).value;
    const inventory = inventoryAnalysis(scope.end, scope.region, undefined, source);
    if (id === 'shortage_skus') return new Set(inventory.shortages.map(r => r.sku)).size;
    return id === 'half_life_cost' ? inventory.halfCost : inventory.slowCost;
  }
  // Pair days from the start of each actual period. A longer month has its
  // own final point; it must never borrow a day from the other period.
  const result = [];
  for (let offset = 0; offset < days; offset += bucket) {
    const current = interval(filters, offset);
    const prior = interval(previous, offset);
    if (id === 'turnover_days') current.start = [START, dateAt(-27, current.end)].sort().at(-1);
    result.push({
      date: current?.end ?? prior.end, start: current?.start ?? null, end: current?.end ?? null,
      beforeStart: prior?.start ?? null, beforeEnd: prior?.end ?? null,
      value: value(current), before: value(prior),
    });
  }
  return result;
}

export function metricRows(view, id, range, source = repository()) {
  const { products, customers } = source;
  const f = range ? { ...view.filters, start: range.start, end: range.end } : view.filters;
  const topic = metricTopic(id);
  if (topic === 'finance') return financialAnalysis(f, undefined, view.methods, null, source).groups.map(g => ({ id: g.id, sku: g.sku, name: g.name, value: g.current[id], margin: g.current.gross_margin, contribution: g.contribution, impact: g.impact, status: g.status, detail: g }));
  if (topic === 'fulfillment') {
    const a = fulfillmentAnalysis(f, undefined, source);
    const orders = id === 'average_cycle' ? a.current.completed.map(r => r.order) : id === 'overdue_orders' ? a.overdue : a.current.orders;
    return orders.map(o => {
      const late = a.current.late.some(r => r.id === o.id);
      const pendingProducts = o.lines.map(l => ({ sku: l.sku, qty: pendingQty(a.data, o, l) })).filter(l => l.qty > 0);
      const pending = sum(pendingProducts, l => l.qty);
      const completed = a.current.completed.find(r => r.order.id === o.id);
      return { id: o.id, orderId: o.id, name: customers.find(c => c.id === o.customerId).name, skus: [...new Set(o.lines.map(l => l.sku))], pendingProducts, region: regionOf(o.warehouseId), due: o.dueAt.slice(0, 10), pending, cycle: completed?.days ?? null, status: pending ? '待发货' : late ? '已补发' : '已完成', late, order: o, dataDay: f.end };
    }).sort((a, b) => Number(b.late || b.pending > 0) - Number(a.late || a.pending > 0) || a.due.localeCompare(b.due));
  }
  if (id === 'turnover_days') return products.map(p => ({ id: p.id, sku: p.id, name: p.name, value: turnover(f, p.id, source).value, detail: turnover(f, p.id, source) }));
  const inventory = range ? inventoryAnalysis(range.end, f.region, undefined, source) : view.inventory;
  if (id === 'shortage_skus') return inventory.shortages.map(r => ({ ...r, name: r.product.name }));
  return inventory.rows.flatMap(r => r.risks.filter(l => id === 'half_life_cost' ? l.halfLife : l.slowQty > 0).map(l => ({ ...l, id: l.id, sku: r.sku, name: r.product.name, abc: r.abc, warehouseId: r.warehouseId, value: (id === 'half_life_cost' ? l.expiryQty : l.slowQty) * l.cost, quantity: id === 'half_life_cost' ? l.expiryQty : l.slowQty })));
}
