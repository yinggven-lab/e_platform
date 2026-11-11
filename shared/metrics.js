import { supplyRules } from './supply-risk.js';
import { POLICIES } from './dashboard-config.js';
import { methodsForMetrics, methodDescriptions } from './calculation-methods.js';

export const SEMANTIC_VERSION = 'semantic-v7-data-v5';

export const metrics = {
  sales_qty: {
    aliases: ['销售量', '销售箱数'], label: '销量', domain: 'sales', unit: '箱', document: 'metric_sales_amount.md',
    formula: '销量 = 已确认销售记录的发货箱数合计',
    definition: '按销售日期汇总已发货的箱数。只有金额的售后折让不改变销量。',
    values: [{label:'发货箱数',text:'取 fact_sales.qty，按与销售额相同的日期、区域和商品统计。'}],
    notes: ['单位为箱，拆箱销售可以出现小数。'],
  },
  sales_amount: {
    aliases: ['销售额', '销售金额'],
    label: '含税销售额', domain: 'sales', unit: '元', document: 'metric_sales_amount.md',
    formula: '含税销售额 = 已确认销售的含税金额合计 − 售后折让',
    definition: '当前以出库确认销售，按已发货数量计入含税金额；订单折扣已计入单价，售后折让单独扣除一次。',
    values: [
      { label: '订单金额', text: '取已发货订单的含税金额；折扣已计入单价，售后折让按确认日期扣除，不重复减记。' },
      { label: '统计时间', text: '按销售记录上的销售日期，计入本次所选期间。' },
    ],
    notes: ['单位为元；与不含税的“销售收入”分开统计。'],
  },
  gross_margin: {
    label: '毛利率', domain: 'sales', unit: '%', document: 'metric_gross_margin.md',
    formula: '毛利率 =（不含税净销售收入 − 对应销售成本）÷ 不含税净销售收入 × 100%',
    definition: '已确认的不含税净销售收入扣除对应销售成本后的占比。成本可选实际成本或标准成本，默认取值在指标口径中配置。',
    values: [
      { label: '净销售收入', text: '取相同期间、区域和商品的已确认不含税收入，折扣已在单价中，售后折让只扣一次。' },
      { label: '成本', text: '实际成本取对应出库批次；标准成本取标准价。计算采用本次选定的成本口径。' },
    ],
    notes: ['先合计收入和成本，再计算比率，不平均各笔毛利率；净收入不大于零或成本缺失时不计算。', '成本对应已发货商品，不是原料价格；不含经营费用，成本明细不展示。'],
  },
  on_hand: {
    aliases: ['合格库存', '现存库存', '库存量'],
    label: '合格现存库存', domain: 'inventory', unit: '箱', document: 'metric_inventory.md',
    formula: '合格现存库存 = Σ（符合销售效期要求批次的现存数量 − 冻结数量）',
    definition: '指定日期满足最低剩余保质期要求且未冻结的现存批次数量，未扣除订单占用。',
    values: [
      { label: '批次数量', text: '取所选日期、商品和仓库的各批次现存数量，剔除冻结数量。' },
      { label: '保质期要求', text: '按当前规则，仅计入剩余保质期至少 14 天的批次。' },
    ],
    notes: ['单位为箱；未扣除订单占用，不等于自由可售量。', '只统计所选日期的库存，不把不同日期的库存相加。'],
  },
  in_transit: {
    aliases: ['确认在途', '在途量'],
    label: '确认待入库量', domain: 'inventory', unit: '箱', document: 'metric_inventory.md',
    formula: '确认待入库量 = 已确认且尚未入库的补货计划数量合计',
    definition: '所选日期已确认、尚未入库的补货计划量；不代表已装车或已发运。',
    values: [
      { label: '补货数量', text: '取快照时已确认且仍待入库的计划数量，包括已到预计日期但仍未入库的计划。' },
    ],
    notes: ['单位为箱；与现存库存分开统计，不代表货物已发运。'],
  },
  revenue: {
    label: '销售收入', domain: 'finance', unit: '元', document: 'metric_expense_ratio.md',
    formula: '销售收入 = 所选范围内的不含税收入合计',
    definition: '按月份、区域和类目汇总的不含税销售收入，与销售记录对应。',
    values: [
      { label: '收入金额', text: '取月度经营记录中的不含税收入，与对应销售记录的不含税金额一致。' },
    ],
    notes: ['单位为元；支持按月份、区域和类目查看，不与含税销售额混用。'],
  },
  expense: {
    label: '经营费用', domain: 'finance', unit: '元', document: 'metric_expense_ratio.md',
    formula: '经营费用 = 销售费用 + 管理费用 + 仓配费用',
    definition: '所选类目的经营费用，范围为销售、管理与仓配费用，不含商品成本。',
    values: [
      { label: '费用金额', text: '取月度经营记录中的费用合计，包含销售、管理和仓配费用，不含商品成本。' },
    ],
    notes: ['单位为元；费用只记录到月份、区域和类目，不拆算到单个商品或任意单日。'],
  },
  expense_ratio: {
    label: '费用率', domain: 'finance', unit: '%', document: 'metric_expense_ratio.md',
    formula: '费用率 = 经营费用合计 ÷ 不含税销售收入合计 × 100%',
    definition: '期间经营费用合计除以对应不含税收入合计；收入为零时不计算比率。',
    values: [
      { label: '经营费用', text: '取所选期间、区域和类目的销售、管理与仓配费用合计，不含商品成本。' },
      { label: '销售收入', text: '取相同统计范围的不含税收入合计。' },
    ],
    notes: ['先合计费用和收入，再计算比率，不平均各条记录的费用率；收入为零时不计算。', '按整月、季度或本月累计统计，不拆算到单个商品或任意单日。'],
  },
};

Object.assign(metrics, {
  net_revenue: {
    aliases: ['净销售收入', '不含税净收入'],
    label: '不含税净销售收入', domain: 'sales', unit: '元', document: 'metric_gross_margin.md',
    formula: '不含税净销售收入 = 已确认不含税收入 − 不含税售后折让',
    definition: '当前按实际出库确认收入；订单折扣已进入成交价，折让单独入账一次。',
    values: [{ label: '确认依据', text: '同一出库单连接订单、出库批次与收入记录；当前税率为 13%。' }],
    notes: ['按收入确认日期筛选；不是未发货订单金额，也不是回款金额。'],
  },
  gross_profit: {
    label: '毛利额', domain: 'sales', unit: '元', document: 'metric_gross_margin.md',
    formula: '毛利额 = 不含税净销售收入 − 对应销售成本',
    definition: '销售确认范围内的收入减去对应出库商品的成本。',
    values: [{ label: '成本', text: '实际成本取对应出库批次；标准成本取标准价。计算采用本次选定的成本口径。' }],
    notes: ['不含销售、管理和仓配费用；收入与成本必须属于相同销售记录。'],
  },
  fulfillment: {
    label: '履约率', domain: 'operations', unit: '%',
    formula: '履约率 = 承诺时间内完成整单发货的订单数 ÷ 期间应履约订单数 × 100%',
    definition: '按承诺发货日期进入统计期间，整单全部有效数量在承诺前发出才计入完成。',
    values: [{ label: '订单范围', text: '有效且承诺日期落在所选期间的订单；取消订单不计入。' }],
    notes: ['迟发后补齐不会改写历史履约率；无应履约订单时不计算。区域按订单归属区域。'],
  },
  average_cycle: {
    label: '平均履约周期', domain: 'operations', unit: '天',
    formula: '平均履约周期 = 已完成订单从下单至整单发货的天数合计 ÷ 已完成订单数',
    definition: '从同一应履约订单范围中取截至期间末已完成整单发货的样本。',
    values: [{ label: '起止时间', text: '订单下单时间至最后一笔完成整单的发货时间，按自然日折算。' }],
    notes: ['未完成订单不按零天处理，单独展示在逾期待发订单中；展示完成样本数。'],
  },
  overdue_orders: {
    label: '逾期待发订单', domain: 'operations', unit: '单',
    formula: '逾期待发订单 = 截至期间末已超过承诺时间且仍有待发数量的订单去重数',
    definition: '观察所选结束日的积压状态，包括开始日以前留下的待发订单。',
    values: [{ label: '观察时间', text: '所选期间的结束日 18:00。' }],
    notes: ['已补发订单不再属于当前积压，但历史履约未达标记录保留。'],
  },
  shortage_skus: {
    aliases: ['缺货风险商品', '缺货商品', '供给缺口商品数'],
    label: '供给缺口商品', domain: 'operations', unit: '款',
    formula: '供给缺口商品数 = 去重计数（监测期内订单缺口量 > 0 或预计缺口量 > 0 的商品）',
    definition: '逐日对照合格库存、确认来货和需求，按仓库独立分配，不重复占用库存。',
    values: [{ label: '统计对象', text: '按商品去重；同一商品多个仓库或两类缺口，不重复计入商品数。' }],
    notes: ['最新库存快照不随期间筛选累加；未达到安全库存目标不等于实际需求缺口。'],
    ruleIds: ['supply-window', 'supply-priority', 'supply-allocation'],
  },
  order_gap_qty: {
    label: '订单缺口量', domain: 'operations', unit: '箱',
    formula: '订单缺口量 = max（0，待交确认订单数量 − 分配给该订单且交付前可用的供给数量）',
    definition: '按承诺日期逐单分配合格库存与确认来货，计算不能在交付前覆盖的数量。',
    values: [{ label: '待交数量', text: '订单有效数量减去已发数量；已逾期订单按快照时点检查当前仍未覆盖的数量。' }, { label: '可用供给', text: '只计分配给该订单且交付前可用、满足效期要求的库存及确认来货；已被更早订单占用的部分不再使用。' }],
    notes: ['卡片数量对应所示交付日期；窗口内订单缺口合计与首日缺口分开标注。不与预测缺口相加。'],
    ruleIds: ['supply-window', 'supply-allocation', 'supply-priority'],
  },
  supply_gap_qty: {
    label: '预计缺口量', domain: 'operations', unit: '箱',
    formula: '预计缺口量（某日）= max（0，−预计库存余额（某日））',
    formulas: ['预计库存余额（某日）= 期初合格库存 + 截至该日累计确认可用入库 − 截至该日累计测算需求 − 期间失效库存'],
    definition: '逐日检查需求是否被覆盖；首次余额为负的日期为首次预计缺口日。',
    values: [{ label: '期初合格库存', text: '满足销售效期要求且未冻结的现存库存，不预先扣订单占用；对应订单需求在测算中只计一次。' }, { label: '确认入库', text: '按快照时已确认的预计可用日纳入，不能用晚到的货覆盖早先需求。' }, { label: '失效库存', text: '期间因效期不足而不再满足销售要求的未消耗批次数量。' }],
    notes: ['卡片显示首次缺口日及该日缺口；最大缺口另配对应日期。每天的缺口是累计未覆盖量，不能再次相加。预测采用需求基线估算，不代表确定订单或缺货概率。'],
    ruleIds: ['supply-window', 'supply-demand', 'supply-priority'],
  },
  coverage_days: {
    label: '库存覆盖天数', domain: 'operations', unit: '天',
    formula: '库存覆盖天数 = max（0，当前合格库存 − 逾期待交需求）÷ 近 28 天日均订单需求',
    definition: '处理当前积压需求后，现货按历史需求水平能够覆盖的天数。',
    values: [{ label: '日均订单需求', text: '近 28 天有效订单需求合计 ÷ 28；使用需求而不是实际出库量，避免缺货导致出库少而低估需求。' }],
    notes: ['不含在途；无近期需求或不足 28 天历史时不估算。缺货日期以逐日供需计算为准，不直接用今天加覆盖天数推算。'],
  },
  risk_inventory_cost: {
    label: '去重风险库存成本', domain: 'operations', unit: '元',
    formula: '去重风险库存成本 = Σ（各批次过半效期风险数量与呆滞风险数量的较大值 × 该批次单位成本）',
    definition: '同一批次两类风险可能重叠，每一箱库存只计入一次成本。',
    values: [{ label: '批次数量', text: '取过半效期与呆滞识别结果的并集，不将两个金额直接相加。' }],
    notes: ['库存成本不是预计损失；没有处置价格、回收及可实现售价依据时，不估算损失。'],
  },
  turnover_days: {
    label: '库存周转天数', domain: 'operations', unit: '天',
    formula: '库存周转天数 = 期间日均库存成本 ÷ 期间销售成本 × 期间天数',
    definition: '以每天结存的成品库存成本平均值，对照同一期间实际出库销售成本。',
    values: [{ label: '日均库存', text: '每天结存成本相加除以天数，包含临期及呆滞库存。' }],
    notes: ['期间卡片按所选期间计算；趋势显示截至各日的近 28 天周转天数。无销售成本时不计算。'],
  },
  half_life_cost: {
    label: '过半效期库存', domain: 'operations', unit: '元',
    formula: '过半效期库存成本 = Σ（过半效期批次现存数量 × 批次单位成本）',
    formulas: ['保质期进度 =（观察时间 − 生产日期）÷（到期日期 − 生产日期）× 100%'],
    definition: '保质期进度 =（观察时间 − 生产日期）÷（到期日期 − 生产日期）。严格超过 50% 即预警。',
    values: [{ label: '批次依据', text: '采用批次生产日期与到期日期，不用入库日期代替。已过期批次另标严重。' }],
    notes: ['即使预计能卖完仍提示过半效期；不代表禁止销售或预计损失。缺生产日期的批次标记资料不足。'],
    ruleIds: ['half-life'],
  },
  slow_stock_cost: {
    label: '呆滞风险库存', domain: 'operations', unit: '元',
    formula: '呆滞风险库存成本 = Σ（符合呆滞规则的批次未来 90 天预计剩余数量 × 批次单位成本）',
    definition: '按先到期先消耗测算确认需求与历史需求，不把低销量直接等同呆滞。',
    values: [{ label: '需求依据', text: '同一仓库的确认需求与近 28 天日均需求，按每日较大值消耗批次。' }],
    notes: ['这是当前识别规则；季节备货单独观察。与过半效期可能重叠，不能直接相加；风险库存成本不等于损失。'],
    ruleIds: ['slow-stock', 'supply-demand'],
  },
});

export const rules = Object.fromEntries([
  ...supplyRules,
  { id: 'inventory-reservation', label: '订单占用与未占用合格库存', text: '同一商品、仓库及快照下，订单占用是已分配且尚未出库的数量。未占用合格库存 = 合格现存库存 − 订单占用。确认待入库量单列。' },
  { id: 'margin', label: '毛利预警', text: `毛利率低于 ${POLICIES.marginFloor}%，或较前期升降至少 ${POLICIES.marginJump} 个百分点时提示；成本缺失单独标记待核对。` },
  { id: 'fulfillment', label: '履约预警', text: `履约率低于 ${POLICIES.fulfillmentFloor}%，或较前期下降至少 5 个百分点时提示；历史迟发不会因后来补发而变成按期完成。` },
  { id: 'half-life', label: '效期预警', text: '保质期进度严格超过 50% 即提示；生产日期缺失时标记资料不足，已过期另标严重。' },
  { id: 'slow-stock', label: '呆滞识别', text: '常规批次入库满 90 天，且按确认需求与历史需求估算未来 90 天仍有剩余，识别为呆滞风险；季节备货不套用这一规则。' },
  { id: 'abc', label: 'ABC 分类', text: '按近三个完整月净销售收入降序分类：A 约前 80%，B 后 15%，C 为其余；跨越边界的商品留在当前组，无有效历史未分级。按月固定，按区域分别计算。' },
].map(rule => [rule.id, rule]));
metrics.gross_margin.ruleIds = ['margin'];
metrics.on_hand.ruleIds = ['inventory-reservation'];
metrics.fulfillment.ruleIds = ['fulfillment'];

// Consistent records for the future admin UI. No unused admin controls are exposed now.
for (const [id, metric] of Object.entries(metrics)) {
  Object.assign(metric, {
    id, name: metric.label, businessDefinition: metric.definition,
    document: metric.domain === 'operations' ? 'metric_operations.md' : metric.document,
    constraints: metric.notes, version: SEMANTIC_VERSION,
    calculationMethods: methodsForMetrics([id]),
    dimensions: metric.domain === 'finance' ? ['月份', '区域', '类目'] : metric.domain === 'sales' ? ['日期', '区域', '商品编码', '商品', '类目'] : ['fulfillment', 'average_cycle', 'overdue_orders'].includes(id) ? ['日期', '区域', '商品', '订单', '客户'] : ['日期', '区域', '商品编码', '商品', '类目', '仓库', '批次'],
    grain: metric.domain === 'finance' ? '月份 × 区域 × 类目' : metric.domain === 'sales' ? '销售确认与折让单据' : ['fulfillment', 'average_cycle', 'overdue_orders'].includes(id) ? '订单去重，关联订单行与出库' : '商品 × 仓库，关联批次和需求',
    timeMode: ['on_hand', 'in_transit', 'shortage_skus', 'half_life_cost', 'slow_stock_cost', 'order_gap_qty', 'supply_gap_qty', 'coverage_days', 'risk_inventory_cost'].includes(id) ? '时点' : id === 'overdue_orders' ? '期末' : '期间',
    refresh: '数据更新到 2026-10-28，按来源记录重算；演示数据',
    source: metric.domain === 'finance' ? '月度收入与费用记录' : metric.domain === 'sales' ? '订单、出库、销售确认与折让记录' : '订单、库存批次、出库与确认来货记录',
  });
}

export function explainMetric(id, methods = {}, defaults) {
  const metric = metrics[id];
  if (!metric) return null;
  const selected = Object.fromEntries(methodsForMetrics([id]).filter(m => methods[m.id]).map(m => [m.id, methods[m.id]]));
  const choices = methodDescriptions([id], selected, defaults);
  return {
    id, ...metric, calculationMethods: methodsForMetrics([id], defaults), selectedMethods: choices,
    values: [...metric.values.filter(value => value.label !== '成本' || !choices.length), ...choices.map(m => ({ label: m.label, text: m.definition }))],
  };
}

export const knowledgeTitles = {
  'metric_operations.md': '履约、库存供应与风险判断规则',
  'metric_sales_amount.md': '销售额口径说明',
  'metric_gross_margin.md': '毛利率口径说明',
  'metric_expense_ratio.md': '收入、费用与费用率说明',
  'metric_inventory.md': '库存与待入库量说明',
  'dict_tables.md': '业务记录与数据关系说明',
  'rule_sensitive.md': '可查询范围与敏感信息说明',
};

export const recordLabels = {
  allocations:'订单分配记录',delivery_receipts:'签收凭证',customers:'客户资料',expense_entries:'费用凭证',
  sales_adjustments:'售后折让单',sales_links:'销售与原单关联',pricing_agreements:'价格协议',
  orders:'订单',order_lines:'订单商品行',shipments:'实际出库单',fulfillment_failures:'承诺时点异常记录',daily_stock:'每日库存成本',
  fact_sales: '销售记录',
  fact_finance: '月度收入与费用记录',
  inventory_lots: '库存批次记录',
  inbound_plans: '补货计划记录',
  dim_product: '商品资料',
  dim_warehouse: '仓库资料',
};
