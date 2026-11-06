import {emptyPlan} from '../ask/catalog.js';
import {previousPeriod} from '../../shared/dashboard-config.js';
import {metricComparison} from '../analytics/diagnosis.js';
import {scopeText} from '../ask/query.js';
import {salesMeasures,salesComparisonLead} from './sales-premise.js';

const ids=['gross_profit','gross_margin'];
const labels=['毛利额','毛利率','两个都看'];
const choiceQuestion='你想看毛利额（销售收入扣掉商品成本后剩多少钱），还是毛利率（每 100 元销售收入里有多少毛利）？';
const optionLabels=labels.map(label=>({label,question:label}));
const clean=s=>(s||'').replace(/[，,。！？!?？\s]/gu,'');
function namedFocus(s) {
  const requested=s.replace(/(?:不要|不用|不想|不需要|不)(?:看|查|问|算)?毛利(?:率|额|金额|总额)/gu,'');
  const rate=/毛利率|毛利百分比/.test(requested),amount=/毛利额|毛利金额|毛利总额|毛利(?:有|是)?多少钱/.test(requested);
  return amount&&rate?'both':rate?'gross_margin':amount?'gross_profit':null;
}
function slotChoice(q){
  // Recognize an answer to this choice only. A new scope, condition or
  // question must still go through the Planner with the previous task.
  const text=clean(q).replace(/^我(?:指的|说的)(?:毛利)?是/u,'')
    .replace(/^(?:那|请)?(?:我)?(?:主要|更)?(?:想要|想|要)?(?:先|只)?(?:看一下|了解一下|看看|看|查一下|查|了解|知道|关心|选)?(?:的是)?/u,'')
    .replace(/(?:就可以了?|就行了?|吧|呢)$/u,'');
  if(/^(?:(?:两个|两种|两者|两项|这两个)?都(?:想|要)?(?:看下|看一下|看看|看|查|要)|(?:全部|一起)(?:看|查)|两个|两者)$/u.test(text))return 'both';
  if(/^(?:前者|第一个|第一项|金额|毛利(?:总?额|金额)|毛利有?多少钱)$/u.test(text))return 'gross_profit';
  if(/^(?:后者|第二个|第二项|比率|比例|百分比|毛利(?:率|百分比))$/u.test(text))return 'gross_margin';
  if(/^(?:毛利(?:额|率)|金额|比率|比例)(?:和|与|及|、)(?:毛利(?:额|率)|金额|比率|比例)(?:都看|都要)?$/u.test(text)&&/(?:额)/u.test(text)&&/率|比例/u.test(text))return 'both';
  return null;
}
function selectedMetrics(focus){return focus==='both'?ids:[focus];}
const queriesMargin=task=>task?.calls?.some(c=>c.tool==='explain_margin_change'||c.input.plan?.metrics?.some(id=>ids.includes(id)));

// The question about a cause is input to the diagnosis. A document that
// could prove it is an output of that diagnosis, never a filter to invent.
export function resolveMarginSlots(task){
  if(!['diagnosis','metric_query'].includes(task.goal)||!task.unresolved.length)return;
  if(!queriesMargin(task))return;
  const diagnosis=task.calls.some(c=>c.tool==='explain_margin_change'||
    ids.includes(c.input.plan?.analysis?.metric)&&c.input.plan.analysis.focus==='attribution');
  const clauses=task.request.split(/[，,。！？!?；;\n]/u);
  const removed=[];
  task.unresolved=task.unresolved.filter(slot=>{
    const quote=slot.quote.trim(),clause=clauses.find(text=>text.includes(quote.replace(/[！？!?。]+$/u,'')));
    if(!quote||!task.request.includes(quote)||!clause)return true;
    // A named dimension or input path must be resolved independently. In
    // particular, "只看某供应商" and "按促销渠道" constrain the population.
    if(/筛选|供应商|渠道|地区|区域|客户|期间|日期|商品|仓库|成本口径|\b(?:filters|scope|bindings|supplier|channel|region|time|customer|sku)\b/iu.test(slot.field))return true;
    const choice=/毛利/u.test(quote)&&/毛利率/u.test(slot.reason)&&/毛利额/u.test(slot.reason)&&
      /指标|口径|类型|定义|metrics?|focus|毛利/iu.test(slot.field);
    const causalClause=/是否|是不是|还是|因为|有关|所致|导致|造成|引起|影响|归因|原因/u.test(clause);
    const supportedCause=/促销|折扣|降价|价格协议|采购(?:价|进价|成本|涨价)|进货价|进价/u.test(quote);
    const evidenceSlot=/证据|依据|凭证|归因|假设|原因|促销|采购|进价|evidence|hypothesis|cause|promotion|purchas/iu.test(slot.field);
    const filterRequest=/(?:仅(?:限|看|查)?|只(?:看|查|要)|限定|筛选|指定|分组|按)[^，。；！？]{0,16}(?:供应商|渠道|客户|采购|促销)|(?:供应商|渠道|客户)[^，。；！？]{0,8}(?:限定|筛选|除外)/u.test(task.request);
    const evidence=diagnosis&&causalClause&&supportedCause&&evidenceSlot&&!filterRequest&&
      !/列出|明细|预测|多少钱|多少元|逐笔|导出|查询采购|查看采购/u.test(clause);
    const salesAmbiguity=diagnosis&&!filterRequest&&salesMeasures(quote).length===2&&/销售额|销售金额/u.test(slot.reason)&&/销量|销售量|销售数量/u.test(slot.reason)&&/指|明确|区分|确认|歧义|选择|口径/u.test(slot.reason);
    if(!choice&&!evidence&&!salesAmbiguity)return true;
    removed.push(slot.reason);
    return false;
  });
  for(const c of task.calls)if(c.input.plan&&removed.includes(c.input.plan.issue))c.input.plan.issue='';
}
export function marginChoiceDraft(input) {
  const choice=slotChoice(input.question),prior=input.previous;
  const pending=prior?.status==='NEEDS_INPUT'&&prior.clarifications?.some(c=>c.fields.includes('margin_metric'));
  if(!choice||!queriesMargin(prior?.task)||!pending&&!(prior?.status==='SUCCESS'&&prior.marginFocus))return null;
  const t=structuredClone(prior.task);
  t.request=input.question;
  // The saved draft has already been scoped. Its citations now refer to the
  // previous task, except for the metric the person is choosing in this turn.
  t.evidence=t.evidence.map(e=>e.source==='default'?e:{field:e.field,source:'conversation',taskId:t.taskId});
  const picked=selectedMetrics(choice);
  for(const [i,c] of t.calls.entries()){
    const p=c.input.plan;
    if(!p||t.goal!=='metric_query')continue;
    const path='calls.'+i+'.input.plan.metrics';
    p.metrics=[...p.metrics.filter(id=>!ids.includes(id)),...picked];
    t.evidence=t.evidence.filter(e=>e.field!==path);
    t.evidence.push({field:path,source:'user',quote:input.question});
    if(p.analysis){p.analysis.metric=picked[0];p.metrics=picked;}
  }
  return t;
}
export function marginIntent(task,input,continuing) {
  if(!['metric_query','diagnosis'].includes(task.goal)||!queriesMargin(task))return {};
  const previous=continuing?input.previous:null;
  const request=input.marginRequest||task.request;
  const pending=previous?.clarifications?.some(c=>c.fields.includes('margin_metric'));
  const choice=(pending||previous?.marginFocus)&&slotChoice(request);
  const focus=choice||namedFocus(request)||previous?.marginFocus||
    (input.dashboard?.plan.metrics?.length===1&&ids.includes(input.dashboard.plan.metrics[0])?input.dashboard.plan.metrics[0]:null);
  const question=choice||previous?.status==='NEEDS_INPUT'&&!request.includes('毛利')?previous.marginQuestion||previous.question:request;
  return {marginQuestion:question,marginFocus:focus||null,salesPremiseShown:!!(choice&&previous?.salesPremiseShown),needsMarginChoice:!focus&&/毛利/u.test(question)};
}
export function pendingMargin(task,scope,question){
  const measures=salesMeasures(question);
  if(!measures.length||/同比|环比|预算|目标|比上月|比去年|比上个?月|去年同期/.test(question))return {question:choiceQuestion,choices:optionLabels,steps:[]};
  const base={...emptyPlan(),domain:'sales',metrics:measures,time:{start:scope.start,end:scope.end},
    filters:{...emptyPlan().filters,product:scope.product,product_line:scope.product_line,region:scope.region}};
  const prior=previousPeriod(base.time);
  const inputs=[{capabilityId:'retrieve_metrics',input:{question:task.request,metricIds:base.metrics,methods:{}}},{capabilityId:'query_database',input:{plan:base}}];
  if(prior)inputs.push({capabilityId:'query_database',input:{plan:{...base,time:{start:prior.start,end:prior.end}}}});
  const steps=inputs.map((entry,i)=>({...entry,type:'tool',taskId:task.taskId,stepId:task.taskId+':p'+(i+1),dependsOn:[]}));
  return {question:choiceQuestion,choices:optionLabels,steps};
}
export async function clarifyMarginWithSales(plan,call,result){
  const [semantic,current,prior]=plan.steps;
  const {sources,definitions}=await call(semantic.capabilityId,semantic.input);
  const now=await call(current.capabilityId,current.input);
  const before=prior?await call(prior.capabilityId,prior.input):null;
  const comparisons=current.input.plan.metrics.map(id=>metricComparison(id,now.totals[id]??null,before?.totals[id]??null,plan.scope,prior?.input.plan.time||null));
  const queryEvidence=[{label:definitions.map(d=>d.label).join('和'),tables:now.tables,sql:now.sql,parameterSets:[now.params,...(before?[before.params]:[])]}];
  result.content=[salesComparisonLead(comparisons,current.input.plan.metrics,plan.marginQuestion),result.content].filter(Boolean).join('\n\n');
  Object.assign(result.presentation.answer,{content:result.content,comparisons,scope:scopeText(current.input.plan),sources,definitions,queryEvidence,tables:now.tables,warehouse:now.warehouse});
  return result;
}
