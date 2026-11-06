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
  const call=bad.understanding.tasks[0].calls.find(c=>c.tool==='analyze_operations');call.input.plan.metrics.push('average_cycle');
  let tries=0,repair;
  const d=await planned({question:q},{store,config,fetchImpl:async(_url,r)=>{if(tries++)repair=JSON.parse(r.body).messages.at(-1).content;return response(tries===1?bad:good);}});
  assert.equal(tries,2);assert.match(repair,/每次诊断一个主指标/);assert.equal(d.plan.disposition,'execute');assert.deepEqual(d.errors,[]);
});
function fullDraft(){
  const draft=mockDraft({question});
  draft.understanding.tasks[0].evidence.push({field:'calls.1.input.scope',source:'user',quote:question});
  return draft;
}
test('the Planner repairs an invalid evidence path before asking the user or reading data',async t=>{
  const q='上月华北销售额是多少？',good=mockDraft({question:q});
  for(const field of ['calls.0.input.plan.metrics[0]','calls.0.input.plan.filters.city']){
    const store=setup(t),bad=structuredClone(good),source=bad.understanding.tasks[0].evidence.find(e=>e.field.endsWith('.metrics'));
    source.field=field;
    let attempts=0;
    const decision=await planned({question:q},{store,config,fetchImpl:async()=>response(++attempts===1?bad:good)});
    assert.equal(attempts,2);assert.equal(decision.plan.disposition,'execute');assert.deepEqual(decision.errors,[]);
  }
});
function incompleteDraft(){
  const draft=fullDraft(),task=draft.understanding.tasks[0];
  task.calls=[];task.evidence=[];return draft;
}

test('missing declared Skill tools are repaired within the original second Planner attempt',async t=>{
  const store=setup(t),messages=[],full=fullDraft();
  const decision=await planned({question},{store,config,fetchImpl:async(_url,init)=>{
    messages.push(JSON.parse(init.body).messages);
    return response(messages.length===1?incompleteDraft():full);
  }});
  assert.equal(messages.length,2);assert.equal(decision.planningError,undefined);
  assert.deepEqual(decision.errors,[]);assert.equal(decision.plan.disposition,'execute');
  const repair=messages[1].at(-1).content;
  assert.match(repair,/\/understanding\/tasks\/0\/calls/);
  assert.match(repair,/query_database/);assert.match(repair,/explain_margin_change/);
  assert.deepEqual(decision.draft,full);
  assert.equal(decision.plan.steps.filter(s=>s.capabilityId==='retrieve_metrics').length,1);
});

test('repeatedly missing Skill prerequisites stop after two attempts, without another route or extra model calls',async t=>{
  const store=setup(t);let calls=0;
  const decision=await planned({question},{store,config,fetchImpl:async()=>{calls++;return response(incompleteDraft());}});
  assert.equal(calls,2);assert.match(decision.planningError,/Planner 两次/);
  assert.equal(decision.draft.understanding.tasks[0].goal,'unsupported');
  assert.equal(decision.plan.steps.length,0);
});

test('Skill retrieval and publication checks remain implicit when the full metric query is present',async t=>{
  const store=setup(t),draft=fullDraft();let calls=0;
  assert(!draft.understanding.tasks[0].calls.some(c=>['retrieve_metrics','risk-check'].includes(c.tool)));
  const decision=await planned({question},{store,config,fetchImpl:async()=>{calls++;return response(draft);}});
  assert.equal(calls,1);assert.equal(decision.planningError,undefined);
  assert.deepEqual(decision.errors,[]);assert.equal(decision.plan.disposition,'execute');
  assert(decision.plan.selectedTools.includes('retrieve_metrics'));
  assert(decision.plan.selectedTools.includes('risk-check'));
});

test('another task cannot satisfy a selected Skill prerequisite',async t=>{
  const store=setup(t),draft=fullDraft(),source=draft.understanding.tasks[0];
  const separate=structuredClone(source);separate.taskId='separate';
  source.calls=[];source.evidence=[];draft.understanding.tasks.push(separate);
  let calls=0,feedback='';
  const decision=await planned({question},{store,config,fetchImpl:async(_url,init)=>{
    calls++;if(calls===2)feedback=JSON.parse(init.body).messages.at(-1).content;return response(draft);
  }});
  assert.equal(calls,2);assert.match(feedback,/任务 t1 所选 Skill/);
  assert.match(feedback,/query_database/);assert(decision.planningError);
});
