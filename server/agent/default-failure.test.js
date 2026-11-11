import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {rulePlan} from '../ask/plan.js';
import {executeRun} from './runner.js';
import {queryDraft,response,routeToPlanner} from './test-helpers.js';
import {runIncident} from './run-incident.js';
import {startDelivery,finishDelivery,receipt,outcomeReport} from '../ops/outcomes.js';

test('an invalid default is a planner contract error, not a request for user input or a refusal',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const question='上月华东毛利率表现怎么样？',draft=queryDraft(rulePlan(question),question);
  const task=draft.understanding.tasks[0];
  task.arguments.sales_cost='standard';
  task.evidence=task.evidence.filter(e=>!e.field.endsWith('.sales_cost'));
  task.evidence.push({field:'sales_cost',source:'default',version:'initial'});
  const run=await executeRun({question,conversationId:'default-error'},
    {store,config:{provider:'openai-compatible',model:'fixture',key:'fixture',baseURL:'https://fixture.invalid'},fetchImpl:routeToPlanner(async()=>response(draft))});
  assert.equal(run.status,'ERROR');
  assert.equal(run.errorCode,'INVALID_PLAN');
  assert.equal(run.steps.find(s=>s.type==='planner').status,'ERROR');
  assert.equal(run.plan,null);
  assert.equal(runIncident(run)?.origin,'agent');
  assert.ok(!run.steps.some(s=>s.name==='query_database'));
  assert.notEqual(run.presentation?.answer?.kind,'clarification');
  assert.notEqual(run.presentation?.answer?.kind,'refused');
  const state={id:'default-error',startedAt:run.createdAt,policyVersion:run.policyVersion,refs:[]};
  const delivery=startDelivery(store,run.id,state);
  finishDelivery(store,delivery,run,state);
  assert.equal(run.finalReply,'');assert.deepEqual(run.noticeCodes,['INVALID_PLAN']);
  assert.equal(receipt(store,run.id,delivery.token,'displayed'),false);
  const report=outcomeReport(store,{policyVersion:run.policyVersion});
  assert.equal(report.cases[0].outcome,'unresolved');
  assert.equal(report.deliveries.displayed,0);assert.equal(report.deliveries.serverError,1);
  assert.equal(report.clarification.total,0);
});
