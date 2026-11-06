import { openWarehouse } from './database.js';
import { catalogTables } from '../../shared/data-profile.js';
import { workspacePolicy, PolicyError } from '../ask/policy.js';

const field = (key, label, expression, unit = '') => ({ key, label, expression, unit });
const region = field('region', '区域', 'w.region');
const warehouse = field('warehouse', '仓库', 'w.name');
const product = field('product', '商品', 'p.name');
const sku = field('sku', '商品编码', 'r.product_id');
const all = ['finance', 'fulfillment', 'inventory'];
const definitions = [
  { id: 'products', name: '商品', groups: all, grain: '一个商品编码一条资料', description: '商品名称、品类、规格和计量单位。所有查询共用这份商品字典。', links: ['orders', 'inventory', 'sales'],
    from: 'dim_product r', shared: true, fields: [field('id', '商品编码', 'r.id'), field('name', '名称', 'r.name'), field('category', '类目', 'r.product_line'), field('specification', '规格', "json_extract(r.body,'$.specification')"), field('unit', '库存单位', "json_extract(r.body,'$.unit')"), field('unitsPerBox', '每箱件数', "json_extract(r.body,'$.unitsPerBox')")] },
  { id: 'warehouses', name: '仓库', groups: all, grain: '一个仓库一条资料', description: '仓库与区域的对应关系，用于限制查询范围和统计归属。', links: ['orders', 'inventory', 'inbound'],
    from: 'dim_warehouse w', fields: [field('id', '仓库编码', 'w.id'), warehouse, region] },
  { id: 'customers', name: '客户', groups: all, grain: '一个客户一条资料', description: '客户与履约仓库关联，不包含个人联系方式。', links: ['orders', 'sales'],
    from: 'customers r JOIN dim_warehouse w ON w.id=r.warehouse_id', fields: [field('id', '客户编码', 'r.id'), field('name', '客户名称', 'r.name'), warehouse, region] },
  { id: 'orders', name: '订单', groups: all, grain: '一笔订单一条记录；商品行包含在订单内', description: '按订单记录下单时间、承诺发货日和商品行数，可关联客户及多次出库。', links: ['customers', 'shipments', 'products'], date: 'r.ordered_at',
    from: 'orders r JOIN dim_warehouse w ON w.id=r.warehouse_id JOIN customers c ON c.id=r.customer_id', fields: [field('id', '订单号', 'r.id'), field('customer', '客户', 'c.name'), region, field('orderedAt', '下单时间', 'r.ordered_at'), field('dueAt', '承诺发货日', "json_extract(r.body,'$.dueAt')"), field('status', '订单状态', "json_extract(r.body,'$.status')"), field('lineCount', '商品行数', "json_array_length(r.body,'$.lines')")] },
  { id: 'shipments', name: '出库记录', groups: all, grain: '一笔出库中的一个商品批次一条记录', description: '通过订单号和批次号关联订单、库存与销售。多次出库分别保留，不重复累计订单数。', links: ['orders', 'inventory', 'sales'], date: 'r.at',
    from: 'shipments r JOIN orders o ON o.id=r.order_id JOIN dim_warehouse w ON w.id=o.warehouse_id JOIN dim_product p ON p.id=r.product_id', fields: [field('id', '出库单号', 'r.id'), field('orderId', '订单号', 'r.order_id'), product, region, field('qty', '出库数量', 'r.qty', '箱'), field('date', '出库时间', 'r.at'), field('lotId', '批次号', 'r.lot_id')] },
  { id: 'allocations', name: '订单分配', groups: ['fulfillment', 'inventory'], grain: '一次订单行与库存批次的分配', description: '实际库存分配记录；通过订单行、批次与出库关联，已分配未出库数量即订单占用。', links: ['orders','shipments','inventory'], date: 'r.at',
    from: 'allocations r JOIN orders o ON o.id=r.order_id JOIN dim_warehouse w ON w.id=o.warehouse_id', fields: [field('id','分配编号','r.id'),field('orderId','订单号','r.order_id'),warehouse,region,field('qty','分配数量','r.qty','箱'),field('at','分配时间','r.at'),field('lotId','批次','r.lot_id')] },
  { id: 'deliveries', name: '签收凭证', groups: ['fulfillment'], grain: '一笔出库记录对应的签收凭证', description: '仅展示已经发生的签收。出库不等于签收，多次出库分别核对。', links: ['orders','shipments'], date: 'r.at',
    from: 'delivery_receipts r JOIN shipments s ON s.id=r.shipment_id JOIN orders o ON o.id=s.order_id JOIN dim_warehouse w ON w.id=o.warehouse_id', fields: [field('id','签收编号','r.id'),field('orderId','订单号','o.id'),field('shipmentId','出库编号','r.shipment_id'),region,field('qty','签收数量','r.qty','箱'),field('at','签收时间','r.at')] },
  { id: 'inventory', name: '库存快照', groups: ['inventory'], grain: '一个快照日、仓库和商品批次一条记录', description: '摘要和明细使用最新快照；历史快照不累加。合格库存已扣除冻结与不满足效期要求的数量，包含订单占用。有结存批次优先显示。', links: ['products', 'warehouses', 'inbound'], date: 'r.snapshot_date', snapshot: true, order: 'r.physical_balance DESC, r.expires_at, r.id',
    from: 'inventory_lots r JOIN dim_warehouse w ON w.id=r.warehouse_id JOIN dim_product p ON p.id=r.product_id', fields: [field('id', '批次号', 'r.id'), product, warehouse, region, field('physical', '实物库存', 'r.physical_balance', '箱'), field('available', '合格库存', 'r.balance', '箱'), field('frozen', '冻结库存', 'r.frozen', '箱'), field('expiresAt', '到期日', 'r.expires_at')], aggregates: [field('physical', '实物库存', 'SUM(r.physical_balance)', '箱'), field('available', '合格库存', 'SUM(r.balance)', '箱'), field('frozen', '冻结库存', 'SUM(r.frozen)', '箱')] },
  { id: 'inbound', name: '补货计划', groups: ['inventory'], grain: '一个快照日的一笔确认来货计划一条记录', description: '显示最新快照内的确认来货及预计可用日期；来货计划不计入当前库存。', links: ['products', 'warehouses', 'inventory'], date: 'r.snapshot_date', snapshot: true, order: 'r.available_at, r.id',
    from: 'inbound_plans r JOIN dim_warehouse w ON w.id=r.warehouse_id JOIN dim_product p ON p.id=r.product_id', fields: [field('id', '补货单号', 'r.id'), sku, product, warehouse, region, field('qty', '计划数量', 'r.qty', '箱'), field('availableAt', '预计可用时间', 'r.available_at')], aggregates: [field('qty', '确认来货', 'SUM(r.qty)', '箱')] },
  { id: 'sales', name: '销售与折让', groups: ['finance'], grain: '一笔发货确认或销售折让一条记录', description: '销售记录关联出库与订单，折让以负金额记录。含税金额与不含税净销售收入分开汇总。', links: ['orders', 'shipments', 'products'], date: 'r.date',
    from: 'fact_sales r JOIN dim_warehouse w ON w.id=r.warehouse_id JOIN dim_product p ON p.id=r.product_id', fields: [field('id', '记录编号', 'r.id'), field('date', '日期', 'r.date'), product, region, field('type', '业务类型', 'r.type'), field('salesAmount', '含税销售额', 'r.sales_amount_cents/100.0', '元'), field('netRevenue', '净销售收入', 'r.net_revenue_cents/100.0', '元'), field('orderId', '订单号', 'r.order_id')], aggregates: [field('salesAmount', '含税销售额', 'SUM(r.sales_amount_cents)/100.0', '元'), field('netRevenue', '净销售收入', 'SUM(r.net_revenue_cents)/100.0', '元')] },
  { id: 'expenses', name: '经营费用', groups: ['finance'], grain: '一个月、区域、类目的一笔费用凭证一条记录', description: '费用独立记录，按同区域、同类目、同期间汇总后计算费用率。费用不复制到每笔销售。', links: ['sales'], date: 'r.month', regionExpression: 'r.region',
    from: 'expense_entries r', fields: [field('id', '凭证编号', 'r.id'), field('month', '月份', 'r.month'), field('region', '区域', 'r.region'), field('line', '类目', 'r.product_line'), field('category', '费用类别', 'r.category'), field('amount', '费用金额', 'r.amount_cents/100.0', '元')], aggregates: [field('amount', '费用合计', 'SUM(r.amount_cents)/100.0', '元')] },
].map(d=>({...d,source:catalogTables[d.id]}));
function fail(message, status = 400) { const e = new Error(message); e.status = status; throw e; }
function visible(policy) { return definitions.filter(d => d.groups.some(g => policy.groups.includes(g))); }
function conditions(d, policy, selectedRegion, asOf, withSnapshot = true) {
  const parts = [], params = [];
  const regions = selectedRegion ? [selectedRegion] : policy.regions;
  if (!d.shared && regions) { parts.push(`${d.regionExpression || 'w.region'} IN (${regions.map(() => '?').join(',')})`); params.push(...regions); }
  if (withSnapshot && d.snapshot) { parts.push('r.snapshot_date=?'); params.push(asOf); }
  return { where: parts.length ? ' WHERE ' + parts.join(' AND ') : '', params };
}
function info(db, d, policy, selectedRegion, asOf) {
  const c = conditions(d, policy, selectedRegion, asOf), history = conditions(d, policy, selectedRegion, asOf, false);
  const count = db.prepare(`SELECT COUNT(*) n FROM ${d.from}${c.where}`).get(...c.params).n;
  const dates = d.date ? db.prepare(`SELECT MIN(${d.date}) start, MAX(${d.date}) end FROM ${d.from}${history.where}`).get(...history.params) : { start: null, end: null };
  const aggregates = (d.aggregates || []).map(f => ({ key: f.key, label: f.label, unit: f.unit, value: db.prepare(`SELECT ${f.expression} value FROM ${d.from}${c.where}`).get(...c.params).value }));
  return { id: d.id, name: d.name, description: d.description, grain: d.grain, source: d.source, count, snapshot: d.snapshot ? asOf : null, scope: d.shared ? '共用基础资料' : selectedRegion || policy.regions?.join('、') || '全部区域', dates, aggregates,
    columns: d.fields.map(({ expression, ...f }) => f), relations: visible(policy).filter(v => d.links.includes(v.id)).map(v => ({ id: v.id, name: v.name })) };
}
function readCatalog({ policy, database, region: selectedRegion }, read) {
  const db = openWarehouse(database);
  try {
    const regions = db.prepare('SELECT DISTINCT region FROM dim_warehouse ORDER BY region').all().map(v => v.region).filter(v => !policy.regions || policy.regions.includes(v));
    if (selectedRegion && !regions.includes(selectedRegion)) throw new PolicyError('该区域不在当前工作区开放范围内。');
    const manifest = Object.fromEntries(db.prepare("SELECT key,value FROM metadata WHERE key IN ('as_of','from','version')").all().map(r => [r.key, r.value]));
    return read(db, { policy, selectedRegion, asOf: manifest.as_of, manifest, regions });
  } finally { db.close(); }
}
export function catalogSummary(options) {
  return readCatalog(options, (db, { policy, selectedRegion, asOf, manifest, regions }) => ({
    dataVersion: manifest.version, from: manifest.from, asOf, regions, selectedRegion: selectedRegion || null,
    scope: selectedRegion || policy.regions?.join('、') || '全部区域',
    entries: visible(policy).map(d => info(db, d, policy, selectedRegion, asOf)),
    checks: [{ name: '数据库结构完整', passed: db.prepare('PRAGMA quick_check').get().quick_check === 'ok' }, { name: '单据关联完整', passed: db.prepare('PRAGMA foreign_key_check').all().length === 0 }, { name: '库存无负数', passed: db.prepare('SELECT COUNT(*) n FROM inventory_lots WHERE balance<0 OR physical_balance<frozen').get().n === 0 }],
  }));
}
export function catalogDetail(id, { page = 1, ...options }) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail('页码无效。');
  const definition = definitions.find(d => d.id === id);
  if (!definition) fail('数据类型不存在。', 404);
  if (!visible(options.policy).includes(definition)) throw new PolicyError('该数据类型不在当前工作区开放范围内。');
  return readCatalog(options, (db, { policy, selectedRegion, asOf }) => {
    const data = info(db, definition, policy, selectedRegion, asOf), c = conditions(definition, policy, selectedRegion, asOf), pageSize = 20;
    if (page > Math.max(1, Math.ceil(data.count / pageSize))) fail('页码超出当前数据范围，请返回上一页。');
    const order = definition.order || `${definition.date || definition.fields[0].expression} DESC, ${definition.fields[0].expression}`;
    const rows = db.prepare(`SELECT ${definition.fields.map(f => `${f.expression} AS ${f.key}`).join(',')} FROM ${definition.from}${c.where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...c.params, pageSize, (page - 1) * pageSize);
    return { ...data, rows, page, pageSize, pages: Math.max(1, Math.ceil(data.count / pageSize)) };
  });
}
export function registerCatalogRoutes(app, { store, database }) {
  const route = fn => (req, res) => {
    try {
      if (Object.keys(req.query).some(k => !['region', 'page'].includes(k)) || req.query.region != null && typeof req.query.region !== 'string' || req.query.page != null && !/^\d+$/.test(req.query.page)) fail('目录筛选条件无效。');
      res.json(fn(req, { policy: workspacePolicy(store), database, region: req.query.region || null }));
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : '业务数据暂时无法读取，请重试。' }); }
  };
  app.get('/api/admin/catalog', route((req, options) => catalogSummary(options)));
  app.get('/api/admin/catalog/:id', route((req, options) => catalogDetail(req.params.id, { ...options, page: Number(req.query.page || 1) })));
}
