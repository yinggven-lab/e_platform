import {fulfillmentMetrics,inventoryMetrics,liveInputs} from '../../contracts/business-operations.js';
import {calculationMethods} from '../../shared/calculation-methods.js';
import {explicitAnswerIntent} from '../../shared/answer-presentation.js';
import {mentionedQuantities,quantityMentions,supplyOverview} from '../../shared/supply-quantities.js';
import {allowedDimensions,metrics,products} from '../ask/catalog.js';
import {parsedTime,rulePlan} from '../ask/plan.js';
import {businessIdentifiers,productMentions} from '../data/entities.js';
import {taskFromExecution} from './business-tasks.js';
import {literalScope} from './request-coverage.js';
import {placeMentions,resolveProduct,resolvePlace} from './supply-catalog.js';

export const metricOperations=new Map([
  ...liveInputs.summarize_metrics.properties.metrics.items.enum.map(id=>[id,'summarize_metrics']),
  ...fulfillmentMetrics.map(id=>[id,'analyze_fulfillment']),
  ...inventoryMetrics.map(id=>[id,'analyze_inventory']),
]);

// A signed button already contains its business operation. Clicking it is an
// input method; classification follows the work the button will actually do.
export function taskWorkflow(task,direction){
  if(!task)return null;
  if(task.operation==='lookup_orders')return 'order';
  if(task.operation==='product_supply')return 'supply';
  if(task.operation==='explain_rule')return 'rule';
  if(['summarize_metrics','analyze_fulfillment','analyze_inventory','analyze_profitability'].includes(task.operation)){
    if((task.arguments.focus||task.arguments.purpose)==='performance'&&direction!=='compare'&&asksForAssessment(task.request||''))return 'planner';
    return ['result','performance','orders'].includes(task.arguments.focus||task.arguments.purpose||'result')?'metric':'planner';
  }
  return 'planner';
}

export function priorWorkflow(previous){
  return previous?.workflow||taskWorkflow(previous?.task.businessTask);
}

const unique=values=>[...new Set(values)];
const choices=values=>values.map(value=>({label:value,question:value}));
const promptFor=(field,question,values=[])=>({field,question,choices:choices(values)});
const filterLabels={region:'区域',warehouse:'仓库',product:'商品',category:'类目'};
const trimmed=q=>q.trim().replace(/[？?。！!]+$/u,'');
export function stockReplyProducts(question,choice){
  const text=trimmed(question),places=placeMentions(text);
  const names=unique([...productMentions(text,products).map(m=>m.text),...businessIdentifiers(text).skuCodes,...(choice.products||[]).filter(p=>text.includes(p))]);
  const values=[...names,...places.regions,...places.warehouses.map(w=>w.name),...quantityMentions(text).map(m=>m.quote)].sort((a,b)=>b.length-a.length);
  let rest=text;
  for(const value of values)rest=rest.replaceAll(value,' ');
  if(names.length&&!rest.replace(/(?:我想查|我要查|帮我查|查一下|看一下|商品名称|商品编码|商品|就是|只看|只查|和|还有|查|是|的|在|这款|[\s、，,：:])/gu,''))return names;
  const named=/^(?:商品(?:名称|名|编码)?(?:是|叫|[：:])|我问的是)([^，。！？?]{1,50})$/u.exec(text);
  return named?[named[1].trim()]:null;
}
export function matchesSlot(question,previous){
  if(!previous)return false;
  const text=trimmed(question);
  if(previous.clarifications?.some(c=>c.choices?.some(o=>text===o.question||text===o.label)))return true;
  const scope=literalScope(text);
  const flow=priorWorkflow(previous);
  if(flow==='order'||flow==='rule')return false;
  if(flow!=='supply'&&scope.metrics.some(id=>[metrics[id]?.label,...(metrics[id]?.aliases||[])].includes(text)))return true;
  if(productMentions(text,products).some(m=>m.text===text))return true;
  return [...scope.regions,...scope.warehouses,...scope.lines].includes(text);
}

const taskRef=previous=>({runId:previous.runId,taskId:previous.task.taskId});
function buildTask(question,operation,args,previous){
  return {taskId:previous?.task.taskId||'t1',request:question,operation,arguments:args,
    ...(previous&&{sourceTask:taskRef(previous)})};
}

export function orderQuery(input,previous){
  const {question}=input, ids=businessIdentifiers(question).orderIds;
  const scope=literalScope(question);
  const old=previous?.task.businessTask?.arguments||{};
  const asOf=parsedTime(question)?question:old.asOf;
  const task=buildTask(question,'lookup_orders',{orderIds:ids.length?ids:old.orderIds||[],...(asOf&&{asOf})},previous);
  if(scope.regions.length||scope.products.length||scope.warehouses.length||scope.lines.length)
    return {task,pending:promptFor('orderIds','订单进度按单号查询。若要改按单号查，请提供要查询的订单号。')};
  return {task};
}

export function supplyQuery(input,choice,previous){
  const q=input.question, old=previous?.task.supply?.task.arguments||{};
  const mentions=productMentions(q,products), identifiers=businessIdentifiers(q);
  const names=unique([...mentions.map(m=>m.text),...identifiers.skuCodes,...(choice.products||[]).filter(v=>q.includes(v))])
    .sort((a,b)=>q.indexOf(a)-q.indexOf(b));
  const places=placeMentions(q), fields={};
  for(const [key,literals] of [['region',places.regions],['warehouse',places.warehouses.map(w=>w.name)]]){
    const value=literals[0]||(choice[key]&&q.includes(choice[key])?choice[key]:null);
    if(value)fields[key]=value;
  }
  if(parsedTime(q))fields.asOf=choice.period&&q.includes(choice.period)?choice.period:q;
  else if(choice.period&&q.includes(choice.period))fields.asOf=choice.period;
  const requested=mentionedQuantities(q);
  const quantities=requested.length?requested:choice.quantities?.length?choice.quantities:old.quantities||supplyOverview;
  let subjects=names.length?names:old.products||[];
  const slot=previous?.task.supply?.issue?.field;
  if(names.length&&slot?.startsWith('products.')){
    subjects=[...(old.products||[])];subjects.splice(Number(slot.slice(9)),1,...names);
  }
  const task=buildTask(q,'product_supply',{...old,...fields,products:subjects,quantities},previous);
  if(choice.uncovered?.length)task.uncovered=choice.uncovered.filter(quote=>q.includes(quote));
  return {task};
}

function methodEdit(question,scope,choice,ids){
  const methods=calculationMethods.sales_cost,options=Object.entries(methods.options);
  if(scope.costs.length>1)return {ask:true};
  if(scope.costs.length===1)return {value:scope.costs[0]};
  const excluded=options.filter(([,o])=>question.includes(o.label));
  if(excluded.length){
    const remaining=options.filter(entry=>!excluded.includes(entry));
    return remaining.length===1?{value:remaining[0][0]}:{ask:true};
  }
  if(/默认/u.test(question)&&/口径|算法|方式|成本|计算/u.test(question))return {reset:true};
  // A paraphrased method needs a quote from this message, never the old turn.
  if(choice.costQuote&&question.includes(choice.costQuote)&&/成本|计价|进价|采购价|预设|预先设定/u.test(choice.costQuote)){
    if(methods.metricIds.some(id=>ids.includes(id))&&Object.hasOwn(methods.options,choice.sales_cost))return {value:choice.sales_cost};
  }
  if(choice.ask==='cost'||/(?:换|改).{0,3}(?:计算方式|算法|成本口径|计价方式)[。？！?]?$/.test(question))return {ask:true};
  return {};
}

export function metricQuery(input,choice,previous,catalog,policy){
  const q=input.question, scope=literalScope(q);
  const dashboard=input.dashboard?.plan;
  const old=previous?taskFromExecution(previous.task).arguments:dashboard?{
    metrics:dashboard.metrics,groupBy:dashboard.dimensions,period:dashboard.time.start+' 至 '+dashboard.time.end,
    region:dashboard.filters.region,product:dashboard.filters.product,category:dashboard.filters.product_line,
    warehouse:dashboard.filters.warehouse,sales_cost:dashboard.methods.sales_cost,
  }:{};
  const saved=previous?.task.businessTask?.arguments||{};
  const requested=scope.metrics.filter(id=>id!=='unspecified_margin');
  const linkedMargin=!previous&&dashboard?.metrics?.length===1&&['gross_margin','gross_profit'].includes(dashboard.metrics[0]);
  const undecidedMargin=scope.metrics.includes('unspecified_margin')&&!linkedMargin;
  const proposed=choice.metrics||[];
  let ids=unique([...requested,...proposed]);
  if(previous&&!requested.length&&old.metrics?.length)ids=[...old.metrics];
  if(undecidedMargin&&!requested.some(id=>['gross_margin','gross_profit'].includes(id)))ids=ids.filter(id=>!['gross_margin','gross_profit'].includes(id));
  if(!ids.length&&!undecidedMargin)ids=old.metrics||(old.metric?[old.metric]:[]);
  const args={};
  for(const key of ['period','region','product','category','warehouse','sales_cost','groupBy']){
    const value=old[key]??saved[key];
    if(value!=null)args[key]=value;
  }
  const updated=new Set(), pending=[];
  const ask=(field,question,values)=>{pending.push(promptFor(field,question,values));};
  if(!ids.length||undecidedMargin){
    if(undecidedMargin)ask('metrics','你想查毛利额还是毛利率？',['毛利额','毛利率','毛利额和毛利率']);
    else ask('metrics','你想查哪个指标？',['销售额','销量','毛利率'].filter(n=>Object.values(catalog).some(m=>m.name===n||m.aliases.includes(n))));
  }else updated.add('metrics');
  const operations=unique(ids.map(id=>metricOperations.get(id))),domains=unique(ids.map(id=>metrics[id].domain));
  if(operations.length>1||domains.length>1||operations[0]&&operations[0]!=='summarize_metrics'&&ids.length>1)
    return {planReason:'指标来自不同的数据口径，需要分别查询。'};
  const operation=operations[0]||'summarize_metrics';
  const filters={region:scope.regions,warehouse:scope.warehouses,product:scope.products,category:scope.lines};
  const rawNames=(choice.products||[]).filter(name=>q.includes(name));
  for(const [key,literals] of Object.entries(filters)){
    const raw=key==='product'?rawNames[0]:choice[key];
    if(literals.length>1||key==='product'&&rawNames.length>1){
      delete args[key];ask(key,'这项指标查询一次支持一个'+filterLabels[key]+'，请确认要查哪一个。',key==='product'?productMentions(q,products).map(m=>m.text):literals);continue;
    }
    if(!literals.length&&!raw)continue;
    if(raw&&!q.includes(raw)&&!literals.length)continue;
    if(raw&&q.includes(raw)&&literals.length&&raw!==literals[0]){
      const resolved=key==='product'?resolveProduct(raw,0).value:key==='category'?literalScope(raw).lines[0]:resolvePlace(key,raw,policy).value;
      if(resolved!==literals[0]){ask(key,'请确认要查询的'+filterLabels[key]+'。');continue;}
    }
    args[key]=literals[0]||raw;updated.add(key);
  }
  if(updated.has('product'))delete args.category;
  else if(updated.has('category'))delete args.product;
  if(updated.has('region')&&args.region!==old.region&&!updated.has('warehouse'))delete args.warehouse;
  if(scope.time){args.period=choice.period&&q.includes(choice.period)&&JSON.stringify(parsedTime(choice.period))===JSON.stringify(scope.time)
    ?choice.period:scope.time.start===scope.time.end?scope.time.start:scope.time.start+' 至 '+scope.time.end;updated.add('period');}
  else if(choice.period&&q.includes(choice.period)){args.period=choice.period;updated.add('period');}
  const cost=methodEdit(q,scope,choice,ids);
  if(cost.ask)ask('sales_cost','想按实际成本、标准成本，还是当前默认口径计算？',['实际成本','标准成本','默认成本口径']);
  if(cost.reset){delete args.sales_cost;updated.add('sales_cost');}
  if(cost.value){args.sales_cost=cost.value;updated.add('sales_cost');}
  if(ids.length&&!ids.some(id=>calculationMethods.sales_cost.metricIds.includes(id)))delete args.sales_cost;
  const dims=scope.dimensions.length?scope.dimensions:choice.groupBy;
  if(dims?.length){args.groupBy=unique(dims);updated.add('groupBy');}
  if(args.groupBy?.some(d=>!allowedDimensions[domains[0]]?.includes(d)))ask('groupBy','该指标不支持这个分组，请选择可用的维度或查询合计。');
  if(/(?:不分组|只看合计|取消分组)/u.test(q)){delete args.groupBy;updated.add('groupBy');}
  if(/(?:取消|清除|去掉|不再限制|不限|所有|全部|不分|全国|恢复.*默认|回到.*默认)/u.test(q)){
    for(const key of choice.clear||[]){delete args[key];updated.add(key);}
  }
  for(const priorSlot of previous?.clarifications?.filter(c=>c.fields?.some(f=>f.startsWith('fixed.')))||[]){
    const key=priorSlot.fields[0].slice(6);
    if(!updated.has(key)&&!pending.some(p=>p.field===key))pending.push({field:key,question:priorSlot.question,choices:priorSlot.choices||[]});
  }
  if(choice.uncovered?.some(quote=>q.includes(quote)))ask('scope','当前无法按“'+choice.uncovered.filter(quote=>q.includes(quote)).join('、')+'”查询，请说明可用范围。');
  const purpose=choice.purpose||(old.focus||old.purpose||'result');
  if(operation==='summarize_metrics')Object.assign(args,{metrics:ids,...(purpose==='performance'&&{purpose})});
  else Object.assign(args,{metric:ids[0],focus:purpose});
  const task=buildTask(q,operation,args,previous);
  return {task,pending:pending[0],additional:pending.slice(1)};
}

// Separately scoped clauses cannot be represented by a single query even if
// the metrics belong to the same domain. Shared-scope lists remain one query.
export function distinctQueryScopes(question){
  const clauses=question.split(/[，,；;。和与、]|以及|同时|另外|接着|然后|再(?:查|看)/u).map(literalScope)
    .filter(s=>s.metrics.length||s.business||s.orders.length);
  return clauses.some((a,i)=>clauses.slice(i+1).some(b=>
    a.time&&b.time&&(a.time.start!==b.time.start||a.time.end!==b.time.end)||
    ['regions','warehouses','products','lines','costs'].some(k=>a[k].length&&b[k].length&&String(a[k])!==String(b[k]))));
}

export function literalQueryWorkflow(question,scope){
  if(explicitAnswerIntent(question)||requiresAnalysis(question)||distinctQueryScopes(question))return null;
  const request=trimmed(question).replace(/^(?:(?:请问|麻烦|请|帮我|帮忙|我想|想要|想|查询|查看|看看|查|看|一下|下)\s*)+/u,'');
  if(/^(?:商品供给|商品供应)(?:查询)?$/u.test(request))return 'supply';
  if(/^订单(?:查询|状态|进度|发货进度)?$/u.test(request))return 'order';
  if(!scope.metrics.length||scope.orders.length||scope.business)return null;
  // An exact, current-turn query can refute a proposed need for analysis.
  // The parser must account for the whole utterance; its defaults never
  // supply the execution arguments. An ambiguous margin remains a question.
  const parsed=rulePlan(request);
  if(parsed.issue||parsed.intent!=='query'||parsed.analysis)return null;
  const exact=scope.metrics.filter(id=>id!=='unspecified_margin');
  if(!exact.every(id=>metricOperations.get(id)==='summarize_metrics'&&parsed.metrics.includes(id)))return null;
  if(!parsed.metrics.every(id=>exact.includes(id)||scope.metrics.includes('unspecified_margin')&&['gross_margin','gross_profit'].includes(id)))return null;
  return 'metric';
}

export function requiresAnalysis(question){
  const requested=question.replace(/(?:不需要|无需|不用|不要|别|不想)[^，,。；;！？!?]*?(?=只[查问看]|[，,。；;！？!?]|$)/gu,'');
  return ['attribution','action','loss'].includes(explicitAnswerIntent(requested))||/分析|诊断/u.test(requested);
}

export function asksForAssessment(question){
  return explicitAnswerIntent(question)==='performance'&&/怎么样|如何|好不好|表现|诊断|趋势/u.test(question)&&
    !/(与|和|比|对比|比较).{0,8}(前期|上期)|(?:前期|上期).{0,6}(对比|比较|相比)/u.test(question);
}
