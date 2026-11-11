import { financialAnalysis, fulfillmentAnalysis, inventoryAnalysis, metricRows, turnover } from './dashboard.js';
import {emptyRecords} from '../../shared/query-outcomes.js';
import { products, warehouses, customer, repository } from '../data/repository.js';
import { money, num, sum } from './model.js';
import { metrics } from '../../shared/metrics.js';
import { applicableMethods } from '../../shared/calculation-methods.js';
import { answerIntent, presentAnswer } from '../../shared/answer-presentation.js';
import { auditFinance, auditFulfillment, auditInventory } from './validation.js';
import { marginDiagnosis, fulfillmentFindings, metricComparison, reference, period } from './diagnosis.js';
import { check, close } from '../ask/validation.js';
import { mergeQueryEvidence } from '../data/query-evidence.js';
import { previousPeriod, warehouseAnalysisIssue } from '../../shared/dashboard-config.js';
import { START,dateAt } from '../../shared/dates.js';
import {inventoryGapText} from '../data/inventory-coverage.js';

const col = (key, label, unit = '') => ({ key, label, unit, type: unit ? 'number' : 'text' });
const pName = sku => products.find(p => p.id === sku).name;
const wName = id => warehouses.find(w => w.id === id).name;
const changeText = (value, previous, unit = '') => value == null || previous == null ? '缺少可比的前期数据' : value === previous ? '与前期持平' : `较前期${value < previous ? '下降' : '上升'} ${num(Math.abs(value - previous))}${unit}`;
const withChange=(intent,current,previous,unit)=>['attribution','performance'].includes(intent)?'，'+changeText(current,previous,unit):'';
const amount = v => v == null ? '暂无法计算' : money(v);
const noObservation=(content,metricIds,queryEvidence,validation)=>({kind:'no_data',content,metricIds,queryEvidence,
  tables:[...new Set(queryEvidence.flatMap(q=>q.tables))],validation,rows:[],totals:{}});

function financialResponse(context, intent, source, selectedMetrics=[]) {
  const a = financialAnalysis(context.filters, context.sku, context.methods, context.category, source), id = context.metric;
  const m = metrics[id], value = a.current[id], before = a.previous[id];
  if(!a.current.sourceCount && intent!=='method')return noObservation('未查到所选期间和对象的销售记录，无法计算'+m.label+'。',[id],a.queryEvidence,auditFinance(a));
  const groups = a.groups;
  let content = value == null ? `本期${m.label}暂无法计算，需要核对收入与成本记录。`
    : `本期${m.label}为 ${id === 'gross_margin' ? num(value) + '%' : money(value)}${withChange(intent,value,before,id === 'gross_margin' ? ' 个百分点' : ' 元')}。`;
  const isMargin = id === 'gross_margin';
  const diagnosis=intent==='attribution'&&['gross_margin','gross_profit'].includes(id)
    ?marginDiagnosis(a,{...context.filters,product:context.sku||null,product_line:context.category||null,sales_cost:context.methods?.sales_cost},source):null;
  const reasonFindings=diagnosis?.findings||[];
  let observedChange;
  if(intent==='attribution'&&!diagnosis){
    const scope=[period(context.filters),a.previousPeriod&&('对比 '+period(a.previousPeriod)),context.filters.region,context.sku&&pName(context.sku),context.category].filter(Boolean).join(' · ');
    observedChange=metricComparison(id,value,before,context.filters,a.previousPeriod);
    const direction=Math.sign(observedChange.delta);
    const impact=groups.filter(g=>direction&&g.current[id]!=null&&g.previous[id]!=null&&Math.sign(g.current[id]-g.previous[id])===direction)
      .sort((x,y)=>Math.abs(y.current[id]-y.previous[id])-Math.abs(x.current[id]-x.previous[id]))[0];
    if(impact)reasonFindings.push({kind:'contribution',scope,statement:'影响最大的是'+impact.name+'，这款商品的'+m.label+changeText(impact.current[id],impact.previous[id],' 元')+'。',evidence:[reference(['fact_sales','dim_product'],impact.sku,'本期 '+amount(impact.current[id])+'，前期 '+amount(impact.previous[id])+'。')]});
    reasonFindings.push({kind:'hypothesis',scope,statement:'销售记录能看出金额的变化，暂时不知道成交为什么变了。',evidence:[reference(['fact_sales'],scope,content)],verify:'核对同一商品的成交数量、价格协议及折让记录。'});
  }
  const columns = [col('name', '商品'), col('revenue', '净销售收入', '元')];
  const both=selectedMetrics.includes('gross_profit')&&selectedMetrics.includes('gross_margin');
  if (id === 'gross_profit'||both) columns.push(col('profit', '毛利额', '元'));
  if (isMargin||both) columns.push(col('margin', '毛利率', '%'), col('contribution', '毛利率变化贡献', '百分点'), col('status', '监测结果'));
  if (!isMargin && intent === 'attribution') columns.push(col('change', '较前期变化', '元'));
  const rows = groups.map(g => ({ name: g.name, revenue: g.current.net_revenue, profit: g.current.gross_profit, margin: g.current.gross_margin, contribution: g.contribution, change: g.current[id] != null && g.previous[id] != null ? g.current[id] - g.previous[id] : null, status: g.status }));
  if(diagnosis)content=diagnosis.comparisons.map(c=>c.text).join('；')+'。';
  if(both&&['result','performance'].includes(intent))content=['gross_profit','gross_margin'].map(metric=>{
    const value=a.current[metric],rate=metric==='gross_margin';
    return metrics[metric].label+(value==null?'暂无法计算':'为 '+(rate?num(value)+'%':money(value)))+withChange(intent,value,a.previous[metric],rate?' 个百分点':' 元')+'。';
  }).join('');
  const queryEvidence=diagnosis?.queryEvidence||a.queryEvidence;
  const metricIds=diagnosis?['sales_amount','sales_qty','net_revenue','gross_profit','gross_margin']:both?['gross_profit','gross_margin','net_revenue']:[id, ...(isMargin ? ['net_revenue'] : [])];
  return { content,rows,rowsPurpose:'evidence', columns,totals:{[id]:value},previousTotals:{[id]:before},reasonFindings,...(diagnosis?{comparisons:diagnosis.comparisons}:{}),...(observedChange?{observedChange}:{}),queryEvidence,tables:[...new Set(queryEvidence.flatMap(q=>q.tables))],comparisonPeriod:a.previousPeriod, validation: auditFinance(a), metricIds, ruleIds: isMargin||both ? ['margin'] : [],
    detailTitle: intent === 'attribution' && isMargin ? '商品贡献分解' : '商品明细',
    detailNotes: intent === 'attribution' && isMargin ? ['贡献为收入结构与商品毛利的数学分解；具体业务原因需核对订单价格、折让及出库记录。'] : [] };
}

function fulfillmentResponse(context, intent, view, source) {
  const a = fulfillmentAnalysis(context.filters, context.sku, source, context.warehouseId), c = a.current, p = a.previous, id = context.metric;
  if(intent!=='method'){
    const missing=id==='overdue_orders'?!a.data.orders.length&&!a.current.total&&'未查到该范围的订单记录，无法判断是否有逾期待发订单。':
      !c.total?'未查到所选期间应当履约的订单记录，无法判断履约结果。':
      id==='average_cycle'&&!c.completed.length&&'未查到已完成的订单记录，无法计算平均履约周期。';
    if(missing)return noObservation(missing,[id],mergeQueryEvidence(a.queryEvidence,a.backlogEvidence),auditFulfillment(a));
  }
  let content, rows, columns, detailTitle, rowsPurpose;
  let backlogComparison;
  if (id === 'average_cycle') {
    content = c.averageCycle == null ? '该范围没有已完成订单，平均履约周期暂无法计算。' : `已完成订单的平均履约周期为 ${num(c.averageCycle)} 天${withChange(intent,c.averageCycle,p?.averageCycle,' 天')}。`;
    rows = c.completed.map(r => ({ id: r.order.id, name: customer(r.order.customerId).name, cycle: r.days, due: r.order.dueAt.slice(0, 10), completed: r.at.slice(0, 10), status: r.at > r.order.dueAt ? '延迟完成' : '按约完成' }));
    columns = [col('id', '订单'), col('name', '客户'), col('cycle', '履约周期', '天'), col('due', '承诺发货日'), col('completed', '整单发货日'), col('status', '结果')];
  } else if (id === 'overdue_orders' || intent === 'orders') {
    const data = metricRows(view, id === 'overdue_orders' ? id : 'fulfillment', undefined, source).filter(r => (!context.sku || r.order.lines.some(l => l.sku === context.sku)) && (!context.warehouseId || r.order.warehouseId === context.warehouseId) && (id === 'overdue_orders' || r.late));
    content = id === 'overdue_orders' ? `截至期末仍有 ${data.length} 笔逾期待发订单，待发 ${num(sum(data, r => r.pending))} 箱。` : `本期有 ${data.length} 笔订单未在承诺时间内完成发货，其中 ${data.filter(r => r.pending > 0).length} 笔截至期末仍待发。`;
    if(id==='overdue_orders'&&intent==='performance'){
      const prior=previousPeriod(context.filters);
      if(prior)backlogComparison=fulfillmentAnalysis(prior,context.sku,source,context.warehouseId);
      content=`仍有 ${data.length} 笔逾期待发订单，${changeText(data.length,backlogComparison?.overdue.length,' 笔')}。`;
    }
    rows = data.map(r => ({ id: r.id, name: r.name, due: r.due, status: r.status, pending: r.pending }));
    columns = [col('id', '订单'), col('name', '客户'), col('due', '承诺发货日'), col('status', '期末状态'), col('pending', '待发数量', '箱')];
  } else {
    content = c.rate==null?'所选期间没有应履约订单，履约率暂无法计算。':
      (intent==='performance'?`应当发货的订单中，有 ${num(c.rate)}% 按时完成了整单发货`:`履约率为 ${num(c.rate)}%`)+withChange(intent,c.rate,p?.rate,' 个百分点')+'。';
    rows = a.attribution.map(g => ({ name: pName(g.sku), warehouse: wName(g.warehouseId), late: g.current.length, points: g.points, evidence: [...new Set(g.failures.map(r=>r.reason))].join('；') || '缺少直接原因记录' }));
    columns = [col('name', '商品'), col('warehouse', '仓库'), col('late', '未达标订单', '单'), col('points', '下降贡献', '百分点'), col('evidence', '直接证据')];
    detailTitle = '履约变化贡献与依据';
    rowsPurpose='evidence';
  }
  const scope=[period(context.filters),p&&('对比 '+period(p)),context.filters.region,context.sku&&('含'+pName(context.sku)+'的整单'),context.warehouseId&&wName(context.warehouseId)].filter(Boolean).join(' · ');
  const reasonFindings=intent!=='attribution'?[]:id==='fulfillment'?fulfillmentFindings(a,scope,id):[{kind:'hypothesis',scope,statement:'现有订单记录不能解释'+metrics[id].label+'为什么变化，目前原因不清楚。',evidence:[reference(['orders','order_lines','shipments'],scope,content)],verify:'核对相关订单的承诺时点、实际出库时间和异常记录。'}];
  const observedChange=intent==='attribution'&&id==='fulfillment'?metricComparison(id,c.rate,p?.rate??null,context.filters,p?{start:p.start,end:p.end}:null):null;
  const queryEvidence = id==='overdue_orders' ? mergeQueryEvidence(a.backlogEvidence,backlogComparison?.backlogEvidence,a.queryEvidence) : a.queryEvidence;
  return { content, rows, columns,rowsPurpose,reasonFindings,...(observedChange?{observedChange}:{}),queryEvidence,tables:[...new Set(queryEvidence.flatMap(q=>q.tables))],comparisonPeriod:p?{start:p.start,end:p.end}:null,validation: auditFulfillment(a), detailTitle: detailTitle || '订单明细', metricIds: [id], ruleIds: id === 'fulfillment' ? ['fulfillment'] : [],
    totals:{[id]:id==='fulfillment'?c.rate:id==='average_cycle'?c.averageCycle:a.overdue.length},
    previousTotals:{[id]:id==='fulfillment'?p?.rate??null:id==='average_cycle'?p?.averageCycle??null:backlogComparison?.overdue.length??null},
    orderCounts:{due:c.total,late:c.late.length,completed:c.completed.length} };
}

export function riskCard(row, context) {
  const { risk } = row, gap = risk.primaryGap;
  return {
    id: row.id, name: row.product.name, warehouse: wName(row.warehouseId), risk,
    stock: row.onHand, coverage: row.coverage, backlog: row.backlog, daily: row.daily,
    leadDays: row.product.leadDays, gap, peakGap: row.peakGap,
    affectedCount: new Set(row.affected.map(s => s.order.id)).size,
    orders: row.affected.map(s => ({ id: s.order.id, customer: customer(s.order.customerId).name, due: s.order.dueAt.slice(0, 10), gap: s.gap, expectedAt: s.expectedAt?.slice(0, 10) || null })),
    incoming: row.incoming.map(r => ({ id: r.id, qty: r.qty, date: r.eta.slice(0, 10) })),
    timeline: row.timeline.filter(t => t.date <= risk.monitorEnd),
    selection: { ...context, sku: row.sku, warehouseId: row.warehouseId },
  };
}

function inventoryResponse(question, context, intent, view, day, subject, source) {
  const proof=[],filters={region:context.filters.region,warehouse:context.warehouseId,product:context.sku,product_line:context.category};
  if(intent!=='method'){
    const gaps=source.inventoryGaps(day,filters,proof);
    if(gaps.length)return noObservation(inventoryGapText(day,gaps),[context.metric],proof,[check('已按所选范围核对快照覆盖',gaps.length>0)]);
    if(context.sku && !source.products.some(p=>p.id===context.sku&&p.launchedAt<=day))
      return noObservation(day+' 的商品目录中'+emptyRecords+'无法核实这款商品的库存。',[context.metric],proof,[check('未使用商品生效前的快照',true)]);
  }
  const a = inventoryAnalysis(day, context.filters.region, context.sku, source);
  const scoped = a.rows.filter(r => !context.warehouseId || r.warehouseId === context.warehouseId);
  const response = inventoryFacts(question, context, intent, view, day, subject, a, scoped, source);
  const validation = auditInventory(scoped);
  let priorEvidence, comparisonPeriod;
  if (context.metric === 'turnover_days') {
    const t = turnover(context.filters, context.sku, source);
    validation.push(check('周转天数与日均库存成本、销售成本一致', t.averageStock!==null&&t.cost > 0 ? close(t.value,t.averageStock*t.days/t.cost) : t.value===null));
    if(intent==='performance'){
      comparisonPeriod=previousPeriod(context.filters);
      const prior=comparisonPeriod&&turnover(comparisonPeriod,context.sku,source);
      priorEvidence=prior?.queryEvidence;
      if(t.value!=null)response.content=`库存周转天数为 ${num(t.value)} 天，${changeText(t.value,prior?.value,' 天')}。`;
    }
  } else if(intent==='performance' && subject==='standard'){
    const yesterday=dateAt(-1,day);
    const prior=yesterday>=START?inventoryAnalysis(yesterday,context.filters.region,context.sku,source):null;
    const value=rows=>context.metric==='shortage_skus'?new Set(rows.filter(r=>r.risk).map(r=>r.sku)).size:
      sum(rows,r=>context.metric==='half_life_cost'?r.halfCost:r.slowCost);
    const before=prior&&!source.inventoryGaps(yesterday,filters,proof).length?value(prior.rows.filter(r=>!context.warehouseId||r.warehouseId===context.warehouseId)):null;
    const metric=metrics[context.metric], current=value(scoped);
    comparisonPeriod=prior?{start:yesterday,end:yesterday}:null;
    priorEvidence=prior?.queryEvidence;
    response.content=metric.label+'为 '+num(current)+' '+metric.unit+'，'+changeText(current,before,' '+metric.unit).replace(/较前期|与前期/,'比前一天')+'。';
  }
  const scope=[day,context.filters.region,context.sku&&pName(context.sku),context.warehouseId&&wName(context.warehouseId)].filter(Boolean).join(' · ');
  const reasonFindings=intent==='attribution'?[{kind:'hypothesis',scope,statement:'暂时不知道具体原因。现有记录无法区分采购延迟、需求变化和仓库作业的影响。',evidence:[reference(context.metric==='turnover_days'?['daily_stock','fact_sales']:['inventory_lots','orders','inbound_plans'],scope,response.content)],verify:'按同一商品和仓库核对订单交期、补货计划及实际到货记录。'}]:[];
  const queryEvidence=mergeQueryEvidence(response.queryEvidence || a.queryEvidence,priorEvidence,proof);
  return { ...response,comparisonPeriod,reasonFindings,validation,queryEvidence,tables:[...new Set(queryEvidence.flatMap(q=>q.tables))] };
}
function inventoryFacts(question, context, intent, view, day, subject, a, scoped, source) {
  const list = scoped.filter(r => r.risk), id = context.metric;
  if (intent === 'loss') {
    const cost = sum(scoped, r => r.riskCost);
    return { content: `当前无法可靠估算损失。可确认的去重风险库存成本为 ${money(cost)}，不等于预计损失；尚缺处置价格和回收依据。`, metricIds: ['risk_inventory_cost'], links: [{ label: '查看过半效期批次', metric: 'half_life_cost' }, { label: '查看呆滞批次', metric: 'slow_stock_cost' }] };
  }
  if (id === 'turnover_days') {
    const c = turnover(context.filters, context.sku, source);
    return { queryEvidence:c.queryEvidence,...(c.value==null&&{kind:'no_data'}),content: c.value == null ? (c.averageStock===null?'所选期间缺少逐日库存成本记录':'所选期间没有可用于计算的销售成本')+'，库存周转天数暂无法计算。' : `所选期间库存周转天数为 ${num(c.value)} 天。`,
      rows: metricRows(view, id, undefined, source).filter(r => !context.sku || r.sku === context.sku), columns: [col('name', '商品'), col('value', '周转天数', '天')], metricIds: [id], detailTitle: '商品周转明细' };
  }
  if (['half_life_cost', 'slow_stock_cost'].includes(id)) {
    const half = id === 'half_life_cost';
    const rows = metricRows(view, id, { start: day, end: day }, source).filter(r => (!context.sku || r.sku === context.sku) && (!context.warehouseId || r.warehouseId === context.warehouseId)).map(r => ({ id: r.id, name: r.name, warehouse: wName(r.warehouseId), produced: r.producedAt.slice(0, 10), expiry: r.expiresAt.slice(0, 10), quantity: r.quantity, value: r.value }));
    return { content: `当前 ${rows.length} 个批次${half ? '已超过一半保质期' : '存在呆滞风险'}，涉及库存成本 ${money(sum(rows, r => r.value))}。该金额不等于预计损失。`, rows,
      columns: [col('id', '批次'), col('name', '商品'), col('warehouse', '仓库'), col('expiry', '到期日期'), col('quantity', '风险数量', '箱'), col('value', '风险库存成本', '元')],
      metricIds: [id], ruleIds: half ? ['half-life'] : ['slow-stock', 'supply-demand'], detailTitle: '风险批次' };
  }
  if (subject === 'abc') {
    const rows = a.abc.rows.filter(row => !context.sku || row.id === context.sku);
    const classified = rows.filter(row => row.abc !== '未分级').length;
    const content = context.sku && rows.length
      ? rows[0].name + '在所选区域的 ABC 分类为' + rows[0].abc + '。'
      : `所选范围有 ${classified} 款商品已分级，${rows.length - classified} 款未分级。`;
    return { content,
      columns: [col('name', '商品'), col('abc', 'ABC 分类'), col('revenue', '分类期净销售收入', '元')], rows, metricIds: [], ruleIds: ['abc'],
      detailTitle: `分类依据：${a.abc.start} 至 ${a.abc.end}` };
  }
  if (subject === 'coverage') {
    const estimated = scoped.filter(r => r.coverage != null).sort((a, b) => a.coverage - b.coverage);
    const first = estimated[0];
    return { content: first ? `现货库存覆盖最短的是${first.product.name}（${wName(first.warehouseId)}），约 ${num(first.coverage)} 天。` : '当前缺少足够的近期需求记录，库存覆盖天数暂无法估算。',
      rows: scoped.map(r => ({ name: r.product.name, warehouse: wName(r.warehouseId), stock: r.onHand, coverage: r.coverage })),
      columns: [col('name', '商品'), col('warehouse', '仓库'), col('stock', '当前合格库存', '箱'), col('coverage', '库存覆盖天数', '天')], metricIds: ['coverage_days', 'on_hand'], detailTitle: '库存覆盖情况' };
  }
  const skuCount = new Set(list.map(r => r.sku)).size;
  const orderCount = new Set(list.filter(r => r.affected.length).map(r => r.sku)).size;
  const urgent = list.filter(r => r.severity === 2).length;
  let content = list.length ? `本次监测到 ${skuCount} 款缺货风险商品${list.length > skuCount ? `，按仓库区分共 ${list.length} 项风险` : ''}；${orderCount === skuCount ? '均涉及确认订单缺口' : orderCount ? `其中 ${orderCount} 款涉及确认订单缺口` : '目前均为预测缺货风险'}。${urgent ? `${urgent} 项需紧急处理。` : '仍有补货准备时间，需在最晚启动日前安排。'}`
    : '当前监测范围内未发现确认订单缺口或预测缺货风险。';
  let rows = [], columns = [], riskCards = [], metricIds = [], ruleIds = ['supply-window', 'supply-priority'];
  if (intent === 'orders') {
    const affected = list.flatMap(r => r.affected);
    const covered = affected.filter(s => s.expectedAt);
    content = affected.length ? `共有 ${new Set(affected.map(r => r.order.id)).size} 笔待发订单存在交付缺口。${covered.length === affected.length ? '已确认来货可覆盖这些订单，具体可用日期见明细。' : covered.length ? '部分订单已有足量确认来货，其余仍需补充供给安排。' : '现有确认来货尚不足以覆盖，需要核实补货安排。'}` : '当前监测范围没有确认订单交付缺口。';
    if (subject === 'arrival' && covered.length) {
      const dates = covered.map(s => s.expectedAt.slice(0, 10)).sort();
      const range = dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} 至 ${dates.at(-1)}`;
      content = `按已确认来货，预计 ${range} 可为 ${new Set(covered.map(s => s.order.id)).size} 笔受影响订单备齐供给。${covered.length < affected.length ? '其余订单仍需补充供给安排。' : ''}这表示库存可用时间，实际发货仍需仓库安排。`;
    }
    rows = affected.map(r => ({ id: r.order.id, name: customer(r.order.customerId).name, sku: pName(r.sku), warehouse: wName(r.warehouseId), due: r.order.dueAt.slice(0, 10), gap: r.gap, recovery: r.expectedAt?.slice(0, 10) || '需补充供给安排' }));
    columns = [col('id', '订单'), col('name', '客户'), col('sku', '商品'), col('warehouse', '仓库'), col('due', '承诺发货日'), col('gap', '交付缺口', '箱'), col('recovery', '预计供给覆盖日')];
    metricIds = ['order_gap_qty']; ruleIds.push('supply-allocation');
  } else {
    riskCards = list.map(r => riskCard(r, context));
    metricIds = list.length ? [...(list.some(r => r.affected.length) ? ['order_gap_qty'] : []), 'supply_gap_qty', 'on_hand', ...(list.some(r => !r.affected.length) ? ['coverage_days'] : [])] : ['supply_gap_qty'];
    ruleIds.push('supply-demand', 'supply-allocation');
    if (intent === 'action') content = list.length ? '需要先核实紧急项的确认到货与订单交期。现有资料不足以判断跨仓调拨是否可行，不能直接给出调拨承诺。' : '当前监测范围没有需要处理的缺口；尚不能据此制定跨仓调拨方案。';
    if (context.sku && !list.length) {
      columns = [col('warehouse', '仓库'), col('stock', '当前合格库存', '箱'), col('coverage', '库存覆盖天数', '天')];
      rows = scoped.map(r => ({ warehouse: wName(r.warehouseId), stock: r.onHand, coverage: r.coverage })); metricIds = ['on_hand', 'coverage_days'];
    }
  }
  return { content, rows, columns, riskCards, metricIds, ruleIds, detailTitle: '受影响订单' };
}

export function buildAnalysisResponse(question, context, view, topic, asOf, selection, source = repository()) {
  const intent = selection?.focus || answerIntent(question);
  const subject = selection?.subject || (/ABC|分类/.test(question) ? 'abc' : /库存覆盖天数|覆盖天数|还能卖|可供/.test(question) ? 'coverage' : /何时|什么时候|补齐|补货/.test(question) ? 'arrival' : /优先级|为什么紧急/.test(question) ? 'priority' : 'standard');
  const warehouseIssue = warehouseAnalysisIssue(context.metric, subject, context.warehouseId);
  if (warehouseIssue) throw new Error(warehouseIssue);
  const response = topic === 'finance' ? financialResponse(context, intent, source,selection?.metrics)
    : topic === 'fulfillment' ? fulfillmentResponse(context, intent, view, source)
      : inventoryResponse(question, context, intent, view, asOf, subject, source);
  if (intent === 'method') {
    if(subject==='priority')response.content='紧急程度先看哪些订单会受影响，还有多少时间可以补货。';
    response.rows = []; response.riskCards = [];
  } else if (response.rows?.length) {
    const wantsRows = intent==='orders' || selection?.dimensions?.length ||
      /明细|清单|逐项|列出|列表|分别|分布|排名|哪些|哪几|按(?:商品|仓库|区域|类目|客户)/u.test(question);
    response.rowsPurpose=wantsRows?'result':'evidence';
  }
  const links = (response.links || []).map(l => ({ label: l.label, selection: { ...context, metric: l.metric, methods: applicableMethods([l.metric], context.methods) } }));
  // The dashboard deep link supports a SKU, but cannot preserve a category filter.
  if (!links.length && !response.riskCards?.length && !context.category) links.push({ label: '查看关联明细', selection: context });
  return presentAnswer({ kind: 'analysis', columns: [], hideChart: true, ...response, intent, methods: context.methods,
    rows: (response.rows || []).slice(0, 500), truncated: response.rows?.length > 500,
    warehouse:source.warehouse,
    scope: `${topic === 'inventory' && context.metric !== 'turnover_days' ? `库存快照 ${asOf}` : `${context.filters.start} 至 ${context.filters.end}`} · ${context.filters.region}${context.sku ? ' · ' + pName(context.sku) : ''}${context.category ? ' · ' + context.category + '类目' : ''}${context.warehouseId ? ' · ' + wName(context.warehouseId) : ''}`,
    asOf, context, operation: { links, asOf, context },
  });
}
