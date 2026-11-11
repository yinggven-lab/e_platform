import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { rulePlan } from '../ask/plan.js';
import { queryDraft,response,collectRun } from './test-helpers.js';
import { executeRun } from './runner.js';
import {activeTasks,localContinuation} from './conversation-state.js';
import { executeTool,setToolEnabled,ToolError } from '../tools/index.js';
import { openWarehouse } from '../data/database.js';
import { PLANNING_CONTRACT_VERSION } from '../../shared/planning-contracts.ts';

const config={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const setup=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
const metric=(id,q)=>({...queryDraft(rulePlan(q),q).understanding.tasks[0],taskId:id});
const order=(id,q,ids)=>({taskId:id,operation:'lookup_orders',request:q,arguments:{orderIds:ids}});
const supply=(id,q,upstream)=>({taskId:id,operation:'product_supply',request:q,dependsOn:[upstream],bindings:[
 {field:'products',taskId:upstream,output:'products',mode:'many',quote:q},
 {field:'warehouse',taskId:upstream,output:'warehouses',mode:'one',quote:q},
],arguments:{products:[],quantities:['onHand']}});
const draft=tasks=>({contractVersion:PLANNING_CONTRACT_VERSION,understanding:{action:'new_task',confidence:1,tasks,risk:{level:'low',category:'none',reason:'工程输入'}},reasoning:'各任务条件独立，依赖真实上游结果。'});

test('an offline business branch cannot suppress independent results; an access or publication failure withholds all results',async t=>{
  const tasks=[order('order','查订单 HRXC0000031579',['HRXC0000031579']),metric('sales','上月华东销售额')];
  const store=setup(t),model=protocol(draft(tasks));
  const partial=await run(store,tasks,{fetchImpl:async(url,init)=>{const result=await model(url,init);if(JSON.parse(JSON.parse(init.body).messages[1].content).schema)setToolEnabled('query_orders',{enabled:false,expectedVersion:'initial'},store);return result;}});
  assert.equal(partial.run.status,'PARTIAL',partial.run.error);assert.deepEqual(partial.run.tasks.map(t=>t.status),['BLOCKED','SUCCESS']);
  assert.ok(!partial.run.steps.some(s=>s.name==='query_orders'));assert.match(partial.run.finalReply,/订单/);assert.match(partial.run.finalReply,/销售额/);
  for(const code of ['ACCESS_DENIED','CHECK_FAILED']){
    const isolated=setup(t);
    const blocked=await run(isolated,tasks,{executeTool:(id,args,e)=>{if(id==='query_database')throw new ToolError(code,'工程验证：权限或数据检查失败',code==='ACCESS_DENIED'?403:422);return executeTool(id,args,e);}});
    assert.notEqual(blocked.run.status,'PARTIAL');
    if(code==='ACCESS_DENIED')assert.deepEqual(blocked.run.presentation.answer.actions,['access']);
    else assert.ok(!blocked.run.presentation?.answer);
    assert.doesNotMatch(JSON.stringify([blocked.run.finalReply,blocked.run.presentation]),/HRXC0000031579|销售额为/);
  }
});
const protocol=(d,calls=[])=>async(_url,init)=>{const input=JSON.parse(JSON.parse(init.body).messages[1].content);calls.push(input.schema?'planner':'answer');return response(input.schema?d:{paragraphs:[input.facts.filter(f=>f.required).map(f=>f.id)]});};
const run=(store,tasks,options={})=>collectRun(tasks.map(t=>t.request).join('；'),{store,config,fetchImpl:protocol(draft(tasks)),...options});

test('one Planner executes independent dates, regions and metrics without global scope leakage',async t=>{
 const store=setup(t),tasks=[order('o','查HRXC0000031579',['HRXC0000031579']),metric('sales','上月华东销售额'),metric('margin','本月华南毛利率')],calls=[];
 const r=await run(store,tasks,{fetchImpl:protocol(draft(tasks),calls)});assert.equal(r.run.status,'SUCCESS',r.run.finalReply);assert.deepEqual(calls,['planner','answer']);
 assert.equal(r.answer.kind,'response');assert.equal(r.answer.details.length,3);assert.deepEqual(r.run.tasks.map(t=>t.status),['SUCCESS','SUCCESS','SUCCESS']);
 const sales=r.run.steps.find(s=>s.taskId==='sales'&&s.name==='query_database'),margin=r.run.steps.find(s=>s.taskId==='margin'&&s.name==='query_database');
 assert.deepEqual(sales.input.plan.time,{start:'2026-09-01',end:'2026-09-30'});assert.equal(sales.input.plan.filters.region,'华东');
 assert.deepEqual(margin.input.plan.time,{start:'2026-10-01',end:'2026-10-28'});assert.equal(margin.input.plan.filters.region,'华南');assert.deepEqual(margin.input.plan.metrics,['gross_margin']);
 for(const [index,query]of [[1,sales],[2,margin]]){
  const a=r.answer.details[index].answer;
  assert.equal(a.sql,query.output.sql);assert.deepEqual(a.params,query.output.params);assert.deepEqual(a.tables,query.output.tables);
  assert.equal(a.dataAsOf,'2026-10-28');assert.ok(a.definitions.every(d=>d.formula&&d.version));assert.ok(a.sources.every(s=>s.doc&&s.section&&s.excerpt&&s.hash));
 }
 const db=openWarehouse();t.after(()=>db.close());assert.equal(r.answer.details[1].answer.totals.sales_amount,db.prepare("SELECT SUM(sales_amount_cents)/100.0 n FROM fact_sales WHERE date BETWEEN '2026-09-01' AND '2026-09-30' AND region='华东'").get().n);
 assert.ok(!Object.hasOwn(r.run.plan,'scope'));assert.equal(r.run.presentation.clearContext,true);
});

test('dependencies bind actual ordered product arrays and warehouse after upstream success, in topological order',async t=>{
 const store=setup(t),o=order('order','查HRXC0000031579',['HRXC0000031579']),s=supply('stock','再查这些商品在该订单仓库的库存','order');
 const r=await run(store,[s,o]);assert.equal(r.run.status,'SUCCESS',r.run.finalReply);assert.deepEqual(r.run.plan.order,['order','stock']);
 const first=r.run.tasks.find(t=>t.taskId==='order'),second=r.run.tasks.find(t=>t.taskId==='stock'),facts=first.outputs[0].orders[0];
 const step=r.run.steps.find(s=>s.name==='query_product_supply');assert.deepEqual(step.input.skuCodes,facts.rows.map(r=>r.sku));assert.equal(step.input.warehouseId,facts.warehouseId);assert.equal(step.input.asOf,'2026-10-28');
 assert.equal(second.resolutions.length,2);assert.ok(second.resolutions.every(b=>b.sourceStepId===first.outputSteps[0]));assert.ok(r.run.steps.findIndex(s=>s.name==='query_orders')<r.run.steps.indexOf(step));
 assert.ok(second.presentation.answer.rows.every(row=>row.warehouse===facts.warehouse));
 assert.equal(r.run.steps.filter(s=>s.type==='planner').length,1);
});

test('a timed-out tool names both missing tasks and still publishes the verified independent result',async t=>{
 const store=setup(t),tasks=[order('order','查订单 HRXC0000031579',['HRXC0000031579']),supply('stock','再查这些商品在该订单仓库的库存','order'),metric('sales','上月华东销售额')];
 const {run:record,answer}=await run(store,tasks,{executeTool:(id,args,context)=>{
   if(id==='query_orders')throw new DOMException('模拟工具超时','TimeoutError');
   return executeTool(id,args,context);
 }});
 assert.equal(record.status,'PARTIAL');assert.equal(record.riskResult.allowed,true);
 assert.match(record.finalReply,/2,493,742\.66/);assert.match(record.finalReply,/2 项未返回/);assert.match(record.finalReply,/前项超时，本项未执行/);
 assert.doesNotMatch(record.finalReply,/未查询到符合条件|该订单已|订单已发货/);
 assert.equal(answer.details.length,1);assert.equal(answer.details[0].answer.totals.sales_amount,2493742.66);
 assert.deepEqual(answer.actions,['retry']);assert.ok(!record.steps.some(s=>s.name==='compose-response'));
});

test('cycle, unknown tasks, unsupported paths, invented dependency quotes and overwritten literal fields never execute',async t=>{
 const store=setup(t);
 for(const mutate of [ts=>ts[0].dependsOn=['stock'],ts=>ts[1].dependsOn=['missing'],ts=>ts[1].bindings[0].output='__proto__.secret',ts=>ts[1].bindings[0].quote='不在问题中的依赖',ts=>ts[1].arguments.products=['0104111002'],ts=>ts[1].bindings.push({...ts[1].bindings[0]})]){
  const ts=[order('order','查HRXC0000031579',['HRXC0000031579']),supply('stock','再查这些商品在该订单仓库的库存','order')];mutate(ts);
  const r=await run(store,ts);assert.equal(r.run.status,'ERROR',r.run.finalReply);
  if(r.run.plan){assert.ok(r.run.validationErrors.some(e=>e.code==='INVALID_DEPENDENCY'));assert.deepEqual(r.run.steps.filter(s=>s.type==='tool'),[]);assert.deepEqual(r.run.noticeCodes,['INVALID_PLAN']);}
  else{assert.equal(r.run.errorCode,'INVALID_PLAN');assert.equal(r.run.steps.filter(s=>s.type==='tool').length,0);}
 }
});

test('upstream tool failure blocks only its descendants and reports an independent successful task as partial',async t=>{
 const store=setup(t),ts=[order('order','查HRXC0000031579',['HRXC0000031579']),supply('stock','再查这些商品在该订单仓库的库存','order'),metric('sales','上月华东销售额')];
 const r=await run(store,ts,{executeTool:(id,args,context)=>{if(id==='query_orders')throw new Error('工程注入的订单工具失败');return executeTool(id,args,context);}});
 assert.equal(r.run.status,'PARTIAL');assert.deepEqual(r.run.tasks.map(t=>t.status),['ERROR','BLOCKED','SUCCESS']);assert.ok(!r.run.steps.some(s=>s.name==='query_product_supply'));assert.ok(r.run.steps.some(s=>s.name==='query_database'&&s.status==='OK'));assert.match(r.run.finalReply,/销售额/);assert.match(r.run.finalReply,/没能查到订单情况/);assert.match(r.run.finalReply,/商品供给.*未执行/);assert.doesNotMatch(r.run.finalReply,/上游任务|工程注入|1\/3/);assert.deepEqual(r.run.noticeCodes,['SERVICE_FAILED']);
});

test('a failed task is not hidden by a sibling waiting for user input when no task completed',async t=>{
 const store=setup(t),ts=[order('pending','查询订单',[]),metric('sales','上月华东销售额')];
 const r=await run(store,ts,{executeTool:(id,args,context)=>{if(id==='query_database')throw new Error('工程注入的查询失败');return executeTool(id,args,context);}});
 assert.equal(r.run.status,'ERROR');assert.deepEqual(r.run.tasks.map(t=>t.status),['NEEDS_INPUT','ERROR']);
 assert.ok(!r.run.steps.some(s=>s.name==='query_orders'));
 const {refs}=localContinuation({refs:[]},r.run);assert.deepEqual(refs,[{runId:r.run.id,taskId:'pending'}]);
 assert.match(r.run.finalReply,/订单号/);assert.deepEqual(activeTasks(()=>r.run,refs,r.run.conversationId,r.run.policyVersion).map(t=>t.task.taskId),['pending']);
});

test('empty upstream records never become all-products or all-warehouses queries',async t=>{
 const store=setup(t),r=await run(store,[order('order','查HRXC999999999999',['HRXC999999999999']),supply('stock','再查这些商品在该订单仓库的库存','order'),metric('sales','上月华东销售额')]);
 assert.equal(r.run.status,'PARTIAL');assert.deepEqual(r.run.tasks.map(t=>t.status),['NO_DATA','BLOCKED','SUCCESS']);assert.ok(!r.run.steps.some(s=>s.name==='query_product_supply'));
});

test('multiple scalar candidates and wrong typed result bindings stop instead of picking the first',async t=>{
 const store=setup(t),ts=[order('order','查HRXC0000031579',['HRXC0000031579']),supply('stock','再查这些商品在该订单仓库的库存','order')];
 const r=await run(store,ts,{executeTool:async(id,args,context)=>{const output=await executeTool(id,args,context);if(id==='query_orders')output.orders.push({...structuredClone(output.orders[0]),warehouseId:'another-warehouse'});return output;}});
 assert.equal(r.run.status,'PARTIAL');assert.equal(r.run.tasks[1].status,'NEEDS_INPUT');assert.match(r.run.tasks[1].content,/2 个不同条件/);assert.ok(!r.run.steps.some(s=>s.name==='query_product_supply'));assert.ok(r.run.tasks[1].plan.draft.calls[0].input.skuCodes.length>0);
 ts[1].bindings[1].output='regions';const wrong=await run(store,ts);assert.equal(wrong.run.tasks[1].status,'ERROR');assert.ok(!wrong.run.steps.some(s=>s.name==='query_product_supply'));
});

test('a result-derived scope is revalidated against explicit local constraints',async t=>{
 const store=setup(t),o=order('order','查HRXC0000031579',['HRXC0000031579']),m=metric('metric','本周华南履约率');
 // Use the real analysis contract; the result cannot override the explicit 华南 request.
 m.operation='analyze_fulfillment';m.arguments={period:'本周',metric:'fulfillment'};m.evidence=[{field:'period',source:'user',quote:'本周'}];
 m.dependsOn=['order'];m.bindings=[{field:'region',taskId:'order',output:'regions',mode:'one',quote:m.request}];
 const r=await run(store,[o,m]);assert.equal(r.run.status,'PARTIAL');assert.equal(r.run.tasks[1].status,'ERROR');assert.ok(!r.run.steps.some(s=>s.name==='analyze_operations'));
});

test('task-specific continuation only inherits the selected server task, and foreign references clear context',async t=>{
 const store=setup(t),first=await run(store,[metric('east','上月华东销售额'),metric('south','本月华南毛利率')]);assert.equal(first.run.status,'SUCCESS');
 const previous=first.run.tasks[1].plan.draft,q='改为华北',p=structuredClone(previous.calls[0].input.plan);p.filters.region='华北';
 const d=queryDraft(p,q,{previous,action:'continue_task'});const r=await collectRun(q,{store,config,fetchImpl:protocol(d),context:first.answer.details[1].context});
 assert.equal(r.run.status,'SUCCESS',r.run.finalReply);assert.equal(r.plan.filters.region,'华北');assert.deepEqual(r.plan.time,{start:'2026-10-01',end:'2026-10-28'});assert.deepEqual(r.plan.metrics,['gross_margin']);assert.equal(r.run.tasks.length,1);
 const foreign=await executeRun({question:q,conversationId:'other',context:first.answer.details[1].context},{store,config:{provider:'mock'}});assert.equal(foreign.status,'NEEDS_INPUT');assert.equal(foreign.presentation.clearContext,true);
});
