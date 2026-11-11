import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {rulePlan} from '../ask/plan.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {setToolEnabled} from '../tools/index.js';
import {executeRun} from './runner.js';
import {queryDraft,response,routeToPlanner} from './test-helpers.js';
import {runIncident} from './run-incident.js';

const config={provider:'openai-compatible',model:'fixture',key:'fixture',baseURL:'https://fixture.invalid'};
const setup=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
// Ask for an assessment: these fault injections exercise the model-planned path.
const question='上月华东销售额表现怎么样？';
const noBusinessTool=run=>assert.ok(!run.steps.some(s=>s.type==='tool'&&s.name!=='risk-check'));

test('two invalid model plans are a planner error and are never published as clarification or refusal',async t=>{
  const store=setup(t);let attempts=0;
  const run=await executeRun({question},{store,config,fetchImpl:routeToPlanner(async()=>{attempts++;return response({invalid:true});})});
  assert.equal(attempts,2);
  assert.equal(run.status,'ERROR');assert.equal(run.errorCode,'INVALID_PLAN');
  assert.equal(run.steps.find(s=>s.type==='planner').status,'ERROR');
  assert.equal(runIncident(run)?.origin,'agent');
  assert.notEqual(run.presentation?.answer?.kind,'clarification');
  assert.notEqual(run.presentation?.answer?.kind,'refused');
  noBusinessTool(run);
});

test('an unavailable planning model is a runtime error instead of a business refusal',async t=>{
  const store=setup(t);
  const run=await executeRun({question},{store,config,fetchImpl:routeToPlanner(async()=>{throw new TypeError('fixture connection failed');})});
  assert.equal(run.status,'ERROR');assert.equal(run.errorCode,'MODEL_UNAVAILABLE');
  assert.equal(run.steps.find(s=>s.type==='planner').status,'ERROR');
  assert.equal(runIncident(run)?.origin,'runtime');
  assert.notEqual(run.presentation?.answer?.kind,'refused');
  noBusinessTool(run);
});

test('fabricated condition evidence is a validator error, not missing user information',async t=>{
  const store=setup(t),draft=queryDraft(rulePlan(question),question);
  draft.understanding.tasks[0].evidence.find(e=>e.field==='period').quote='本轮没有这句日期';
  const run=await executeRun({question},{store,config,fetchImpl:routeToPlanner(async()=>response(draft))});
  assert.equal(run.status,'ERROR');assert.equal(run.errorCode,'INVALID_PLAN');
  assert.equal(run.steps.find(s=>s.type==='planner').status,'ERROR');
  assert.ok(!run.plan);
  assert.equal(runIncident(run)?.origin,'agent');
  noBusinessTool(run);
});

test('a nonexistent upstream task is a planning error before any business tool runs',async t=>{
  const store=setup(t),draft=queryDraft(rulePlan(question),question);
  draft.understanding.tasks[0].dependsOn=['missing-task'];
  const run=await executeRun({question},{store,config,fetchImpl:routeToPlanner(async()=>response(draft))});
  assert.equal(run.status,'ERROR');assert.equal(run.errorCode,'INVALID_PLAN');
  assert.equal(run.steps.find(s=>s.type==='validator').status,'ERROR');
  assert.ok(run.validationErrors.some(e=>e.code==='INVALID_DEPENDENCY'));
  assert.equal(runIncident(run)?.origin,'agent');
  noBusinessTool(run);
});

test('an inapplicable cost method is attributed to plan validation rather than a runtime outage',async t=>{
  const store=setup(t),draft=queryDraft(rulePlan(question),question);
  const task=draft.understanding.tasks[0];
  task.arguments.sales_cost='actual';
  const run=await executeRun({question},{store,config,fetchImpl:routeToPlanner(async()=>response(draft))});
  assert.equal(run.status,'ERROR');assert.equal(run.errorCode,'INVALID_PLAN');
  assert.equal(run.steps.find(s=>s.type==='validator').status,'ERROR');
  assert.match(run.error,/口径/);
  assert.equal(runIncident(run)?.origin,'agent');
  noBusinessTool(run);
});

test('a genuinely missing order identifier remains a clarification',async t=>{
  const run=await executeRun({question:'查询订单'},{store:setup(t),config:{provider:'mock'}});
  assert.equal(run.status,'NEEDS_INPUT');
  assert.equal(run.presentation.answer.kind,'clarification');
  assert.match(run.finalReply,/订单号/);
  assert.equal(runIncident(run),null);
  noBusinessTool(run);
});

test('disabled tools remain unavailable capabilities rather than planner faults',async t=>{
  const store=setup(t);setToolEnabled('query_database',{enabled:false,expectedVersion:'initial'},store);
  const run=await executeRun({question},{store,config:{provider:'mock'}});
  assert.equal(run.status,'DEGRADED');assert.notEqual(run.errorCode,'INVALID_PLAN');
  assert.equal(run.steps.find(s=>s.type==='validator').status,'BLOCKED');
  assert.ok(run.validationErrors.some(e=>e.code==='DISABLED'));
  noBusinessTool(run);
});

test('a query outside the permitted region remains an access refusal',async t=>{
  const store=setup(t);
  store.put('settings','workspace_policy',{...DEFAULT_POLICY,regions:['华南'],version:'south-only'});
  const run=await executeRun({question},{store,config:{provider:'mock'}});
  assert.equal(run.status,'DEGRADED');assert.notEqual(run.errorCode,'INVALID_PLAN');
  assert.equal(run.presentation.answer.kind,'refused');
  assert.match(run.finalReply,/没有这项查询的权限/);assert.deepEqual(run.presentation.answer.actions,['access']);
  assert.equal(runIncident(run),null);
  noBusinessTool(run);
});
