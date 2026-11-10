import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { mockDraft } from './planner.js';
import { planned, response } from './test-helpers.js';

const config={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const question='淡奶油毛利额为什么下降';
const setup=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
test('a fulfillment question with one clear metric repairs an incompatible analysis plan without asking the user',async t=>{
  const q='本月华东履约率为什么下降',store=setup(t),good=mockDraft({question:q}),bad=structuredClone(good);
  bad.understanding.tasks[0].arguments.metric=['fulfillment','average_cycle'];
  let tries=0,repair;
  const d=await planned({question:q},{store,config,fetchImpl:async(_url,r)=>{if(tries++)repair=JSON.parse(r.body).messages.at(-1).content;return response(tries===1?bad:good);}});
  assert.equal(tries,2);assert.match(repair,/arguments/);assert.equal(d.plan.disposition,'execute');assert.deepEqual(d.errors,[]);
});
function fullDraft(){return mockDraft({question});}
test('the Planner repairs an invalid evidence path before asking the user or reading data',async t=>{
  const q='上月华北销售额是多少？',good=mockDraft({question:q});
  for(const field of ['calls.0.input.plan.metrics[0]','calls.0.input.plan.filters.city']){
    const store=setup(t),bad=structuredClone(good),source=bad.understanding.tasks[0].evidence.find(e=>e.field==='metrics');
    source.field=field;
    let attempts=0;
    const decision=await planned({question:q},{store,config,fetchImpl:async()=>response(++attempts===1?bad:good)});
    assert.equal(attempts,2);assert.equal(decision.plan.disposition,'execute');assert.deepEqual(decision.errors,[]);
  }
});
test('diagnosis selects its own evidence tools and publication check without exposing them to the model',async t=>{
  const store=setup(t),proposal=fullDraft(),messages=[];
  const result=await planned({question},{store,config,fetchImpl:async(_url,init)=>{messages.push(JSON.parse(init.body).messages);return response(proposal);}});
  assert.equal(messages.length,1);const input=JSON.parse(messages[0][1].content);
  assert.ok(!input.tools&&!input.skills&&!input.querySchema);
  assert.deepEqual(result.proposal,proposal);assert.deepEqual(result.errors,[]);assert.equal(result.plan.disposition,'execute');
  for(const tool of ['retrieve_metrics','query_database','explain_margin_change','risk-check'])assert.ok(result.plan.selectedTools.includes(tool),tool);
  assert.equal(result.plan.steps.filter(s=>s.capabilityId==='retrieve_metrics').length,1);
});
test('old model-selected tools and undeclared operations are repaired once or rejected without any data call',async t=>{
  const store=setup(t),good=fullDraft();
  for(const inject of [t=>{t.calls=[];t.skills=['margin-diagnosis'];},t=>{t.operation='explain_rule';},t=>{t.arguments={warehouse:'华东仓'};}]){
    const bad=structuredClone(good);inject(bad.understanding.tasks[0]);
    for(const repaired of [false,true]){
      let calls=0;
      const d=await planned({question},{store,config,fetchImpl:async()=>response(++calls===2&&repaired?good:bad)});
      assert.equal(calls,2);if(repaired){assert.deepEqual(d.errors,[]);assert.equal(d.plan.disposition,'execute');}else{assert.equal(d.planningErrorCode,'INVALID_PLAN');assert.equal(d.plan,null);}
    }
  }
});
