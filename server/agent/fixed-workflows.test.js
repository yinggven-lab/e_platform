import assert from 'node:assert/strict';
import test from 'node:test';
import {RuntimeStore} from '../ask/runtime-store.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {setToolEnabled} from '../tools/index.js';
import {executeRun} from './runner.js';
import {localContinuation} from './conversation-state.js';
import {classifyQuestion,directOrderTask,routerInput} from './fixed-workflows.js';
import {mockDraft} from './planner.js';
import {runIncident} from './run-incident.js';
import {response} from './test-helpers.js';

const config={provider:'openai-compatible',model:'routing-test',baseURL:'https://fixture.invalid',key:'fixture'};
const metric={route:'metric',metrics:['sales_amount'],region:'华东',period:'上个月'};
const toolNames=run=>run.steps.filter(s=>s.type==='tool').map(s=>s.name);
function fixture(t,decision){
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const calls=[];
  const fetchImpl=async(_url,init)=>{
    const body=JSON.parse(init.body),input=JSON.parse(body.messages[1].content);
    if(input.metricCatalog){
      calls.push('router');assert.ok(!input.schema && !input.products && !input.operations);
      assert.equal(body.messages[0].content,store.selectPrompt().modules.router.systemPrompt);
      assert.ok(body.max_tokens<=512);
      return response(typeof decision==='function'?decision(input):decision);
    }
    if(input.schema){calls.push('planner');return response(mockDraft({question:input.question}));}
    if(input.passages){calls.push('rules');return response({ids:[input.passages[0].id],uncovered:[]});}
    calls.push('answer');return response({paragraphs:input.facts.map(f=>[f.id])});
  };
  const ask=(question,request={},options={})=>executeRun({question,...request},{store,config,fetchImpl,observeSql:true,...options});
  return {store,ask,calls};
}

test('a whole order progress request is direct and a colloquial metric uses only the Router in the same chat',async t=>{
  const {ask,calls}=fixture(t,metric),conversationId='natural-questions';
  const order=await ask('帮我查一下订单 OUBWJ0000031176 的发货进度',{conversationId});
  assert.deepEqual(calls,[]);assert.equal(order.steps[0].output.source,'direct');
  assert.deepEqual(toolNames(order),['query_orders','risk-check']);
  const run=await ask('华东上个月卖了多少钱？',{conversationId},{conversationState:localContinuation({},order)});
  assert.equal(run.status,'SUCCESS',run.error);assert.deepEqual(calls,['router']);
  assert.equal(run.steps[0].output.route,'metric');assert.equal(run.steps[0].output.promptVersion,run.promptVersion);
  assert.deepEqual(toolNames(run),['retrieve_metrics','query_database','risk-check']);
  assert.match(run.finalReply,/2,493,742\.66/u);assert.ok(run.presentation.answer.queryEvidence.length);assert.ok(run.sqlCounts.ok>0);
});

test('a rule query goes from Router to cited rules without querying business data',async t=>{
  const {ask,calls}=fixture(t,{route:'rule'});
  const run=await ask('请问如何计算含税销售额？');
  assert.equal(run.status,'SUCCESS',run.error);assert.deepEqual(calls,['router','rules']);
  assert.deepEqual(toolNames(run),['retrieve_rules','risk-check']);assert.deepEqual(run.sqlCounts,{ok:0,failed:0});
  const evidence=run.presentation.answer.ruleEvidence;
  assert.ok(evidence.claims.length&&evidence.claims.every(c=>c.sourceIds.every(id=>evidence.sources.some(s=>s.id===id&&s.excerpt.includes(c.statement)))));
});

test('a compound request reaches Planner intact after the Router and publishes data and policy evidence',async t=>{
  const {ask,calls}=fixture(t,{route:'planner'}),question='上月华东销售额是多少；含税销售额怎么计算？';
  const run=await ask(question);
  assert.equal(run.status,'SUCCESS',run.error);assert.deepEqual(calls.slice(0,2),['router','planner']);
  assert.equal(run.steps.find(s=>s.type==='planner').input.question,question);
  const answers=run.presentation.answer.details.map(detail=>detail.answer);
  assert.ok(answers.some(a=>a?.queryEvidence?.length));assert.ok(answers.some(a=>a?.ruleEvidence?.sources.length));
});

test('invalid router results cannot choose a tool, run SQL or masquerade as planner failure',async t=>{
  const {ask,calls}=fixture(t,{route:'metric',metrics:['sales_amount'],sql:'SELECT 1'});
  const run=await ask('上月销售额');
  assert.deepEqual(calls,['router','router']);assert.equal(run.status,'ERROR');assert.equal(run.errorCode,'INVALID_ROUTE');
  assert.equal(runIncident(run).stage,'router');assert.equal(run.finalReply,'');assert.deepEqual(toolNames(run),[]);
});

test('a spurious subtask list is rejected at routing and the repair names the offending field',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const question='上月华南销售额降低的原因是什么？';
  const replies=[];
  const result=await classifyQuestion({input:{question},policy:DEFAULT_POLICY,config,prompt:store.selectPrompt(),fetchImpl:async(_url,req)=>{
      const body=JSON.parse(req.body);replies.push(body.messages.at(-1).content);
      return response(replies.length===1?{route:'planner',reason:'analysis',tasks:[]}:{route:'planner',reason:'analysis'});
    }},routerInput({question},DEFAULT_POLICY));
  assert.equal(result.routing.route,'planner');assert.equal(result.task,undefined);
  assert.equal(replies.length,2);assert.match(replies[1],/请删除字段 tasks/);
});

test('a rule classification that drops an explicit request for business data is sent to Planner',async t=>{
  const {ask,calls}=fixture(t,{route:'rule'});
  const run=await ask('上月华东销售额是多少；含税销售额怎么计算？');
  assert.equal(run.status,'SUCCESS',run.error);
  assert.equal(run.steps[0].output.proposed,'rule');
  assert.deepEqual(calls.slice(0,2),['router','planner']);
});

test('fixed workflows preserve literal scope, permissions, tool switches and conversation ownership',async t=>{
  const {ask,store,calls}=fixture(t,({question})=>({...metric,region:question.includes('华南')?'华南':'华东'}));
  const first=await ask('华东上个月卖了多少钱？',{conversationId:'origin'});
  const foreign=await ask('华东上个月卖了多少钱？',{conversationId:'foreign',context:first.presentation.context});
  assert.equal(foreign.status,'NEEDS_INPUT');assert.deepEqual(calls,['router']);assert.deepEqual(toolNames(foreign),['risk-check']);
  store.put('settings','workspace_policy',{...DEFAULT_POLICY,regions:['华南'],version:'south'});
  const denied=await ask('华东上个月卖了多少钱？');
  assert.equal(denied.presentation.answer.kind,'refused');assert.deepEqual(toolNames(denied),['risk-check']);
  setToolEnabled('query_database',{enabled:false,expectedVersion:'initial'},store);
  const disabled=await ask('华南上个月卖了多少钱？');
  assert.ok(disabled.validationErrors.some(e=>e.code==='DISABLED'));assert.ok(!toolNames(disabled).includes('query_database'));
  const incomplete=await ask('华北上个月的销售额是多少？');
  assert.equal(incomplete.steps[0].output.route,'metric');assert.equal(incomplete.steps[0].output.arguments.region,'华北');
  assert.ok(!toolNames(incomplete).includes('query_database'));
});

test('a direct order match cannot swallow additional business questions or a malformed identifier',()=>{
  for(const question of ['订单 HRXC0000031579 为什么没发货','订单 HRXC0000031579 的发货进度和库存','查询订单 HRXC0000031579A 的进度','查订单进度']){
    assert.equal(directOrderTask({question}),null,question);
  }
});

test('a single metric binds explicit scope even when the Router returns only its ID',async t=>{
  const {ask,calls}=fixture(t,{route:'metric',metrics:['gross_profit']});
  const run=await ask('上季度华南按标准成本查询毛利额');
  assert.equal(run.status,'SUCCESS',run.error);
  const router=run.steps[0].output;
  assert.equal(router.route,'metric');assert.equal(router.proposal.period,undefined);
  const plan=run.tasks[0].plan.draft.calls[0].input.plan;
  assert.deepEqual(plan.time,{start:'2026-07-01',end:'2026-09-30'});
  assert.equal(plan.filters.region,'华南');assert.equal(plan.methods.sales_cost,'standard');
  assert.deepEqual(calls,['router']);
});

test('one complete same-scope aggregate keeps both metrics, independently scoped quarters require decomposition',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  async function route(question,proposal){
    const input={question};
    return (await classifyQuestion({input,config,prompt:store.selectPrompt(),policy:DEFAULT_POLICY,fetchImpl:async()=>response(proposal)},routerInput(input,DEFAULT_POLICY))).routing;
  }
  const simple=await route('上季度的费用率和经营费用',{route:'planner',reason:'compound'});
  assert.equal(simple.route,'metric');assert.deepEqual(simple.arguments.metrics,['expense_ratio','expense']);
  const split=await route('上月销量和本月毛利率',{route:'metric',metrics:['sales_qty','gross_margin']});
  assert.equal(split.route,'planner');
});

test('a self-contained metric uses only its current scope and the applicable defaults',async t=>{
  const {ask}=fixture(t,{route:'metric',metrics:['gross_margin']});
  const conversationId='fresh-scope',first=await ask('上月华北按标准成本查询毛利率',{conversationId});
  const previous=localContinuation({},first);
  const fresh=await ask('单独查上季度华南的毛利率',{conversationId},{conversationState:previous});
  assert.equal(fresh.steps[0].output.route,'metric');assert.equal(fresh.status,'SUCCESS',fresh.error);
  const plan=fresh.tasks[0].plan.draft.calls[0].input.plan;
  assert.equal(plan.methods.sales_cost,'actual');assert.equal(plan.filters.region,'华南');
});

test('single-product supply quantities and finance queries retain their distinct workflow and granularity',async t=>{
  const {ask}=fixture(t,({question})=>({route:'metric',metrics:[question.includes('在途')?'in_transit':'expense_ratio']}));
  const current=await ask('当前原料A在途量');
  assert.equal(current.steps[0].output.route,'supply');assert.equal(current.status,'SUCCESS',current.error);
  const call=current.tasks[0].plan.draft.calls[0];
  assert.equal(call.tool,'query_product_supply');assert.deepEqual(call.input.skuCodes,['0104011001']);
  const finance=await ask('上月原料B的费用率');
  assert.equal(finance.steps[0].output.route,'metric');assert.equal(finance.status,'NEEDS_INPUT',finance.error);
  assert.ok(!toolNames(finance).includes('query_database'));
});

test('订单查询等待单号，保留快照日期，再直接取已验证的订单',async t=>{
  const {ask,calls}=fixture(t,{route:'order'}),conversationId='order-slot';
  const first=await ask('查2026-10-24的订单进度',{conversationId});
  assert.equal(first.steps[0].output.route,'order');assert.equal(first.status,'NEEDS_INPUT');
  assert.ok(!toolNames(first).includes('query_orders'));
  const second=await ask('OUBWJ0000031176',{conversationId},{conversationState:localContinuation({},first)});
  assert.equal(second.steps[0].output.route,'order');assert.equal(second.status,'SUCCESS',second.error);
  assert.equal(second.steps.find(s=>s.name==='query_orders').input.asOf,'2026-10-24');assert.deepEqual(calls,['router']);
});

test('泛问供给先补商品，类目和从原回复点选的 SKU 都属于商品供给',async t=>{
  // A generic supply request must not become a shortage list even if proposed as one.
  const {ask,calls}=fixture(t,input=>input.context.tasks.length?{route:'continue'}:{route:'metric',metrics:['shortage_skus']});
  const conversationId='supply-slots',state={refs:[]};
  const first=await ask('查询商品供给',{conversationId},{conversationState:state});
  assert.equal(first.steps[0].output.route,'supply');assert.equal(first.status,'NEEDS_INPUT');
  Object.assign(state,localContinuation(state,first));
  const second=await ask('奶油',{conversationId},{conversationState:state});
  assert.equal(second.steps[0].output.route,'supply');assert.equal(second.status,'NEEDS_INPUT');
  Object.assign(state,localContinuation(state,second));
  const option=second.presentation.answer.choices.find(o=>o.question==='0104011001');assert.ok(option?.context);
  const third=await ask(option.question,{conversationId,context:option.context},{conversationState:state});
  assert.equal(third.steps[0].output.route,'supply');assert.equal(third.steps[0].output.source,'bound');
  assert.equal(third.status,'SUCCESS',third.error);assert.deepEqual(toolNames(third),['query_product_supply','risk-check']);
  assert.deepEqual(third.presentation.answer.columns.filter(c=>c.type==='number').map(c=>c.key),['onHand','reserved','inTransit']);
  assert.ok(!calls.includes('planner'));
});

test('指标口径澄清、修改和明确另起的新题分别使用正确的父轮范围',async t=>{
  const {ask,calls}=fixture(t,({context})=>context.tasks.length?{route:'continue'}:{route:'metric',metrics:['gross_margin']});
  const conversationId='metric-slots',state={refs:[]};
  const run=async q=>{const r=await ask(q,{conversationId},{conversationState:state});Object.assign(state,localContinuation(state,r));assert.equal(r.steps[0].output.route,'metric');return r;};
  const first=await run('上月华北按标准成本查毛利');assert.equal(first.status,'NEEDS_INPUT');assert.equal(first.tasks[0].plan.clarifications[0].fields[0],'fixed.metrics');
  const second=await run('毛利率');assert.equal(second.status,'SUCCESS',second.error);
  const third=await run('改为华南');const p=third.tasks[0].plan.draft.calls[0].input.plan;
  assert.equal(p.filters.region,'华南');assert.equal(p.methods.sales_cost,'standard');assert.equal(p.time.start,second.tasks[0].plan.scope.start);
  const fresh=await run('另外查本月华东毛利率');const next=fresh.tasks[0].plan.draft.calls[0].input.plan;
  assert.equal(next.filters.region,'华东');assert.equal(next.methods.sales_cost,'actual');assert.notEqual(next.time.start,p.time.start);
  assert.ok(!calls.includes('planner'));
});
