import {allowedDimensions,emptyPlan,metrics,products,warehouses} from '../ask/catalog.js';
import {methodsForMetrics} from '../../shared/calculation-methods.js';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {validateConfiguredPlan} from './planning-service.js';
import {compileProposal,taskFromExecution} from './business-tasks.js';
import {operationCatalog} from './operation-catalog.js';
import {plannerCatalog} from './planner-config.js';
import {inputRisk} from './planner.js';
import {businessPeriod} from './business-scope.js';
import {supplyOverview} from '../../shared/supply-quantities.js';

const finite=Number.isFinite;
const goalFor={query_database:'metric_query',analyze_operations:'metric_query',query_product_supply:'product_query',query_orders:'order_query'};
const focus=p=>p.analysis?.focus||({query:'result'}[p.intent]||p.intent);
const comparable=(o,id)=>finite(o.previousTotals?.[id])||o.comparableMetrics?.includes(id);
const direction=(o,id)=>finite(o.totals?.[id])&&finite(o.previousTotals?.[id])?Math.sign(Math.round((o.totals[id]-o.previousTotals[id])*100)):0;
const peers={gross_margin:'gross_profit',gross_profit:'gross_margin',sales_amount:'sales_qty',sales_qty:'sales_amount',
  net_revenue:'gross_profit',expense_ratio:'expense',expense:'expense_ratio',revenue:'expense_ratio',on_hand:'in_transit',in_transit:'on_hand'};
const groupNames={product_line:'类目',product:'商品',region:'区域',warehouse:'仓库'};
const noScope={region:null,warehouse:null,product:null,product_line:null};

// A follow-up is one executable change from an observed result. Nothing here
// parses the original question to build a new set of dates or filters.
function metricCall(base,id,{purpose='result',dimensions=[],analysis=false,subject='standard'}={}){
  const p={...emptyPlan(),time:{...base.time},filters:{...base.filters},domain:metrics[id].domain,metrics:[id],dimensions,
    methods:Object.fromEntries(methodsForMetrics([id]).filter(m=>base.methods[m.id]).map(m=>[m.id,base.methods[m.id]])),
    ...(analysis?{analysis:{metric:id,focus:purpose,subject}}:{intent:purpose==='result'?'query':purpose})};
  return {tool:analysis?'analyze_operations':'query_database',input:{plan:p}};
}
function eligibleGroup(base,dim){
  const f=base.filters;
  if(base.dimensions.some(d=>['sku','product'].includes(d))&&['product','product_line'].includes(dim)||base.dimensions.includes('warehouse')&&dim==='region')return false;
  if(dim==='warehouse'&&warehouses.filter(w=>!f.region||w.region===f.region).length<2)return false;
  return allowedDimensions[base.domain]?.includes(dim)&&!base.dimensions.includes(dim)&&
    !({product_line:f.product_line||f.product,product:f.product,region:f.region||f.warehouse,warehouse:f.warehouse}[dim]);
}
function* metricOptions(base,o,id){
  const label=metrics[id].label,stage=focus(base),value=o.totals?.[id];
  const option=(dir,question,options,metric=id)=>({direction:dir,label:question,call:metricCall(base,metric,options)});
  const analyze=!!base.analysis;
  if(id==='fulfillment'||id==='average_cycle'||id==='overdue_orders'){
    const counts=o.orderCounts||{};
    if(counts.late>0 && !(id==='fulfillment'&&stage==='orders'))
      yield option('exceptions','哪些订单没能按时发货？',{analysis:true,purpose:'orders'},'fulfillment');
    if(id==='fulfillment'&&direction(o,id)&&stage!=='attribution')
      yield option('drivers','履约率为什么'+(direction(o,id)>0?'上升':'下降')+'？',{analysis:true,purpose:'attribution'});
    if(stage==='result'&&finite(value)&&comparable(o,id))
      yield option('compare','对比前期的'+label,{analysis:true,purpose:'performance'});
    if(id!=='average_cycle'&&counts.completed>0)
      yield option('related','已完成订单的平均履约周期是几天？',{analysis:true},'average_cycle');
    else if(id!=='fulfillment'&&counts.due>0)
      yield option('related','这批订单的履约率是多少？',{analysis:true},'fulfillment');
    return;
  }
  if(id==='shortage_skus'){
    const affected=o.riskCards?.filter(r=>r.affectedCount>0)||[];
    if(affected.length && stage!=='orders')yield option('exceptions','哪些订单存在交付缺口？',{analysis:true,purpose:'orders'});
    if(affected.some(r=>r.orders?.some(order=>order.expectedAt)))yield option('recovery','已确认的补货什么时候能补齐订单？',{analysis:true,purpose:'orders',subject:'arrival'});
    if(o.riskCards?.length&&base.analysis?.subject!=='coverage')yield option('related','现有库存还能覆盖几天？',{analysis:true,subject:'coverage'});
    return;
  }
  if(['turnover_days','half_life_cost','slow_stock_cost'].includes(id)){
    if(o.rows?.length&&o.rowsPurpose!=='result')yield option('breakdown','查看'+label+'的'+(id==='turnover_days'?'商品':'批次')+'明细',{analysis:true});
    return;
  }
  if(!finite(value))return;
  if(stage==='result'&&!base.dimensions.length&&comparable(o,id))
    yield option('compare',label+'和前期相比有什么变化？',{analysis:analyze,purpose:'performance'});
  if(stage!=='attribution'&&direction(o,id)&&['gross_margin','gross_profit','sales_amount'].includes(id))
    yield option('drivers',label+'为什么'+(direction(o,id)>0?'上升':'下降')+'？',{analysis:id!=='sales_amount',purpose:'attribution'});
  const dim=!(o.sourceRows<2)&&(base.domain==='inventory'?['warehouse','product_line','product','region']:['product_line','product','region']).find(d=>eligibleGroup(base,d));
  if(dim)yield option('breakdown','按'+groupNames[dim]+'看'+label,{dimensions:[...base.dimensions,dim]});
  const peer=peers[id];
  if(peer&&!base.metrics.includes(peer))yield option('related','本期'+metrics[peer].label+'是多少？',{dimensions:base.dimensions},peer);
}
function* optionsFor(t){
  const calls=t.plan.draft.calls,margin=t.plan.marginFocus;
  const diagnosis=calls.findIndex(c=>c.tool==='explain_margin_change');
  if(diagnosis>=0){
    const s=calls[diagnosis].input.scope,stats=t.outputs[diagnosis]?.comparisons||[];
    const base={...emptyPlan(),domain:'sales',filters:{...noScope,region:s.region,product:s.product,product_line:s.product_line},time:{start:s.start,end:s.end},methods:{sales_cost:s.sales_cost},intent:'attribution',
      metrics:margin==='both'?['gross_profit','gross_margin']:[margin||'gross_margin']};
    const o={totals:Object.fromEntries(stats.map(c=>[c.metric,c.current])),previousTotals:Object.fromEntries(stats.map(c=>[c.metric,c.previous]))};
    for(const id of base.metrics)yield* metricOptions(base,o,id);
    return;
  }
  for(const [i,c] of calls.entries()){
    const o=t.outputs[i];if(!o)continue;
    const base=c.input.plan;
    if(base){
      for(const id of base.analysis?[base.analysis.metric]:base.metrics)yield* metricOptions(base,o,id);
    }else if(c.tool==='scan_business_signals'){
      const s=c.input.scope;
      const signals=o.signals.filter(v=>finite(v.value)).sort((a,b)=>({bad:2,warn:1,normal:0}[b.status]-{bad:2,warn:1,normal:0}[a.status]));
      for(const v of signals){
        const time={start:v.time==='snapshot'?s.end:s.start,end:s.end},metric=v.id;
        const b={...emptyPlan(),time,filters:{...noScope,region:s.region},methods:{sales_cost:s.sales_cost}};
        const supportsDrivers=['gross_profit','gross_margin','fulfillment'].includes(metric);
        if(supportsDrivers&&finite(v.before)&&Math.abs(v.value-v.before)>=.005)
          yield {direction:'drivers',label:metrics[metric].label+'为什么'+(v.value>v.before?'上升':'下降')+'？',call:metricCall(b,metric,{analysis:true,purpose:'attribution'})};
        if(metric==='fulfillment'&&v.value<100)yield {direction:'exceptions',label:'哪些订单没能按时发货？',call:metricCall(b,metric,{analysis:true,purpose:'orders'})};
        if(['net_revenue','gross_profit','gross_margin'].includes(metric))yield {direction:'breakdown',label:'按类目看'+metrics[metric].label,call:metricCall(b,metric,{dimensions:['product_line']})};
        if(metric==='shortage_skus'&&v.value>0)yield {direction:'risk',label:'哪些商品有缺货风险？',call:metricCall(b,metric,{analysis:true})};
      }
    }else if(c.tool==='query_orders'){
      // Supply has warehouse (not order) grain. Keep the date and every SKU
      // from that warehouse; prioritize the warehouse with the largest backlog.
      const found=o.orders.filter(r=>r.status==='found');
      for(const w of warehouses.map(w=>({...w,lines:found.filter(r=>r.warehouseId===w.id).flatMap(r=>r.rows)})).filter(w=>w.lines.length)
        .sort((a,b)=>b.lines.reduce((n,l)=>n+l.pending,0)-a.lines.reduce((n,l)=>n+l.pending,0))){
        const skuCodes=[...new Set(w.lines.map(l=>l.sku))];
        yield {direction:'related',label:'查看'+w.name+'这些订单商品的供给',call:{tool:'query_product_supply',input:{skuCodes,asOf:o.asOf,region:w.region,warehouseId:w.id}}};
      }
    }else if(c.tool==='query_product_supply'){
      const items=o.products.filter(p=>p.status==='found');
      if(items.length===1){
        const f={...noScope,product:items[0].sku,region:c.input.region,warehouse:c.input.warehouseId};
        const b={...emptyPlan(),time:{start:o.asOf,end:o.asOf},filters:f,domain:'inventory'};
        yield {direction:'risk',label:'这款商品有缺货风险吗？',call:metricCall(b,'shortage_skus',{analysis:true})};
        if(items[0].warehouses.some(w=>w.reserved>0))yield {direction:'coverage',label:'这款商品的库存还能覆盖几天？',call:metricCall(b,'shortage_skus',{analysis:true,subject:'coverage'})};
      }
    }
  }
}

function signature(call,detail=false){
  const p=call.input.plan;
  return p?JSON.stringify([p.metrics.slice().sort(),p.dimensions.slice().sort(),p.time.start,p.time.end,...Object.keys(noScope).map(k=>p.filters[k]),p.methods.sales_cost,focus(p),p.analysis?.subject||'standard',!!(p.analysis&&detail)]):
    JSON.stringify([call.tool,call.input]);
}
function answeredQueries(t){
  const keys=[];
  const margin=t.plan.draft.calls.find(c=>c.tool==='explain_margin_change')?.input.scope;
  if(margin){
    const base={time:{start:margin.start,end:margin.end},filters:{...noScope,region:margin.region,product:margin.product,product_line:margin.product_line},methods:{sales_cost:margin.sales_cost}};
    const shown=t.plan.marginFocus==='both'?['gross_margin','gross_profit']:[t.plan.marginFocus||'gross_margin'];
    return shown.flatMap(id=>['attribution','performance','result'].map(purpose=>signature(metricCall(base,id,{purpose,analysis:true}))));
  }
  for(const [i,c] of t.plan.draft.calls.entries()){
    const p=c.input.plan;
    if(!p){keys.push(signature(c));continue;}
    const purpose=focus(p);
    for(const id of p.metrics){
      const modes=purpose==='attribution'?['attribution','performance','result']:purpose==='performance'?['performance','result']:[purpose];
      for(const mode of modes){
        const q=metricCall(p,id,{purpose:mode,dimensions:p.dimensions,analysis:!!p.analysis,subject:p.analysis?.subject});
        keys.push(signature(q));
        if(t.outputs[i]?.rowsPurpose==='result')keys.push(signature(q,true));
      }
    }
  }
  return keys;
}
function bind(t,proposal,runId){
  const call=structuredClone(proposal.call),p=call.input.plan;
  const range=p?.time,origin=t.plan.marginQuestion||t.request;
  const when=range?businessPeriod(range,{question:origin,metricIds:p.metrics}):'';
  const f=p?.filters||{},where=warehouses.find(w=>w.id===f.warehouse)?.name||f.region,
    product=products.find(v=>v.id===f.product)?.name||(f.product_line?f.product_line+'类目':'');
  const scope=[when,where,product].filter(Boolean).join('、');
  const question=(scope?'沿用'+scope+'的范围，':'')+proposal.label;
  if(call.tool==='analyze_operations')call.input.question=question;
  const fields=p?{'plan.time':p.time,...Object.fromEntries(Object.entries(p.filters).map(([k,v])=>['plan.filters.'+k,v])),
    ...Object.fromEntries(Object.entries(p.methods).map(([k,v])=>['plan.methods.'+k,v]))}:call.input;
  const task={taskId:t.taskId,request:question,goal:goalFor[call.tool],calls:[call],skills:[],dependsOn:[],bindings:[],unresolved:[],
    evidence:Object.keys(fields).filter(k=>fields[k]!=null).map(k=>({field:'calls.0.input.'+k,source:'conversation',taskId:t.taskId}))};
  if(call.tool==='query_product_supply'){
    const sourceTask={runId,taskId:t.taskId};
    const {skuCodes,warehouseId,region,asOf}=call.input;
    task.supply={sourceTask,task:{taskId:t.taskId,request:question,operation:'product_supply',sourceTask,
      arguments:{products:skuCodes,warehouse:warehouses.find(w=>w.id===warehouseId).name,region,asOf,quantities:supplyOverview}}};
  }
  return {direction:proposal.direction,label:proposal.label,scope,task:taskFromExecution(task,{runId,taskId:t.taskId})};
}
export function canOffer(t,a,env){
  const {settings,skills,tools,defaults,policy}=env,question=a.task.request,risk=inputRisk(question);
  if(risk.level!=='low')return false;
  const previous={runId:env.run.id,task:t.plan.draft,question:t.request,status:t.status,marginFocus:t.plan.marginFocus};
  const action=a.action||'continue_task';
  const input=action==='new_task'?{question}:{question,previous,candidates:[previous],followUp:a};
  const proposal={contractVersion:PLANNING_CONTRACT_VERSION,reasoning:'核对推荐问题能否执行。',understanding:{action,confidence:1,risk,tasks:[a.task]}};
  const allowed=plannerCatalog(settings,skills,tools);
  if(!operationCatalog(allowed.skills,allowed.tools,policy,env.ragConfig).validate(proposal))return false;
  let draft;try{draft=compileProposal(proposal,input,policy,env.ragConfig);}catch(e){if(e.code==='INVALID_PLAN')return false;throw e;}
  if(draft.understanding.tasks.some(v=>v.supply?.errors?.length))return false;
  const decision={inputRisk:risk,proposal,draft};
  const issues=validateConfiguredPlan(decision,settings,skills,tools,{defaults,policy,input});
  if(issues.length||decision.plan.disposition!=='execute'&&!(action==='new_task'&&a.task.operation==='lookup_orders'&&decision.plan.clarifications.some(c=>c.fields.includes('orderIds'))))return false;
  return true;
}
// Pick at most one per analytical direction across the whole answer. Preserve
// the other branches of compound questions and keep execution inputs server-side.
export function publishFollowUps(results,env){
  const tasks=results.filter(t=>t.status==='SUCCESS'&&t.plan.route!=='off_topic'&&t.presentation?.answer);
  for(const t of tasks){
    const prev=env.input.previous;
    const parent=env.run.plan.understanding.action==='continue_task'&&prev?.task.taskId===t.taskId&&
      env.input.historyResults.get(prev.runId+':'+t.taskId);
    t.answeredQueries=[...new Set([...(parent?.answeredQueries||[]),...answeredQueries(t)])].slice(-40);
  }
  const used=new Set(tasks.flatMap(t=>t.answeredQueries));
  const directions=new Set(),suggestions=[];
  const queues=tasks.map(t=>({t,options:[...optionsFor(t)]}));
  while(suggestions.length<3&&queues.some(q=>q.options.length)){
    for(const {t,options} of queues){
      while(options.length){
        const proposal=options.shift(),detail=proposal.label.endsWith('明细');
        if(directions.has(proposal.direction)||used.has(signature(proposal.call,detail)))continue;
        const a=bind(t,proposal,env.run.id);
        if(!canOffer(t,a,env))continue;
        const target=signature(proposal.call,detail);
        if(used.has(target))continue;
        (t.followUps??=[]).push(a);directions.add(a.direction);used.add(target);
        const context={kind:'agent',runId:env.run.id,taskId:t.taskId,followUp:a.direction};
        suggestions.push({label:tasks.length>1&&a.scope?a.scope+' · '+a.label:a.label,question:a.task.request,direction:a.direction,context});break;
      }
      if(suggestions.length===3)break;
    }
  }
  return suggestions;
}
