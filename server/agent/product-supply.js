import { AS_OF, DATA_START, products, warehouses } from '../ask/catalog.js';
import {dateCoverage} from '../ask/query.js';
import { checkAccess, DEFAULT_POLICY } from '../ask/policy.js';
import { productMentions, businessIdentifiers } from '../data/entities.js';
import { taskProducts } from './product-conditions.js';
import { canonical, resolveProduct, resolvePlace, supplyDate, placeMentions, spacedProductNames } from './supply-catalog.js';
import { mentionedQuantities, quantityMentions, supplyOverview } from '../../shared/supply-quantities.js';
import { validSkuCode } from '../../shared/identifiers.js';
import {accessReply} from '../../shared/query-outcomes.js';
import { validateToolInput } from '../tools/index.js';
import { recipes } from './operation-catalog.js';

const root='calls.0.input.';
const inputs={products:'skuCodes',region:'region',warehouse:'warehouseId',asOf:'asOf'};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const pick=(field,content,choices=[])=>({kind:'clarify',field,content,choices});
const options=values=>values.map(v=>({label:v,question:v}));
const validDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const constrained=text=>text.match(/(?:只(?:看|查|要|算|统计)|仅(?:看|查|限|统计)?|限定|指定|筛选|只计|按)[^，,。；;！？!?]{0,15}(?:客户|渠道|供应商|批次)/u)?.[0];
const isFollow=action=>['continue_task','answer_clarification'].includes(action);
// Only check a joined product list next to the requested quantity. Scope
// words or a different business clause are not additional product names.
function coordinatedProducts(text,places,known) {
  const first=quantityMentions(text)[0];
  if(!first)return [];
  let list=text.slice(0,first.at).split(/[，,。；;！？?]/u).at(-1);
  for(const term of [...places.regions,...places.warehouses.map(w=>w.name)].sort((a,b)=>b.length-a.length))list=list.replaceAll(term,' ');
  list=list.replace(/(?:20\d{2}[-年])?\d{1,2}[-月]\d{1,2}[日号]?|[昨今前]天|昨日|当前|最新|上个?月(?:末|底)?/gu,' ')
    .replace(/^.*(?:请问|帮我|查询|查看|查一下|看一下|查|看)/u,'').replace(/(?:的|分别|各自|还有多少|有多少|\s)+$/u,'');
  const parts=list.split(/以及|[与和、]/u).map(s=>s.trim().replace(/^(?:地区|区域|的|在|\s)+/u,'').trim());
  return parts.length>1&&parts.every(s=>/^[\p{Script=Han}a-zA-Z0-9 -]{1,30}$/u.test(s))&&
    parts.some(s=>known.some(k=>canonical(k)===canonical(s)))?parts:[];
}

// Input is the business task. The server alone builds the sole supply tool
// call and records its resolved arguments alongside the original conditions.
export function compileSupply(raw,{input,action,tasks,policy=DEFAULT_POLICY}) {
  const prior=isFollow(action)&&((input.candidates||[]).find(c=>c.task.taskId===raw.taskId)||input.previous);
  // A published order-to-supply button was constructed from this exact result.
  const offered=input.followUp?.task;
  const priorTask=offered===raw&&offered.operation==='product_supply'&&prior&&sameRef(offered.sourceTask,{runId:prior.runId,taskId:prior.task.taskId})?offered:prior?.task?.supply?.task;
  const from=prior?{runId:prior.runId,taskId:prior.task.taskId}:null;
  const stockOffer=prior?.pendingStock&&sameRef(raw.sourceTask,from)?prior.pendingStock:null;
  const old=priorTask?.arguments||stockOffer||{}, asked=raw.arguments;
  const args={...old,...asked};
  const errors=[], evidence=[], pending=[];
  const acceptedSlot=input.acceptedSupplyFields?.get(raw.taskId);
  const fail=message=>errors.push(message);
  if(raw.sourceTask&&!sameRef(from,raw.sourceTask)||isFollow(action)&&priorTask?.taskId!==raw.taskId&&!(stockOffer&&from.taskId===raw.taskId))fail('供给续问必须指向当前会话的原任务并沿用它的 taskId。');
  const inherited=(key,value)=>(priorTask||stockOffer)&&(same(old[key],value)||key==='products'&&old.products?.includes(value));
  const userQuote=tasks.length===1?input.question:raw.request;
  const subject=acceptedSlot?[]:taskProducts(input.question,{request:userQuote,bindings:raw.bindings||[]});
  const userContains=v=>canonical(userQuote).includes(canonical(v));
  const given=new Map();
  for(const entry of raw.evidence||[]){
    const key=entry.field;
    const repeated=given.get(key);
    if(!Object.hasOwn(asked,key)||repeated&&!Array.isArray(asked[key]))fail('供给条件来源重复或没有对应参数：'+key);
    given.set(key,repeated&&entry.source==='user'?{...entry,quote:raw.request}:entry);
    if(entry.source==='user'&&(!input.question.includes(entry.quote)||!raw.request.includes(entry.quote)&&!subject.some(m=>m.shared&&m.text===entry.quote)))fail('供给条件引用不在对应用户原文中：'+key);
    if(entry.source==='conversation'&&(!sameRef(from,entry.sourceTask)||!(inherited(key,asked[key])||Array.isArray(old[key])&&old[key].some(v=>asked[key]?.includes(v)))))fail('供给条件与所引用的原任务不符：'+key);
  }
  const dashboard=input.dashboard?.plan;
  const dashboardValue={products:dashboard?.filters.product?[dashboard.filters.product]:undefined,region:dashboard?.filters.region,
    warehouse:dashboard?.filters.warehouse,asOf:dashboard?.time.end};
  for(const [key,e] of given)if(e.source==='dashboard'&&!same(asked[key],dashboardValue[key]))fail('供给条件与已选看板范围不符：'+key);
  const isDashboard=key=>given.get(key)?.source==='dashboard'&&dashboard;
  const rawProducts=[...args.products];
  // Known literal subjects may be shared by adjacent tasks. Carry their full
  // names and qualifiers. Other model-proposed names must also be grounded.
  if(!rawProducts.length&&!raw.bindings?.some(b=>b.field==='products')){
    rawProducts.push(...subject.map(m=>m.text),...businessIdentifiers(userQuote).skuCodes.filter(id=>!subject.some(m=>m.text===id)));
    if(!rawProducts.length&&priorTask)rawProducts.push(...old.products);
  }
  args.products=[...new Set(rawProducts)];
  for(const name of args.products)if(!userContains(name)&&!subject.some(m=>m.text===name)&&!inherited('products',name)&&!isDashboard('products'))fail('商品名称或编码缺少对应原文：'+name);
  for(const m of subject)if(!args.products.some(v=>canonical(v)===canonical(m.text))&&!raw.bindings?.some(b=>b.field==='products')){
    const sliced=args.products.findIndex(v=>m.text.includes(v));
    if(sliced>=0&&m.kind!=='product')args.products[sliced]=m.text;
    else fail('供给任务遗漏了原文中的商品：'+m.text);
  }
  for(const id of businessIdentifiers(userQuote).skuCodes)if(!args.products.includes(id))fail('供给任务遗漏了原文中的编号 '+id);
  for(const key of ['region','warehouse','asOf'])if(args[key]&&!userContains(args[key])&&!inherited(key,args[key])&&!isDashboard(key))fail('供给条件必须保留本轮原文或已验证来源：'+key);
  const quantities=acceptedSlot?[]:quantityMentions(userQuote);
  const stated=[...new Set(quantities.map(m=>m.key))];
  const additive=priorTask&&stated.length&&/顺便|一并|也(?:看|查|要|给)|加上|再(?:看|查|加)|同时|另外|一[起并]/u.test(userQuote)&&!/只(?:看|查|要)|改为|换成/u.test(userQuote);
  if(additive)args.quantities=[...new Set([...old.quantities,...args.quantities])];
  if(priorTask&&!stated.length&&!given.has('quantities'))args.quantities=old.quantities;
  if(stated.some(q=>!args.quantities.includes(q)))fail('供给任务没有覆盖用户点名的数量。');
  if(!acceptedSlot&&stated.length&&args.quantities.some(q=>!stated.includes(q)&&!(additive&&old.quantities.includes(q))))
    fail('所选数量缺少依据，请只填写本次询问的数量。');
  // In a coordinated list an unregistered neighbour is still an explicit
  // product. Do not execute for just the catalogued half of the list.
  const places=placeMentions(userQuote), bound=new Set((raw.bindings||[]).map(b=>b.field));
  if(!acceptedSlot)for(const name of coordinatedProducts(userQuote,places,[...args.products,...subject.map(s=>s.text)])){
    if(!args.products.some(v=>canonical(v)===canonical(name))&&!raw.uncovered?.some(v=>v.includes(name)))
      fail('请保留并列查询中的商品原文：'+name);
  }
  const call={skuCodes:[],asOf:null,region:null,warehouseId:null};
  const bindings=(raw.bindings||[]).map(b=>{
    const source=b.runId?input.historyResults?.get(b.runId+':'+b.taskId)?.plan.draft:tasks.find(t=>t.taskId===b.taskId);
    const outputs=recipes[source?.businessTask?.operation||source?.operation]?.outputs;
    const matches=outputs&&Object.hasOwn(outputs,b.output)?[{callIndex:0,path:outputs[b.output]}]:[];
    if(matches.length!==1||!Object.hasOwn(inputs,b.field)||args[b.field]?.length)fail('供给结果绑定缺少唯一的有效来源或目标：'+b.field);
    return {field:root+inputs[b.field],taskId:b.taskId,...(b.runId?{runId:b.runId}:{}),...(matches[0]||{callIndex:0,path:'invalid'}),mode:b.mode,quote:b.quote};
  });
  if(!policy.groups.includes('inventory'))pending.push({kind:'refuse',field:'region',content:'当前工作区未开放库存与供给查询。'});
  const invalidIds=businessIdentifiers(userQuote).invalid;
  if(invalidIds.length)pending.push(pick('products.0','编号“'+invalidIds[0]+'”格式不正确，请核对完整商品编码。'));
  for(const [field,key] of [['region','region'],['warehouse','warehouseId']]){
    if(bound.has(field))continue;
    const literals=field==='region'?places.regions:places.warehouses.map(w=>w.name);
    if(literals.length>1){
      const allowed=literals.filter(v=>!policy.regions||policy.regions.includes(field==='region'?v:warehouses.find(w=>w.name===v)?.region));
      pending.push(pick(field,'本次查询需要一个'+(field==='region'?'区域':'仓库')+'，请选择要查看的范围。',options(allowed)));
      continue;
    }
    if(literals.length&&!args[field])fail('供给任务遗漏了'+(field==='region'?'区域 ':'仓库 ')+literals[0]);
    const value=resolvePlace(field,args[field],policy,call.region);
    call[key]=value.value||null;
    if(value.issue)pending.push(value.issue);
    if(literals.length&&call[key]&&resolvePlace(field,literals[0],policy).value!==call[key])fail('供给任务改变了原文的区域或仓库。');
  }
  const wh=warehouses.find(w=>w.id===call.warehouseId);
  if(wh&&call.region&&call.region!==wh.region){
    const allowed=warehouses.filter(w=>w.region===call.region&&(!policy.regions||policy.regions.includes(w.region)));
    pending.push(pick('warehouse','所选仓库与'+call.region+'区域不一致，请确认这个区域内的仓库。',options(allowed.map(w=>w.name))));
  }else if(wh)call.region??=wh.region;
  if(!pending.length&&!bound.has('region')&&!bound.has('warehouse')){
    try{checkAccess(policy,['on_hand'],call.region,call.warehouseId);}
    catch(e){pending.push(e.code==='region-required'?pick('region',e.message,options(policy.regions)):{kind:'refuse',field:'region',content:e.message});}
  }
  const time=supplyDate(args.asOf||''), explicit=supplyDate(userQuote);
  if(explicit&&!time&&!bound.has('asOf'))fail('供给任务遗漏了快照日期。');
  if(explicit&&time&&!same(time,explicit))fail('供给快照日期与原文不一致。');
  if(!bound.has('asOf')){
    if(args.asOf&&(!time||time.start!==time.end||!validDay(time.end)))pending.push(pick('asOf','商品供给按一天的快照查询，请指定具体日期。',time&&validDay(time.end)?options([time.end]):[]));
    else {
      call.asOf=time?.end||AS_OF;
      if(call.asOf<DATA_START||call.asOf>AS_OF)pending.push({kind:'no_data',field:'asOf',content:dateCoverage({start:call.asOf,end:call.asOf},'库存快照')});
    }
  }
  if(!bound.has('products')){
    for(const [i,name] of (args.products.length?args.products:['']).entries()){
      const literal=subject.find(m=>m.text===name);
      const hit=literal?.kind==='excluded'?{issue:pick('products.'+i,'供给查询需要明确纳入哪些商品，请提供名称或编码。')}:resolveProduct(name,i);
      if(hit.value){if(!call.skuCodes.includes(hit.value))call.skuCodes.push(hit.value);}
      else {
        const m=literal||{text:name,start:input.question.indexOf(name),end:input.question.indexOf(name)+name.length};
        pending.push({...hit.issue,product:{text:m.text,start:m.start,end:m.end,candidateIds:hit.issue.choices.map(c=>c.question)}});
      }
    }
    if(call.skuCodes.length){
      for(const p of pending.filter(p=>p.product?.text)){
        p.omitQuestion='先跳过“'+p.product.text+'”，查询其余商品';
        p.choices.push({label:p.omitQuestion,question:p.omitQuestion});
      }
    }
  }
  const dropConfirmed=acceptedSlot==='uncovered';
  const uncovered=[...new Set([...(dropConfirmed?[]:priorTask?.uncovered||[]),...(raw.uncovered||[]),...(constrained(userQuote)?[constrained(userQuote)]:[])])];
  if(uncovered.some(v=>!userQuote.includes(v)&&!priorTask?.uncovered?.includes(v)))fail('未覆盖的条件必须来自用户原话。');
  if(uncovered.length)pending.push(pick('uncovered','当前供给查询无法应用“'+uncovered.join('、')+'”。如要取消这些限定，可以按已确定的商品和范围继续。',[{label:'取消这些限定，继续查询',question:'取消这些限定，继续查询'}]));
  const businessEvidence=[...(raw.evidence||[])];
  if(additive&&!businessEvidence.some(e=>e.field==='quantities'&&e.source==='conversation'))businessEvidence.push({field:'quantities',source:'conversation',sourceTask:from});
  for(const [field,value] of Object.entries(args)){
    if(!value?.length||given.has(field)||bound.has(field))continue;
    if(priorTask&&same(old[field],value)){businessEvidence.push({field,source:'conversation',sourceTask:from});continue;}
    const literals=field==='quantities'?quantities.map(m=>m.quote):Array.isArray(value)?value:[value];
    for(const quote of new Set(literals.filter(s=>input.question.includes(s))))businessEvidence.push({field,source:'user',quote});
    if(!businessEvidence.some(e=>e.field===field)&&field==='quantities')businessEvidence.push({field,source:'user',quote:raw.request});
  }
  const request={...raw,arguments:args,evidence:businessEvidence,...(uncovered.length?{uncovered}:{}),...(from?{sourceTask:from}:{})};
  for(const [field,key] of Object.entries(inputs)){
    if(bound.has(field)||call[key]==null||field==='products'&&!call[key].length)continue;
    const value=args[field],quote=given.get(field)?.quote||userQuote;
    let entry;
    if(isDashboard(field))entry={source:'dashboard'};
    else if(inherited(field,value))entry={source:'conversation',taskId:prior.task.taskId};
    else if(field==='asOf'&&!value)entry={source:'default'};
    else entry={source:'user',quote};
    evidence.push({field:root+key,...entry});
  }
  const problem=pending.find(issue=>issue.kind==='refuse')||pending[0];
  return {taskId:raw.taskId,goal:'product_query',request:raw.request,skills:[],calls:[{tool:'query_product_supply',input:call}],
    dependsOn:raw.dependsOn||[],bindings,evidence,unresolved:problem?[{field:problem.field,quote:raw.request,reason:problem.content}]:[],
    supply:{task:request,...(problem?{issue:problem}:{}),...(errors.length?{errors}:{}),...(from?{sourceTask:from}:{})}};
}
function sameRef(a,b){return !!a&&!!b&&a.taskId===b.taskId&&a.runId===b.runId;}

// Offline Planner fixture only. Online mode obtains these verbatim mentions
// and the requested quantities from its single structured planning response.
export function mockSupplyTask(input,previous) {
  const q=input.question, places=placeMentions(q);
  const date=q.match(/(?:20\d{2}年)?\d{1,2}月\d{1,2}[日号]|\d{4}-\d{2}-\d{2}|(?:上个?月|本月|上季度|本周|上周)(?:末|底)?|近\d+天|昨天|昨日|前天|当前|今天|最新|现在/u)?.[0];
  let rest=q.replace(/顺便|一并|也(?:看|查|要)|加上|再(?:看|查|加)|同时|另外|一起/gu,' ');
  for(const term of [...places.warehouses.map(w=>w.name),...places.regions,date,constrained(q)].filter(Boolean))rest=rest.replaceAll(term,' ');
  const mentions=productMentions(rest,products);
  const found=[...mentions.map(m=>m.text),...spacedProductNames(rest)];
  for(const name of [...found,...businessIdentifiers(q).skuCodes])rest=rest.replaceAll(name,' ');
  const names=rest
    .replace(/(?:未占用合格库存|未占用|已占用|订单占用|占用|实物|冻结|合格|现存|可售|确认|商品供应|商品供给|供给|库存|在途|数量|分布|情况|各仓|分仓|按仓库|多少|几个|有几|还剩|还有|查询|查一下|看一下|看看|帮我|请问|麻烦|地区|区域|商品|产品|只看|只查|编码|编号|和|与|以及|分别|这款|只|的|有|查|看|请|在|是|量|呢|吗|箱|[，,、。？?\s])/gu,' ')
    .split(/\s+/u).filter(s=>/^[\p{Script=Han}A-Za-z0-9]+$/u.test(s)&&!['仓','库','可','为','改为','截至','截止','那','再','当前'].includes(s));
  const namesOrIds=[...new Set([...found,...businessIdentifiers(q).skuCodes,...names])].sort((a,b)=>q.indexOf(a)-q.indexOf(b));
  const qty=mentionedQuantities(q);
  const args={products:namesOrIds.length?namesOrIds:previous?.arguments.products||[],quantities:qty.length?qty:previous?.arguments.quantities||supplyOverview};
  if(places.warehouses.length)args.warehouse=places.warehouses[0].name;
  if(places.regions.length)args.region=places.regions[0];
  if(date)args.asOf=date;
  return {taskId:previous?.taskId||'t1',operation:'product_supply',request:q,arguments:args};
}

export function normalizeSupply(plan,task,{defaults,policy,resolved}) {
  const call=task.calls[0], args=call.input, supply=task.supply;
  plan.route='product-supply';
  const errors=[...(supply.errors||[])];
  const executable=!supply.issue&&(!task.bindings.length||resolved);
  if(executable){
    if(validateToolInput(call.tool,args).length||!validDay(args.asOf||'')||
       args.warehouseId&&!warehouses.some(w=>w.id===args.warehouseId)||args.region&&!warehouses.some(w=>w.region===args.region))errors.push('结果引用没有返回有效的商品、仓库或快照日期。');
    args.region??=warehouses.find(w=>w.id===args.warehouseId)?.region||null;
  }
  if(resolved){
    for(const b of task.bindings){
      const slot=Object.keys(inputs).find(k=>root+inputs[k]===b.field);
      if(slot)supply.task.arguments[slot]=structuredClone(args[inputs[slot]]);
    }
    delete supply.task.bindings;delete supply.task.dependsOn;
  }
  let issue=supply.issue;
  if(executable&&!errors.length)try{checkAccess(policy,['on_hand'],args.region,args.warehouseId);}
  catch(e){issue={kind:'refuse',field:'region',content:e.message};}
  if(executable&&!issue&&(args.asOf<DATA_START||args.asOf>AS_OF))issue={kind:'no_data',field:'asOf',content:dateCoverage({start:args.asOf,end:args.asOf},'库存快照')};
  if(errors.length)plan.validationErrors=errors.map(message=>({code:'INVALID_PLAN',capability:'planner',severity:'error',message}));
  plan.scope={...plan.scope,start:args.asOf,end:args.asOf,region:args.region,product:args.skuCodes.length===1?args.skuCodes[0]:null};
  for(const e of task.evidence)if(e.source==='default')e.version=defaults.version;
  plan.selectedTools.push(call.tool);plan.mandatoryCapabilities.push(call.tool);
  if(issue){
    plan.disposition=issue.kind;
    plan.response={kind:{clarify:'clarification',refuse:'refused',no_data:'no_data'}[issue.kind],content:issue.content,choices:issue.choices||[]};
    if(issue.kind==='refuse')plan.response={kind:'refused',content:accessReply,actions:['access'],choices:[]};
    if(issue.kind==='clarify')plan.clarifications=[{taskId:task.taskId,fields:[issue.field],question:issue.content,reason:issue.content,choices:issue.choices,...(issue.product?{product:issue.product}:{})}];
  }else plan.steps=[{stepId:task.taskId+':p1',taskId:task.taskId,type:'tool',capabilityId:call.tool,input:args,dependsOn:[]}];
  return plan;
}

// An entire reply made up of a published choice and explicit quantity
// edits can be applied locally. Any unaccounted-for words go to the Planner.
function quantityEdit(text,pending) {
  const mentions=quantityMentions(text);
  if(!mentions.length)return null;
  const replace=/只(?:看|查|要)|仅(?:看|查|要)|改(?:为|看|查)|换成/u;
  const append=/顺便|也(?:看|查|要)|一并|一起|再(?:看|查|加)|加上|同时|另外/u;
  if(!replace.test(text)&&!append.test(text))return null;
  let rest=text;
  for(const term of mentions.slice().reverse())rest=rest.slice(0,term.at)+' '+rest.slice(term.at+term.quote.length);
  const selected=(pending.choices||[]).filter(v=>[v.label,v.question].some(s=>rest.includes(s)));
  if(selected.length>1)return null;
  const choice=selected[0];
  if(choice)for(const literal of [choice.label,choice.question])rest=rest.replaceAll(literal,' ');
  if(rest.replace(/只(?:看|查|要)|仅(?:看|查|要)|改(?:为|看|查)|换成|顺便|也(?:看|查|要)|一并|一起|再(?:看|查|加)|加上|同时|另外|确认|是的|是|查看|查询|看看|看|查|的|量|和|与|以及|[，、,。；;！？?!\s]/gu,''))return null;
  return {choice,mode:replace.test(text)?'replace':'append',mentions};
}

export function confirmedSupply(input) {
  const candidates=(input.candidates?.length?input.candidates:[input.previous]).filter(c=>c?.status==='NEEDS_INPUT'&&c.task.supply?.issue);
  const first=input.previous||candidates[0];
  if(!first||!candidates.includes(first)||!first.task.supply)return null;
  const pending=first.task.supply.issue, field=pending.field;
  const clicked=input.context?.supplyField;
  const q=input.question.trim(), edit=!clicked&&quantityEdit(q,pending);
  const choice=edit?.choice||pending.choices?.find(v=>v.question===q||v.label===q);
  if(clicked&&(clicked!==field||!choice))return null;
  if(!choice&&!edit){
    if(field.startsWith('products.')&&!validSkuCode(q)&&!resolveProduct(q,0).value)return null;
    if(field==='asOf'&&(!supplyDate(q)||!/^(?:\d{4}-\d{2}-\d{2}|(?:20\d{2}年)?\d{1,2}月\d{1,2}[日号]|今天|昨天|前天|昨日|最新|现在|上个?月[底末])$/u.test(q)))return null;
    if(['warehouse','region'].includes(field)&&!resolvePlace(field,q,DEFAULT_POLICY).value)return null;
    if(field==='uncovered')return null;
  }
  const value=choice?.question||q;
  const same=c=>c===first||pending.product?.text&&c.runId===first.runId&&c.task.supply.issue.product?.start===pending.product.start&&c.task.supply.issue.product?.end===pending.product.end;
  if(!clicked&&!input.previous&&candidates.some(c=>!same(c)))return null;
  const accepted=candidates.filter(same);
  input.acceptedSupplyFields=new Map(accepted.map(c=>[c.task.taskId,c.task.supply.issue.field]));
  return accepted.map(c=>{
    const task=structuredClone(c.task.supply.task), slot=c.task.supply.issue.field;
    task.sourceTask={runId:c.runId,taskId:task.taskId};task.request=input.question;task.evidence=[];
    if(edit){
      const prior=task.arguments.quantities;
      task.arguments.quantities=[...new Set([...(edit.mode==='append'?prior:[]),...edit.mentions.map(m=>m.key)])];
      task.evidence=edit.mentions.map(m=>({field:'quantities',source:'user',quote:m.quote}));
      if(edit.mode==='append')task.evidence.push({field:'quantities',source:'conversation',sourceTask:task.sourceTask});
      if(!choice)return task;
    }
    if(slot==='uncovered')delete task.uncovered;
    else if(slot.startsWith('products.')){
      const index=Number(slot.split('.')[1]);
      if(c.task.supply.issue.omitQuestion===value)task.arguments.products.splice(index,1);
      else task.arguments.products[index]=value;
    }
    else task.arguments[slot]=value;
    return task;
  });
}
