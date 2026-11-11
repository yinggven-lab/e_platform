import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { rulePlan, parsedTime } from '../ask/plan.js';
import { collectRun, queryDraft, planned, response } from './test-helpers.js';
import { publicationText, screenReply, assessInput } from './risk.ts';
import { executeRun } from './runner.js';
import { AS_OF, SEMANTIC_VERSION, DATA_VERSION, QUERY_CONTRACT_VERSION } from '../ask/catalog.js';

const config={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const setup=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
const model=d=>async(_url,init)=>{const input=JSON.parse(JSON.parse(init.body).messages[1].content);return response(input.schema?d:{paragraphs:[input.facts.filter(f=>f.required).map(f=>f.id)]});};
function orderDraft(question,ids,goal='order_query'){
 const d=queryDraft(rulePlan('上月销售额'),question),t=d.understanding.tasks[0];
 if(goal==='product_query'){
   d.understanding.tasks=[{taskId:t.taskId,request:question,operation:'product_supply',arguments:{products:ids,quantities:['onHand']}}];return d;
 }
 d.understanding.tasks=[{taskId:t.taskId,operation:'lookup_orders',request:question,arguments:{orderIds:ids}}];return d;
}

test('one Planner preserves full warehouse/date/grouping input through Validator and real Tool',async t=>{
 const store=setup(t),question='2026-10-24 华东仓 0104111002 库存与在途量，按仓库列出',p=rulePlan(question);p.issue='';
 const draft=queryDraft(p,question),calls=[];
 const r=await collectRun(question,{store,config,fetchImpl:async(_url,init)=>{const input=JSON.parse(JSON.parse(init.body).messages[1].content);calls.push(input.schema?'planner':'answer');return response(input.schema?draft:{paragraphs:[['f0']]});}});
 assert.equal(r.run.status,'SUCCESS',r.run.error||r.answer?.content);assert.deepEqual(calls,['planner','answer']);
 assert.deepEqual(r.run.steps.find(s=>s.name==='query_database').input.plan,p);assert.equal(r.answer.rows.length,1);assert.equal(r.answer.rows[0].warehouse,'华东仓');
 assert.ok(!r.events.some(e=>e.data.id==='interpret'));
});

test('multiple identifiers stay arrays in a single business task, with only one model call',async t=>{
 const store=setup(t);
 for(const [q,ids,goal]of [['HRXC0000031579 HRXC999999999999',['HRXC0000031579','HRXC999999999999'],'order_query'],['0104011001 0104111002',['0104011001','0104111002'],'product_query']]){
  let calls=0;const r=await collectRun(q,{store,config,fetchImpl:async()=>{calls++;return response(orderDraft(q,ids,goal));}});
  assert.equal(calls,1);assert.equal(r.run.status,goal==='order_query'?'PARTIAL':'SUCCESS',r.run.error);const args=r.run.plan.steps[0].input;
  if(goal==='order_query')assert.match(r.run.finalReply,/HRXC999999999999.*未查询到符合条件的记录/);
  assert.deepEqual(args.orderIds||args.skuCodes,ids);assert.equal(args.asOf,AS_OF);assert.equal(r.run.steps.filter(s=>s.type==='tool'&&s.name!=='risk-check').length,1);
 }
});

test('Validator rejects invented quotes, default versions/values, conflicting SKU IDs and omitted explicit scope',async t=>{
 const store=setup(t),q='上月华东0104011001销售额',p=rulePlan(q);
 for(const mutate of [d=>d.understanding.tasks[0].evidence[0].quote='不存在的引文',d=>{const e=d.understanding.tasks[0].evidence[0];e.source='default';e.version='initial';},d=>{d.understanding.tasks[0].arguments.product='0104111002';},d=>{delete d.understanding.tasks[0].arguments.period;d.understanding.tasks[0].evidence=d.understanding.tasks[0].evidence.filter(e=>e.field!=='period');}]){
  const d=queryDraft(p,q);mutate(d);const r=await collectRun(q,{store,config,fetchImpl:model(d)});
  assert.equal(r.run.status,'ERROR');assert.equal(r.run.errorCode,'INVALID_PLAN');assert.ok(!r.run.steps.some(s=>s.name==='query_database'));
 }
 const w='当前华东仓库存',d=queryDraft(rulePlan(w),w);delete d.understanding.tasks[0].arguments.warehouse;d.understanding.tasks[0].evidence=d.understanding.tasks[0].evidence.filter(e=>e.field!=='warehouse');
 const r=await collectRun(w,{store,config,fetchImpl:model(d)});assert.equal(r.run.status,'ERROR');assert.match(r.run.error,/遗漏了仓库/);
});

test('independent tasks execute in full and unresolved conditions cannot be silently dropped',async t=>{
 const store=setup(t),q='查HRXC0000031579，同时看上月华东销售额',d=orderDraft(q,['HRXC0000031579']);
 d.understanding.tasks[0].request='查HRXC0000031579';
 const second=queryDraft(rulePlan('上月华东销售额'),'上月华东销售额').understanding.tasks[0];second.taskId='t2';d.understanding.tasks.push(second);
 const r=await collectRun(q,{store,config,fetchImpl:model(d)});assert.equal(r.run.status,'SUCCESS',r.run.finalReply);assert.equal(r.run.plan.understanding.tasks.length,2);assert.equal(r.run.tasks.length,2);assert.ok(r.run.tasks.every(t=>t.status==='SUCCESS'));assert.ok(r.run.steps.some(s=>s.name==='query_orders'));assert.ok(r.run.steps.some(s=>s.name==='query_database'));assert.equal(r.run.presentation.clearContext,true);
 const unknown=queryDraft(rulePlan('上月销售额'),'上月销售额，仅大客户');unknown.understanding.tasks[0].uncovered=['仅大客户'];
 const blocked=await collectRun('上月销售额，仅大客户',{store,config,fetchImpl:model(unknown)});assert.equal(blocked.run.status,'NEEDS_INPUT');assert.ok(!blocked.run.steps.some(s=>s.name==='query_database'));
});

test('continuation uses server-owned task and cannot cross conversations or trust client plans',async t=>{
 const store=setup(t),first=await executeRun({question:'查询订单',conversationId:'a'},{store,config:{provider:'mock'}});
 assert.equal(first.status,'NEEDS_INPUT');const context=first.presentation.context;
 assert.equal(first.presentation.answer.semanticVersion,SEMANTIC_VERSION);assert.equal(first.presentation.answer.dataVersion,DATA_VERSION);assert.equal(first.presentation.answer.queryContractVersion,QUERY_CONTRACT_VERSION);assert.equal(first.presentation.answer.promptVersion,first.promptVersion);assert.equal(first.presentation.answer.model,'离线演示');
 const next=await executeRun({question:'HRXC0000031579',context,conversationId:'a'},{store,config:{provider:'mock'}});assert.equal(next.status,'SUCCESS');
 const foreign=await executeRun({question:'HRXC0000031579',context,conversationId:'b'},{store,config:{provider:'mock'}});assert.equal(foreign.status,'NEEDS_INPUT');assert.equal(foreign.presentation.clearContext,true);assert.ok(!foreign.steps.some(s=>s.name==='query_orders'));
 const cancelled=await executeRun({question:'不查了',context:next.presentation.context,conversationId:'a'},{store,config:{provider:'mock'}});assert.equal(cancelled.plan.disposition,'cancel');assert.equal(cancelled.presentation.clearContext,true);
});

test('out-of-coverage and unknown records return no_data without fabricated zero values',async t=>{
 const store=setup(t);
 for(const q of ['2023年9月销售额','HRXC999999999999']){
  const r=await collectRun(q,{store,config:{provider:'mock'}});assert.equal(r.answer.kind,'no_data');assert.deepEqual(r.answer.totals,{});
 }
});

test('configured execution uses draft defaults only after Validator stamps current version',async t=>{
 const store=setup(t),q='毛利率',p=rulePlan(q);p.time={start:null,end:null};p.methods={};
 const result=await planned({question:q},{store,config,fetchImpl:model(queryDraft(p,q))});
 assert.equal(result.plan.disposition,'execute');assert.ok(result.plan.understanding.tasks[0].evidence.filter(e=>e.source==='default').every(e=>e.version==='initial'));
});

test('publication checks nested text and credentials without treating decimal values as phones',()=>{
 const risk=assessInput('库存周转天数');
 assert.equal(screenReply('库存周转天数',publicationText({rows:[{averageStock:91581.13714285714}],content:'周转天数为 15.2 天。'}),risk).allowed,true);
 assert.equal(screenReply('库存周转天数',publicationText({cards:[{note:'联系 13812345678'}]}),risk).allowed,false);
 const id='abcdefab-1234-4abc-8abc-a13812345678',action={label:'按类目看毛利额',context:{runId:id}};
 assert.equal(screenReply('毛利额',publicationText({requestId:id,suggestions:[action]}),risk).allowed,true);
 assert.equal(screenReply('毛利额',publicationText({suggestions:[{...action,label:'联系 13812345678'}]}),risk).allowed,false);
 assert.equal(screenReply('毛利额',publicationText({context:{runId:'13812345678'}}),risk).allowed,false);
 assert.equal(screenReply('库存周转天数','ask-v7-unified-response',risk).allowed,true);
 assert.equal(screenReply('库存周转天数','凭证 sk-abcdefghijklmnop123456',risk).allowed,false);
});

test('default values are verified and versioned by code even when the model omits metadata',async t=>{
 const store=setup(t),q='0104111002有多少库存',draft=orderDraft(q,['0104111002'],'product_query'),task=draft.understanding.tasks[0];
 const good=await planned({question:q},{store,config,fetchImpl:model(draft)});
 assert.equal(good.plan.steps[0].input.asOf,AS_OF);
 assert.deepEqual(good.plan.understanding.tasks[0].evidence.find(e=>e.field.endsWith('.asOf')),{field:'calls.0.input.asOf',source:'default',version:'initial'});
 task.arguments.asOf=AS_OF;task.evidence=[{field:'asOf',source:'default',version:'stale-version'}];
 const stale=await planned({question:q},{store,config,fetchImpl:model(draft)});assert.equal(stale.planningErrorCode,'INVALID_PLAN');assert.equal(stale.plan,null);
 task.evidence=[];task.arguments.asOf='2026-10-10';const fake=await planned({question:q},{store,config,fetchImpl:model(draft)});assert.equal(fake.planningErrorCode,'INVALID_PLAN');assert.equal(fake.plan,null);
});

test('explicit quoted dates are normalized before defaults, without rescuing invented or omitted evidence',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-28T12:00:00+08:00')});
 const store=setup(t);
 for(const phrase of ['本周','上周','上月','近14天','2026-10-24']){
  const q=phrase+'华东销售额',p=rulePlan(q);p.time={start:null,end:null};const draft=queryDraft(p,q),task=draft.understanding.tasks[0];
  task.arguments.period=phrase;task.evidence.push({field:'period',source:'user',quote:phrase});
  const r=await planned({question:q},{store,config,fetchImpl:model(draft)});assert.equal(r.plan.disposition,'execute');assert.deepEqual(r.plan.steps[0].input.plan.time,parsedTime(phrase));assert.equal(r.plan.understanding.tasks[0].evidence.find(e=>e.field==='calls.0.input.plan.time').source,'user');
  task.evidence.at(-1).quote='2025-01-01';const wrong=await planned({question:q},{store,config,fetchImpl:model(draft)});assert.equal(wrong.planningErrorCode,'INVALID_PLAN');
 }
 const q='2026-10-24 查询HRXC0000031579',draft=orderDraft(q,['HRXC0000031579']);draft.understanding.tasks[0].arguments.asOf='2026-10-24';draft.understanding.tasks[0].evidence=[{field:'asOf',source:'user',quote:'2026-10-24'}];
 const snapshot=await planned({question:q},{store,config,fetchImpl:model(draft)});assert.equal(snapshot.plan.disposition,'execute');assert.equal(snapshot.plan.steps[0].input.asOf,'2026-10-24');
 const conflict=queryDraft(rulePlan('上月销售额'),'上月销售额');conflict.understanding.tasks[0].arguments.period='本周';
 assert.equal((await planned({question:'上月销售额'},{store,config,fetchImpl:model(conflict)})).planningErrorCode,'INVALID_PLAN');
});

test('concrete query dates and their quoted boundaries must identify the same period',async t=>{
 const store=setup(t),q='上月华北销售额是多少？',draft=queryDraft(rulePlan(q),q),task=draft.understanding.tasks[0],root='period';
 task.evidence=task.evidence.filter(e=>e.field!==root);
 task.evidence.push({field:root,source:'user',quote:'上月'});
 const decide=()=>planned({question:q},{store,config,fetchImpl:model(draft)});
 const good=await decide();assert.equal(good.plan.disposition,'execute');assert.deepEqual(good.plan.tasks[0].draft.calls[0].input.plan.time,parsedTime('上月'));
 task.arguments.period='本周';assert.equal((await decide()).planningErrorCode,'INVALID_PLAN');
});
