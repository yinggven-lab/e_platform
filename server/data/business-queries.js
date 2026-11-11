import { repository } from './repository.js';
import { openWarehouse } from './database.js';
import { AS_OF, START, DAY, stamp } from '../../shared/dates.js';
import { validOrderNumber, validSkuCode } from '../../shared/identifiers.js';
import { SEMANTIC_VERSION } from '../../shared/metrics.js';
import { PolicyError, checkAccess } from '../ask/policy.js';
import { ToolError } from '../tools/errors.js';
import { orderFulfillment, shippedQty, pendingQty } from '../analytics/order-state.js';
import {inventoryGaps,inventoryGapText} from './inventory-coverage.js';

const sum = (rows, field) => rows.reduce((n, r) => n + r[field], 0);
function validateDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < START || day > AS_OF || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)
    throw new ToolError('DATA_COVERAGE', '请选择数据覆盖范围内的有效快照日期。');
}
function validateIds(ids, valid) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !valid(id)))
    throw new ToolError('INVALID_INPUT', '请提供 1 至 20 个不重复的有效编号。');
}
const manifest = (r, asOf) => ({ source: 'operations', warehouse:r.warehouse, dataVersion: r.metadata.version, semanticVersion: SEMANTIC_VERSION, asOf, isDemo: true });
export function queryOrders({ orderIds, asOf }, { database, policy }) {
  validateDay(asOf); validateIds(orderIds, validOrderNumber);
  if (!policy.groups.includes('fulfillment')) throw new PolicyError('当前工作区未开放订单履约查询。');
  const r = repository(database), data = r.orderRecords({day:asOf, orderIds, regions:policy.regions});
  const products = new Map(r.products.map(p => [p.id, p]));
  const orders = orderIds.map(orderId => {
    const o = data.orders.find(o => o.id === orderId), w = o && r.warehouses.find(w => w.id === o.warehouseId);
    // Missing and out-of-scope entities have the same public result.
    if (!o || policy.regions && !policy.regions.includes(w.region)) return { orderId, status: 'not_found' };
    const fulfillment = orderFulfillment(data, o);
    const shipments = data.shipments.filter(s => s.orderId === orderId);
    const allocations = data.allocations.filter(a => a.orderId === orderId);
    const deliveries = data.deliveries.filter(d => d.orderId === orderId);
    const outstanding = allocations.filter(a => !shipments.some(s => s.allocationId === a.id));
    const rows = o.lines.map(l => {
      const shipped = shippedQty(data, orderId, l.sku, data.asOf, l.id), pending = pendingQty(data, o, l);
      const reserved = sum(outstanding.filter(a => a.orderLineId === l.id), 'qty');
      const signed = sum(deliveries.filter(d => d.orderLineId === l.id), 'qty');
      if (shipped > l.qty || reserved > pending || signed > shipped) throw new ToolError('CHECK_FAILED', '订单数量关系未核平，本次不发布结果。');
      return { lineId: l.id, sku: l.sku, product: products.get(l.sku).name, unit: products.get(l.sku).unit, ordered: l.qty,
        shipped, pending, cancelled: fulfillment.cancelled ? l.qty - shipped : 0, reserved, unallocated: pending - reserved, signed, inTransit: shipped - signed };
    });
    const pending = sum(rows, 'pending'), shipped = sum(rows, 'shipped'), signed = sum(rows, 'signed');
    return { orderId, status: 'found', customerId: o.customerId, customer: r.customers.find(c => c.id === o.customerId).name,
      warehouseId: w.id, warehouse: w.name, region: w.region, orderedAt: o.orderedAt, dueAt: o.dueAt, cancelledAt: o.cancelledAt,
      dispatchState: fulfillment.cancelled ? 'cancelled' : !pending ? 'shipped' : shipped ? 'partially_shipped' : 'not_shipped',
      deliveryState: !shipped ? 'not_shipped' : !pending && signed === shipped ? 'signed' : signed ? 'partially_signed' : 'in_transit',
      fulfillment, allocationSla: { hours: 24, reserved: sum(outstanding, 'qty'), overdue: sum(outstanding.filter(a => Date.parse(data.asOf) - Date.parse(a.at) > DAY), 'qty') },
      rows, shipments, allocations, deliveries, failures: data.failures.filter(f => f.orderId === orderId), limitations: [] };
  });
  return { ...manifest(r, asOf), orders, queryEvidence:data.queryEvidence, checks: [{ label: '订单、分配、出库与签收数量守恒；所有事实不晚于快照', passed: true }] };
}

export function queryProductSupply({ skuCodes, asOf, region = null, warehouseId = null }, { database, policy }) {
  validateDay(asOf); validateIds(skuCodes, validSkuCode);
  const r = repository(database);
  checkAccess(policy, ['on_hand'], region, warehouseId);
  const selected = r.warehouses.filter(w => (!region || w.region === region) && (!warehouseId || w.id === warehouseId));
  if (!selected.length) throw new ToolError('INVALID_INPUT', '商品供给查询的区域或仓库无效。');
  const db = openWarehouse(database);
  try {
    const queryEvidence = [];
    function reader(label, tables, sql, method) {
      const statement = db.prepare(sql);
      const evidence = { label, tables, sql: statement.sourceSQL, parameterSets: [] };
      queryEvidence.push(evidence);
      return (...params) => {
        const result = statement[method](...params);
        evidence.parameterSets.push(params);
        return result;
      };
    }
    const stock = reader('实物、合格与冻结库存', ['inventory_lots'], 'SELECT COALESCE(SUM(physical_balance),0) physical,COALESCE(SUM(balance),0) onHand,COALESCE(SUM(frozen),0) frozen FROM inventory_lots WHERE product_id=? AND warehouse_id=? AND snapshot_date=?', 'get');
    const reservations = reader('订单占用', ['allocations','order_lines','orders','shipments'], "SELECT CASE WHEN COUNT(a.qty)=COUNT(*) THEN COALESCE(SUM(a.qty),0) END reserved FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN orders o ON o.id=a.order_id WHERE l.product_id=? AND o.warehouse_id=? AND a.at<=? AND NOT EXISTS(SELECT 1 FROM shipments s WHERE json_extract(s.body,'$.allocationId')=+a.id AND s.at<=?)", 'get');
    const plans = reader('确认待入库计划', ['inbound_plans'], 'SELECT id,qty,available_at availableAt FROM inbound_plans WHERE product_id=? AND warehouse_id=? AND snapshot_date=? ORDER BY available_at,id', 'all');
    const productAt = reader('快照日商品目录', ['dim_product'], "SELECT id,name,json_extract(body,'$.unit') unit,json_extract(body,'$.specification') specification FROM dim_product WHERE id=? AND json_extract(body,'$.launchedAt')<=?", 'get');
    const catalog=new Map(skuCodes.map(sku=>[sku,productAt(sku,asOf)]));
    const known=skuCodes.filter(sku=>catalog.get(sku));
    const gaps=known.length?inventoryGaps(db,asOf,{skus:known,region,warehouse:warehouseId},queryEvidence):[];
    const products = skuCodes.map(sku => {
      const p = catalog.get(sku);
      if (!p) return { sku, status: 'not_found' };
      const missing=gaps.filter(g=>g.sku===sku);
      const missingWarehouses=missing.map(g=>g.warehouseId),reasons=missing.length?[inventoryGapText(asOf,missing)]:[];
      const warehouses = selected.filter(w=>!missingWarehouses.includes(w.id)).map(w => {
        const balance = stock(sku, w.id, asOf), { reserved } = reservations(sku, w.id, stamp(asOf), stamp(asOf));
        if (reserved > balance.onHand) throw new ToolError('CHECK_FAILED', '订单占用超过合格库存，本次不发布供给数量。');
        const incoming = plans(sku, w.id, asOf);
        const fields=[reserved==null&&'订单占用数量',incoming.some(v=>v.qty==null)&&'确认在途数量',incoming.some(v=>!v.availableAt)&&'预计入库时间'].filter(Boolean);
        if(fields.length){missingWarehouses.push(w.id);reasons.push(asOf+' 的'+w.name+'缺少'+fields.join('、')+'记录。');}
        const inbound = incoming.map(v => ({ ...v, status: !v.availableAt ? null : v.availableAt <= stamp(asOf) ? 'overdue' : 'confirmed' }));
        return { warehouseId: w.id, warehouse: w.name, region: w.region, ...balance, reserved, unreserved: reserved==null?null:balance.onHand-reserved,
          inTransit: inbound.some(v=>v.qty==null)?null:sum(inbound,'qty'), inbound };
      });
      if(missingWarehouses.length)return {sku,name:p.name,unit:p.unit,status:'incomplete',warehouses,missingWarehouses,reason:reasons.join(' ')};
      return { sku, status: 'found', name: p.name, unit: p.unit, specification: p.specification, warehouses,
        totals: Object.fromEntries(['physical', 'onHand', 'frozen', 'reserved', 'unreserved', 'inTransit'].map(k => [k, sum(warehouses, k)])),
        limitations: ['合格库存包含订单占用；在途为已确认补货计划，不代表已经到货或承诺发货。'] };
    });
    return { ...manifest(r, asOf), region, warehouseId, products, queryEvidence: queryEvidence.filter(q => q.parameterSets.length), checks: [{ label: '库存与问数共用快照；订单占用和确认在途分别核对', passed: true }] };
  } finally { db.close(); }
}
