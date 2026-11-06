import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from '../agent/runner.js';
import {localContinuation} from '../agent/conversation-state.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {annotationCaseSource,replayTurn} from './case-replay.js';

function harness(t){
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const config={provider:'mock'};
  const session=id=>{
    const state={refs:[]};
    return async({question,context})=>{
      const run=await executeRun({question,context,conversationId:id},{store,config,conversationState:state});
      Object.assign(state,localContinuation(state,run));return run;
    };
  };
  return {store,session};
}

test('replay a real clicked suggestion using the new run/task and bound arguments; never substitute a typed query',async t=>{
  const {store,session}=harness(t),ask=session('original');
  const original=await ask({question:'上月华北奶油类目毛利率'});
  const click=original.presentation.answer.suggestions.find(s=>s.direction==='breakdown');
  const last=await ask(click);assert.equal(last.status,'SUCCESS');
  const item=annotationCaseSource(store,{runId:last.id,policyVersion:DEFAULT_POLICY.version,question:last.question});
  assert.equal(item.replayError,undefined);assert.deepEqual(item.turns,[original.question,last.question]);
  assert.equal(item.actions[0].fromTurn,1);assert.equal(item.actions[0].turn,2);
  assert.ok(!JSON.stringify(item).includes(original.id));
  const replay=session('evaluation'),first=await replay(replayTurn(item,1,[]));
  const operation=replayTurn(item,2,[first]);
  assert.equal(operation.context.runId,first.id);assert.notEqual(first.id,original.id);
  const result=await replay(operation);
  const actual=result.tasks[0].plan.draft.calls[0].input.plan,expected=last.tasks[0].plan.draft.calls[0].input.plan;
  assert.deepEqual(actual.filters,expected.filters);assert.deepEqual(actual.time,expected.time);assert.deepEqual(actual.metrics,expected.metrics);
  const wrong=structuredClone(first);
  wrong.tasks[0].followUps.find(s=>s.direction==='breakdown').task.calls[0].input.plan.filters.region='华南';
  assert.throws(()=>replayTurn(item,2,[wrong]),e=>e.code==='CASE_REPLAY'&&/范围已改变/.test(e.message));
  assert.throws(()=>replayTurn({...item,actions:[{...item.actions[0],fromTurn:99}]},2,[first]),e=>e.code==='EVAL_REPLAY_INPUT');
  first.presentation.answer.suggestions=[];
  assert.throws(()=>replayTurn(item,2,[first]),/不能改用手输/);
});

test('a typed clarification replays in its original conversation; a missing or cross-workspace dependency is explicit',async t=>{
  const {store,session}=harness(t),ask=session('original');
  const first=await ask({question:'查询商品供给'});
  const last=await ask({question:'奶油'});
  assert.equal(last.status,'NEEDS_INPUT');
  const review={runId:last.id,policyVersion:DEFAULT_POLICY.version,question:last.question};
  const item=annotationCaseSource(store,review);assert.equal(item.replayError,undefined);
  assert.deepEqual(item.turns,[first.question,'奶油']);assert.equal(item.actions[0].implicit[0].fromTurn,1);
  const repeat=session('evaluation'),newFirst=await repeat(replayTurn(item,1,[]));
  assert.deepEqual(replayTurn(item,2,[newFirst]),{question:'奶油'});
  const second=await repeat(replayTurn(item,2,[newFirst]));
  assert.ok(second.presentation.answer.choices.length>=2);
  store.put('agent_runs',first.id,{...first,policyVersion:'other'});
  const locked=annotationCaseSource(store,review);
  assert.match(locked.replayError,/访问范围/);assert.deepEqual(locked.turns,['奶油']);
  assert.throws(()=>replayTurn(locked,1,[]),/访问范围/);
  store.put('agent_runs',last.id,{...last,workspace:'coze'});
  assert.match(annotationCaseSource(store,review).replayError,/Coze/);
});

test('a mistaken new-task classification must not erase the actual previous question from a complaint',t=>{
  const {store}=harness(t);
  const save=(id,question,refs)=>store.put('agent_runs',id,{id,question,workspace:'local',policyVersion:DEFAULT_POLICY.version,
    status:'SUCCESS',conversationId:'scope',tasks:[{taskId:'query',request:question,plan:{draft:{goal:'business_query'}}}],
    plan:{understanding:{action:'new_task'}},request:{question,taskRefs:refs}});
  const before=save('before','上月华南毛利率',[]),lost=save('lost','按商品看',[{runId:'before',taskId:'query'}]);
  const sample=run=>annotationCaseSource(store,{runId:run.id,question:run.question,policyVersion:DEFAULT_POLICY.version});
  const source=sample(lost);assert.equal(source.replayError,undefined);
  assert.deepEqual(source.turns,[before.question,lost.question]);assert.equal(source.actions[0].implicit[0].fromTurn,1);
  for(let n=3;n<=9;n++)save('n'+n,'第'+n+'轮',[{runId:n===3?'lost':'n'+(n-1),taskId:'query'}]);
  const over=sample(store.get('agent_runs','n9'));assert.match(over.replayError,/超过八轮/);
  assert.deepEqual(over.turns,['第9轮']);
});

test('a single saved request can replay its exact published QA, never an unknown context or a missing parent Run',t=>{
  const {store}=harness(t),mark={requestId:'request',workspace:'local',question:'经营中要关注什么？',answer:'请先选择指标。'};
  const record={id:'request',question:mark.question,answer:{requestId:'request',content:mark.answer},context:null};
  store.put('requests','request',record);
  const source=annotationCaseSource(store,mark);
  assert.equal(source.replayError,undefined);assert.deepEqual(replayTurn(source,1,[]),{question:mark.question});
  for(const mismatch of [{...mark,answer:'别的回复'},{...mark,runId:'lost-run'},{...mark,workspace:'coze'}])
    assert.ok(annotationCaseSource(store,mismatch).replayError);
  for(const context of [undefined,{kind:'agent',runId:'previous'}]){
    store.put('requests','request',{...record,context});assert.ok(annotationCaseSource(store,mark).replayError);
  }
  store.put('requests','request',{...record,policy:{version:'other'}});assert.ok(annotationCaseSource(store,mark).replayError);
});
