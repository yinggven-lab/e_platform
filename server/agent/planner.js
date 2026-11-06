import { promptMessages } from '../../shared/prompt-templates.js';
import { PLANNING_CONTRACT_VERSION } from '../../shared/planning-contracts.ts';
import { AS_OF, DATA_START, products, warehouses, metrics, allowedDimensions, emptyPlan } from '../ask/catalog.js';
import {generationSettings} from '../ask/model-settings.js';
import { planSchema, parsedTime, sensitiveQuestion, rulePlan, validAnalysisMetrics,validPlan } from '../ask/plan.js';
import { ruleInterpret } from '../ask/intent.js';
import { jsonModel } from '../ask/provider.js';
import { INITIAL_DEFAULTS, defaultsInput } from '../../shared/business-defaults.js';
import { assessInput } from './risk.ts';
import { draftSchema, hasEvidenceField, validDraft } from './plan-schema.js';
import { productMentions } from '../data/entities.js';
import { literalScope,requestCoverageIssues } from './request-coverage.js';
import { calculationMethods,methodsForMetrics } from '../../shared/calculation-methods.js';
import { referenceFields } from './dependencies.js';
import { evidenceRequirements } from './validator.ts';
import { explicitComparisonClaims } from './comparison-claims.js';
import { marginChoiceDraft } from './margin-choice.js';
import { answerIntent } from '../../shared/answer-presentation.js';

export { validDraft };
// Draft parameters describe missing/defaultable values before validation;
// registered Tools continue to require concrete execution parameters.
function draftTool({id,description,inputSchema}) {
  const schema=structuredClone(inputSchema);
  const nullable=s=>({anyOf:[s,{type:'null'}]});
  if(schema.properties.asOf)schema.properties.asOf=nullable(schema.properties.asOf);
  for(const key of ['orderIds','skuCodes'])if(schema.properties[key])schema.properties[key].minItems=0;
  if(schema.properties.scope)for(const key of ['start','end','sales_cost'])schema.properties.scope.properties[key]=nullable(schema.properties.scope.properties[key]);
  return {id,description,inputSchema:schema,resultReferences:referenceFields[id]||[]};
}
const task = (goal,request,calls=[],skills=[]) => ({taskId:'t1',goal,request,calls,skills,dependsOn:[],bindings:[],evidence:[],unresolved:[]});
const businessWords=Object.values(metrics).flatMap(m=>[m.label,...(m.aliases||[])]).filter(Boolean);
const envelope = (tasks,risk,action='new_task') => ({contractVersion:PLANNING_CONTRACT_VERSION,understanding:{action,confidence:1,tasks,risk},reasoning:'按已识别的任务与完整条件执行。'});
export function inputRisk(question) {
  const risk=assessInput(question);
  return risk.level==='low'&&sensitiveQuestion(question)?{level:'high',category:'access-control',reason:'请求涉及敏感明细或越权操作。'}:risk;
}
// Explicit mock mode is an offline fixture provider. Real requests never use
// these keyword rules to decide a route or to rewrite the model's conditions.
export function mockDraft(input,defaults=INITIAL_DEFAULTS) {
  const q=input.question,risk=inputRisk(q),prior=input.previous?.task;
  if(risk.level==='high')return envelope([task('safety',q,[],['risk-response'])],risk);
  if(/^(不查了|不查|取消|算了|结束查询|取消查询)[。！!\s]*$/.test(q))return envelope([],risk,'cancel');
  const clauses=q.split(/[；;]|[，,]?\s*(?:同时|另外|并且)/).flatMap(s=>{
    const parts=s.split(/[，,]|(?:以及|和|与)(?=(?:上月|本月|毛利|销售|库存|履约|查订单))/);
    // The offline fixture splits independently requested subjects; qualifiers
    // such as “截至昨天” or a same-scope list of metrics stay with their call.
    const topic=v=>/库存|供给|在途/.test(v)?'stock':/毛利|销售/.test(v)?'sales':/订单|履约/.test(v)?'orders':'';
    return parts.length>1&&parts.every(topic)&&new Set(parts.map(topic)).size>1?parts:[s];
  }).map(s=>s.trim()).filter(Boolean);
  if(clauses.length>1){const tasks=clauses.flatMap(question=>mockDraft({question},defaults).understanding.tasks).map((t,i)=>({...t,taskId:'t'+(i+1)}));return envelope(tasks.every(t=>t.goal==='off_topic')?[task('off_topic',q)]:tasks,risk);}
  const oldPlan=prior?.calls.find(c=>c.input.plan)?.input.plan||input.dashboard?.plan;
  const costs=literalScope(q).costs;
  const cost=costs.length===1?costs[0]:null;
  const label=cost&&calculationMethods.sales_cost.options[cost].label;
  const queryText=label?q.replace(new RegExp('(?:改按|改用|改为|换成|换用|按照|采用|使用|按|用)?'+label+'(?:口径)?(?:重新)?(?:计算|核算|统计|算)?','u'),'').trim():q;
  const onlyMethod=cost&&/^(?:那|再|请|这次|呢|一下|[，,。？?\s])*$/u.test(queryText);
  const edit=/^(改|换|只看|加上|同时|上月$|本月$|上季度$|当前$|销售额$|毛利率$|费用率$|那|继续|还是|按|去掉|取消区域)/.test(q);
  const orderIds=[...new Set(q.toUpperCase().match(/\b(?:HRXC|OUBWJ)\d+\b/g)||[])];
  const mentions=productMentions(q,products);
  const skuCodes=[...new Set([...(q.match(/\b\d{10}\b/g)||[]),...mentions.filter(m=>m.kind==='product').map(m=>m.candidates[0].id)])];
  // The offline planner has no language model. Recognise a positive business
  // subject or a real slot edit; a prior turn alone is not a business subject.
  const subject=orderIds.length||q.match(/\b\d{10}\b/g)||mentions.some(m=>m.text===q.trim())||businessWords.some(w=>q.includes(w))||
    /销售|销量|收入|毛利|利润|费用|库存|供给|供应|仓库|商品|订单|履约|采购|客户|经营|缺货|缺口|在途|效期|交付|交期|出库|入库|原料|指标|周转|滞销|(?:值得|需要).*关注|ABC|按时率|业务|口径/iu.test(q);
  const scopeEdit=(prior||input.dashboard||input.candidates?.length)&&(onlyMethod||/^(?:那|改为|改成|换成|只看|看看|按|去掉|取消|我选)?(?:华东|华南|华北|华中|西南|西北|东北|按月|类目|仓库|明细|这些|这笔|第二个|第一个)(?:区域?|呢)?[。？?]?$/.test(q)||
    !!parsedTime(q)&&/^(?:那|改为|改成|换成|只看|截止|截至)?[本上近这昨今去\d].{0,12}(?:[日天周月季年度]|昨天|今天)(?:呢)?[？?。]?$/.test(q));
  if(!prior&&(edit||scopeEdit)&&input.candidates?.length>1)return envelope([],risk,'select_task');
  const follow=!!prior&&(edit||scopeEdit||(prior.unresolved.length>0||input.previous.status==='NEEDS_INPUT')&&q.length<30||oldPlan?.analysis&&!/^(另外|新问题|这是一个独立)/.test(q));
  if(!subject&&!scopeEdit)return envelope([task('off_topic',q)],risk);
  const purpose=answerIntent(q);
  const simpleStock=purpose==='result'&&mentions.some(m=>m.kind!=='category')&&/库存/.test(q)&&!/类目|总计|合计|分布|按仓|各仓|在途|风险|覆盖|周转/.test(q)
    && (!mentions.every(m=>m.kind==='product')||!rulePlan(q,null,defaults).issue);
  let t;
  if(orderIds.length||/查.*订单|订单.*(?:发货|进度)/.test(q)||follow&&prior.goal==='order_query') {
    t=task('order_query',q,[{tool:'query_orders',input:{orderIds:orderIds.length?orderIds:follow?prior.calls[0].input.orderIds:[],asOf:parsedTime(q)?.end||null}}]);
  } else if(/^\d{10}(?:[\s,，、]+\d{10})*$/.test(q.trim())||/供给|商品供应|查询商品库存/.test(q)&&!/预警|风险|缺口|覆盖|分析/.test(q)&&(!['performance','attribution'].includes(purpose)||/(?:供给|供应)(?:情况|状态)(?:如何)?[？?。\s]*$/.test(q))||simpleStock||follow&&prior.goal==='product_query') {
    const w=warehouses.find(w=>q.includes(w.name)),region=['华东','华南','华北','西南','东北','西北','华中'].find(x=>q.includes(x));
    const old=follow&&prior.goal==='product_query'?prior.calls[0].input:{};
    t=task('product_query',q,[{tool:'query_product_supply',input:{skuCodes:skuCodes.length||mentions.length?skuCodes:old.skuCodes||[],asOf:parsedTime(q)?.end||old.asOf||null,region:region||w?.region||old.region||null,warehouseId:w?.id||(region?null:old.warehouseId)||null}}]);
    for(const m of mentions.filter(v=>v.kind!=='product'))t.unresolved.push({field:'calls.0.input.skuCodes',quote:m.text,reason:'需要确认要查询供给的具体商品。'});
  } else {
    const plan=onlyMethod&&oldPlan?structuredClone(oldPlan):ruleInterpret(queryText,follow||input.dashboard?oldPlan:null,defaults);
    if(!parsedTime(q)&&!follow&&!input.dashboard)plan.time={start:null,end:null};
    if(cost&&methodsForMetrics(plan.metrics).some(m=>m.id==='sales_cost'))plan.methods.sales_cost=cost;
    else if(cost)plan.issue='所选指标不使用成本口径，请明确要重算的指标。';
    else if(!follow&&!input.dashboard)plan.methods={};
    const overview=/值得.*关注|经营问题|经营异常|经营状况|优先处理/.test(q);
    const margin=/毛利/.test(q)&&purpose==='attribution'&&!(/明细|哪些商品|哪些产品/.test(q)&&oldPlan?.analysis);
    if(overview||margin){
      const finance={...plan,...emptyPlan(),domain:'sales',metrics:['sales_amount','net_revenue','gross_profit','gross_margin'],time:plan.time,filters:plan.filters,methods:plan.methods};
      const scope={...finance.time,region:finance.filters.region,product:finance.filters.product,product_line:finance.filters.product_line,sales_cost:finance.methods.sales_cost||null};
      t=task(overview?'business_overview':'diagnosis',q,[{tool:'query_database',input:{plan:finance}},{tool:overview?'scan_business_signals':'explain_margin_change',input:{scope}}],[overview?'business-overview':'margin-diagnosis']);
    }else t=task('metric_query',q,[{tool:plan.analysis?'analyze_operations':'query_database',input:plan.analysis?{question:q,plan}:{plan}}]);
    if(plan.issue&&/未能可靠识别|没有识别到|多个|单个地区|单个商品/.test(plan.issue))t.unresolved.push({field:'calls.0.input.plan.filters',quote:q,reason:plan.issue});
    if(follow&&prior.unresolved.length&&!skuCodes.length&&!['华东','华南','华北','西南'].some(r=>q.includes(r)))t.unresolved=structuredClone(prior.unresolved);
  }
  const action=follow?(input.previous.status==='NEEDS_INPUT'?'answer_clarification':'continue_task'):'new_task';
  if(follow)t.taskId=prior.taskId;
  for(const [i,c] of t.calls.entries()){
    const root=`calls.${i}.input`,p=c.input.plan;
    const values=p?{[root+'.plan.metrics']:p.metrics,[root+'.plan.time']:p.time,...Object.fromEntries(Object.entries(p.filters).map(([k,v])=>[root+'.plan.filters.'+k,v])),...Object.fromEntries(Object.entries(p.methods).map(([k,v])=>[root+'.plan.methods.'+k,v]))}:Object.fromEntries(Object.entries(c.input).map(([k,v])=>[root+'.'+k,v]));
    for(const [field,value]of Object.entries(values))if(value!=null&&!(Array.isArray(value)&&!value.length)&&!(value.start===null&&value.end===null)){
      const inherited=follow&&JSON.stringify(value)===JSON.stringify(field.split('.').reduce((v,k)=>v?.[k],prior));
      const fromDashboard=input.dashboard&&field.includes('.plan.')&&JSON.stringify(value)===JSON.stringify(field.split('.plan.')[1].split('.').reduce((v,k)=>v?.[k],input.dashboard.plan));
      t.evidence.push({field,source:inherited?'conversation':fromDashboard?'dashboard':'user',...(inherited?{taskId:prior.taskId}:fromDashboard?{}:{quote:q})});
    }
  }
  const claims=explicitComparisonClaims(t.request);
  if(claims.length)t.comparisonClaims=claims;
  // A same-scope request can ask for a sales total and an evaluation of
  // margin. Keep the independent total available while the metric is chosen.
  const combined=!follow&&t.goal==='metric_query'&&t.calls[0].input.plan.analysis&&
    /(?<!不含税|未税|净|不)((?:含税)?销售额|销售金额|销量|销售量)(?:和|与|、|以及)(毛利(?:额|率)?[^，,。！？!?]*)/u.exec(q);
  if(combined){
    const [,sales,margin]=combined,p=t.calls[0].input.plan;
    const sale=task('metric_query',sales,[{tool:'query_database',input:{plan:{...p,metrics:[/量/.test(sales)?'sales_qty':'sales_amount'],analysis:null,methods:{}}}}]);
    sale.evidence=t.evidence.filter(e=>!e.field.includes('.methods.')&&!e.field.endsWith('.metrics'));
    t.taskId='t2';t.request=margin;
    return envelope([sale,t],risk,action);
  }
  return envelope([t],risk,action);
}
export function plannerInput({input,skills,tools,defaults,policy}) {
  const recognition=Object.fromEntries(Object.entries(metrics).map(([id,m])=>[id,{label:m.label,aliases:m.aliases||[],domain:m.domain,definition:m.definition}]));
  return {question:input.question,candidates:input.candidates||[],previous:input.previous||null,dashboard:input.dashboard||null,asOf:AS_OF,dataStart:DATA_START,
    defaults:defaultsInput(defaults.values),defaultsVersion:defaults.version,policy,inputRisk:inputRisk(input.question),
    skills:skills.filter(s=>s.enabled&&s.availability.loadable).map(({id,description,requiredTools,allowedTools})=>({id,description,allowedTools:allowedTools.filter(id=>tools.some(t=>t.id===id&&t.enabled)),requiredTools:[...new Set([...requiredTools,...(evidenceRequirements[id]||[])])]})),
    tools:tools.filter(t=>t.enabled&&t.id!=='risk-check').map(draftTool),
    metrics:recognition,allowedDimensions,products:products.map(({id,name,line,aliases})=>({id,name,category:line,aliases})),warehouses,
    schema:draftSchema,querySchema:planSchema,
  };
}
export async function makePlan({input,skills,tools,config,signal,fetchImpl,prompt,defaults={values:INITIAL_DEFAULTS,version:'initial'},policy}) {
  const risk=inputRisk(input.question);
  if(risk.level==='high')return {draft:envelope([task('safety',input.question,[],['risk-response'])],risk),inputRisk:risk};
  if(input.contextIssue)return {draft:envelope([task('unsupported',input.question)],risk),inputRisk:risk};
  if(input.followUp)return {draft:envelope([input.followUp.task],risk,input.followUp.action||'continue_task'),inputRisk:risk};
  const chosen=marginChoiceDraft(input);
  if(chosen)return {draft:envelope([chosen],risk,input.previous.status==='NEEDS_INPUT'?'answer_clarification':'continue_task'),inputRisk:risk};
  if(config.provider==='mock')return {draft:mockDraft(input,defaults.values),inputRisk:risk};
  const data=plannerInput({input,skills,tools,defaults,policy});
  // Use the same two-attempt model budget for a structurally valid draft that
  // omits a selected Skill's prerequisites. This never adds or executes calls.
  const validate=draft=>{
    if(!validDraft(draft)){validate.errors=validDraft.errors;return false;}
    const errors=requestCoverageIssues(input.question,draft);
    for(const [index,task]of draft.understanding.tasks.entries()){
      task.evidence.forEach((e,i)=>{
        if(hasEvidenceField(task,e.field))return;
        const p=task.calls[Number(e.field.split('.')[1])]?.input.plan;
        // An unavailable calculation or invalid query belongs to the existing
        // business validator. Repair stray references on otherwise valid calls.
        if(p&&!validPlan(p))return;
        errors.push({instancePath:'/understanding/tasks/'+index+'/evidence/'+i+'/field',message:'来源必须指向本任务 calls 中真实存在的参数；期间引用 plan.time，数组引用整个字段。请修正参数路径，不要求用户重述已明确的条件。'});
      });
      if(!task.request.trim()||!input.question.includes(task.request))errors.push({instancePath:'/understanding/tasks/'+index+'/request',message:'request 必须是 input.question 的连续原文。追问时只写本轮提问，不能把历史问题与本轮修改拼在一起。继承的值保留在 calls 和 evidence。'});
      const provided=new Set(task.calls.map(c=>c.tool));
      for(const [i,c] of task.calls.entries())if(c.tool==='query_database'&&c.input.plan?.domain==='operations'){
        errors.push({instancePath:'/understanding/tasks/'+index+'/calls/'+i,message:'经营履约指标需要 analyze_operations，即使只是查数，仍须提供 analysis，focus=result，metric 为所问指标。不要向 query_database 提交 operations。'});
      }else if(c.tool==='analyze_operations'){
        if(!validAnalysisMetrics(c.input.plan))
          errors.push({instancePath:'/understanding/tasks/'+index+'/calls/'+i+'/input/plan',message:'分析工具每次诊断一个主指标。metrics 写为 [analysis.metric]；用户明确两种毛利口径都看时，允许同一次查询使用 [gross_profit,gross_margin]。domain 填该指标在 input.metrics 中的 domain；订单、出库等支撑证据由工具核对，不增列成第二个主指标。独立问题分别安排任务。'});
      }
      provided.add('risk-check');
      // Match Validator expansion: a Skill query's concrete metric list supplies
      // the retrieval input, so an explicit duplicate retrieval call is optional.
      if(task.calls.some(c=>Array.isArray(c.input.plan?.metrics)&&c.input.plan.metrics.length))provided.add('retrieve_metrics');
      const required=new Set(task.skills.flatMap(id=>data.skills.find(s=>s.id===id)?.requiredTools||[]));
      const missing=[...required].filter(id=>!provided.has(id));
      if(missing.length)errors.push({instancePath:'/understanding/tasks/'+index+'/calls',message:'任务 '+task.taskId+' 所选 Skill 的必需工具未安排：'+missing.join('、')+'。请在本任务 calls 中补齐完整工具参数；有完整查询指标时 retrieve_metrics 可由 Validator 展开，risk-check 由执行器统一执行。'});
    }
    validate.errors=errors;return !errors.length;
  };
  try{
    const draft=await jsonModel({config,signal,fetchImpl,...generationSettings.planner,validate,messages:promptMessages('planner',prompt,{input:data})});
    if(!draft)throw Object.assign(new Error('Planner 两次未返回契约内的 JSON。'),{code:'INVALID_PLAN'});
    return {draft,inputRisk:risk};
  }catch(e){if(signal?.aborted)throw e;return {draft:envelope([task('unsupported',input.question)],risk),inputRisk:risk,planningErrorCode:e.code==='INVALID_PLAN'?e.code:'MODEL_UNAVAILABLE',planningError:'Planner 未能完成：'+(e.name==='TypeError'?'模型连接失败。':e.message)};}
}
