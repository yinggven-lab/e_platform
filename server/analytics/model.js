import {
  repository,
  products,
  warehouse,
} from "../data/repository.js";
import { dateAt, stamp, DAY, MIN_SHELF_DAYS, START } from '../../shared/dates.js';
import { SUPPLY_BUFFER_DAYS } from '../../shared/supply-risk.js';
import { shippedQty, pendingQty, orderFulfillment } from './order-state.js';
export { shippedQty, pendingQty } from './order-state.js';

export const sum = (rows, fn = (x) => x) =>
  rows.reduce((total, row) => total + fn(row), 0);
export const money = (n) => "¥" + Math.round(n).toLocaleString("zh-CN");
export const num = (n) => Number(n.toFixed(1)).toLocaleString("zh-CN");
export const shortDate = (value) =>
  value ? value.slice(5, 10).replace("-", "/") : "暂无确认计划";
const inRange = (value, start, end) =>
  value >= stamp(start, "00:00") && value <= stamp(end, "23:59");
const indexes=new WeakMap();
function index(data) {
  if(indexes.has(data))return indexes.get(data);
  const shipments=new Map(),orders=new Map();
  for(const s of data.shipments){const k=s.orderId+':'+s.sku;if(!shipments.has(k))shipments.set(k,[]);shipments.get(k).push(s);}
  for(const o of data.orders)for(const sku of new Set(o.lines.map(l=>l.sku))){const k=sku+':'+o.warehouseId;if(!orders.has(k))orders.set(k,[]);orders.get(k).push(o);}
  const result={shipments,orders};indexes.set(data,result);return result;
}
export function receiptETA(receipt, asOf) {
  return (
    receipt.revisions.filter((r) => r.at <= asOf).at(-1)?.to ||
    receipt.plannedAt
  );
}
export function performance(data, end = data.day, start = dateAt(-6, end)) {
  const orders = data.orders.filter(
    (o) => o.status === "有效" && inRange(o.dueAt, start, end),
  );
  const late = orders.filter(o => orderFulfillment(data, o).late);
  const completed = orders.map(o => {
    const last = orderFulfillment(data, o).completedAt;
    return last ? { order: o, at: last, days: (Date.parse(last) - Date.parse(o.orderedAt)) / DAY } : null;
  }).filter(Boolean);
  return {
    start,
    end,
    orders,
    late,
    total: orders.length,
    onTime: orders.length - late.length,
    rate: orders.length ? (1 - late.length / orders.length) * 100 : null,
    completed,
    averageCycle: completed.length ? sum(completed, r => r.days) / completed.length : null,
  };
}
// Global due-date allocation: a unit of stock or incoming supply is consumed only once.
export function supplyPlan(data, sku, warehouseId) {
  const pools = [
    ...data.lots
      .filter(
        (l) => l.sku === sku && l.warehouseId === warehouseId && l.balance > 0,
      )
      .map((l) => ({
        id: l.id,
        qty: Math.max(0, l.balance - (l.frozen || 0)),
        at: data.asOf,
        expiresAt: l.expiresAt,
      })),
    ...data.receipts
      .filter(
        (r) =>
          r.sku === sku &&
          r.warehouseId === warehouseId &&
          (!r.arrivedAt || r.arrivedAt > data.asOf) &&
          receiptETA(r, data.asOf) > data.asOf,
      )
      .map((r) => ({
        id: r.id,
        qty: r.qty,
        at: receiptETA(r, data.asOf),
        expiresAt: r.expiresAt,
      })),
  ];
  const rows = [];
  for (const order of (index(data).orders.get(sku+':'+warehouseId)||[])
    .filter((o) => o.status === "有效" && o.warehouseId === warehouseId)
    .sort(
      (a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id),
    )) {
    for (const line of order.lines.filter((l) => l.sku === sku)) {
      const need = pendingQty(data, order, line);
      if (!need) continue;
      const deadline = order.dueAt < data.asOf ? data.asOf : order.dueAt;
      let left = need,
        timely = 0,
        coveredAt = data.asOf;
      const allocations = [];
      const sorted = [...pools].sort(
        (a, b) =>
          Number(a.at > deadline) - Number(b.at > deadline) ||
          (a.at <= deadline && b.at <= deadline
            ? a.expiresAt.localeCompare(b.expiresAt)
            : a.at.localeCompare(b.at)),
      );
      for (const pool of sorted) {
        const useAt = pool.at > deadline ? pool.at : deadline;
        if (
          Date.parse(pool.expiresAt) - Date.parse(useAt) <
          MIN_SHELF_DAYS * DAY
        )
          continue;
        const qty = Math.min(left, pool.qty);
        if (!qty) continue;
        pool.qty -= qty;
        left -= qty;
        if (pool.at <= deadline) timely += qty;
        if (pool.at > coveredAt) coveredAt = pool.at;
        allocations.push({ receiptId: pool.id, qty, at: pool.at });
      }
      rows.push({
        id: `${order.id}:${sku}`,
        order,
        sku,
        warehouseId,
        need,
        gap: need - timely,
        expectedAt: left ? null : coveredAt,
        uncovered: left,
        allocations,
      });
    }
  }
  return rows;
}

export function inventoryReview(data, sku, warehouseId, catalog = products) {
  const p = catalog.find(p => p.id === sku);
  const lots = data.lots.filter(
    (l) => l.sku === sku && l.warehouseId === warehouseId && l.balance > 0,
  );
  const eligible = lots.filter(
    (l) =>
      Date.parse(l.expiresAt) - Date.parse(data.asOf) >= MIN_SHELF_DAYS * DAY,
  );
  const onHand = sum(eligible, (l) => Math.max(0, l.balance - (l.frozen || 0)));
  const demandOrders = (index(data).orders.get(sku+':'+warehouseId)||[]).filter(
    (o) => o.status === "有效" && o.warehouseId === warehouseId,
  );
  const recent = demandOrders.filter((o) =>
    inRange(o.dueAt, dateAt(-27, data.day), data.day),
  );
  const demand28 = sum(recent, (o) =>
    sum(
      o.lines.filter((l) => l.sku === sku),
      (l) => l.qty,
    ),
  );
  const daily = demand28 / 28;
  const known = (day) =>
    sum(
      demandOrders.filter((o) => o.dueAt.slice(0, 10) === day),
      (o) =>
        sum(
          o.lines.filter((l) => l.sku === sku),
          (l) => pendingQty(data, o, l),
        ),
    );
  const backlog = sum(
    demandOrders.filter((o) => o.dueAt <= data.asOf),
    (o) =>
      sum(
        o.lines.filter((l) => l.sku === sku),
        (l) => pendingQty(data, o, l),
      ),
  );
  const incoming = data.receipts
    .filter(
      (r) =>
        r.sku === sku &&
        r.warehouseId === warehouseId &&
        (!r.arrivedAt || r.arrivedAt > data.asOf) &&
        receiptETA(r, data.asOf) > data.asOf,
    )
    .map((r) => ({ ...r, eta: receiptETA(r, data.asOf) }))
    .sort((a, b) => a.eta.localeCompare(b.eta));
  let unmet = backlog;
  const pools = eligible.map((l) => ({
    qty: Math.max(0, l.balance - (l.frozen || 0)),
    expiresAt: l.expiresAt,
  }));
  // Consume existing overdue demand at the snapshot, before tomorrow's expiry/arrivals.
  for (const pool of pools.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))) {
    const used = Math.min(unmet, pool.qty); pool.qty -= used; unmet -= used;
  }
  const timeline = [{ date: data.day, stock: onHand - backlog, opening: onHand, demand: backlog, incoming: 0, excluded: 0 }];
  for (let i = 1; i <= 30; i++) {
    const day = dateAt(i, data.day),
      at = stamp(day);
    const opening = sum(pools, l => l.qty) - unmet;
    const arrivals = incoming.filter((r) => r.eta.slice(0, 10) === day);
    arrivals.forEach((r) => pools.push({ qty: r.qty, expiresAt: r.expiresAt }));
    const demand = Math.max(known(day), p.policy === "常规" ? daily : 0);
    unmet += demand;
    let excluded = 0;
    for (const pool of pools.sort((a, b) =>
      a.expiresAt.localeCompare(b.expiresAt),
    )) {
      if (Date.parse(pool.expiresAt) - Date.parse(at) < MIN_SHELF_DAYS * DAY) {
        excluded += pool.qty; pool.qty = 0;
        continue;
      }
      const used = Math.min(unmet, pool.qty);
      pool.qty -= used;
      unmet -= used;
    }
    timeline.push({
      date: day,
      stock: Math.round((sum(pools, (l) => l.qty) - unmet) * 1e9) / 1e9,
      demand,
      incoming: sum(arrivals, (r) => r.qty),
      opening, excluded,
    });
  }
  // Existing-batch FEFO drawdown. Known demand and baseline are maxed, never added.
  const riskPools = lots.map((l) => ({
    ...l,
    remaining: Math.max(0, l.balance - (l.frozen || 0)),
    sellBy: dateAt(-MIN_SHELF_DAYS, l.expiresAt.slice(0, 10)),
    expiredQty: 0,
    after90: 0,
  }));
  for (let i = 1; i <= 180; i++) {
    const day = dateAt(i, data.day);
    let demand =
      Math.max(known(day), p.policy === "常规" ? daily : 0) +
      (i === 1 ? backlog : 0);
    for (const lot of riskPools.sort((a, b) =>
      a.expiresAt.localeCompare(b.expiresAt),
    )) {
      if (day > lot.sellBy) {
        if (!lot.closed) {
          lot.expiredQty = lot.remaining + (lot.frozen || 0);
          lot.closed = true;
        }
        continue;
      }
      const used = Math.min(demand, lot.remaining);
      lot.remaining -= used;
      demand -= used;
    }
    if (i === 90) riskPools.forEach((l) => (l.after90 = l.remaining + (l.frozen || 0)));
  }
  const risks = riskPools.map((l) => {
    const age = Math.floor(
      (Date.parse(data.asOf) - Date.parse(l.arrivedAt)) / DAY,
    );
    const life = Date.parse(l.expiresAt) - Date.parse(l.producedAt);
    const elapsed = Date.parse(data.asOf) - Date.parse(l.producedAt);
    const lifeRatio = life > 0 && elapsed >= 0 ? elapsed / life : null;
    const expired = l.expiresAt <= data.asOf;
    const halfLife = lifeRatio != null && lifeRatio > 0.5;
    const expiryQty = halfLife ? l.balance : 0;
    const slowQty = age >= 90 && p.policy === "常规" ? l.after90 : 0;
    const riskQty = Math.min(l.balance, Math.max(slowQty, expiryQty));
    return {
      ...l,
      age,
      expiryQty,
      halfLife,
      lifeRatio,
      expired,
      projectedUnsold: l.expiredQty,
      slowQty,
      riskQty,
      riskCost: riskQty * l.cost,
      reason:
        expired ? "已过期" : expiryQty > 0 && slowQty > 0
          ? "呆滞及临期风险"
          : expiryQty > 0
            ? "已过半效期"
            : slowQty > 0
              ? "呆滞风险"
              : p.policy === "常规"
                ? "正常"
                : "季节备货 · 单独观察",
    };
  });
  const coverage = daily > 0 && data.day >= dateAt(27, START) ? Math.max(0, onHand - backlog) / daily : null;
  const firstGap = timeline.find((t) => t.stock < 0);
  const recovery =
    firstGap && timeline.find((t, i) => t.date > firstGap.date && timeline.slice(i).every(point => point.stock >= 0));
  const alert =
    Boolean(
      firstGap && firstGap.date <= dateAt(p.leadDays + SUPPLY_BUFFER_DAYS, data.day),
    );
  return {
    id: `${sku}:${warehouseId}`,
    sku,
    warehouseId,
    product: p,
    lots,
    onHand,
    backlog,
    daily,
    demand28,
    coverage,
    incoming,
    timeline,
    firstGap,
    recovery,
    risks,
    riskCost: sum(risks, (l) => l.riskCost),
    alert,
  };
}

const snapshotCaches = new WeakMap();
export function snapshot(day, source = repository()) {
  if (!snapshotCaches.has(source)) snapshotCaches.set(source, new Map());
  const snapshotCache = snapshotCaches.get(source);
  const { products, warehouses, createDataset } = source;
  if (snapshotCache.has(day)) return snapshotCache.get(day);
  const data = createDataset(day);
  const inventory = products
    .flatMap((p) => warehouses.map((w) => inventoryReview(data, p.id, w.id, products)))
    .filter((r) => r.lots.length || r.incoming.length || r.demand28);
  const supply = inventory.flatMap((r) =>
    supplyPlan(data, r.sku, r.warehouseId),
  );
  const futureRisk = supply.filter(
    (r) =>
      r.gap > 0 &&
      r.order.dueAt > data.asOf &&
      r.order.dueAt <= stamp(dateAt(7, day)),
  );
  const overdue = data.orders.filter(
    (o) =>
      o.status === '有效' && o.dueAt <= data.asOf && o.lines.some((l) => pendingQty(data, o, l) > 0),
  );
  const result = {
    data,
    inventory,
    supply,
    futureRisk,
    overdue,
    riskOrders: new Set(futureRisk.map((r) => r.order.id)).size,
    riskCost: sum(inventory, (r) => r.riskCost),
    performance: performance(data),
  };
  snapshotCache.set(day, result); if(snapshotCache.size>4)snapshotCache.delete(snapshotCache.keys().next().value);
  return result;
}
