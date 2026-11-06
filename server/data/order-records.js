import { stamp } from '../../shared/dates.js';

// Fetch the actual order population and documents before computing status in
// order-state.js. Keep the SQL and bound values from these same executions.
export function readOrderRecords(db, { day, start, regions, sku, warehouseId, orderIds }) {
  const asOf = stamp(day), conditions = ['o.ordered_at <= ?'], args = [asOf];
  const scopedTables = ['orders'];
  if (start) {
    conditions.push("substr(json_extract(o.body,'$.dueAt'),1,10) BETWEEN ? AND ?");
    args.push(start, day);
  }
  if (orderIds) {
    conditions.push('o.id IN (' + orderIds.map(() => '?').join(',') + ')');
    args.push(...orderIds);
  }
  if (regions) {
    conditions.push('o.warehouse_id IN (SELECT id FROM dim_warehouse WHERE region IN (' + regions.map(() => '?').join(',') + '))');
    args.push(...regions);
    scopedTables.push('dim_warehouse');
  }
  if (warehouseId) { conditions.push('o.warehouse_id=?'); args.push(warehouseId); }
  if (sku) {
    conditions.push('EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND l.product_id=?)');
    args.push(sku); scopedTables.push('order_lines');
  }
  const from = ' FROM orders o WHERE ' + conditions.join(' AND ');
  const queryEvidence = [];
  function read(label, tables, sql, params) {
    const stmt = db.prepare(sql), rows = stmt.all(...params);
    queryEvidence.push({label, tables, sql:stmt.sourceSQL, parameterSets:[params]});
    return rows.map(r => JSON.parse(r.body));
  }
  const orders = read(start ? '期间到期订单及其明细行' : '指定订单及其明细行', scopedTables, 'SELECT o.body' + from + ' ORDER BY o.ordered_at', args)
    .map(o => o.cancelledAt > asOf ? {...o, status:'有效', cancelledAt:null} : o);
  function events(label, table, orderKey = 'e.order_id') {
    // Signing is recorded against the shipment document.
    const deliveries = table === 'delivery_receipts';
    const join = deliveries ? ' JOIN shipments s ON s.id=e.shipment_id' : '';
    const sql = 'SELECT e.body FROM ' + table + ' e' + join + ' WHERE ' + orderKey + ' IN (SELECT o.id' + from + ') AND e.at<=? ORDER BY e.at,e.id';
    return read(label, [...scopedTables, table, ...(deliveries ? ['shipments'] : [])], sql, [...args, asOf]);
  }
  const result = {day, asOf, orders, shipments:events('订单出库记录', 'shipments'), queryEvidence};
  if (orderIds) {
    result.allocations = events('订单库存占用记录', 'allocations');
    result.deliveries = events('订单签收记录', 'delivery_receipts', 's.order_id');
    result.failures = events('到期异常记录', 'fulfillment_failures');
  }
  return result;
}
