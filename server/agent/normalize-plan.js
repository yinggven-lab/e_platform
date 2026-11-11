import { AS_OF, DATA_START, products, warehouses, metrics, emptyPlan } from '../ask/catalog.js';
import { validPlan, parsedTime } from '../ask/plan.js';
import { clarifyQuery } from '../ask/clarification.js';
import { coverageIssue,dateCoverage } from '../ask/query.js';
import { authorizePlan, DEFAULT_POLICY } from '../ask/policy.js';
import {accessReply} from '../../shared/query-outcomes.js';
import { resolveMethods } from '../../shared/calculation-methods.js';
import { timeDefault } from '../../shared/business-defaults.js';
import { validateToolInput } from '../tools/index.js';
import { businessIdentifiers, namedProducts, productMentions } from '../data/entities.js';
import { taskProducts, bindTaskProducts, productContinuation } from './product-conditions.js';
import { hasEvidenceField,validDraft } from './plan-schema.js';
import { evidenceRequirements } from './validator.ts';
import { dependencyGraph } from './dependencies.js';
import {marginIntent,pendingMargin,resolveMarginSlots} from './margin-choice.js';
import {inheritQueryConditions} from './query-continuation.js';
import {normalizeSupply} from './product-supply.js';
import { isDeepStrictEqual } from 'node:util';

const unique = a => [...new Set(a)];
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const get = (o,path) => path.split('.').reduce((v,k)=>v && Object.hasOwn(v,k)?v[k]:undefined,o);
const validDay = day => typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day;

// This layer validates declared conditions and builds executable inputs. It
// does not select intents, reinterpret a question, or drop unresolved filters.
function normalizeSingle(decision,{input,settings,skills,defaults,policy=DEFAULT_POLICY,resolved,fixedClarification}) {
  if(!validDraft(decision.draft))throw Object.assign(new Error('Planner 草案结构无效。'),{code:'INVALID_PLAN'});
  const draft=structuredClone(decision.draft), u=draft.understanding, task=u.tasks[0];
  const plan={...draft,disposition:'execute',route:'handoff',risk:u.risk,selectedSkills:[],selectedTools:['risk-check'],mandatoryCapabilities:unique(['risk-check',...(u.tasks.length?[]:settings.mandatoryCapabilities)]),steps:[],clarifications:[],defaults,policyVersion:policy.version,
    scope:{...timeDefault([], 'sales',defaults.values),region:null,product:null,product_line:null,sales_cost:defaults.values.salesCost}};
  function denyAccess(){
    plan.disposition='refuse';plan.clarifications=[];
    plan.response={kind:'refused',content:accessReply,actions:['access'],choices:[]};
  }
  function stop(kind,content,fields=[],choices=[]) {
    if(plan.disposition!=='execute')return;
    plan.disposition=kind;
    plan.response={kind:['handoff','refuse'].includes(kind)?'refused':kind==='clarify'?'clarification':kind,content,choices};
    if(kind==='clarify')plan.clarifications.push({taskId:task?.taskId||'',fields,reason:content,question:content,choices});
  }
  if(new Set(u.tasks.map(t=>t.taskId)).size!==u.tasks.length)invalidPlan('INVALID_PLAN','任务标识重复，不能可靠执行。');
  if(u.action==='cancel') {
    if(u.tasks.length)invalidPlan('INVALID_PLAN','取消请求不能携带业务执行任务。');
    else {plan.route='cancel';plan.disposition='cancel';plan.response={kind:'cancel',content:'已结束当前查询。'};}
    return plan;
  }
  if(!task){stop('clarify','请说明要查询的订单、商品或指标。');return plan;}
  if(input.contextIssue&&task.goal!=='safety'){stop('clarify',input.contextIssue);return plan;}
  if(task.boundary==='unclear_goal'){stop('clarify',task.unresolved[0]?.reason||'想查什么业务问题？',['operation']);return plan;}
  if(task.supply){
    if(!task.request.trim()||!input.question.includes(task.request))invalidPlan('INVALID_PLAN','商品供给请求必须引用本轮原文。');
    return normalizeSupply(plan,task,{defaults,policy,resolved});
  }
  if(task.goal==='rule_consultation'){
    const call=task.calls[0];
    plan.route='rule-consultation';
    if(!input.question.includes(task.request)||call.input.question!==task.request||validateToolInput('retrieve_rules',call.input).length){
      invalidPlan('INVALID_PLAN','规则咨询须保留原问题并使用有效的业务口径引用。');
      return plan;
    }
    plan.selectedTools.push('retrieve_rules');
    plan.mandatoryCapabilities=unique([...plan.mandatoryCapabilities,...plan.selectedTools]);
    plan.steps.push({stepId:task.taskId+':p1',taskId:task.taskId,type:'tool',capabilityId:'retrieve_rules',input:call.input,dependsOn:[]});
    return plan;
  }
  resolveMarginSlots(task);
  const deferred=task.bindings.length>0&&!resolved;
  if(!task.request.trim()||!input.question.includes(task.request))invalidPlan('INVALID_PLAN','任务描述不是本轮原文。',['request']);
  if(task.goal==='off_topic'){
    plan.route='off_topic';stop('refuse','当前不支持回答这类问题哦。');
    return plan;
  }
  plan.route=({metric_query:'ask',order_query:'demo-order',product_query:'product-supply',diagnosis:'skills',business_overview:'skills',safety:'safety',unsupported:'handoff'})[task.goal];
  if(fixedClarification?.length&&task.unresolved.some(slot=>slot.field==='fixed.'+fixedClarification[0].field)){
    const [first,...remaining]=fixedClarification;
    stop('clarify',first.question,['fixed.'+first.field],first.choices);
    for(const slot of remaining)plan.clarifications.push({taskId:task.taskId,fields:['fixed.'+slot.field],reason:slot.question,question:slot.question,choices:slot.choices});
    return plan;
  }
  const prior=input.previous?.task;
  if(new Set(task.evidence.map(e=>e.field)).size!==task.evidence.length)invalidPlan('INVALID_PLAN','同一条件存在多份来源声明。');
  const continuing=['continue_task','answer_clarification'].includes(u.action);
  // A published button can open another tool using the originating task's
  // verified result. Only the server can bind that continuation to this turn.
  const offered=input.followUp?.task;
  if(continuing&&(!prior||prior.taskId!==task.taskId||prior.goal!==task.goal&&!offered))stop('clarify','未找到可继续的有效任务，请重新说明完整条件。');
  if(task.goal==='unsupported')stop('handoff',task.unresolved.map(v=>v.reason).join('；')||'当前能力无法完成这个请求，请改问已提供的业务查询或分析。');
  const subjects=taskProducts(input.question,task),literalIds=businessIdentifiers(task.request);
  if(!['safety','unsupported'].includes(task.goal)&&literalIds.invalid.length){stop('clarify','编号“'+literalIds.invalid[0]+'”格式不正确，请提供完整订单号或十位商品编码。',['编号']);return plan;}
  const productPending=!deferred&&bindTaskProducts(task,subjects,resolved,input.question);
  if(continuing&&!offered&&!productPending){
    const issue=inheritQueryConditions(task,input.previous);
    if(issue)invalidPlan('INVALID_PLAN',issue,['methods']);
  }
  const mayUse=(id,quote)=>subjects.some(m=>m.kind==='product'&&m.candidates[0].id===id)&&namedProducts(quote,products).some(p=>p.id===id);
  function defaultValue(field) {
    const c=task.calls[Number(field.split('.')[1])],time=Array.isArray(c?.input.plan?.metrics)?timeDefault(c.input.plan.metrics,c.input.plan.domain,defaults.values):undefined;
    if(field.endsWith('.asOf'))return AS_OF;
    if(field.endsWith('.plan.time'))return time??undefined;
    if(/\.plan\.time\.(start|end)$/.test(field))return time?.[field.split('.').at(-1)];
    if(field.endsWith('.plan.methods')&&Array.isArray(c?.input.plan?.metrics))return resolveMethods(c.input.plan.metrics,{},defaults.values);
    if(field.endsWith('.scope'))return {...timeDefault([], 'sales',defaults.values),region:null,product:null,product_line:null,sales_cost:defaults.values.salesCost};
    if(/\.scope\.(start|end)$/.test(field))return timeDefault([], 'sales',defaults.values)?.[field.split('.').at(-1)];
    if(field.endsWith('.sales_cost'))return defaults.values.salesCost;
  }
  function invalidPlan(code,message,fields=[]) {
    (plan.validationErrors??=[]).push({code,capability:code==='INVALID_DEFAULTS'?'defaults':'planner',severity:'error',message,fields});
    stop('clarify',message,fields);
  }
  function invalidDefault(field) {
    invalidPlan('INVALID_DEFAULTS','计划中的默认条件与当前配置不一致：'+field,[field]);
  }
  function evidence(field,value) {
    const e=task.evidence.find(e=>e.field===field);
    if(!e){invalidPlan('INVALID_PLAN','计划没有记录条件来源：'+field,[field]);return;}
    if(e.source==='user') {
      if(!e.quote?.trim()||!input.question.toUpperCase().includes(e.quote.toUpperCase())){invalidPlan('INVALID_PLAN','条件引用不在本轮原文中。',[field]);return;}
      if(field.endsWith('.time')){const t=parsedTime(e.quote);if(t&&!equal(t,value))invalidPlan('INVALID_PLAN','计划日期与引用原文不一致。',[field]);}
      if(field.endsWith('orderIds')){
        const quoted=businessIdentifiers(e.quote||'').orderIds,whole=businessIdentifiers(input.question).orderIds;
        const anchored=id=>quoted.includes(id)&&whole.includes(id)&&literalIds.orderIds.includes(id);
        if(!Array.isArray(value)||!value.every(anchored))invalidPlan('INVALID_PLAN','计划中的查询编号没有对应的完整原文。',[field]);
      }
      if(/\.(product|warehouse|warehouseId|region|product_line)$/.test(field)) {
        const product=field.endsWith('.product'),line=field.endsWith('.product_line');
        const candidates=/\.(warehouse|warehouseId)$/.test(field)?[value,...warehouses.filter(w=>w.id===value).map(w=>w.name)]:[value];
        const ok=product?mayUse(value,e.quote||''):line?subjects.some(m=>m.kind==='category'&&m.category===value)&&productMentions(e.quote||'',products).some(m=>m.category===value&&m.kind==='category'):candidates.some(v=>e.quote?.includes(v))||field.endsWith('.region')&&warehouses.some(w=>w.region===value&&e.quote?.includes(w.name));
        if(!ok)invalidPlan('INVALID_PLAN','计划中的筛选条件没有对应的名称或编号原文。',[field]);
      }
    }else if(e.source==='conversation') {
      const inherited=get(offered?task:prior,field),scopeSlot=field.endsWith('.scope')&&value?.product&&task.evidence.some(v=>v.field===field+'.product'&&v.source==='user'&&mayUse(value.product,v.quote));
      if(!continuing||e.taskId!==prior?.taskId||!equal(scopeSlot?{...value,product:inherited?.product}:value,inherited))invalidPlan('INVALID_PLAN','计划中的继承条件与有效任务不一致。',[field]);
    }else if(e.source==='dashboard') {
      const p=input.dashboard?.plan, q=field.split('.input.plan.')[1];
      if(!p||!q||!equal(value,get(p,q)))invalidPlan('INVALID_PLAN','计划中的看板条件与所选范围不一致。',[field]);
    }else if(e.source==='result') {
      const source=resolved?.get(field);
      if(!source||source.taskId!==e.taskId||!equal(source.value,value))invalidPlan('INVALID_PLAN','计划条件没有对应的已执行结果引用。',[field]);
    }else if(e.source==='default') {
      const expected=defaultValue(field);
      if(e.version!=null&&e.version!==defaults.version||expected===undefined||!isDeepStrictEqual(value,expected))invalidDefault(field);
      else e.version=defaults.version;
    }
  }
  function defaulted(field) {task.evidence=task.evidence.filter(e=>e.field!==field);task.evidence.push({field,source:'default',version:defaults.version});}
  function declaredTime(field) {
    const fields=[field,field+'.start',field+'.end'],entries=task.evidence.filter(e=>fields.includes(e.field));
    if(!entries.length)return null;
    if(entries.some(e=>e.source!=='user')){invalidPlan('INVALID_PLAN','计划日期缺少可核对的原文或实际取值。',[field]);return null;}
    if(entries.some(e=>!e.quote?.trim()||!input.question.includes(e.quote))){invalidPlan('INVALID_PLAN','计划日期引用不在本轮原文中。',[field]);return null;}
    const ranges=entries.map(e=>parsedTime(e.quote));
    if(ranges.some(t=>!t)){if(!field.endsWith('.scope'))stop('clarify','日期原文尚无法确定，请明确起止日期。',[field]);return null;}
    if(ranges.some(t=>!equal(t,ranges[0]))){stop('clarify','日期来源存在冲突，请明确查询期间。',[field]);return null;}
    task.evidence=task.evidence.filter(e=>!fields.includes(e.field));
    task.evidence.push({field,source:'user',quote:entries[0].quote});
    return ranges[0];
  }
  for(const e of task.evidence)if(!hasEvidenceField(task,e.field))invalidPlan('INVALID_PLAN','条件来源引用了不存在的字段。',[e.field]);
  for(const e of task.evidence.filter(e=>e.source==='result'))evidence(e.field,get(task,e.field));
  for(const [i,c]of task.calls.entries()) {
    const root=`calls.${i}.input`,p=c.input.plan;
    // A dependent call is validated with concrete values immediately before
    // execution. Never manufacture placeholder IDs or default its bound scope.
    if(deferred&&task.bindings.some(b=>b.field.startsWith(root+'.')))continue;
    // A default declaration may leave its value empty in the Planner draft.
    // Verify its version and any concrete values before materializing it.
    const declaredDefaults=task.evidence.filter(e=>e.source==='default'&&e.field.startsWith(root+'.'));
    let invalid=false;
    for(const e of declaredDefaults){
      const value=get(task,e.field),expected=defaultValue(e.field);
      const candidate=value===null?expected:expected&&typeof expected==='object'&&value&&typeof value==='object'
        ?Object.fromEntries(Object.entries({...expected,...value}).map(([key,v])=>[key,v===null&&Object.hasOwn(expected,key)?expected[key]:v])):value;
      const overridesExplicit=task.evidence.some(other=>other.source!=='default'&&other.field.startsWith(e.field+'.'));
      if(overridesExplicit||e.version!=null&&e.version!==defaults.version||expected===undefined||!isDeepStrictEqual(candidate,expected)){invalidDefault(e.field);invalid=true;}
    }
    if(invalid)continue;
    // Do not partly fill an empty date pair: its absent bound has the same
    // default only when no user, conversation or result declares that period.
    for(const [field,time]of [[root+'.plan.time',p?.time],[root+'.scope',c.input.scope]]){
      if(!time||time.start!=null||time.end!=null||!declaredDefaults.some(e=>e.field===field||e.field===field+'.start'||e.field===field+'.end'))continue;
      if(task.evidence.some(e=>e.source!=='default'&&(e.field===field||e.field===field+'.start'||e.field===field+'.end')))continue;
      Object.assign(time,field.endsWith('.scope')?timeDefault([], 'sales',defaults.values):timeDefault(p.metrics,p.domain,defaults.values));
      if(field.endsWith('.time')){
        task.evidence=task.evidence.filter(e=>!e.field.startsWith(field+'.'));
        defaulted(field);
      }else {defaulted(field+'.start');defaulted(field+'.end');}
    }
    for(const e of declaredDefaults){
      const path=e.field.split('.'),key=path.pop(),parent=get(task,path.join('.'));
      parent[key]=structuredClone(defaultValue(e.field));e.version=defaults.version;
      if(e.field.endsWith('.plan.methods')){
        task.evidence=task.evidence.filter(other=>other.field!==e.field);
        for(const method of Object.keys(parent[key]))defaulted(e.field+'.'+method);
      }
    }
    // Whole-period evidence is the canonical form used by query validation.
    if(p&&declaredDefaults.some(e=>e.field===root+'.plan.time.start'||e.field===root+'.plan.time.end')&&
      !task.evidence.some(e=>e.source!=='default'&&e.field.startsWith(root+'.plan.time'))){
      task.evidence=task.evidence.filter(e=>!e.field.startsWith(root+'.plan.time.'));defaulted(root+'.plan.time');
    }
    if(p) {
      if(!validPlan(p)){invalidPlan('INVALID_PLAN','查询计划结构、实体或指标无效。');continue;}
      const field=root+'.plan.time',empty=!p.time.start&&!p.time.end;
      // A quoted period may be attached to its bounds even when the model
      // already filled in the dates. Verify that same period; never replace a
      // supplied, conflicting date with the value parsed from the quote.
      const quotedBounds=task.evidence.some(e=>e.source==='user'&&(e.field===field+'.start'||e.field===field+'.end'));
      if(empty||quotedBounds){const t=declaredTime(field);if(t&&empty)p.time=t;}
      if(p.time.start||p.time.end)evidence(field,p.time);
      else {const t=timeDefault(p.metrics,p.domain,defaults.values);if(t){p.time=t;defaulted(root+'.plan.time');}}
      for(const [k,v]of Object.entries(p.filters))if(v!=null)evidence(root+'.plan.filters.'+k,v);
      for(const [k,v]of Object.entries(p.methods))evidence(root+'.plan.methods.'+k,v);
      let missingMethods=[];
      try{missingMethods=Object.keys(resolveMethods(p.metrics,{},defaults.values)).filter(k=>!p.methods[k]);p.methods=resolveMethods(p.metrics,p.methods,defaults.values);}catch(e){invalidPlan('INVALID_PLAN',e.message,[root+'.plan.methods']);}
      for(const k of missingMethods)defaulted(root+'.plan.methods.'+k);
      const issue=clarifyQuery(p);
      if(issue)stop(issue.refused?'refuse':'clarify',issue.content,issue.clarification?.missing||[],issue.choices||[]);
      if(!issue)try{authorizePlan(p,policy);}catch(e){if(e.code==='region-required')stop('clarify',e.message,['region'],policy.regions.map(r=>({label:r,question:'改为'+r})));else denyAccess();}
      if(plan.disposition==='execute'){
        const coverage=coverageIssue(p,task.request);
        if(coverage)stop('no_data',coverage);
      }
      if(c.input.question!==undefined)c.input.question=task.request;
      if(c.tool==='query_database'&&p.analysis||c.tool==='analyze_operations'&&!p.analysis)invalidPlan('INVALID_PLAN','所选工具与查询类型不一致。');
      if(i===0)plan.scope={start:p.time.start||AS_OF,end:p.time.end||AS_OF,region:p.filters.region,product:p.filters.product,product_line:p.filters.product_line,sales_cost:p.methods.sales_cost||defaults.values.salesCost};
    }else if(c.tool==='query_orders') {
      const key='orderIds';
      if(!Array.isArray(c.input[key])||!c.input[key].length)stop('clarify','请提供订单号，可同时查询多笔订单。',[key]);
      else evidence(root+'.'+key,c.input[key]);
      if(!c.input.asOf){const t=declaredTime(root+'.asOf');if(t&&t.start===t.end)c.input.asOf=t.end;else if(t)stop('clarify','订单状态按时点查询，请明确一个快照日期。',['asOf']);}
      const dateEvidence=task.evidence.find(e=>e.field===root+'.asOf');
      if(!c.input.asOf||c.input.asOf===AS_OF&&!parsedTime(input.constraintText||input.question)&&(!dateEvidence||dateEvidence.source==='default'&&!dateEvidence.version)) {c.input.asOf=AS_OF;defaulted(root+'.asOf');}
      else evidence(root+'.asOf',c.input.asOf);
      const time=parsedTime(input.constraintText||input.question);if(time&&time.start!==time.end)stop('clarify','订单状态按时点查询，请明确一个快照日期。',['asOf']);
      if(!validDay(c.input.asOf))stop('clarify','请提供有效的快照日期。',['asOf']);
      else if(c.input.asOf<DATA_START||c.input.asOf>AS_OF)stop('no_data',dateCoverage({start:c.input.asOf,end:c.input.asOf},'订单数据'));
      if(!policy.groups.includes('fulfillment'))denyAccess();
    }else if(c.input.scope) {
      const s=c.input.scope;
      const anchored=task.evidence.filter(e=>Object.keys(s).some(k=>e.field===root+'.scope.'+k));
      for(const e of anchored)evidence(e.field,get(task,e.field));
      if(task.evidence.some(e=>e.field===root+'.scope')||Object.entries(s).some(([k,v])=>v!=null&&!anchored.some(e=>e.field.endsWith('.'+k))))evidence(root+'.scope',{...s});
      const scopeEvidence=task.evidence.find(e=>e.field===root+'.scope');
      if(scopeEvidence?.source==='user'){
        const quote=scopeEvidence.quote||'',time=parsedTime(quote);
        if(s.start&&time&&!equal(time,{start:s.start,end:s.end}))invalidPlan('INVALID_PLAN','分析期间与原文不一致。');
        for(const k of ['region','product','product_line'])if(s[k]){
          const ok=k==='product'?mayUse(s[k],quote):k==='product_line'?subjects.some(m=>m.kind==='category'&&m.category===s[k])&&quote.includes(s[k]):quote.includes(s[k]);
          if(!resolved?.has(root+'.scope.'+k)&&!anchored.some(e=>e.field.endsWith('.'+k))&&!ok)invalidPlan('INVALID_PLAN','分析筛选条件缺少对应原文。',[root+'.scope.'+k]);
        }
      }
      if(!s.start&&!s.end){const t=declaredTime(root+'.scope');if(t)Object.assign(s,t);else {Object.assign(s,timeDefault([], 'sales',defaults.values));defaulted(root+'.scope.start');defaulted(root+'.scope.end');}}
      if(!s.sales_cost){s.sales_cost=defaults.values.salesCost;defaulted(root+'.scope.sales_cost');}
      if(!validDay(s.start)||!validDay(s.end)||s.start>s.end)stop('clarify','分析期间无效。');
      const p={...emptyPlan(),domain:'sales',metrics:['net_revenue','gross_profit','gross_margin'],time:{start:s.start,end:s.end},filters:{...emptyPlan().filters,region:s.region,product:s.product,product_line:s.product_line},methods:{sales_cost:s.sales_cost}};
      if(!validPlan(p))invalidPlan('INVALID_PLAN','分析计划包含未知实体或不支持的口径。');
      try{authorizePlan(p,policy);}catch(e){if(e.code==='region-required')stop('clarify',e.message,['region']);else denyAccess();}
      if(plan.disposition==='execute'){const coverage=coverageIssue(p,task.request);if(coverage)stop('no_data',coverage);}
      if(c.tool==='scan_business_signals'&&(s.product||s.product_line))stop('clarify','综合扫描不能忽略商品或产品线条件，请改用支持该范围的分析。');
      plan.scope={...s};
    }
    try{if(validateToolInput(c.tool,c.input).length&&plan.disposition==='execute')invalidPlan('INVALID_PLAN','工具参数不符合 '+c.tool+' 的执行要求。');}catch(e){invalidPlan('INVALID_PLAN',e.message);}
  }
  // Literal entities are constraints: a planner cannot omit them and silently
  // broaden a query. This is validation, not a second intent classifier.
  if(!deferred&&!['safety','unsupported'].includes(task.goal)) {
  const constraintText=input.constraintText||input.question;
  const values=JSON.stringify(task.calls.map(c=>({orderIds:c.input.orderIds,skuCodes:c.input.skuCodes,region:c.input.region,warehouseId:c.input.warehouseId,filters:c.input.plan?.filters,scope:c.input.scope})));
  const unhandled=task.unresolved.filter(v=>v.field==='uncovered').map(v=>v.quote);
  const coveredLiteral=v=>unhandled.some(q=>q.includes(v));
  const explicitTime=parsedTime(constraintText);
  if(explicitTime)for(const c of task.calls) {
    const t=c.input.plan?.time||c.input.scope&&{start:c.input.scope.start,end:c.input.scope.end}||c.input.asOf&&{start:c.input.asOf,end:c.input.asOf};
    if(t&&!equal(explicitTime,t))invalidPlan('INVALID_PLAN','计划日期与本轮明确期间不一致。',['time']);
  }
  for(const id of constraintText.toUpperCase().match(/\b(?:HRXC|OUBWJ)\d+\b|\b\d{10}\b/g)||[])if(!values.includes(id)&&!coveredLiteral(id))invalidPlan('INVALID_PLAN','计划遗漏了原文中的编号 '+id+'。');
  if(!productPending)for(const p of subjects.filter(m=>m.kind==='product').map(m=>m.candidates[0]))if(!values.includes(p.id)&&!coveredLiteral(p.name)&&!p.aliases.some(coveredLiteral))invalidPlan('INVALID_PLAN','计划遗漏了商品 '+p.name+'。');
  for(const w of warehouses.filter(w=>constraintText.includes(w.name)))if(!coveredLiteral(w.name)&&!task.calls.some(c=>c.input.plan?.filters.warehouse===w.id||c.input.warehouseId===w.id))invalidPlan('INVALID_PLAN','计划遗漏了仓库 '+w.name+'。');
  for(const region of ['华东','华南','华北','西南','东北','西北','华中'].filter(x=>constraintText.includes(x)))if(!values.includes(region)&&!coveredLiteral(region)&&!task.calls.some(c=>warehouses.some(w=>w.region===region&&(w.id===c.input.plan?.filters.warehouse||w.id===c.input.warehouseId))))invalidPlan('INVALID_PLAN','计划遗漏了区域 '+region+'。');
  }
  if(task.unresolved.length)stop('clarify',task.unresolved.map(v=>v.reason).join('；'),task.unresolved.map(v=>v.field));
  if(productPending&&plan.disposition==='execute'){
    stop('clarify',productPending.content,['商品'],productPending.choices);
    if(productPending.product)plan.clarifications.at(-1).product=productPending.product;
  }
  plan.selectedSkills=unique(task.skills);
  const step=(type,capabilityId,args) => {const stepId=task.taskId+':p'+(plan.steps.length+1);plan.steps.push({stepId,taskId:task.taskId,type,capabilityId,input:args,dependsOn:type==='skill'?plan.steps.map(s=>s.stepId):[]});};
  if(task.goal==='metric_query') {
    const c=task.calls[0];
    if(task.calls.length!==1||!['query_database','analyze_operations'].includes(c?.tool)||task.skills.length)invalidPlan('INVALID_PLAN','指标任务没有使用一份完整的查询计划。');
    else {plan.selectedTools.push('retrieve_metrics',c.tool);step('workflow','query',{question:task.request,plan:c.input.plan});}
  }else if(task.goal==='order_query') {
    const expected='query_orders';
    if(task.calls.length!==1||task.calls[0]?.tool!==expected||task.skills.length)invalidPlan('INVALID_PLAN','业务查询的任务与工具不一致。');
    else {plan.selectedTools.push(expected);step('tool',expected,task.calls[0].input);}
  }else if(['diagnosis','business_overview','safety'].includes(task.goal)) {
    const required=unique(task.skills.flatMap(id=>[...(skills.find(s=>s.id===id)?.requiredTools||[]),...(evidenceRequirements[id]||[])]));
    const marginScope=task.calls.find(c=>c.tool==='explain_margin_change')?.input.scope;
    if(marginScope){
      const same=task.calls.some(c=>{const p=c.input.plan;return c.tool==='query_database'&&p?.domain==='sales'&&p.time.start===marginScope.start&&p.time.end===marginScope.end&&p.filters.region===marginScope.region&&p.filters.product===marginScope.product&&p.filters.product_line===marginScope.product_line&&!p.filters.warehouse&&(!p.methods.sales_cost||p.methods.sales_cost===marginScope.sales_cost);});
      if(!same&&task.calls.some(c=>c.tool==='query_database')){invalidPlan('INVALID_PLAN','毛利诊断的查询范围与比较范围不一致。');return plan;}
    }
    const diagnosticMetrics=marginScope?['sales_qty','sales_amount','net_revenue','gross_profit','gross_margin']:[];
    for(const c of task.calls.filter(c=>c.tool==='retrieve_metrics'&&diagnosticMetrics.length)){
      c.input.metricIds=unique([...c.input.metricIds,...diagnosticMetrics]);c.input.methods={...c.input.methods,sales_cost:marginScope.sales_cost};
    }
    if(required.includes('retrieve_metrics')&&!task.calls.some(c=>c.tool==='retrieve_metrics')) {
      const ids=unique([...task.calls.flatMap(c=>c.input.plan?.metrics||[]),...diagnosticMetrics]);
      if(ids.length){plan.selectedTools.push('retrieve_metrics');step('tool','retrieve_metrics',{question:task.request,metricIds:ids,methods:resolveMethods(ids,task.calls.find(c=>c.input.plan)?.input.plan.methods||{},defaults.values)});}
    }
    for(const c of task.calls){plan.selectedTools.push(c.tool);step('tool',c.tool,c.input);}
    for(const id of task.skills)step('skill',id,{});
    plan.mandatoryCapabilities.push(...task.skills,...required);
    if(!task.skills.length)invalidPlan('INVALID_PLAN','本任务没有选择可执行的分析能力。');
  }
  const {needsMarginChoice,...margin}=marginIntent(task,input,continuing);
  Object.assign(plan,margin);
  if(needsMarginChoice&&plan.disposition==='execute'&&!deferred){
    const pending=pendingMargin(task,plan.scope,margin.marginQuestion);
    stop('clarify',pending.question,['margin_metric'],pending.choices);
    plan.steps=pending.steps;
    plan.selectedSkills=[];
    plan.selectedTools=unique(['risk-check',...plan.steps.map(s=>s.capabilityId)]);
    plan.mandatoryCapabilities=[...plan.selectedTools];
  }
  plan.selectedTools=unique(plan.selectedTools);plan.mandatoryCapabilities=unique([...plan.mandatoryCapabilities,...plan.selectedTools]);
  return plan;
}

export function normalizeTask(draft,understanding,context) {
  const single={contractVersion:context.contractVersion,reasoning:context.reasoning||'',understanding:{...understanding,tasks:[draft]}};
  const previous=context.input.candidates?.find(c=>c.task.taskId===draft.taskId&&c.task.goal===draft.goal)||context.input.previous;
  const normalized=normalizeSingle({draft:single},{...context,input:{...context.input,previous,constraintText:draft.request,
    marginRequest:understanding.tasks.length===1?context.input.question:draft.request}});
  const {understanding:u,contractVersion:_version,reasoning:_reason,...execution}=normalized;
  return {...execution,taskId:draft.taskId,request:draft.request,draft:u.tasks[0],dependsOn:draft.dependsOn,deferred:draft.bindings.length>0&&!context.resolved};
}
export function normalizeDraft(decision,context) {
  if(!validDraft(decision.draft))throw Object.assign(new Error('Planner 草案结构无效。'),{code:'INVALID_PLAN'});
  const draft=structuredClone(decision.draft),u=draft.understanding;
  const {input}=context,candidates=input.candidates||[];
  const continued=!u.tasks.some(t=>t.supply||t.goal==='rule_consultation')&&!input.contextIssue&&decision.inputRisk?.level!=='high'&&u.risk.level!=='high'&&productContinuation(input);
  if(continued?.length){u.action='answer_clarification';u.tasks=continued;}
  const follows=['continue_task','answer_clarification'].includes(u.action);
  // A model-selected ID alone is not evidence that the user meant this branch.
  if(!continued?.length&&(u.action==='select_task'||follows&&candidates.length>1&&!input.previous)){
    const named=candidates.filter(({task})=>task.calls.some(({input:args,tool})=>[
      ...(args.plan?.metrics||[]).flatMap(id=>[metrics[id]?.label,...(metrics[id]?.aliases||[])]),
      ...(args.orderIds||[]),...(args.skuCodes||[]),...(tool==='query_orders'?['订单']:tool==='query_product_supply'?['商品供给','商品库存']:[]),
    ].some(name=>name&&input.question.includes(name))));
    if(u.action==='select_task'||!named.length||u.tasks.some(t=>!named.some(c=>c.task.taskId===t.taskId&&c.task.goal===t.goal))||named.length!==u.tasks.length){
      u.tasks=[];u.action='select_task';
      const {scope:_scope,...p}=normalizeSingle({...decision,draft},context);
      const choices=candidates.map(c=>{
        const q=c.task.calls.find(call=>call.input.plan)?.input.plan;
        const label=q?[q.metrics.map(id=>metrics[id]?.label||id).join('、'),q.filters.region,q.filters.warehouse,
          products.find(p=>p.id===q.filters.product)?.name||q.filters.product_line,[q.time.start,q.time.end].filter(Boolean).join(' 至 ')].filter(Boolean).join(' · '):c.question;
        return {label,question:input.question,context:{kind:'agent',runId:c.runId,taskId:c.task.taskId}};
      });
      return {...p,tasks:[],order:[],response:{kind:'clarification',content:choices.length?'你想继续看哪一项？':'请说明想继续查询的订单、商品或指标。',choices}};
    }
  }
  if(u.action==='cancel'||!u.tasks.length){const {scope:_scope,...p}=normalizeSingle(decision,context);return {...p,tasks:[],order:[]};}
  const graph=dependencyGraph(u.tasks,context.input.question,context.input.historyResults);
  const tasks=u.tasks.map(t=>normalizeTask(t,u,{...context,contractVersion:draft.contractVersion,reasoning:draft.reasoning}));
  const first=tasks[0],order=graph.order;
  for(const task of tasks)if(task.steps.length)task.steps[0].dependsOn.push(...task.dependsOn.flatMap(id=>tasks.find(t=>t.taskId===id)?.steps.slice(-1).map(s=>s.stepId)||[]));
  return {...draft,understanding:{...u,tasks:tasks.map(t=>t.draft)},tasks,order,risk:u.risk,
    disposition:tasks.length===1?first.disposition:'execute',route:tasks.length===1?first.route:'composite',
    selectedSkills:unique(tasks.flatMap(t=>t.selectedSkills)),selectedTools:unique(tasks.flatMap(t=>t.selectedTools)),
    mandatoryCapabilities:unique([...context.settings.mandatoryCapabilities,...tasks.flatMap(t=>t.mandatoryCapabilities)]),steps:order.flatMap(id=>tasks.find(t=>t.taskId===id)?.steps||[]),
    clarifications:tasks.flatMap(t=>t.clarifications),...(tasks.some(t=>t.validationErrors?.length)?{validationErrors:tasks.flatMap(t=>t.validationErrors||[])}:{}),...(tasks.length===1&&first.response?{response:first.response}:{}),defaults:context.defaults,policyVersion:context.policy.version};
}
