// Shared order quantities and fulfillment: detail queries and KPI calculations use this source.
const indexes = new WeakMap();
function byLine(data) {
  if (indexes.has(data)) return indexes.get(data);
  const lines = new Map();
  for (const s of data.shipments) {
    const key = s.orderId + ':' + s.sku;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(s);
  }
  indexes.set(data, lines);
  return lines;
}
export function orderShipments(data, orderId, sku, at = data.asOf, lineId) {
  return (byLine(data).get(orderId + ':' + sku) || []).filter(s => s.at <= at && (!lineId || s.orderLineId === lineId));
}
export function shippedQty(data, orderId, sku, at = data.asOf, lineId) {
  return orderShipments(data, orderId, sku, at, lineId).reduce((n, s) => n + s.qty, 0);
}
export function pendingQty(data, order, line) {
  if (order.cancelledAt && order.cancelledAt <= data.asOf || order.status === '已取消') return 0;
  const qty = line.qty - shippedQty(data, order.id, line.sku, data.asOf, line.id);
  if (qty < 0) throw new Error('订单出库数量超过订购数量。');
  return qty;
}
export function orderFulfillment(data, order) {
  const cancelled = Boolean(order.cancelledAt && order.cancelledAt <= data.asOf || order.status === '已取消');
  const shipments = order.lines.flatMap(l => orderShipments(data, order.id, l.sku, data.asOf, l.id));
  const complete = !cancelled && order.lines.every(l => pendingQty(data, order, l) === 0);
  const completedAt = complete ? shipments.map(s => s.at).sort().at(-1) || null : null;
  const due = order.dueAt <= data.asOf;
  const late = !cancelled && due && order.lines.some(l => shippedQty(data, order.id, l.sku, order.dueAt, l.id) < l.qty);
  return { cancelled, completedAt, due, late, onTime: cancelled ? null : complete && completedAt <= order.dueAt ? true : due ? !late : null };
}
