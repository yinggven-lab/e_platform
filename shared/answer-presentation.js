import { explainMetric, rules } from './metrics.js';
import {emptyRecords} from './query-outcomes.js';

// Shared by the offline interpreter and literal coverage checks. The model
// still chooses the purpose for expressions that do not have an explicit cue.
export function explicitAnswerIntent(question) {
  // Excluded explanations or comparisons should never veto the requested one.
  question=question.replace(/(?:不需要|无需|不用|不要|别|不想)[^，,。；;！？!?]*?(?=只需要|只要|只想|只[看查问]|[，,。；;！？!?]|$)/gu,'');
  if (/如何计算|怎么计算|怎么算|计算公式|口径(?:是什么|如何|说明|[？?。\s]*$)|如何判断|怎么判断|判断规则|优先级|为什么紧急/.test(question)) return 'method';
  if (/原因|归因|为什么|为何|为啥|怎么回事|贡献|造成|导致|所致|诊断|主要来自|拖累/.test(question)) return 'attribution';
  if (/调拨|如果|假如|怎么办|措施/.test(question)) return 'action';
  if (/预计损失|风险金额|损失|报损/.test(question)) return 'loss';
  if (/哪些订单|哪些客户|受影响|补货|补齐/.test(question)) return 'orders';
  if (/表现|走势|趋势|变化|变动|怎么样|怎样|如何|好不好|变好了|改善|恶化|对比|相比|增长率|增幅|降幅|涨跌|涨了|降了|上升|下降|上涨|下跌|情况(?:[？?。\s]*$)/.test(question)) return 'performance';
  return null;
}
export const answerIntent = question => explicitAnswerIntent(question) || 'result';

// Every answer has one conclusion. Details supply evidence, not a second summary.
// Explanations are stored with the answer so a later rules change cannot relabel old numbers.
export function presentAnswer({ metricIds = [], ruleIds = [], methods = {}, intent = 'result', ...answer }) {
  const definitions = [...new Set(metricIds)].map(id => explainMetric(id, methods)).filter(Boolean);
  const selectedRules = [...new Set(ruleIds)].map(id => rules[id]).filter(Boolean);
  return { ...answer, intent, definitions, rules: selectedRules, hideTotals: true,
    explanationOpen: intent === 'method', explanationVersion: 'answer-v3' };
}

const format = (value, unit) => `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value)}${unit}`;
const missingMetric=column=>column.label+(column.unit==='%'?'没有足够的有效数据可计算比率':'取数不完整，无法给出数值');
function changeInMetric(column, current, previous) {
  if(!Number.isFinite(current))return missingMetric(column);
  const value=column.label+'为 '+format(current,column.unit);
  if(!Number.isFinite(previous))return value+'，缺少可比的前期数据';
  const delta=current-previous;
  if(Math.abs(delta)<0.005)return value+'，与前期基本持平';
  return value+'，较前期'+(delta>0?'上升 ':'下降 ')+format(Math.abs(delta),column.unit==='%'?' 个百分点':' '+column.unit);
}

function salesExplanation(effects,delta) {
  if(!effects || Math.abs(delta)<0.005)return '';
  const drivers=[
    {value:effects.volume,text:'销量从 '+format(effects.priorQty,' 箱')+'变为 '+format(effects.currentQty,' 箱')},
    {value:effects.priceMix,text:'平均每箱销售额从 '+format(effects.priorPrice,' 元')+'变为 '+format(effects.currentPrice,' 元')},
  ].filter(d=>Math.sign(d.value)===Math.sign(delta)&&Math.abs(d.value)>=0.005).sort((a,b)=>Math.abs(b.value)-Math.abs(a.value));
  if(!drivers.length)return '';
  const main=drivers[0];
  return main.text+'，这是销售额'+(delta>0?'增加':'减少')+'的主要影响，约'+format(Math.abs(main.value),' 元')+'。';
}

function groupedResult(result,plan,numeric){
  if(plan.dimensions.length!==1||numeric.length!==1||result.truncated)return '';
  const dimension=plan.dimensions[0],column=numeric[0];
  if(!Number.isFinite(result.totals[column.key]) || result.rows.some(r=>!Number.isFinite(r[column.key])))return '';
  const groups=result.rows.filter(r=>r[dimension]!=null&&Number.isFinite(r[column.key])).sort((a,b)=>b[column.key]-a[column.key]);
  if(!groups.length)return '';
  const name=id=>result.columns.find(c=>c.key===id)?.label||id;
  const top=groups[0],last=groups.at(-1),value=r=>format(r[column.key],column.unit);
  const lead='按'+name(dimension)+'看'+column.label+'，';
  if(top===last)return lead+top[dimension]+'为 '+value(top)+'。';
  if(value(top)===value(last))return lead+'有数据的各组均为 '+value(top)+'。';
  return lead+top[dimension]+'最高（'+value(top)+'），'+last[dimension]+'最低（'+value(last)+'）。';
}

export function presentQueryResult(result, plan, {correctPremise=false,summaryMetrics=plan.metrics}={}) {
  const numeric = result.columns.filter(c => c.type === 'number' && summaryMetrics.includes(c.key));
  const compare=plan.intent==='performance'||plan.intent==='attribution';
  const summary = numeric.map(c => compare?changeInMetric(c,result.totals[c.key],result.previousTotals?.[c.key]):
    !Number.isFinite(result.totals[c.key]) ? missingMetric(c) : `${c.label}为 ${format(result.totals[c.key], c.unit)}`).join('，');
  let content=(plan.dimensions.length?'整体':'')+summary+'。';
  if(!compare&&plan.dimensions.length)content=groupedResult(result,plan,numeric)||content;
  if(plan.dimensions.length){
    const gaps=result.rows.filter(row=>numeric.some(c=>!Number.isFinite(row[c.key])));
    if(gaps.length)content+=' 未取得完整数值的分组：'+gaps.slice(0,4).map(r=>plan.dimensions.map(k=>r[k]).join(' / ')).join('、')+(gaps.length>4?'等 '+gaps.length+' 组':'')+'。';
  }
  if(plan.intent==='attribution' && result.rows.length) {
    const delta=result.totals.sales_amount-result.previousTotals?.sales_amount;
    const cause=summaryMetrics.includes('sales_amount')?salesExplanation(result.salesEffects,delta):'';
    const unknown=cause?'具体是哪项业务活动造成的，仅凭销售记录还不知道。':'仅凭这些汇总数据，还不知道变化的具体原因。';
    content=(correctPremise?'实际查到的':'')+content+'\n\n'+cause+unknown;
  }
  return presentAnswer({
    ...result,kind:numeric.some(c=>Number.isFinite(result.totals[c.key]) || result.rows.some(r=>Number.isFinite(r[c.key])))?'result':'no_data',
    emptyResult:!result.rows.length&&!result.missingData,
    metricIds: plan.metrics, methods: plan.methods,intent:compare?plan.intent:'result',
    content: result.rows.length ? content : result.missingData ||
      emptyRecords+'所选范围的'+(numeric.map(c=>c.label).join('、')||'指标')+'没有可返回的数值。',
    hideChart: !plan.dimensions.length, detailTitle: '分组明细',
  });
}
