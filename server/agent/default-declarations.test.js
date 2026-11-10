import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDraft } from './normalize-plan.js';
import { mockExecutionDraft as mockDraft, mockDraft as businessDraft } from './planner.js';
import {compileProposal} from './business-tasks.js';
import { DEFAULT_POLICY } from '../ask/policy.js';
import { AS_OF } from '../ask/catalog.js';
import { INITIAL_DEFAULTS, timeDefault } from '../../shared/business-defaults.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { collectRun, response } from './test-helpers.js';

const question='有什么值得关注的经营问题';
const defaults={version:'current-defaults',values:{...INITIAL_DEFAULTS,salesDays:14,salesCost:'standard'}};
const scope={...timeDefault([], 'sales',defaults.values),region:null,product:null,product_line:null,sales_cost:'standard'};
const context=q=>({input:{question:q},settings:{mandatoryCapabilities:['risk-check']},skills:[],defaults,policy:DEFAULT_POLICY});
const declared=field=>({field,source:'default',version:defaults.version});
const normalize=(draft,q=question)=>normalizeDraft({draft},context(q));

test('empty defaults are materialized for whole analysis scopes and individual fields',()=>{
  for(const field of ['calls.1.input.scope','calls.1.input.scope.sales_cost','calls.1.input.scope.start','calls.1.input.scope.end']){
    const draft=mockDraft({question}),task=draft.understanding.tasks[0];task.evidence.push(declared(field));
    const plan=normalize(draft);
    assert.equal(plan.disposition,'execute',field);assert.deepEqual(plan.tasks[0].scope,scope);
    assert.ok(plan.understanding.tasks[0].evidence.filter(e=>e.source==='default').every(e=>e.version===defaults.version));
    assert.equal(task.calls[1].input.scope.sales_cost,null,'the original model draft remains unchanged');
  }
});

test('default declarations on query periods, boundaries and snapshots use the same resolution',()=>{
  for(const fields of [['calls.0.input.plan.time'],['calls.0.input.plan.time.start'],['calls.0.input.plan.time.start','calls.0.input.plan.time.end']]){
    const draft=mockDraft({question});draft.understanding.tasks[0].evidence.push(...fields.map(declared));
    const plan=normalize(draft);assert.equal(plan.disposition,'execute');
    assert.deepEqual(plan.tasks[0].draft.calls[0].input.plan.time,timeDefault([], 'sales',defaults.values));
  }
  for(const q of ['查询订单HRXC0000031579','查询商品供给0104011001']){
    const draft=mockDraft({question:q}),task=draft.understanding.tasks[0];
    if(task.operation){assert.equal(task.arguments.asOf,undefined);}
    else{task.calls[0].input.asOf=null;task.evidence.push(declared('calls.0.input.asOf'));}
    const plan=normalize(task.operation?compileProposal(draft,{question:q}):draft,q);
    assert.equal(plan.disposition,'execute');assert.equal(plan.tasks[0].draft.calls[0].input.asOf,AS_OF);
    assert.ok(plan.tasks[0].draft.evidence.some(e=>e.field==='calls.0.input.asOf'&&e.version===defaults.version&&e.source==='default'));
  }
});

test('the shared analysis scope also resolves defaults for margin diagnosis',()=>{
  const draft=mockDraft({question}),task=draft.understanding.tasks[0];task.goal='diagnosis';task.skills=['margin-diagnosis'];task.calls[1].tool='explain_margin_change';
  task.evidence.push(declared('calls.1.input.scope'));
  const plan=normalize(draft);assert.equal(plan.disposition,'execute');assert.deepEqual(plan.tasks[0].scope,scope);
});

test('an empty declared methods object receives the configured metric methods',()=>{
  const draft=mockDraft({question});draft.understanding.tasks[0].evidence.push(declared('calls.0.input.plan.methods'));
  const plan=normalize(draft);assert.equal(plan.disposition,'execute');assert.deepEqual(plan.tasks[0].draft.calls[0].input.plan.methods,{sales_cost:'standard'});
});

test('stale defaults and concrete conflicts remain planning errors instead of being overwritten',()=>{
  const changes=[
    t=>t.evidence.push({...declared('calls.1.input.scope.sales_cost'),version:'old-defaults'}),
    t=>t.evidence.push({...declared('calls.1.input.scope'),version:'old-defaults'}),
    t=>{t.calls[1].input.scope.sales_cost='actual';t.evidence.push(declared('calls.1.input.scope.sales_cost'));},
    t=>{t.calls[1].input.scope.start='2026-09-01';t.evidence.push(declared('calls.1.input.scope'));},
    t=>{t.calls[1].input.scope.region='华东';t.evidence.push(declared('calls.1.input.scope'));},
    t=>{t.calls[0].input.plan.time={start:'2026-09-01',end:'2026-09-28'};t.evidence.push(declared('calls.0.input.plan.time'));},
    t=>t.evidence.push(declared('calls.1.input.scope'),{field:'calls.1.input.scope.start',source:'user',quote:'上月'}),
  ];
  for(const change of changes){
    const draft=mockDraft({question});change(draft.understanding.tasks[0]);const plan=normalize(draft);
    assert.notEqual(plan.disposition,'execute');assert.equal(plan.validationErrors[0].code,'INVALID_DEFAULTS');
  }
});

test('quoted periods keep priority over absent defaults, and conflicting declarations stay blocked',()=>{
  const q='上月华东毛利率为什么下降',draft=mockDraft({question:q});
  const original=structuredClone(draft),good=normalize(draft,q);assert.equal(good.disposition,'execute');
  assert.deepEqual(good.tasks[0].scope.start,original.understanding.tasks[0].calls[1].input.scope.start);
  const task=draft.understanding.tasks[0];task.evidence=task.evidence.filter(e=>e.field!=='calls.1.input.scope');task.evidence.push(declared('calls.1.input.scope'));
  const bad=normalize(draft,q);assert.notEqual(bad.disposition,'execute');assert.equal(bad.validationErrors[0].code,'INVALID_DEFAULTS');
});

test('overview executes real query and signal tools with defaulted model scope',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const draft=businessDraft({question});
  const result=await collectRun(question,{store,config:{provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'},fetchImpl:async(_url,init)=>{
    const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    return response(input.schema?draft:Object.hasOwn(input,'prior')?{summaryIds:input.facts.filter(f=>['data','comparison','headline'].includes(f.kind)).slice(0,3).map(f=>f.id)}:{paragraphs:[input.facts.filter(f=>f.required).map(f=>f.id)]});
  }});
  assert.equal(result.run.status,'SUCCESS',result.run.finalReply);
  for(const tool of ['query_database','scan_business_signals'])assert.ok(result.run.steps.some(s=>s.name===tool&&s.status==='OK'),tool);
  assert.ok(result.run.finalReply.length>0);
});
