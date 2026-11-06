import { scenarios } from './scenarios.js';
import { supplyCard, demoOrders, getDashboardData, productName } from './dashboard-data.js';
import { analyzeProfit } from './demo-profit-analysis.js';
import { respondToBoundary } from './demo-boundaries.js';

const AS_OF = '2026-10-28';
const CURRENT = { start: '2026-10-01', end: AS_OF, region: '华东' };
const PREVIOUS = { start: '2026-09-01', end: '2026-09-28', region: '华东' };
const GOODS = ['0104139900', 'CH-001', 'BA-001'].map(id => ({ id, name: productName(id) }));
const TEXT = (key, label) => ({ key, label, type: 'text', unit: '' });
const NUMBER = (key, label, unit = '箱') => ({ key, label, type: 'number', unit });
const formats = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const fmt = value => formats.format(value);
const marginDefinition = {
  id: 'gross_margin', label: '毛利率',
  definition: '同一销售确认范围的不含税净销售收入扣除对应出库批次实际成本后的占比。',
  formula: '毛利率 =（不含税净销售收入 − 对应销售成本）÷ 不含税净销售收入 × 100%',
  notes: ['先合计收入和成本，再计算比率，不平均各商品毛利率。', '售后折让只扣减一次，不包含销售、管理与仓配费用。'],
};
const supplyDefinitions = [
  { id: 'on_hand', label: '合格现存库存', formula: '合格现存库存 = 符合销售效期要求的现存数量 − 冻结数量', definition: '合格库存包含订单已占用但尚未出库的部分，未占用合格库存另列。' },
  { id: 'in_transit', label: '确认待入库量', formula: '确认待入库量 = 已确认且尚未入库的补货计划数量合计', definition: '计划数量不等于已经发运；按预计可用日期纳入供给判断。' },
];
const halfLifeDefinition = {
  id: 'half_life_cost', label: '过半效期库存',
  formula: '过半效期库存成本 = Σ（过半效期批次现存数量 × 批次单位成本）',
  definition: '保质期进度 =（观察日期 − 生产日期）÷（到期日期 − 生产日期），严格超过 50% 时预警。',
  notes: ['采用生产日期与到期日期，不用入库日期替代。', '库存成本不等于预计损失；与呆滞风险的重叠批次不可直接重复相加。'],
};

function makeContext(scenarioId, stage, inherited = {}, extra = {}) {
  return {
    scenarioId, stage, date: inherited.date || AS_OF, sku: inherited.sku || null,
    warehouseId: inherited.warehouseId || null,
    filters: { ...CURRENT, ...inherited.filters }, methods: { sales_cost: 'actual' },
    ...extra,
  };
}
function scope(context, snapshot = false) {
  return [snapshot ? `库存快照 ${context.date}` : `${context.filters.start} 至 ${context.filters.end}`, context.filters.region || '华东', context.warehouseId === 'E' ? '华东仓' : '', context.sku ? productName(context.sku) : ''].filter(Boolean).join(' · ');
}
function source(doc, section, excerpt) { return { doc, section, excerpt }; }
function evidence(context, key) {
  const s = scenarios.find(item => item.id === key);
  const dates = context.filters || CURRENT;
  let sql = s.evidence.sql;
  const params = key === 'profit' ? [dates.start, dates.end, dates.region] : key === 'inventory' ? [context.date, 'E'] : ['HRXC0000031230'];
  if (context.sku && key === 'profit') { sql = sql.replace('GROUP BY', '  AND s.product_id = ?\nGROUP BY'); params.push(context.sku); }
  if (context.sku && key === 'inventory') { sql = sql.replace('l.warehouse_id = ?;', 'l.warehouse_id = ? AND l.product_id = ?;'); params.push(context.sku); }
  return {
    asOf: context.date, dataAsOf: AS_OF, isDemo: true, scope: scope(context, key !== 'profit'),
    definitions: key === 'profit' ? [marginDefinition] : key === 'inventory' ? [halfLifeDefinition] : supplyDefinitions,
    tables: s.evidence.tables,
    sql: sql.split('\n-- 参数')[0],
    params,
    sources: [source(key === 'profit' ? 'metric_gross_margin.md' : key === 'inventory' ? 'metric_inventory.md' : 'metric_inventory.md', key === 'profit' ? '毛利率' : key === 'inventory' ? '过半效期库存' : '库存与来货', key === 'profit' ? marginDefinition.formula : key === 'inventory' ? halfLifeDefinition.definition : supplyDefinitions[0].definition)],
  };
}
function suggestion(context, followUp, label, question = label) {
  return { direction: followUp, label, question, context: { ...context, followUp } };
}
function dashboardLink(context, metric, label = '查看关联明细') {
  return { label, selection: { kind: 'dashboard', metric, filters: { ...context.filters }, methods: ['gross_margin', 'gross_profit'].includes(metric) ? context.methods : {}, ...(context.sku ? { sku: context.sku } : {}), ...(context.warehouseId ? { warehouseId: context.warehouseId } : {}), ...(['shortage_skus', 'half_life_cost'].includes(metric) ? { snapshotDate: context.date } : {}) } };
}
function result(content, context, answer = {}) {
  return { content, context, scenarioId: context.scenarioId, answer: { kind: 'result', content, asOf: context.date, scope: scope(context), rows: [], columns: [], totals: {}, hideTotals: true, hideChart: true, ...answer } };
}
function clarify(content, context) {
  return { content, context, scenarioId: context.scenarioId, clarification: true, answer: { kind: 'clarification', content, choices: [] } };
}
function unsupported(context, content) {
  return result(content || '这份演示预置了华东经营分析、订单 HRXC0000031230、榛子风味酱供给和过半效期批次。可以从下方快捷入口开始，或继续查看当前回答推荐的问题。', makeContext(context?.scenarioId || 'profit', 'unsupported', context || {}), { kind: 'no_data' });
}

const dashboardData = (context, metric) => getDashboardData({ filters: context.filters || CURRENT, metric, topic: metric === 'gross_margin' ? 'finance' : 'inventory', range: null, focus: context.sku || null, methods: { sales_cost: 'actual' } });

function orderResponse(inherited) {
  const context = makeContext('fulfillment', 'order', inherited, { sku: '0104139900', warehouseId: 'E', date: AS_OF, filters: { ...CURRENT } });
  const content = '订单 HRXC0000031230 尚未出库，待发 11.5 箱榛子风味酱，承诺发货日为 10 月 30 日。\n\n截至 10 月 28 日，订单尚未到承诺日期，不能记为逾期待发。当前也没有出库或签收记录。若要判断能否按期发货，可以继续核对华东仓的商品供给。';
  return result(content, context, {
    ...evidence(context, 'fulfillment'), scope: `订单状态截至 ${AS_OF} · 华东仓`, rowsPurpose: 'result', detailTitle: '订单数量与履约事实',
    columns: [TEXT('orderId', '订单'), TEXT('sku', '商品编码'), TEXT('product', '商品'), TEXT('warehouse', '仓库'), NUMBER('ordered', '订购'), NUMBER('shipped', '已出库'), NUMBER('pending', '待发'), NUMBER('reserved', '占用待发'), NUMBER('signed', '已签收'), NUMBER('cancelled', '已取消')],
    rows: [{ orderId: 'HRXC0000031230', sku: '0104139900', product: '榛子风味酱', warehouse: '华东仓', ordered: 11.5, shipped: 0, pending: 11.5, reserved: 0, signed: 0, cancelled: 0 }],
    definitions: [{ id: 'fulfillment', label: '履约率', formula: '履约率 = 承诺时间内完成整单发货的订单数 ÷ 期间应履约订单数 × 100%', notes: ['按承诺日期进入期间；迟发后补齐不改写历史履约。', '已出库、已签收和待发分别记录。'] }],
    tables: ['orders', 'order_lines', 'allocations', 'shipments', 'delivery_receipts'],
    detailNotes: ['承诺发货日期：2026-10-30；观察日期：2026-10-28。', '本单尚未到承诺日；是否存在供给缺口需另外核对同仓库存与来货。'],
    suggestions: [suggestion(context, 'supply', '查看华东仓这些订单商品的供给', '查看这笔订单商品在华东仓的供给')],
  });
}

function trackedOrderResponse(ids, inherited) {
  const rows = ids.map(id => demoOrders.find(order => order.id === id));
  if (rows.some(row => !row)) return unsupported(inherited, '当前演示未预置这笔订单的记录。可查询 HRXC0000031230，或从运营监控打开已展示的订单。');
  const date = inherited.date || AS_OF;
  const context = makeContext('fulfillment', 'order', inherited, { date, sku: rows.length === 1 ? rows[0].sku : null, warehouseId: 'E' });
  if (rows.some(row => row.ordered > date)) return unsupported(context, '所选快照早于这笔订单的下单日期，该时点尚无这笔订单记录。');
  if (date !== AS_OF) return unsupported(context, `这笔订单的预置详情截至 ${AS_OF}，尚未编排 ${date} 的订单状态；当前没有改用其它日期回答。`);
  const content = rows.map(order => order.pending
    ? `订单 ${order.id} 的 ${productName(order.sku)} 仍有 ${order.pending} 箱待发，承诺发货日为 ${order.due}；截至 10 月 28 日已经逾期，尚无实际出库记录。`
    : `订单 ${order.id} 的 ${productName(order.sku)} 共 ${order.qty} 箱，已在 ${order.shipped} 全部出库，未晚于 ${order.due} 的承诺日期。示例没有签收凭证，因此不能据此称为已送达。`).join('\n\n');
  const answer = orderResponse(inherited).answer;
  return result(content, context, { ...answer, content, scope: `订单状态截至 ${AS_OF} · 华东仓`, rows: rows.map(order => ({ orderId: order.id, sku: order.sku, product: productName(order.sku), warehouse: '华东仓', ordered: order.qty, shipped: order.qty - order.pending, pending: order.pending, reserved: 0, signed: 0, cancelled: 0 })), sql: `SELECT o.id, l.product_id, l.qty\nFROM orders o JOIN order_lines l ON l.order_id = o.id\nWHERE o.id IN (${ids.map(() => '?').join(', ')});`, params: ids, detailNotes: rows.map(order => `${order.id} · 下单 ${order.ordered}；承诺发货 ${order.due}；${order.shipped ? `实际出库 ${order.shipped}` : '尚无出库记录'}`), suggestions: [] });
}

function fulfillmentResponse(inherited, metric = 'fulfillment') {
  const context = makeContext('fulfillment', metric, inherited, { sku: null });
  const data = dashboardData(context, metric).fulfillment.current;
  const selectedRows = metric === 'overdue_orders' ? data.overdue : metric === 'average_cycle' ? data.completed : data.rows;
  const content = `沿用 ${context.filters.start} 至 ${context.filters.end}、华东范围，应履约 ${data.total} 笔订单，其中 ${data.onTime} 笔按期完成整单发货，履约率为 ${data.rate == null ? '暂无法计算' : `${fmt(data.rate)}%`}。\n\n已完成订单的平均履约周期为 ${data.averageCycle == null ? '暂无法计算' : `${fmt(data.averageCycle)} 天`}，完成样本 ${data.completed.length} 笔；当前逾期待发 ${data.overdue.length} 笔。未完成订单不按零天计入平均周期。\n\n订单 HRXC0000031230 承诺于 10 月 30 日发货，尚未进入本次截至 10 月 28 日的应履约统计。`;
  return result(content, context, {
    scope: scope(context), definitions: [{ id: 'fulfillment', label: '履约率', formula: '履约率 = 承诺时间内完成整单发货的订单数 ÷ 期间应履约订单数 × 100%', notes: ['订单按承诺发货日期进入期间。', '平均周期只使用已完成订单，未完成不记零天。'] }],
    rowsPurpose: 'result', detailTitle: '订单履约明细', columns: [TEXT('orderId', '订单'), TEXT('product', '商品'), TEXT('due', '承诺发货日'), TEXT('shipped', '实际出库日'), NUMBER('pending', '待发')], rows: selectedRows.map(order => ({ orderId: order.id, product: productName(order.sku), due: order.due, shipped: order.shipped || '尚未出库', pending: order.pending })),
    tables: ['orders', 'order_lines', 'shipments'], operation: { asOf: AS_OF, links: [dashboardLink(context, metric)] }, suggestions: [],
  });
}

function supplyResponse(inherited) {
  const context = makeContext('fulfillment', 'supply', inherited, { sku: '0104139900', warehouseId: 'E', date: AS_OF });
  const content = '榛子风味酱在华东仓的合格库存为 4.5 箱，其中订单占用为 0 箱，未占用合格库存为 4.5 箱；另有 7 箱确认待入库，预计 10 月 31 日可用。\n\n实物库存共有 6.5 箱，其中 2 箱被冻结，不能用于当前发货。确认来货晚于订单的 10 月 30 日承诺日，需要进一步按日期核对缺口。';
  return result(content, context, {
    ...evidence(context, 'fulfillment'), rowsPurpose: 'result', detailTitle: '商品与仓库供给',
    columns: [TEXT('sku', '商品编码'), TEXT('product', '商品'), TEXT('warehouse', '仓库'), NUMBER('physical', '实物'), NUMBER('onHand', '合格库存'), NUMBER('frozen', '冻结'), NUMBER('reserved', '订单占用'), NUMBER('unreserved', '未占用合格库存'), NUMBER('inTransit', '确认在途')],
    rows: [{ sku: '0104139900', product: '榛子风味酱', warehouse: '华东仓', physical: 6.5, onHand: 4.5, frozen: 2, reserved: 0, unreserved: 4.5, inTransit: 7 }],
    tables: ['inventory_lots', 'allocations', 'inbound_plans', 'dim_product', 'dim_warehouse'],
    sql: 'SELECT product_id, warehouse_id, physical_balance,\n  balance, frozen\nFROM inventory_lots\nWHERE snapshot_date = ? AND product_id = ? AND warehouse_id = ?;',
    params: [AS_OF, '0104139900', 'E'],
    detailNotes: ['实物 6.5 箱 − 冻结 2 箱 = 合格库存 4.5 箱。', '合格库存 4.5 箱 − 订单占用 0 箱 = 未占用合格库存 4.5 箱。', '确认来货 7 箱预计于 2026-10-31 可用，不等于已到货或已发运。'],
    suggestions: [suggestion(context, 'supply-risk', '这款商品有缺货风险吗？')],
  });
}

function riskResponse(inherited, arrival = false) {
  if (inherited.date && inherited.date !== AS_OF) return unsupported(makeContext('fulfillment', 'supply-risk', inherited), `商品供给的完整演示快照为 ${AS_OF}，当前 ${inherited.date} 没有预编排的来货与占用明细；本次没有改用其它日期回答。`);
  const context = makeContext('fulfillment', arrival ? 'arrival' : 'supply-risk', inherited, { warehouseId: 'E', date: AS_OF });
  const allCards = dashboardData({ ...context, sku: null, filters: CURRENT }, 'shortage_skus').inventory.shortages.map(row => row.card);
  const cards = context.sku ? allCards.filter(card => card.sku === context.sku) : allCards;
  if (!cards.length) return unsupported(context, '当前预置供给风险中没有这个商品的记录。可查看榛子风味酱与香草风味酱的订单缺口。');
  const hazelnut = context.sku === '0104139900';
  const content = hazelnut && arrival
    ? '按当前确认补货计划，7 箱榛子风味酱预计在 10 月 31 日可用。届时累计供给可覆盖订单的 11.5 箱待发量，比 10 月 30 日承诺发货日晚 1 天。\n\n这个日期是供给预计覆盖日，前提是来货如期入库、通过验收且没有新增占用；它不等于已确认的发货或送达时间。'
    : hazelnut ? '榛子风味酱存在确定订单缺口：10 月 30 日承诺发货的订单需要 11.5 箱，交付前可分配供给只有 4.5 箱，缺口为 7 箱。\n\n最近一笔确认来货预计 10 月 31 日可用，无法填补承诺日当天的缺口。应优先核实提前到货或调拨是否可行，再据此与客户确认交期。'
      : `截至 10 月 28 日，${context.sku ? '这款商品' : '华东仓有 2 款商品'}存在确认订单缺口。\n\n${cards.map(card => `• ${card.name}：${card.orders[0].due} 承诺发货，缺口 ${card.gap.quantity} 箱，确认来货预计 ${card.incoming[0].date} 可用。`).join('\n')}\n\n预计可用日不等于发货或送达承诺；应先核实到货和出库安排。`;
  return result(content, context, {
    ...evidence(context, 'fulfillment'), riskCards: hazelnut ? [supplyCard] : cards,
    sql: `SELECT product_id, warehouse_id, balance, frozen\nFROM inventory_lots\nWHERE snapshot_date = ? AND warehouse_id = ?\n  AND product_id IN (${cards.map(() => '?').join(', ')});\n\n-- 由服务端结合订单承诺日、占用与确认入库计划核对供给缺口。`,
    params: [context.date, 'E', ...cards.map(card => card.sku)],
    tables: ['inventory_lots', 'allocations', 'inbound_plans', 'orders', 'order_lines'],
    definitions: [...supplyDefinitions, { id: 'order_gap_qty', label: '承诺日订单缺口', formula: '订单缺口 = max（当日待交需求 − 交付前分配给当日订单的可用供给，0）' }],
    operation: { asOf: AS_OF, links: [dashboardLink(context, 'shortage_skus', '查看库存与供应看板')] },
    detailNotes: cards.map(card => `${card.name}：${card.gap.demand} 箱待交需求 − ${card.gap.supply} 箱可分配供给 = ${card.gap.quantity} 箱缺口。`),
    suggestions: arrival ? [] : [suggestion(context, 'arrival', '已确认的补货什么时候能补齐订单？')],
  });
}

function overviewResponse(inherited) {
  const context = makeContext('profit', 'overview', inherited, { filters: { ...CURRENT }, sku: null, warehouseId: null });
  const content = '当前华东业务值得优先关注三件事：毛利率下降、确认订单的商品缺口，以及效期较近的库存。\n\n• 本期毛利率 24.8%，较前期下降 3.3 个百分点；先核对收入、成本与毛利公式，再拆分价格、单位成本和销量结构。\n• 当前有 2 款缺口商品，其中榛子风味酱在 10 月 30 日承诺日前缺 7 箱，应优先核对来货时间。\n• 过半效期库存成本为 7.68 万元；草莓果酱批次剩余 45 天，值得优先核对可匹配订单。\n\n建议先定位毛利变化因素，再处理具体交期与批次；各项分析会保留自己的期间或库存快照。';
  return result(content, context, {
    ...evidence(context, 'profit'), rowsPurpose: 'evidence', detailTitle: '本期经营关注项',
    columns: [TEXT('metric', '关注项'), TEXT('value', '当前结果'), TEXT('range', '统计范围')],
    rows: [{ metric: '毛利率', value: '24.8%（−3.3 pp）', range: '10.01—10.28 · 华东' }, { metric: '供给缺口商品', value: '2 款', range: '截至 10.28 · 华东仓' }, { metric: '过半效期库存成本', value: '7.68 万元', range: '截至 10.28 · 华东仓' }],
    suggestions: [suggestion(context, 'profit', '毛利率为什么下降？'), suggestion(context, 'supply-risk', '哪些商品有缺货风险？'), suggestion(context, 'inventory', '查看过半效期批次明细')],
  });
}

const precise = (value, digits = 4) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: digits }).format(Math.abs(value) < 1e-8 ? 0 : value);
const signed = (value, digits = 4) => `${value > 1e-8 ? '+' : value < -1e-8 ? '−' : ''}${precise(Math.abs(value), digits)}`;
const money = value => `${precise(value / 10000)} 万元`;
const direction = value => value > 1e-8 ? '上升' : value < -1e-8 ? '下降' : '持平';
const orderConvention = '总销量 → 商品销量结构 → 净成交均价 → 单位成本';

function profitResponse(inherited, mode = 'profit') {
  const context = makeContext('profit', mode, inherited, { filters: { ...CURRENT, ...inherited.filters }, warehouseId: null, metric: inherited.metric || 'gross_margin', queryMeasure: inherited.queryMeasure || null });
  const metric = ['net_revenue', 'gross_profit', 'gross_margin'].includes(context.metric) ? context.metric : 'gross_margin';
  context.metric = metric;
  const data = dashboardData(context, metric);
  const groups = data.finance.groups.filter(group => !context.sku || group.sku === context.sku);
  if (!groups.length) return unsupported(context, '所选日期与商品范围没有预置销售确认记录，不能计算这项指标。可返回看板选择有记录的期间。');
  const previousFilters = context.filters.start.startsWith('2026-10') && context.filters.end.startsWith('2026-10') ? { ...context.filters, start: context.filters.start.replace('2026-10', '2026-09'), end: context.filters.end.replace('2026-10', '2026-09') } : null;
  const oldGroups = previousFilters ? dashboardData({ ...context, filters: previousFilters }, metric).finance.groups.filter(group => !context.sku || group.sku === context.sku) : [];
  const analysis = analyzeProfit(groups, oldGroups), c = analysis.current, p = analysis.previous;
  if (!(c.revenue > 0)) return unsupported(context, '所选范围净销售收入不大于零，无法计算毛利率。');
  const subject = context.sku ? productName(context.sku) : '华东';
  const comparison = analysis.comparable ? `前期为 ${previousFilters.start} 至 ${previousFilters.end}。` : '当前未预置更早的同口径期间，只报告本期结果，不推断变化原因。';
  const formula = `毛利额 G = 净销售收入 R − 销售成本 C；毛利率 M = G ÷ R。\n\n本期：${money(c.revenue)} − ${money(c.cost)} = ${money(c.profit)}；${money(c.profit)} ÷ ${money(c.revenue)} = ${precise(c.margin)}%。`;
  const facts = [
    { id: 'net_revenue', item: '净销售收入 R', previous: p ? money(p.revenue) : '未预置', current: money(c.revenue), change: p ? `${signed(c.revenue - p.revenue)} 元` : '—' },
    { id: 'cost', item: '销售成本 C', previous: p ? money(p.cost) : '未预置', current: money(c.cost), change: p ? `${signed(c.cost - p.cost)} 元` : '—' },
    { id: 'gross_profit', item: '毛利额 G = R − C', previous: p ? money(p.profit) : '未预置', current: money(c.profit), change: p ? `${signed(c.profit - p.profit)} 元` : '—' },
    { id: 'gross_margin', item: '毛利率 M = G ÷ R', previous: p ? `${precise(p.margin)}%` : '未预置', current: `${precise(c.margin)}%`, change: p ? `${signed(c.margin - p.margin)} 个百分点` : '—' },
  ];
  const factor = id => analysis.factors.find(item => item.id === id);
  const negative = analysis.factors.filter(item => item.amount < -0.001).sort((a, b) => a.amount - b.amount);
  const costProducts = analysis.products.slice().sort((a, b) => a.costEffect - b.costEffect);
  const leadingCost = costProducts.find(item => item.costEffect < -0.001);
  const product = context.sku ? analysis.products[0] : null;
  let content, rows = facts, columns = [TEXT('item', '公式中的指标'), TEXT('previous', '前期'), TEXT('current', '本期'), TEXT('change', '变化')], title = '先核对公式与分子分母';
  let suggestions = [];
  if (mode === 'query') {
    const measure = context.queryMeasure;
    const value = measure === 'cost' ? money(c.cost) : measure === 'quantity' ? `${precise(c.quantity)} 箱` : metric === 'net_revenue' ? money(c.revenue) : metric === 'gross_profit' ? money(c.profit) : `${precise(c.margin)}%`;
    const label = measure === 'cost' ? '销售成本' : measure === 'quantity' ? '销售量' : metric === 'net_revenue' ? '不含税净销售收入' : metric === 'gross_profit' ? '毛利额' : '毛利率';
    content = `${subject}在 ${context.filters.start} 至 ${context.filters.end} 的${label}为 ${value}。`;
    const deltaKey = measure === 'cost' ? 'cost' : measure === 'quantity' ? 'quantity' : metric === 'net_revenue' ? 'revenue' : metric === 'gross_profit' ? 'profit' : 'margin';
    if (analysis.comparable) content += `\n\n${comparison}${label}${direction(analysis.delta[deltaKey])} ${deltaKey === 'margin' ? `${precise(Math.abs(analysis.delta.margin))} 个百分点` : deltaKey === 'quantity' ? `${precise(Math.abs(analysis.delta.quantity))} 箱` : money(Math.abs(analysis.delta[deltaKey]))}。`;
    content += measure === 'quantity' ? '\n\n数量来自同一范围的实际销售确认记录，不等于订单订购量。' : '\n\n收入采用不含税净收入；销售成本取对应出库批次实际成本，不含经营费用。';
    rows = measure === 'quantity' ? [{ item: '销售量 q', previous: p ? `${precise(p.quantity)} 箱` : '未预置', current: `${precise(c.quantity)} 箱`, change: p ? `${signed(c.quantity - p.quantity)} 箱` : '—' }] : facts.filter(item => item.id === (measure === 'cost' ? 'cost' : metric));
    title = `${label}查询结果`;
    if (measure === 'unit-price' || measure === 'unit-cost') {
      const unitCost = measure === 'unit-cost';
      const unitLabel = unitCost ? '单位销售成本' : '净成交均价';
      const unitValue = values => (unitCost ? values.net_revenue - values.gross_profit : values.net_revenue) / values.qty;
      const oldBySku = new Map(oldGroups.map(group => [group.sku, group.current]));
      rows = groups.map(group => { const old = oldBySku.get(group.sku), value = unitValue(group.current), oldValue = old?.qty > 0 ? unitValue(old) : null; return { item: group.name, previous: oldValue === null ? '未预置' : `${precise(oldValue)} 元/箱`, current: `${precise(value)} 元/箱`, change: oldValue === null ? '—' : `${signed(value - oldValue)} 元/箱` }; });
      columns = [TEXT('item', '商品'), TEXT('previous', `前期${unitLabel}`), TEXT('current', `本期${unitLabel}`), TEXT('change', '变化')];
      content = groups.length === 1 ? `${subject}在 ${context.filters.start} 至 ${context.filters.end} 的${unitLabel}为 ${precise(unitValue(groups[0].current))} 元/箱。` : `以下按商品查看 ${context.filters.start} 至 ${context.filters.end}、华东范围的${unitLabel}。不同商品分别计算，不合并成一个均值。`;
      content += unitCost ? '\n\n单位销售成本 = 同商品实际出库批次成本 ÷ 已确认销售数量，不是供应商当前采购报价。' : '\n\n净成交均价 = 同商品不含税净销售收入 ÷ 已确认销售数量，包含已入账折让。这是历史成交均价，不是当前销售报价或标价。';
      title = `逐商品${unitLabel}`;
    }
    suggestions = analysis.comparable ? [suggestion(context, 'profit', '分析收入、成本与毛利的变化', '收入增加为什么毛利反而下降？'), suggestion(context, 'method', '查看公式与计算口径')] : [suggestion(context, 'method', '查看公式与计算口径')];
  } else if (mode === 'method') {
    content = `${formula}\n\n${p ? `前期：${money(p.revenue)} − ${money(p.cost)} = ${money(p.profit)}；前期毛利率 ${precise(p.margin)}%。\n\n` : ''}两期均先汇总收入和成本，再计算比率；不平均商品毛利率。收入变化会同时影响毛利额和分母，不能把两者当作互不相关的原因。${!p ? `\n\n${comparison}` : ''}`;
    suggestions = analysis.comparable ? [suggestion(context, 'drivers', '拆分价格、成本和销量影响')] : [];
  } else if (!analysis.comparable) {
    content = `${subject}在 ${context.filters.start} 至 ${context.filters.end} 的毛利率为 ${precise(c.margin)}%。\n\n${formula}\n\n${comparison}`;
    suggestions = [suggestion(context, 'method', '查看公式与计算口径')];
  } else if (mode === 'drivers') {
    content = `${subject}本期毛利额${direction(analysis.delta.profit)} ${money(Math.abs(analysis.delta.profit))}，毛利率${direction(analysis.delta.margin)} ${precise(Math.abs(analysis.delta.margin))} 个百分点。\n\n${negative.length ? `${negative[0].label}是主要不利因素。` : '当前区间未发现毛利减少的不利因素。'}${Math.abs(factor('price').amount) < 0.001 ? '净成交均价保持不变，价格因素为 0。' : '价格按同商品净成交均价变化计算。'}${Math.abs(factor('volume').points) < 1e-8 ? '按原商品结构同比例增量会增加毛利额，但不会改变毛利率。' : ''}\n\n按“${orderConvention}”逐步替换。四项合计 ${signed(analysis.delta.profit)} 元、${signed(analysis.delta.margin, 5)} 个百分点，分别与两期差值核平。`;
    rows = [...analysis.factors.map(item => ({ factor: item.label, amount: item.amount, points: signed(item.points, 5), basis: item.basis })), { factor: '合计变化', amount: analysis.delta.profit, points: signed(analysis.delta.margin, 5), basis: '与两期实际差值核对一致' }];
    columns = [TEXT('factor', '变化因素'), NUMBER('amount', '毛利额影响', '元'), TEXT('points', '毛利率影响（百分点）'), TEXT('basis', '固定其它条件的计算步骤')];
    title = '价格、成本、销量与结构的顺序分解';
    suggestions = [suggestion(context, 'cost-products', '定位成本影响最大的商品'), suggestion(context, 'method', '核对公式与分子分母')];
  } else if (mode === 'cost-products') {
    const cost = factor('cost');
    content = `在 ${context.filters.start} 至 ${context.filters.end}、${subject}范围内，单位成本因素使毛利额变化 ${signed(cost.amount)} 元、毛利率变化 ${signed(cost.points, 5)} 个百分点。现在沿着这个因素定位商品。\n\n${leadingCost ? `${leadingCost.name}的成本不利影响最大：单位成本从 ${precise(leadingCost.previousUnitCost)} 元/箱变为 ${precise(leadingCost.unitCost)} 元/箱，按本期 ${precise(leadingCost.quantity)} 箱计算，影响毛利额 ${signed(leadingCost.costEffect)} 元。` : '当前区间没有单位成本上升造成的不利商品，不能预设某款商品成本涨了。'}\n\n以下百分点都以本次查询范围的本期收入为分母，仅表示“单位成本”这一步的影响。下一步可打开单个商品核对销量、净成交均价与出库批次成本。`;
    rows = costProducts.map(item => ({ product: item.name, previousCost: item.previousUnitCost, cost: item.unitCost, amount: item.costEffect, points: signed(item.costEffect / c.revenue * 100, 5) }));
    columns = [TEXT('product', '商品'), NUMBER('previousCost', '前期单位成本', '元/箱'), NUMBER('cost', '本期单位成本', '元/箱'), NUMBER('amount', '成本因素毛利额影响', '元'), TEXT('points', '成本因素影响（百分点）')];
    title = '沿单位成本因素定位商品';
    suggestions = [...(leadingCost ? [suggestion({ ...context, sku: leadingCost.sku }, 'product', `展开${leadingCost.name}的量价成本`)] : []), suggestion(context, 'profit-products', '查看商品经营明细')];
  } else if (mode === 'profit-products') {
    content = `以下按商品展示 ${context.filters.start} 至 ${context.filters.end}、${subject}范围的经营明细。\n\n范围收入 ${money(c.revenue)}、成本 ${money(c.cost)}、毛利额 ${money(c.profit)}，汇总后的毛利率为 ${precise(c.margin)}%。各商品毛利率不能直接平均；若要定位下降原因，应先拆分价格、单位成本、总销量与结构，再查对应商品。`;
    rows = groups.map(group => ({ product: group.name, revenue: group.current.net_revenue, cost: group.current.net_revenue - group.current.gross_profit, profit: group.current.gross_profit, margin: group.current.gross_margin }));
    columns = [TEXT('product', '商品'), NUMBER('revenue', '净销售收入', '元'), NUMBER('cost', '销售成本', '元'), NUMBER('profit', '毛利额', '元'), NUMBER('margin', '毛利率', '%')];
    title = '商品经营明细';
    suggestions = [suggestion(context, 'drivers', '拆分价格、成本和销量影响'), ...(leadingCost ? [suggestion({ ...context, sku: leadingCost.sku }, 'product', `展开${leadingCost.name}的量价成本`)] : [])];
  } else if (mode === 'product' && product) {
    content = `${product.name}本期收入 ${money(c.revenue)}、成本 ${money(c.cost)}，所以毛利额为 ${money(c.profit)}、毛利率为 ${precise(c.margin)}%。对比前期，毛利额变化 ${signed(analysis.delta.profit)} 元，毛利率变化 ${signed(analysis.delta.margin)} 个百分点。\n\n销量从 ${precise(product.previousQuantity)} 箱变为 ${precise(product.quantity)} 箱；净成交均价从 ${precise(product.previousUnitPrice)} 变为 ${precise(product.unitPrice)} 元/箱；单位成本从 ${precise(product.previousUnitCost)} 变为 ${precise(product.unitCost)} 元/箱。\n\n按同一固定顺序，销量影响 ${signed(product.quantityEffect)} 元，价格影响 ${signed(product.priceEffect)} 元，单位成本影响 ${signed(product.costEffect)} 元，合计 ${signed(analysis.delta.profit)} 元。单商品不存在商品之间的结构变化。\n\n这是出库批次单位成本的变化，还不能直接认定供应商涨价；应继续核对采购凭证与出库批次。`;
    rows = [{ item: '销量 q', previous: `${precise(product.previousQuantity)} 箱`, current: `${precise(product.quantity)} 箱`, change: `${signed(product.quantity - product.previousQuantity)} 箱` }, { item: '净成交均价 p', previous: `${precise(product.previousUnitPrice)} 元/箱`, current: `${precise(product.unitPrice)} 元/箱`, change: `${signed(product.unitPrice - product.previousUnitPrice)} 元/箱` }, { item: '单位成本 c', previous: `${precise(product.previousUnitCost)} 元/箱`, current: `${precise(product.unitCost)} 元/箱`, change: `${signed(product.unitCost - product.previousUnitCost)} 元/箱` }, ...facts.filter(item => ['gross_profit', 'gross_margin'].includes(item.id))];
    title = `${product.name}的量价成本核对`;
    suggestions = [suggestion(context, 'method', '查看这款商品的计算依据'), suggestion({ ...context, sku: null }, 'profit-products', '返回全部商品明细')];
  } else {
    const d = analysis.delta;
    const growthText = analysis.growth.cost == null ? '前期成本为零，不能计算成本增速。' : `成本变化 ${signed(analysis.growth.cost, 2)}%，收入变化 ${signed(analysis.growth.revenue, 2)}%。${analysis.growth.cost > analysis.growth.revenue ? '成本增长快于收入增长，' : analysis.growth.cost < analysis.growth.revenue ? '成本增速低于收入增速，' : '两者增速相同，'}成本占收入的比重由 ${precise(100 - p.margin)}% 变为 ${precise(100 - c.margin)}%。`;
    content = `${subject}本期毛利率 ${precise(c.margin)}%，前期 ${precise(p.margin)}%，${direction(d.margin)} ${precise(Math.abs(d.margin))} 个百分点。\n\n先核对公式：毛利额 G = 净销售收入 R − 销售成本 C，毛利率 M = G ÷ R。两期收入、成本、毛利额与比率见下表。\n\n${growthText}\n\n再按同商品的销量、净成交均价与单位成本拆分，${negative.length ? `${negative[0].label}是毛利额的主要不利因素` : '当前区间没有毛利额减少的不利因素'}${Math.abs(factor('price').amount) < 0.001 ? '，价格因素为 0' : ''}。可先展开因素计算，再沿主因定位商品；采购涨价等业务原因仍需单据确认。`;
    suggestions = [suggestion(context, 'drivers', '拆分价格、成本和销量影响'), suggestion(context, 'method', '核对公式与计算口径')];
  }
  const sql = `SELECT s.product_id, SUM(s.qty) AS qty,\n  SUM(s.net_revenue_cents) AS revenue_cents,\n  SUM(s.financial_cost_cents) AS cost_cents\nFROM fact_sales AS s\nWHERE s.date BETWEEN ? AND ? AND s.region = ?${context.sku ? '\n  AND s.product_id = ?' : ''}\nGROUP BY s.product_id;`;
  const params = [context.filters.start, context.filters.end, context.filters.region, ...(context.sku ? [context.sku] : [])];
  const oldParams = previousFilters ? [previousFilters.start, previousFilters.end, previousFilters.region, ...(context.sku ? [context.sku] : [])] : null;
  const detailNotes = [`本期核对：${precise(c.revenue)} − ${precise(c.cost)} = ${precise(c.profit)} 元；${precise(c.profit)} ÷ ${precise(c.revenue)} × 100% = ${precise(c.margin)}%。`, ...(p ? [`前期核对：${precise(p.revenue)} − ${precise(p.cost)} = ${precise(p.profit)} 元；毛利率 ${precise(p.margin)}%。`] : []), '净成交均价取同商品净收入 ÷ 实际销售数量；单位成本取同商品出库成本 ÷ 实际销售数量。', '净成交均价含已入账折让，不单独归因为调价、促销或供应商变化。', ...(analysis.comparable ? [`固定替换顺序：${orderConvention}。每步重新计算 G/R，金额贡献和百分点贡献分别加回实际差值。`, ...analysis.factors.map(item => `${item.label}：毛利额 ${signed(item.amount)} 元；毛利率 ${signed(item.points, 5)} 个百分点。${item.basis}`), `合计 ${signed(analysis.delta.profit)} 元、${signed(analysis.delta.margin, 5)} 个百分点。`, ...analysis.checks.map(check => `${check.name}：已核平。`)] : []), '这是一种固定顺序的数学分解；更换顺序可能改变各因素分配，但总变化不变。', '当前日期与商品范围继承所选条件，没有替换为整月或全部商品。'];
  const response = result(content, context, {
    ...evidence(context, 'profit'), rowsPurpose: 'result', detailTitle: title,
    hideTotals: true, hideChart: true, rows, columns, totals: { net_revenue: c.revenue, gross_profit: c.profit, gross_margin: c.margin },
    comparisonPeriod: previousFilters || undefined, sql, params,
    queryEvidence: oldParams ? [{ label: '前期同口径查询', sql, parameterSets: [oldParams] }] : [],
    definitions: [{ id: 'gross_profit', label: '毛利额', formula: 'G = R − C；R 为不含税净销售收入，C 为对应销售成本。', definition: '收入与出库批次实际成本使用同一期间、区域和商品范围。' }, marginDefinition, { id: 'profit_factors', label: '固定顺序分解', formula: '总销量 → 商品销量结构 → 净成交均价 → 单位成本；每步重新计算 G = R − C 与 M = G/R。', definition: '金额贡献为相邻步骤毛利额之差；百分点贡献为相邻步骤毛利率之差。不能把金额贡献统一除以本期收入来替代逐步计算。', notes: ['分子、分母是公式关系，不作为两个独立原因相加。', '商品结构与单价、单位成本均来自相同商品的两期记录；拆分不能证明采购或促销原因。'] }],
    operation: { asOf: AS_OF, links: [dashboardLink(context, metric, context.sku ? '查看这款商品的经营明细' : '查看经营指标明细')] }, detailNotes, suggestions,
  });
  return { ...response, category: mode === 'query' ? 'query' : 'analysis' };
}
function inventoryResponse(inherited) {
  const context = makeContext('inventory', 'inventory', inherited, { date: inherited.date || AS_OF, warehouseId: 'E' });
  const lots = dashboardData({ ...context, filters: { ...context.filters, end: context.date } }, 'half_life_cost').rows;
  const rows = lots.map(lot => ({ product: lot.name, batch: lot.id, qty: lot.balance, days: Math.round((Date.parse(lot.expiresAt) - Date.parse(context.date)) / 86400000), cost: lot.value }));
  const qty = rows.reduce((n, row) => n + row.qty, 0), cost = rows.reduce((n, row) => n + row.cost, 0);
  const first = [...rows].sort((a, b) => a.days - b.days)[0];
  const content = `截至 ${context.date}，华东仓${context.sku ? `的${productName(context.sku)}` : ''}有 ${rows.length} 个过半效期批次，合计 ${qty} 箱，对应库存成本 ${fmt(cost / 10000)} 万元。${first ? `优先关注${first.product}批次 ${first.batch}：${first.qty} 箱、成本 ${fmt(first.cost / 10000)} 万元，剩余效期 ${first.days} 天。` : ''}\n\n应先核对近期订单与客户效期要求，再安排先到期先出。预警金额是库存成本，不能直接视为预计损失。`;
  return result(content, context, {
    ...evidence(context, 'inventory'), rowsPurpose: 'result', detailTitle: '过半效期批次明细',
    columns: [TEXT('product', '商品'), TEXT('batch', '批次'), NUMBER('qty', '现存数量'), NUMBER('days', '剩余效期', '天'), NUMBER('cost', '库存成本', '元')],
    rows,
    operation: { asOf: AS_OF, links: [dashboardLink(context, 'half_life_cost', '查看过半效期批次')] },
    detailNotes: lots.map(lot => `${lot.name} ${lot.id}：${lot.balance} 箱 × ${lot.cost} 元/箱 = ${fmt(lot.value)} 元；保质期进度 ${fmt(lot.lifeRatio * 100)}%。`),
    suggestions: [],
  });
}

function inventoryMetricResponse(inherited, metric) {
  const context = makeContext('inventory', metric, inherited, { warehouseId: metric === 'turnover_days' ? null : 'E' });
  const data = dashboardData(context, metric), rows = data.rows;
  const turnover = metric === 'turnover_days';
  const value = context.sku ? rows[0]?.value : data.cards.find(card => card.id === metric)?.value;
  const label = turnover ? '库存周转天数' : '呆滞风险库存成本';
  const content = turnover
    ? `在 ${context.filters.start} 至 ${context.filters.end}、华东${context.sku ? `、${productName(context.sku)}` : ''}范围内，库存周转天数为 ${value == null ? '暂无法计算' : `${fmt(value)} 天`}。\n\n按期间平均库存成本除以期间销售成本，再乘期间天数计算。这个指标反映资金占用与销售消化速度，不等于某一批货已经在仓库停留的天数。`
    : `截至 ${context.filters.end}，华东仓${context.sku ? `的${productName(context.sku)}` : ''}呆滞风险库存成本为 ${fmt(value || 0)} 元。\n\n本次只计入库满 90 天且未来预计难以消化的风险数量。风险库存成本不等于损失，与过半效期重叠的批次应去重。`;
  return result(content, context, {
    scope: scope(context, !turnover), rowsPurpose: 'result', detailTitle: label,
    columns: turnover ? [TEXT('product', '商品'), NUMBER('value', '周转天数', '天')] : [TEXT('product', '商品'), TEXT('batch', '批次'), NUMBER('quantity', '风险数量'), NUMBER('value', '风险库存成本', '元')],
    rows: rows.map(row => ({ product: row.name, batch: row.id, quantity: row.quantity, value: row.value })),
    definitions: [{ id: metric, label, formula: turnover ? '库存周转天数 = 期间平均库存成本 ÷ 期间销售成本 × 期间天数' : '呆滞风险库存成本 = Σ（符合呆滞规则的预计剩余数量 × 批次单位成本）' }],
    tables: turnover ? ['daily_stock', 'fact_sales'] : ['inventory_lots', 'receipts'], operation: { asOf: AS_OF, links: [dashboardLink(context, metric)] }, suggestions: [],
  });
}

// This adapter reproduces the product's visible states with bounded, synchronous
// interview content. It neither calls a model nor submits business mutations.
export function respond(question, previousContext = null, explicitContext = undefined) {
  const q = String(question || '').trim();
  const boundary = respondToBoundary(q, previousContext);
  if (boundary) return boundary;
  const inherited = { ...(explicitContext === undefined ? previousContext || {} : explicitContext || {}) };
  if (inherited.kind === 'dashboard') {
    inherited.scenarioId = ['half_life_cost', 'slow_stock_cost', 'turnover_days'].includes(inherited.metric) ? 'inventory' : ['shortage_skus', 'fulfillment', 'average_cycle', 'overdue_orders'].includes(inherited.metric) ? 'fulfillment' : 'profit';
    inherited.date = inherited.snapshotDate || inherited.filters?.end || AS_OF;
  }
  const selected = explicitContext?.followUp;
  if (!q) return unsupported(previousContext, '请输入订单号、商品编码或经营问题。');
  if (/(?:中奖|抽奖|活动|促销|优惠券|直播|渠道|经销商|门店|新客|老客|线上|线下|按客户|指定客户)/.test(q) && /毛利|利润|收入|销售|成本|销量|价格/.test(q)) {
    const response = unsupported({}, `当前演示没有预置“${q}”所需的活动、渠道或客户条件，不能用华东整体结果代替这个范围。可重新指定查看华东整体的不含税净销售收入、毛利额或毛利率。`);
    return { ...response, context: null, clearContext: true, business: true };
  }
  if (/华南|华北|西南|东北|全国|全部区域|标准成本|2025|2027|去年|去年同期|同比|华东分仓/.test(q)) return unsupported(previousContext, '这份演示预置的是华东范围、出库批次实际成本，以及 2026 年 10 月和 9 月同口径经营结果。当前条件没有预编排数据，请使用当前范围或已有推荐问题。');
  if (/华东仓|华东/.test(q)) { inherited.filters = { ...CURRENT, ...inherited.filters, region: '华东' }; if (/华东仓/.test(q)) inherited.warehouseId = 'E'; }
  if (/上月|9月|09\.01|2026-09/.test(q)) inherited.filters = { ...PREVIOUS };
  if (/本月|10月|10\.01|2026-10/.test(q) && !/10月30|10月31/.test(q)) inherited.filters = { ...CURRENT };
  const orderIds = [...new Set((q.match(/(?:HRXC|OUBWJ)\d+|DM-\d+/ig) || []).map(id => id.toUpperCase()))];
  if (orderIds.length) {
    if (orderIds.every(id => id.startsWith('DM-'))) return trackedOrderResponse(orderIds, inherited);
    if (orderIds.some(id => id !== 'HRXC0000031230')) return unsupported(makeContext('fulfillment', 'awaiting-order', inherited), '当前演示未预置这笔订单的记录。可以输入 HRXC0000031230，继续查看订单、商品供给与承诺日缺口。');
    if (/按期|按时|能.*发|缺口|交期/.test(q)) return riskResponse({ ...inherited, sku: '0104139900' });
    return orderResponse(inherited);
  }
  if (selected === 'supply') return supplyResponse(inherited);
  if (selected === 'supply-risk') return riskResponse(inherited);
  if (selected === 'arrival') return riskResponse(inherited, true);
  if (selected === 'inventory') return inventoryResponse(inherited);
  if (selected === 'profit') return profitResponse(inherited);
  if (['drivers', 'cost-products', 'profit-products', 'product', 'method'].includes(selected)) return profitResponse(inherited, selected);
  if (/^(?:查询|查看|查一下)?订单(?:查询)?[？?。\s]*$/.test(q)) return clarify('请提供订单号，可同时查询多笔订单。', makeContext('fulfillment', 'awaiting-order'));
  if (/^(?:查询|查看)?(?:商品与供给|商品供给|商品库存|商品|供给)(?:查询)?[？?。\s]*$/.test(q)) return clarify('请提供商品编码或商品名称。', makeContext('fulfillment', 'awaiting-product'));
  if (/值得.*关注|经营问题|经营异常|经营状况|经营分析|经营概览/.test(q)) return overviewResponse(inherited);
  if (/履约率|履约周期|逾期|迟发|按时发货.*订单|订单.*没能按时/.test(q)) return fulfillmentResponse(inherited, /周期/.test(q) ? 'average_cycle' : /逾期|迟发|哪些订单/.test(q) ? 'overdue_orders' : 'fulfillment');
  if (/周转/.test(q)) return inventoryMetricResponse(inherited, 'turnover_days');
  if (/呆滞|滞销/.test(q)) return inventoryMetricResponse(inherited, 'slow_stock_cost');
  if (/风险金额|预计损失/.test(q) && inherited.scenarioId === 'inventory') {
    const answer = inherited.metric === 'slow_stock_cost' ? inventoryMetricResponse(inherited, 'slow_stock_cost') : inventoryResponse(inherited);
    answer.content = '不能把风险库存成本直接当作预计损失。是否会折价、报废或正常消化，需要后续处置与销售记录支持。\n\n' + answer.content;
    answer.answer.content = answer.content;
    return answer;
  }
  if (/过半效期|效期|草莓果酱|B-260615-ST|B-260716-CH|B-260716-VA/.test(q)) return inventoryResponse(inherited);
  if (/补货|来货|补齐|覆盖日/.test(q) && (inherited.scenarioId === 'fulfillment' || /榛子/.test(q))) return riskResponse(/榛子/.test(q) ? { ...inherited, sku: '0104139900' } : inherited, true);
  if (/缺货|缺口|供给风险|按期|按时发/.test(q) && (inherited.scenarioId === 'fulfillment' || /榛子|商品/.test(q))) return riskResponse(/榛子/.test(q) ? { ...inherited, sku: '0104139900' } : inherited);
  if (/供给|库存|0104139900|榛子风味酱/.test(q) && !/毛利|利润|收入|销售|成本|价格|售价|均价|销量|量价/.test(q)) {
    if (/芝士|预拌粉/.test(q)) return unsupported(inherited, '当前商品供给演示预置了榛子风味酱（0104139900）的华东仓快照。芝士奶盖粉与烘焙预拌粉可在经营分析中查看收入和毛利。');
    if (/^\d{10}$/.test(q) && q !== '0104139900') return unsupported(inherited, '当前演示未预置该编码的商品供给。请输入榛子风味酱或 0104139900。');
    if (/榛子|0104139900|这款|这笔|这些订单/.test(q) || inherited.sku === '0104139900') return supplyResponse(inherited);
    return clarify('请提供商品编码或商品名称。', makeContext('fulfillment', 'awaiting-product', inherited));
  }
  if (/^\d{10}$/.test(q)) return unsupported(inherited, '当前演示未预置该编码。可输入 0104139900 查询榛子风味酱。');
  if (/^只看华东仓[。？?]*$/.test(q) && inherited.scenarioId === 'fulfillment' && inherited.sku) return supplyResponse(inherited);
  if (/上月|本月|9月|10月/.test(q) && inherited.scenarioId === 'profit' && !/订单|供给|毛利|利润|收入|销售|成本|价格|售价|均价|销量|结构/.test(q)) return profitResponse(inherited, 'query');
  if (/毛利|利润|收入|销售|成本|价格|售价|均价|销量|量价|卖便宜|结构.*影响|分子|分母/.test(q)) {
    if (/销售额|(?:^|[^不])含税/.test(q)) return unsupported(inherited, '项目中的“销售额”指含税销售额，当前原型没有预置该口径，不能用不含税净销售收入替代。可以明确查询不含税净销售收入、毛利额或毛利率。');
    if (/经营费用|费用率|客户销售|供应商.*报价/.test(q) && !/毛利/.test(q)) return unsupported(inherited, '这项口径未预置。当前经营演示支持不含税净销售收入、毛利额、毛利率，以及对应的净成交均价、单位成本和销量结构分解。');
    const good = GOODS.find(g => q.includes(g.name) || q.includes(g.id)) || (/榛子/.test(q) ? GOODS[0] : /芝士/.test(q) ? GOODS[1] : /预拌粉/.test(q) ? GOODS[2] : null);
    const metric = /毛利率/.test(q) ? 'gross_margin' : /毛利额|利润额/.test(q) ? 'gross_profit' : /收入|销售额/.test(q) && !/毛利|利润/.test(q) ? 'net_revenue' : inherited.metric || 'gross_margin';
    const isAnalysis = /原因|为什么|为何|下降|上涨|增长|增加|变化|分析|影响|造成|拆分|拆解|分解|更高|便宜|量价|结构/.test(q);
    const queryMeasure = !isAnalysis && !/毛利|利润|收入/.test(q) ? /价格|售价|均价/.test(q) ? 'unit-price' : /销量/.test(q) ? 'quantity' : /单位.*成本|每箱.*成本|成本.*每箱|成本.*元\s*[／/]\s*箱/.test(q) ? 'unit-cost' : /成本/.test(q) ? 'cost' : null : null;
    const ctx = { ...inherited, metric, queryMeasure, ...(good ? { sku: good.id } : {}), ...(/整体|全部商品|所有商品/.test(q) ? { sku: null } : {}) };
    if (/怎么算|口径|公式|分子|分母/.test(q)) return profitResponse(ctx, 'method');
    if (/哪些商品|哪个商品|哪款商品|成本.*最大的商品|定位.*成本|商品.*拉高.*成本/.test(q) && /成本/.test(q)) return profitResponse({ ...ctx, sku: null }, 'cost-products');
    if (queryMeasure) return profitResponse(ctx, 'query');
    if (ctx.sku && /原因|为什么|下降|变化|量价|单位成本|展开|拆解/.test(q)) return profitResponse(ctx, 'product');
    if (/价格|单位成本|量价|卖便宜|销量|结构|拆分|分解|是.*成本.*造成/.test(q)) return profitResponse(ctx, 'drivers');
    if (/按商品|商品明细|哪些商品|具体商品/.test(q)) return profitResponse({ ...ctx, sku: null }, 'profit-products');
    if (/原因|为什么|为何|下降|上涨|增长|变化|分析|影响|造成/.test(q)) return profitResponse(ctx);
    return profitResponse(ctx, 'query');
  }
  return unsupported(previousContext);
}


