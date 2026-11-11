import Ajv from 'ajv';
import {liveInputs} from '../../contracts/business-operations.js';
import {validOrderNumber} from '../../shared/identifiers.js';
import {supplyLabels,mentionedQuantities} from '../../shared/supply-quantities.js';
import {allowedDimensions,metrics} from '../ask/catalog.js';
import {metricGroup} from '../ask/policy.js';
import {jsonModel} from '../ask/provider.js';
import {evidenceSelectionSettings,generationSettings} from '../ask/model-settings.js';
import {promptMessages} from '../../shared/prompt-templates.js';
import {literalScope} from './request-coverage.js';
import {mockDraft} from './planner.js';
import {confirmedSupply} from './product-supply.js';
import {marginChoiceDraft} from './margin-choice.js';
import {taskFromExecution} from './business-tasks.js';
import {asksForAssessment,distinctQueryScopes,literalQueryWorkflow,matchesSlot,metricOperations,metricQuery,orderQuery,priorWorkflow,requiresAnalysis,stockReplyProducts,supplyQuery,taskWorkflow} from './query-workflows.js';

const orderProgress = /^(?:(?:麻烦|请问|请)[，,\s]*)?(?:(?:帮我|帮忙|我想知道)\s*)?(?:(?:查询|查看|看看|查|看)(?:一下|下)?\s*)?(?:订单(?:编号|号码?|编码)?|单号)?\s*[:：]?\s*(?:发货进度|履约进度|订单状态)?\s*([a-z]+\d+)\s*(?:的?\s*(?:(?:订单|发货|发运|履约)(?:进度|状态|情况)|进度|状态)(?:如何|怎么样)?|发货了[吗没]|发货没有)?[。！？!?]*$/iu;

export function directOrderTask(input) {
  if(input.contextIssue || input.followUp || input.dashboard || input.candidates?.length>1)return null;
  const id=orderProgress.exec(input.question.trim())?.[1].toUpperCase();
  if(!id || !validOrderNumber(id))return null;
  const task={taskId:'t1',request:input.question,operation:'lookup_orders',arguments:{orderIds:[id]}};
  const prior=input.previous?.task, pending=prior?.businessTask;
  if(input.previous?.status==='NEEDS_INPUT'){
    const slots=input.previous.clarifications||[];
    if(input.context?.supplyField || pending?.operation!=='lookup_orders' ||
       pending.uncovered?.length || pending.bindings?.length || pending.dependsOn?.length ||
       !slots.length || !slots.every(c=>c.fields.length===1 && c.fields[0]==='orderIds'))return null;
    return orderQuery(input,input.previous).task;
  }
  return input.context || pending?.arguments?.asOf ? null : task;
}

const literal={type:'string',minLength:1,maxLength:240};
const list=(items,maxItems)=>({type:'array',uniqueItems:true,maxItems,items});
const locations={period:literal,region:literal,warehouse:literal,products:list(literal,20)};
const metricFields={...locations,metrics:list({enum:[...metricOperations.keys()]},7),category:literal,
  groupBy:liveInputs.summarize_metrics.properties.groupBy,purpose:{enum:['result','performance','orders']},
  sales_cost:{enum:['actual','standard']},costQuote:literal,ask:{enum:['metrics','cost']},
  clear:list({enum:['product','category','region','warehouse','groupBy','sales_cost','period','scope']},8)};
const amounts={quantities:list({enum:Object.keys(supplyLabels)},6)};
const remainder={uncovered:list(literal,6)};
const branch=(route,props={})=>({type:'object',additionalProperties:false,required:['route'],properties:{route:{const:route},...props}});
const plannerReasons={compound:'需要拆成多项任务或引用另一项查询结果。',analysis:'需要解释原因、评估表现或提出建议。'};
const routerSchemas=[
  branch('order',{...remainder}),branch('supply',{...locations,...amounts,...remainder}),branch('metric',{...metricFields,...remainder}),branch('rule'),
  branch('continue',{...metricFields,...amounts,...remainder,from:{type:'integer',minimum:1,maximum:8}}),
  branch('planner',{reason:{enum:Object.keys(plannerReasons)}}),
  branch('system',{reason:{enum:['off_topic','unclear','cancel']}}),
];
const ajv=new Ajv({allErrors:true});
const validators=new Map(routerSchemas.map(schema=>[schema.properties.route.const,{
  check:ajv.compile(schema),keys:Object.keys(schema.properties).join('、'),
}]));
function validate(value){
  const selected=validators.get(value?.route);
  if(!selected){validate.errors=[{instancePath:'/route',message:'route 必须是 '+[...validators.keys()].join('、')+' 之一。'}];return false;}
  if(selected.check(value)){validate.errors=null;return true;}
  validate.errors=selected.check.errors.map(error=>({
    instancePath:error.instancePath,message:error.keyword==='additionalProperties'?
      '请删除字段 '+error.params.additionalProperty+'。'+value.route+' 分支仅允许 '+selected.keys+'。':error.message,
  }));
  return false;
}

export function routerInput(input,policy){
  const metricCatalog={};
  for(const [id,operation] of metricOperations){
    if(!policy.groups.includes(metricGroup(id)))continue;
    const m=metrics[id],cost=m.calculationMethods.find(method=>method.id==='sales_cost');
    metricCatalog[id]={name:m.label,aliases:m.aliases||[],meaning:m.definition,domain:m.domain,
      ...(operation==='summarize_metrics'?{groupBy:allowedDimensions[m.domain]}:{result:'可直接返回该指标及其登记的明细'}),
      ...(cost&&{sales_cost:Object.keys(cost.options)})};
  }
  const tasks=(input.candidates?.length?input.candidates:input.previous?[input.previous]:[]).map((c,i)=>({
    index:i+1,workflow:priorWorkflow(c),question:c.question||c.task.request,operation:c.task.businessTask?.operation,
    metrics:c.task.calls?.find(call=>call.input.plan)?.input.plan.metrics,pending:c.pendingStock?['等用户提供商品名称或编码，接着查'+supplyLabels[c.pendingStock.quantities[0]]]:c.clarifications?.map(slot=>slot.question)||[],
  }));
  return {question:input.question,context:{tasks,...(input.dashboard&&{dashboard:true})},metricCatalog};
}

// The offline provider projects its simulated semantic decision into exactly
// the same business routes and uses the same workflow builders as live chat.
function offlineChoice(input,defaults){
  const u=mockDraft(input,defaults.values).understanding;
  if(u.action==='cancel')return {route:'system',reason:'cancel'};
  if(u.action==='select_task')return {route:'continue'};
  if(u.tasks.length!==1)return {route:'planner',reason:'compound'};
  const [t]=u.tasks,a=t.arguments||{},subject=taskWorkflow(t),q=input.question;
  const following=u.action!=='new_task';
  if(t.operation===null)return {route:'system',reason:t.issue==='off_topic'?'off_topic':'unclear'};
  if(subject==='planner')return following?{route:'continue'}:{route:'planner',reason:'analysis'};
  const choice={route:following?'continue':subject};
  if(subject==='supply'){
    choice.products=(a.products||[]).filter(n=>q.includes(n));
    if(a.quantities)choice.quantities=a.quantities;
  }else if(subject==='metric'){
    choice.metrics=a.metrics||(a.metric?[a.metric]:[]);
    choice.groupBy=a.groupBy;choice.purpose=a.focus||a.purpose;
    if(a.product&&q.includes(a.product))choice.products=[a.product];
  }
  for(const key of ['region','warehouse','category','period'])if(a[key]&&q.includes(a[key]))choice[key]=a[key];
  if(a.asOf&&q.includes(a.asOf))choice.period=a.asOf;
  if(t.uncovered?.length)choice.uncovered=t.uncovered;
  return choice;
}

function supplyFacts(question,scope){
  const quantities=mentionedQuantities(question);
  const otherMetric=scope.metrics.some(id=>!['on_hand','in_transit'].includes(id));
  if(otherMetric||scope.orders.length||requiresAnalysis(question))return false;
  if(scope.business==='query_product_supply')return true;
  const specific=scope.products.length>0||scope.lines.length>0;
  return Boolean(specific&&quantities.length&&!scope.dimensions.some(id=>id!=='warehouse')||
    quantities.some(id=>!['onHand','inTransit'].includes(id)));
}

export async function classifyQuestion(options,data,signal){
  const {input,config,prompt,fetchImpl,defaults,policy}=options;
  const offline=config.provider==='mock';
  const choice=offline?offlineChoice(input,defaults):await jsonModel({config,fetchImpl,signal,
    ...evidenceSelectionSettings(config,generationSettings.router.maxTokens),
    messages:promptMessages('router',prompt,{input:data}),validate});
  if(!choice)throw Object.assign(new Error('Router 返回的结果不符合分流协议。'),{code:'INVALID_ROUTE'});
  const q=input.question, scope=literalScope(q);
  const evidence={source:offline?'mock':'router',proposal:choice,...(!offline&&{promptVersion:prompt.id})};
  const dispatch=(route,result={},reason)=>{
    const t=result.task||result.tasks?.[0];
    return {...result,routing:{...evidence,route,...(t&&{operation:t.operation,arguments:t.arguments}),
      ...(choice.route!==route&&choice.route!=='continue'&&{proposed:choice.route}),...(reason&&{reason})}};
  };
  const candidates=input.candidates?.length?input.candidates:input.previous?[input.previous]:[];
  const stockOffers=candidates.filter(c=>c.pendingStock);
  const suppliedProducts=stockOffers.length===1&&stockReplyProducts(q,choice);
  if(suppliedProducts){
    const previous=stockOffers[0],sourceTask={runId:previous.runId,taskId:previous.task.taskId};
    const offer=previous.pendingStock,{task}=supplyQuery(input,{products:suppliedProducts,quantities:offer.quantities});
    const args={...offer,...task.arguments};
    const evidence=Object.keys(offer).filter(field=>field==='quantities'?args.quantities.join()===offer.quantities.join():args[field]===offer[field]).map(field=>({field,source:'conversation',sourceTask}));
    return dispatch('supply',{task:{...task,taskId:sourceTask.taskId,arguments:args,sourceTask,evidence},action:'answer_clarification'},'已补充商品，继续查库存。');
  }
  const availability=/^(?:(?:请问|请|帮我|我想|查一下|查查|看看|这个商品|这款商品|它)\s*)*(?:现在|目前)?(?:还?有(?:没有|多少)?(?:库存|现货|货)|(?:库存|现货)还?有(?:吗|多少)|还剩多少库存)[吗呢啊？?。!！\s]*$/u.test(q);
  if(availability)return dispatch('supply',{...supplyQuery(input,{quantities:['onHand']},priorWorkflow(input.previous)==='supply'?input.previous:undefined),action:priorWorkflow(input.previous)==='supply'?'continue_task':'new_task'},'按商品查询库存。');
  const supplied=confirmedSupply(input);
  if(supplied?.length)return dispatch('supply',{tasks:supplied,action:'answer_clarification'},'继续填写原商品供给查询。');
  const chosen=choice.route==='continue'&&choice.from?candidates[choice.from-1]:input.previous;
  let previous,route=choice.route;
  if(route==='continue'||(chosen&&matchesSlot(q,chosen))){
    if(!chosen)return dispatch('system',{selection:true},'请先确定要继续的任务。');
    previous=chosen;
    route=priorWorkflow(previous);
    if(!route)return dispatch('system',{boundary:'unclear'});
    if(route==='planner')return dispatch('planner',{},'继续原来的分析或复合任务。');
    if(route==='metric'){
      const selected=marginChoiceDraft({...input,previous});
      if(selected){
        const from={runId:previous.runId,taskId:previous.task.taskId};
        return dispatch('metric',{task:taskFromExecution(selected,from),action:'answer_clarification'},'沿用原指标与查询范围。');
      }
    }
  }
  if(route==='system')return dispatch(route,{boundary:choice.reason||'unclear'});
  const literalRoute=route==='planner'&&choice.reason&&!input.previous&&!input.candidates?.length&&!input.dashboard&&literalQueryWorkflow(q,scope);
  if(literalRoute)route=literalRoute;
  else if(route==='planner')return dispatch('planner',{},plannerReasons[choice.reason]||'需要拆解或分析。');
  if(route==='rule'){
    const topic=previous?.task.businessTask?.arguments?.topic;
    const task={taskId:previous?.task.taskId||'t1',request:q,operation:'explain_rule',arguments:{topic:topic?topic+'；'+q:q}};
    if(previous)task.sourceTask={runId:previous.runId,taskId:previous.task.taskId};
    return dispatch('rule',{task,action:previous?'continue_task':'new_task'});
  }
  if(requiresAnalysis(q)||route==='metric'&&asksForAssessment(q)&&!supplyFacts(q,scope))
    return dispatch('planner',{},'本轮需要分析原因或处理方案。');
  if(!previous&&supplyFacts(q,scope)&&route==='metric')route='supply';
  if(scope.orders.length&&scope.metrics.length||route==='supply'&&scope.metrics.some(id=>!['on_hand','in_transit'].includes(id))||
     route==='metric'&&(scope.orders.length||distinctQueryScopes(q)))return dispatch('planner',{},'各项查询的业务或范围不同，需要分别执行。');
  const result=route==='order'?orderQuery(input,previous):route==='supply'?supplyQuery(input,choice,previous):metricQuery(input,choice,previous,data.metricCatalog,policy);
  if(result.planReason)return dispatch('planner',{},result.planReason);
  return dispatch(route,{...result,action:previous?(previous.status==='NEEDS_INPUT'?'answer_clarification':'continue_task'):'new_task'},
    result.pending?.question||(literalRoute?'本轮的完整请求可由同一业务查询办理。':previous?'继续原业务流程，沿用已确认的条件。':undefined));
}
