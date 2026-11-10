import { promptMessages } from '../../shared/prompt-templates.js';
import { PLANNING_CONTRACT_VERSION } from '../../shared/planning-contracts.ts';
import { AS_OF, DATA_START, products, warehouses, metrics, allowedDimensions, emptyPlan } from '../ask/catalog.js';
import {generationSettings} from '../ask/model-settings.js';
import { parsedTime, sensitiveQuestion } from '../ask/plan.js';
import { ruleInterpret } from '../ask/intent.js';
import { jsonModel } from '../ask/provider.js';
import { INITIAL_DEFAULTS, defaultsInput } from '../../shared/business-defaults.js';
import { assessInput } from './risk.ts';
import { validDraft } from './plan-schema.js';
import { operationCatalog,knownProposal } from './operation-catalog.js';
import { compileProposal,taskFromExecution } from './business-tasks.js';
import {DEFAULT_POLICY,metricGroup} from '../ask/policy.js';
import { confirmedSupply, mockSupplyTask } from './product-supply.js';
import { mentionedQuantities } from '../../shared/supply-quantities.js';
import { productMentions } from '../data/entities.js';
import { literalScope,requestCoverageIssues } from './request-coverage.js';
import { calculationMethods,methodsForMetrics } from '../../shared/calculation-methods.js';
import { explicitComparisonClaims } from './comparison-claims.js';
import { marginChoiceDraft } from './margin-choice.js';
import { answerIntent } from '../../shared/answer-presentation.js';
import {technicalNotice} from './run-notices.js';

export { validDraft };
const task = (goal,request,calls=[],skills=[]) => ({taskId:'t1',goal,request,calls,skills,dependsOn:[],bindings:[],evidence:[],unresolved:[]});
const businessWords=Object.values(metrics).flatMap(m=>[m.label,...(m.aliases||[])]).filter(Boolean);
const envelope = (tasks,risk,action='new_task') => ({contractVersion:PLANNING_CONTRACT_VERSION,understanding:{action,confidence:1,tasks,risk},reasoning:'按已识别的任务与完整条件执行。'});
export function inputRisk(question) {
  const risk=assessInput(question);
  return risk.level==='low'&&sensitiveQuestion(question)?{level:'high',category:'access-control',reason:'请求涉及敏感明细或越权操作。'}:risk;
}
// Explicit mock mode is an offline fixture provider. Real requests never use
// these keyword rules to decide a route or to rewrite the model's conditions.
export function mockExecutionDraft(input,defaults=INITIAL_DEFAULTS) {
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
  if(clauses.length>1){const tasks=clauses.flatMap(question=>mockExecutionDraft({question},defaults).understanding.tasks).map((t,i)=>({...t,taskId:'t'+(i+1)}));return envelope(tasks.every(t=>t.goal==='off_topic')?[task('off_topic',q)]:tasks,risk);}
  // The offline provider can exercise definition questions without a model connection.
  if(/(?:定义|公式|怎么算|怎么计算|如何计算|计算口径|分配规则|转售|审批|留的货.{0,8}卖)/u.test(q)
    && !/是多少|有多少|多少[元箱单]|查一下|重新计算|重算/u.test(q)){
    const rule={taskId:'t1',request:q,operation:'explain_rule',arguments:{topic:q}};
    return envelope([{...task('rule_consultation',q),businessTask:rule}],risk);
  }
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
  const remainingPlace=warehouses.reduce((v,w)=>v.replaceAll(w.name,'').replaceAll(w.region,''),q);
  const onlyStockScope=/^(?:请|帮我|查询|查看|查|看|当前|现在|最新|全部|区域|地区|的|\s)*(?:库存量?|合格库存)(?:有多少(?:箱)?|是多少(?:箱)?|数量|多少箱)?[？?。\s]*$/u.test(remainingPlace);
  const simpleStock=!onlyStockScope&&purpose==='result'&&mentionedQuantities(q).length&&!/类目汇总|总计|风险|缺口|缺货|覆盖|周转|怎么(?:定义|计算)|是什么|过半效期|呆滞|库龄|原因|相比|同比|环比|按月/.test(q)&&
    (mentions.length||skuCodes.length||/商品|未占用|占用|冻结|可售|实物/.test(q)||/[\p{Script=Han}A-Za-z]{2,}的?库存/u.test(q)&&!/^查?(?:当前|现在|全部|区域|华东|华北|西南|华南)?(?:的)?库存/.test(q));
  let t;
  if(orderIds.length||/查.*订单(?!占用)|订单.*(?:发货|进度)/.test(q)||follow&&prior.goal==='order_query'&&!simpleStock) {
    t=task('order_query',q,[{tool:'query_orders',input:{orderIds:orderIds.length?orderIds:follow?prior.calls[0].input.orderIds:[],asOf:parsedTime(q)?.end||null}}]);
  } else if(/^\d{10}(?:[\s,，、]+\d{10})*$/.test(q.trim())||/供给|商品供应|查询商品库存/.test(q)&&!/预警|风险|缺口|覆盖|分析/.test(q)&&(!['performance','attribution'].includes(purpose)||/(?:供给|供应)(?:情况|状态)(?:如何)?[？?。\s]*$/.test(q))||simpleStock||follow&&prior.goal==='product_query') {
    return envelope([mockSupplyTask(input,follow?prior.supply?.task:null)],risk,follow?(input.previous.status==='NEEDS_INPUT'?'answer_clarification':'continue_task'):'new_task');
  } else {
    const plan=onlyMethod&&oldPlan?structuredClone(oldPlan):ruleInterpret(queryText,follow||input.dashboard?oldPlan:null,defaults);
    if(!parsedTime(q)&&follow&&oldPlan?.time.start)plan.time={...oldPlan.time};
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
    // Existing uncovered conditions are carried by the business compiler, with their original provenance.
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
// Only offline fixtures interpret language locally. The model, preview and replay
// accept the same business proposal; execution parameters never cross that boundary.
export function mockDraft(input,defaults=INITIAL_DEFAULTS){
  const d=mockExecutionDraft(input,defaults);
  const from=input.previous?.runId&&{runId:input.previous.runId,taskId:input.previous.task.taskId};
  // Independently parsed clauses start with the same provisional ID. Keep the
  // ID assigned by the combined draft when projecting a rule or supply task.
  return {...d,understanding:{...d.understanding,tasks:d.understanding.tasks.map(t=>({
    ...taskFromExecution(t,d.understanding.action==='new_task'?undefined:from),taskId:t.taskId
  }))}};
}
export function plannerInput({input,skills,tools,defaults,policy=DEFAULT_POLICY,ragConfig},catalog=operationCatalog(skills,tools,policy,ragConfig)){
  const candidate=c=>c?{runId:c.runId,task:taskFromExecution(c.task),status:c.status,question:c.question||c.task.request,clarifications:c.clarifications?.map(v=>v.question)}:null;
  const recognized=Object.entries(metrics).filter(([id])=>policy.groups.includes(metricGroup(id)));
  const dash=input.dashboard?.plan;
  return {question:input.question,previous:candidate(input.previous),candidates:(input.candidates||[]).map(candidate),
    dashboard:dash?{metrics:dash.metrics,groupBy:dash.dimensions,period:dash.time,region:dash.filters.region,warehouse:dash.filters.warehouse,product:dash.filters.product,category:dash.filters.product_line,sales_cost:dash.methods.sales_cost}:null,
    asOf:AS_OF,dataStart:DATA_START,defaults:defaultsInput(defaults.values),defaultsVersion:defaults.version,
    ...(catalog.operations.some(o=>o.id==='explain_rule')?{ruleReferences:catalog.references}:{}),
    availableRegions:policy.regions,operations:catalog.operations.map(({id,description,outputs})=>({id,description,outputs})),
    metrics:Object.fromEntries(recognized.map(([id,m])=>[id,{label:m.label,aliases:m.aliases||[],domain:m.domain,groupBy:allowedDimensions[m.domain]}])),
    products:products.map(({id,name,line,aliases})=>({id,name,category:line,aliases})),warehouses:warehouses.filter(w=>!policy.regions||policy.regions.includes(w.region)),
    schema:catalog.schema};
}
export async function makePlan({input,skills,tools,config,signal,fetchImpl,prompt,defaults={values:INITIAL_DEFAULTS,version:'initial'},policy=DEFAULT_POLICY,ragConfig}){
  const risk=inputRisk(input.question), wrap=(tasks,action)=>envelope(tasks,risk,action);
  if(risk.level==='high')return {draft:wrap([task('safety',input.question,[],['risk-response'])]),inputRisk:risk};
  const catalog=operationCatalog(skills,tools,policy,ragConfig);
  const compile=proposal=>({proposal,draft:compileProposal(proposal,input,policy,ragConfig),inputRisk:risk});
  const boundary=reason=>compile(wrap([{taskId:'t1',request:input.question,operation:null,issue:'unclear_goal',reason}]));
  if(input.contextIssue)return boundary(input.contextIssue);
  if(!tools.some(t=>t.id==='risk-check'&&t.enabled))return compile(wrap([{taskId:'t1',request:input.question,operation:null,issue:'no_capability',reason:'工作区的发布检查当前未开放。'}]));
  try{
    const resumed=confirmedSupply(input);
    if(input.context?.supplyField&&!resumed?.length){input.contextIssue='这个选项已经失效，请从当前回答重新选择。';return boundary(input.contextIssue);}
    const chosen=!input.followUp&&!resumed?.length&&marginChoiceDraft(input);
    const from=input.previous?.runId&&{runId:input.previous.runId,taskId:input.previous.task.taskId};
    const preset=input.followUp?wrap([input.followUp.task],input.followUp.action||'continue_task'):
      resumed?.length?wrap(resumed,'answer_clarification'):chosen?wrap([taskFromExecution(chosen,from)],input.previous.status==='NEEDS_INPUT'?'answer_clarification':'continue_task'):
      config.provider==='mock'?mockDraft(input,defaults.values):null;
    if(preset){
      if(!catalog.validate(preset)){
        if(knownProposal(preset)){
          // Local, server-owned requests are checked against the live execution
          // permissions so an offline capability remains distinguishable from a model fault.
          return compile(preset);
        }
        throw Object.assign(new Error('业务任务不符合当前规划契约。'),{code:'INVALID_PLAN'});
      }
      return compile(preset);
    }
    const data=plannerInput({input,skills,tools,defaults,policy},catalog);
    let decision;
    const validate=proposal=>{
      if(!catalog.validate(proposal)){validate.errors=catalog.validate.errors;return false;}
      try{
        const candidate=compile(proposal),errors=requestCoverageIssues(input.question,candidate.draft);
        for(const [i,t] of candidate.draft.understanding.tasks.entries())
          for(const message of t.supply?.errors||[])errors.push({instancePath:'/understanding/tasks/'+i,message});
        if(errors.length){validate.errors=errors;return false;}
        decision=candidate;return true;
      }catch(e){if(e.code!=='INVALID_PLAN')throw e;validate.errors=[{message:e.message}];return false;}
    };
    const result=await jsonModel({config,signal,fetchImpl,...generationSettings.planner,validate,messages:promptMessages('planner',prompt,{input:data})});
    if(!result)throw Object.assign(new Error('两次规划都没有生成有效的业务任务。'),{code:'INVALID_PLAN'});
    return decision;
  }catch(e){
    if(signal?.aborted)throw e;
    return {inputRisk:risk,plan:null,planningErrorCode:technicalNotice(e),planningError:'Planner 未能完成：'+(e.name==='TypeError'?'处理请求时发生异常。':e.message)};
  }
}
