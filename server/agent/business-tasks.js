import {emptyPlan,metrics} from '../ask/catalog.js';
import {parsedTime} from '../ask/plan.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {fulfillmentMetrics} from '../../contracts/business-operations.js';
import {compileSupply} from './product-supply.js';
import {resolveProduct,resolvePlace} from './supply-catalog.js';
import {explicitComparisonClaims} from './comparison-claims.js';
import {literalScope} from './request-coverage.js';
import {ruleReferences} from '../ask/rule-knowledge.js';
import {recipes} from './operation-catalog.js';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';

export function businessProposal(tasks,risk,action='new_task'){
  return {contractVersion:PLANNING_CONTRACT_VERSION,understanding:{action,confidence:1,tasks,risk},reasoning:'按已识别的任务与完整条件执行。'};
}

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const path=(o,k)=>k.split('.').reduce((v,p)=>v?.[p],o);
const range=t=>t?.start&&t.end?(t.start===t.end?t.start:t.start+' 至 '+t.end):undefined;
const ref=c=>({runId:c.runId,taskId:c.task.taskId});
const validRef=(a,b)=>a&&b&&a.runId===b.runId&&a.taskId===b.taskId;
const fail=message=>{throw Object.assign(new Error(message),{code:'INVALID_PLAN'});};
const skeleton=(t,goal)=>({taskId:t.taskId,request:t.request,goal,calls:[],skills:[],evidence:[],unresolved:[],dependsOn:t.dependsOn||[],bindings:[],businessTask:t});
const analysisIds=id=>fulfillmentMetrics.includes(id)?'analyze_fulfillment':metrics[id]?.domain==='sales'?'analyze_profitability':'analyze_inventory';
const nonempty=v=>v!=null&&v!==''&&(!Array.isArray(v)||v.length);
const compact=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>nonempty(v)));
const keyPaths={period:'plan.time',region:'plan.filters.region',product:'plan.filters.product',warehouse:'plan.filters.warehouse',category:'plan.filters.product_line',sales_cost:'plan.methods.sales_cost',metrics:'plan.metrics',metric:'plan.metrics',groupBy:'plan.dimensions',orderIds:'orderIds',asOf:'asOf'};

// Project a server-owned query or published result into business arguments.
// Used for catalogue context and signed buttons; never accepts old model JSON.
export function taskFromExecution(task,sourceTask){
  if(task.operation!==undefined)return structuredClone(task);
  if(task.goal==='rule_consultation')return structuredClone(task.businessTask);
  if(task.supply)return structuredClone(task.supply.task);
  if(task.goal==='safety')return {taskId:task.taskId,request:task.request,operation:null,issue:'no_capability',reason:'此请求超出授权范围。'};
  const base={taskId:task.taskId,request:task.request,...(sourceTask?{sourceTask}:{})};
  if(['off_topic','unsupported'].includes(task.goal)){
    return {taskId:task.taskId,request:task.request,operation:null,issue:task.boundary||(task.goal==='off_topic'?'off_topic':'no_capability'),reason:task.unresolved[0]?.reason||'当前没有对应的经营查询能力。'};
  }
  const c=task.calls[0],p=c?.input.plan,s=task.calls.find(c=>c.input.scope)?.input.scope;
  if(task.goal==='metric_query'&&p?.intent==='refuse'){
    return {taskId:task.taskId,request:task.request,operation:null,issue:p?.intent==='refuse'?'no_capability':'unclear_goal',reason:p?.issue||'请说明想查看的业务指标。'};
  }
  const operation=task.goal==='order_query'?'lookup_orders':task.goal==='diagnosis'?'diagnose_margin':task.goal==='business_overview'?'business_overview':
    p?.analysis?analysisIds(p.analysis.metric):'summarize_metrics';
  let args;
  if(operation==='lookup_orders')args={orderIds:c.input.orderIds,...compact({asOf:c.input.asOf})};
  else{
    const filters=p?.filters||s||{},time=range(p?.time||s);
    args=compact({period:time,region:filters.region,product:filters.product,category:filters.product_line,warehouse:filters.warehouse,sales_cost:p?.methods.sales_cost||s?.sales_cost});
    if(operation==='summarize_metrics')Object.assign(args,{metrics:p.metrics},p.dimensions.length?{groupBy:p.dimensions}:{},p.intent!=='query'?{purpose:p.intent}:{});
    else if(p?.analysis&&!s)Object.assign(args,{metric:p.analysis.metric,focus:p.analysis.focus},p.analysis.subject!=='standard'?{subject:p.analysis.subject}:{},
      p.metrics.includes('gross_margin')&&p.metrics.includes('gross_profit')?{bothMarginMeasures:true}:{});
  }
  const evidence=[];
  for(const [key,field] of Object.entries(keyPaths)){
    if(!nonempty(args[key]))continue;
    const e=task.evidence.find(v=>v.field==='calls.0.input.'+field);
    if(e?.source==='user')evidence.push({field:key,source:'user',quote:e.quote});
    if(e?.source==='dashboard')evidence.push({field:key,source:'dashboard'});
    if(e?.source==='conversation'&&sourceTask)evidence.push({field:key,source:'conversation',sourceTask});
  }
  return {...base,operation,arguments:args,...(evidence.length?{evidence}:{}),...(task.unresolved.length?{uncovered:[...new Set(task.unresolved.map(e=>e.quote).filter(Boolean))]}:{})};
}

export function compileProposal(proposal,input,policy=DEFAULT_POLICY,ragConfig){
  const u=proposal.understanding,following=['continue_task','answer_clarification'].includes(u.action);
  const tasks=u.tasks.map(t=>{
    if(!input.question.includes(t.request))fail('业务任务必须引用本轮问题中的连续原文。');
    if(t.operation===null){
      const d=skeleton(t,t.issue==='off_topic'?'off_topic':'unsupported');d.boundary=t.issue;
      if(t.issue!=='off_topic')d.unresolved=[{field:'operation',quote:t.request,reason:t.reason}];return d;
    }
    if(!Object.hasOwn(recipes,t.operation))fail('所选业务操作没有可执行的处理器。');
    if(t.operation==='product_supply')return {...compileSupply(t,{input,policy,action:u.action,tasks:u.tasks}),businessTask:t};
    const previous=following?((input.candidates||[]).find(c=>c.task.taskId===t.taskId)||input.previous):null;
    if(t.sourceTask&&(!following||!validRef(t.sourceTask,previous&&ref(previous))))fail('条件引用的原任务不是当前会话的有效来源。');
    if(t.operation==='explain_rule'){
      const {topic,reference}=t.arguments;
      if(reference && !Object.hasOwn(ruleReferences(policy,ragConfig)[reference.kind]||{},reference.id))fail('规则引用未登记或不在当前工作区范围。');
      if(t.bindings?.length)fail('规则咨询必须使用当前可见的知识依据。');
      if(t.uncovered?.some(quote=>!t.request.includes(quote)))fail('未覆盖部分必须来自本轮原话。');
      for(const e of t.evidence||[]){
        if(!Object.hasOwn(t.arguments,e.field) || e.source==='user'&&!input.question.includes(e.quote)
          || e.source==='conversation'&&!validRef(e.sourceTask,previous&&ref(previous)) || e.source==='dashboard'&&!input.dashboard)
          fail('规则咨询的条件来源无效。');
      }
      const draft=skeleton(t,'rule_consultation');
      draft.calls=[{tool:'retrieve_rules',input:{question:t.request,topic,...(reference?{reference}:{})}}];
      return draft;
    }
    const a=t.arguments,op=t.operation,skill=recipes[op].skills?.[0];
    const d=skeleton(t,op==='lookup_orders'?'order_query':op==='diagnose_margin'?'diagnosis':op==='business_overview'?'business_overview':'metric_query');
    const p=emptyPlan(), pending=(field,reason,quote=t.request)=>d.unresolved.push({field,quote,reason});
    const priorLimits=previous?.task.businessTask?.uncovered||[];
    const carried=priorLimits.filter(quote=>{
      if(/(?:取消|去掉|跳过|忽略)(?:这些|之前的|原来的)?(?:限定|限制|筛选|条件)/u.test(t.request)||t.request.includes(quote)&&/取消|去掉|跳过/u.test(t.request))return false;
      const old=literalScope(quote),now=literalScope(t.request);
      return !(old.regions.length>1&&now.regions.length===1&&a.region===now.regions[0]||old.products.length>1&&now.products.length===1&&a.product);
    });
    const limits=[...new Set([...(t.uncovered||[]),...carried])];
    if(limits.length)d.businessTask={...t,uncovered:limits};
    for(const quote of limits){if(!t.request.includes(quote)&&!priorLimits.includes(quote))fail('未覆盖的条件必须引用本任务原文或原任务保留的限制。');pending('uncovered','当前无法按“'+quote+'”查询，请调整或明确取消这个限定。',quote);}
    const time=a.period||a.asOf;
    if(time){const parsed=parsedTime(time);if(parsed)p.time=parsed;else pending('period','请明确想查的日期或期间。');}
    if(a.region){const r=resolvePlace('region',a.region,policy);p.filters.region=r.value||null;if(r.issue)pending('region',r.issue.content);}
    if(a.warehouse){const w=resolvePlace('warehouse',a.warehouse,policy,p.filters.region);p.filters.warehouse=w.value||null;if(w.issue)pending('warehouse',w.issue.content);}
    if(a.product){const v=resolveProduct(a.product,0);p.filters.product=v.value||null;if(v.issue)pending('product',v.issue.content);}
    if(a.category)p.filters.product_line=a.category;
    if(a.sales_cost)p.methods.sales_cost=a.sales_cost;
    let scope;
    if(op==='lookup_orders')d.calls=[{tool:'query_orders',input:{orderIds:[...a.orderIds],asOf:p.time.end}}];
    else if(skill){
      p.metrics=['sales_amount','net_revenue','gross_profit','gross_margin'];p.domain='sales';
      scope={...p.time,region:p.filters.region,product:p.filters.product,product_line:p.filters.product_line,sales_cost:a.sales_cost||null};
      d.skills=[skill];d.calls=[{tool:'query_database',input:{plan:p}},{tool:op==='diagnose_margin'?'explain_margin_change':'scan_business_signals',input:{scope}}];
    }else{
      p.metrics=a.metrics||[a.metric];
      if(a.bothMarginMeasures){if(!['gross_margin','gross_profit'].includes(a.metric))fail('两种毛利口径只适用于毛利分析。');p.metrics=['gross_profit','gross_margin'];}
      p.domain=metrics[p.metrics[0]]?.domain||null;
      if(p.metrics.some(k=>metrics[k]?.domain!==p.domain))fail('不同业务域的指标必须分成独立任务。');
      p.dimensions=a.groupBy||[];p.intent=a.purpose&&a.purpose!=='result'?a.purpose:'query';
      if(op!=='summarize_metrics')p.analysis={metric:a.metric,focus:a.focus||'result',subject:a.subject||'standard'};
      d.calls=[{tool:p.analysis?'analyze_operations':'query_database',input:p.analysis?{plan:p,question:t.request}:{plan:p}}];
    }
    // Recognition confidence belongs to the business proposal; it is not a data filter.
    const seen=new Set();
    for(const e of t.evidence||[]){
      if(!Object.hasOwn(a,e.field)||seen.has(e.field))fail('条件来源重复或没有对应的业务参数：'+e.field);
      seen.add(e.field);
      if(e.source==='user'&&!input.question.includes(e.quote))fail('条件引用不在本轮原文中。');
      if(e.source==='conversation'&&(!following||!validRef(e.sourceTask,previous&&ref(previous))))fail('继承条件引用了无效的原任务。');
    }
    for(const [key,relative] of Object.entries(keyPaths)){
      if(!nonempty(a[key]))continue;
      const field='calls.0.input.'+relative,value=path(d,field);
      const entry=t.evidence?.find(e=>e.field===key),prior=previous?.task;
      const trusted=input.followUp?.task;
      const inherited=following&&previous&&(same(value,path(prior,field))||trusted&&same(a[key],trusted.arguments?.[key]));
      const dashboard=input.dashboard?.plan&&relative.startsWith('plan.')&&same(value,path(input.dashboard.plan,relative.slice(5)));
      const source=entry?.source||(inherited?'conversation':dashboard?'dashboard':'user');
      if(source==='conversation'&&!inherited)fail('继承的业务条件与原任务不符：'+key);
      if(source==='dashboard'&&!dashboard)fail('业务条件与选中的看板不符：'+key);
      // A sparse scope edit must not invent a current-turn metric citation.
      if(following&&previous&&!entry&&!inherited&&(key==='metrics'||key==='groupBy'))continue;
      const quote=entry?.quote||t.request;
      if(source==='user'&&['period','asOf'].includes(key)&&!same(parsedTime(quote),p.time)&&!quote.includes(a[key]))fail('日期不对应本轮原文。');
      const proof=source==='user'?{source,quote}:source==='conversation'?{source,taskId:previous.task.taskId}:{source};
      d.evidence.push({field,...proof});
      if(scope&&['period','region','product','category','sales_cost'].includes(key)){
        const names=key==='period'?['start','end']:[key==='category'?'product_line':key];
        for(const name of names)d.evidence.push({field:'calls.1.input.scope.'+name,...proof});
      }
    }
    for(const b of t.bindings||[]){
      const source=b.runId?input.historyResults?.get(b.runId+':'+b.taskId)?.plan.draft.businessTask:u.tasks.find(x=>x.taskId===b.taskId);
      const outputs=recipes[source?.operation]?.outputs;
      const output=outputs&&Object.hasOwn(outputs,b.output)&&outputs[b.output],target=keyPaths[b.field];
      if(!output||!target)fail('业务结果引用的来源或输出无效：'+b.output);
      const fields=b.field==='period'?['plan.time.start','plan.time.end']:[target];
      for(const name of fields)d.bindings.push({field:'calls.0.input.'+name,taskId:b.taskId,...(b.runId?{runId:b.runId}:{}),callIndex:0,path:output,mode:b.mode,quote:b.quote});
      if(scope)for(const name of b.field==='period'?['start','end']:['product','region'].includes(b.field)?[b.field]:[])d.bindings.push({...d.bindings.at(-1),field:'calls.1.input.scope.'+name});
    }
    const claims=explicitComparisonClaims(t.request);if(claims.length)d.comparisonClaims=claims;
    return d;
  });
  return {...proposal,understanding:{...u,tasks}};
}
