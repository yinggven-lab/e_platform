import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from './runner.js';
import {localContinuation} from './conversation-state.js';
import {planned,queryDraft,executionFixture,response} from './test-helpers.js';
import {rulePlan} from '../ask/plan.js';

test('typed cost, region and date edits keep the published scope; unrelated questions start fresh',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());const state={refs:[]};
  async function ask(question){
    const run=await executeRun({question,conversationId:'edited-query'},{store,config:{provider:'mock'},conversationState:state});
    Object.assign(state,localContinuation(state,run));
    assert.equal(run.status,'SUCCESS',run.finalReply);
    return run.steps.find(s=>s.name==='query_database'&&s.status==='OK')?.input.plan;
  }
  const first=await ask('上季度华北原料B销售额和毛利率');
  for(const [question,region,method,time] of [
    ['换用标准成本核算','华北','standard',first.time],
    ['那华东呢','华东','standard',first.time],
    ['本月','华东','standard',{start:'2026-10-01',end:'2026-10-28'}],
    ['改用实际成本重新计算','华东','actual',{start:'2026-10-01',end:'2026-10-28'}],
  ]){
    const plan=await ask(question);assert.deepEqual(plan.metrics,first.metrics);assert.equal(plan.filters.product,'0104111002');
    assert.equal(plan.filters.region,region);assert.deepEqual(plan.time,time);assert.equal(plan.methods.sales_cost,method);
  }
  assert.equal(await ask('我中奖了'),undefined);
  assert.deepEqual(state.refs,[]);
});

test('a sparse Planner continuation is merged before business defaults; clearing a filter or starting over is explicit',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const q='上季度华东原料B销售额和毛利率',old=rulePlan(q);old.methods.sales_cost='standard';
  const previous={runId:"earlier",task:executionFixture(old,q).understanding.tasks[0],status:'SUCCESS'};
  const config={provider:'openai-compatible',baseURL:'https://model.example/v1',model:'recorded-protocol',key:'test'};
  async function decide(question,action='continue_task'){
    const sparse=rulePlan('毛利率');
    sparse.time={start:null,end:null};sparse.methods={};sparse.filters.region='华南';
    const draft=queryDraft(sparse,question,{previous:previous.task,action});
    draft.understanding.tasks[0].evidence=[{field:'region',source:'user',quote:'华南'}];
    const result=await planned({question,previous,candidates:[previous]},{store,config,fetchImpl:async()=>response(draft)});
    assert.equal(result.plan.disposition,'execute',result.plan.response?.content);assert.deepEqual(result.errors,[]);
    return result.plan.steps[0].input.plan;
  }
  const moved=await decide('改为华南');
  assert.deepEqual(moved.time,old.time);assert.deepEqual(moved.metrics,old.metrics);assert.equal(moved.filters.product,old.filters.product);
  assert.equal(moved.filters.region,'华南');assert.equal(moved.methods.sales_cost,'standard');
  const all=await decide('改为华南，去掉商品条件');assert.equal(all.filters.product,null);assert.deepEqual(all.time,old.time);
  const fresh=await decide('另外查华南毛利率','new_task');assert.equal(fresh.filters.product,null);assert.notDeepEqual(fresh.time,old.time);assert.equal(fresh.methods.sales_cost,'actual');
});
