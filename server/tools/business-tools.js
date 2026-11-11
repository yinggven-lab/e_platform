import { object, checks, diagnosisFields, warehouse } from './schemas.js';
import { AS_OF } from '../../shared/dates.js';
import { queryOrders, queryProductSupply } from '../data/business-queries.js';

const text = { type: 'string' }, nullable = { type: ['string', 'null'] }, qty = { type: 'number', minimum: 0 };
const day = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const ids = pattern => ({ type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', pattern } });
const records = { type: 'array', items: { type: 'object' } };
const manifest = { source: { const: 'operations' }, warehouse, dataVersion: text, semanticVersion: text, asOf: day, isDemo: { const: true }, checks };
const strings = { type: 'array', items: text };
const order = { anyOf: [object({ orderId: text, status: { const: 'not_found' } }), object({
  orderId: text, status: { const: 'found' }, customerId: text, customer: text, warehouseId: text, warehouse: text, region: text,
  orderedAt: text, dueAt: text, cancelledAt: nullable,
  dispatchState: { enum: ['cancelled', 'shipped', 'partially_shipped', 'not_shipped'] }, deliveryState: { enum: ['not_shipped', 'signed', 'partially_signed', 'in_transit'] },
  fulfillment: object({ cancelled: {type:'boolean'}, completedAt: nullable, due: {type:'boolean'}, late: {type:'boolean'}, onTime: {type:['boolean','null']} }),
  allocationSla: object({ hours: {const:24}, reserved: qty, overdue: qty }),
  rows: { type: 'array', items: object({ lineId: text, sku: text, product: text, unit: text, ordered: qty, shipped: qty, pending: qty, cancelled: qty, reserved: qty, unallocated: qty, signed: qty, inTransit: qty }) },
  shipments: records, allocations: records, deliveries: records, failures: records, limitations: strings,
})] };
const quantities = object({ physical: qty, onHand: qty, frozen: qty, reserved: qty, unreserved: qty, inTransit: qty });
const supply = { anyOf: [object({ sku: text, status: {const:'not_found'} }),
  object({sku:text,name:text,unit:text,status:{const:'incomplete'},warehouses:records,missingWarehouses:{...strings,minItems:1,uniqueItems:true},reason:text}), object({
  sku: text, status: {const:'found'}, name: text, unit: text, specification: text, warehouses: records, totals: quantities, limitations: strings,
})] };
export const businessToolDefinitions = [
  { id: 'query_orders', name: '订单事实查询', description: '按一个或多个订单号读取同源订单、分配、出库、签收和到期异常依据；返回结构化事实，不判断用户意图。',
    inputSchema: object({ orderIds: ids('^(?:HRXC|OUBWJ)\\d+$'), asOf: day }),
    outputSchema: object({ ...manifest, orders: { type: 'array', items: order }, queryEvidence:diagnosisFields.queryEvidence }),
    dataSources: ['经营数据库 · 订单、分配、出库与签收'], catalogIds: ['orders', 'allocations', 'shipments', 'deliveries'], impact: '停用后订单查询停止，不改查其他数据源。',
    testInput: { orderIds: ['HRXC0000031233', 'OUBWJ0000031828'], asOf: AS_OF } },
  { id: 'query_product_supply', name: '商品供给事实查询', description: '按商品、快照、区域或仓库读取合格库存、冻结、订单占用与确认在途；与指标汇总共用库存口径。',
    inputSchema: object({ skuCodes: ids('^(?:010401|010411|010412|010413|010414|010415)\\d{4}$'), asOf: day, region: nullable, warehouseId: nullable }),
    outputSchema: object({ ...manifest, region: nullable, warehouseId: nullable, products: { type: 'array', items: supply },
      queryEvidence: diagnosisFields.queryEvidence }),
    dataSources: ['经营数据库 · 库存、分配与补货'], catalogIds: ['products', 'inventory', 'allocations', 'inbound'], impact: '停用后商品供给明细停止；既有库存汇总仍受各自工具开关控制。',
    testInput: { skuCodes: ['0104011001'], asOf: AS_OF, region: null, warehouseId: null } },
];
export const businessToolHandlers = { query_orders: queryOrders, query_product_supply: queryProductSupply };
