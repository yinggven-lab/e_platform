import assert from 'node:assert/strict';
import test from 'node:test';
import {RuntimeStore} from '../ask/runtime-store.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {resumeFeedbackAssessments,scheduleFeedbackAssessment} from './feedback-assessment.js';

const config={provider:'openai-compatible',baseURL:'https://fixture.invalid',key:'fixture',model:'review-fixture'};
const judge=(outcome='suspected_issue',ids=['A','E2'])=>({outcome,summary:'回复中的范围与合计记录不符，应复核。',evidenceIds:ids});
const reply=value=>Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t){
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const answer={scope:'上月华北',totals:{sales_amount:10},sources:[{doc:'销售记录',section:'汇总',excerpt:'已入账销售额 10 元。'}]};
  const run={id:'r',workspace:'local',policyVersion:DEFAULT_POLICY.version,presentation:{answer},steps:[{name:'private-step',output:'私密调试记录'}]};
  store.put('agent_runs','r',run);
  const feedback={id:'f',runId:'r',source:'vote',vote:'down',policyVersion:DEFAULT_POLICY.version,question:'上月华北销售额？',answer:'上月华南销售额 20 元。',comment:'应查华北。',revision:1,promptVersion:'p1',annotationId:'a',caseId:'c'};
  store.put('feedback','f',feedback);
  return {store,feedback};
}

test('a real assessment uses the published QA and its own evidence; it never writes a human judgment',async t=>{
  const {store,feedback}=setup(t);let calls=0,wire;
  const input={store,feedback,config,fetchImpl:async(_,init)=>{calls++;wire=JSON.parse(init.body);return reply(judge());}};
  assert.equal(scheduleFeedbackAssessment(input).assessment.status,'pending');
  scheduleFeedbackAssessment(input);await tick();
  const saved=store.get('feedback','f').assessment;
  assert.equal(calls,1);
  assert.equal(saved.status,'completed');assert.equal(saved.model,config.model);assert.equal(saved.feedbackRevision,1);
  assert.equal(saved.runId,'r');assert.equal(saved.answerPromptVersion,'p1');assert.deepEqual(saved.evidence.map(e=>e.id),['A','E2']);
  assert.ok(saved.evidence[1].text.includes('10'));assert.equal(saved.outcome,'suspected_issue');
  assert.doesNotMatch(JSON.stringify(wire),/private-step|私密调试记录/);
  assert.ok(JSON.parse(wire.messages[1].content).sources.some(s=>s.id==='F'&&s.text==='应查华北。'));
  assert.equal(store.list('annotations').length,0);assert.equal(store.list('evals').length,0);
  scheduleFeedbackAssessment({...input,retry:true});await tick();assert.equal(calls,1);
});

test('missing models and invented evidence remain visibly unevaluated; retry uses the same snapshot',async t=>{
  const {store,feedback}=setup(t);
  const offline=scheduleFeedbackAssessment({store,feedback,config:{provider:'mock'}});
  assert.equal(offline.assessment.status,'unavailable');assert.equal(offline.assessment.outcome,undefined);
  let calls=0;
  scheduleFeedbackAssessment({store,feedback,config,retry:true,fetchImpl:async()=>{calls++;return reply(judge('suspected_issue',['invented']));}});await tick();
  assert.equal(calls,2);const failed=store.get('feedback','f').assessment;assert.equal(failed.status,'failed');assert.equal(failed.outcome,undefined);
  scheduleFeedbackAssessment({store,feedback,config,retry:true,fetchImpl:async()=>reply(judge('insufficient_evidence',['Q','A']))});await tick();
  assert.equal(store.get('feedback','f').assessment.outcome,'insufficient_evidence');
});

test('a new feedback revision or policy stops a late reply from overwriting current review evidence',async t=>{
  const {store,feedback}=setup(t);let release;
  const held=new Promise(resolve=>{release=resolve;});
  scheduleFeedbackAssessment({store,feedback,config,fetchImpl:()=>held});await tick();
  const newFeedback=store.put('feedback','f',{...store.get('feedback','f'),revision:2,comment:'还漏答毛利。'});
  scheduleFeedbackAssessment({store,feedback:newFeedback,config,fetchImpl:async()=>reply(judge('insufficient_evidence',['A']))});await tick();
  release(reply(judge()));await tick();
  assert.equal(store.get('feedback','f').assessment.feedbackRevision,2);
  assert.equal(store.get('feedback','f').assessment.outcome,'insufficient_evidence');
  const next=store.put('feedback','f',{...store.get('feedback','f'),revision:3});
  let finish;
  scheduleFeedbackAssessment({store,feedback:next,config,fetchImpl:()=>new Promise(resolve=>{finish=resolve;})});await tick();
  store.put('settings','workspace_policy',{...DEFAULT_POLICY,version:'narrowed'});
  finish(reply(judge()));await tick();
  assert.notEqual(store.get('feedback','f').assessment.status,'completed');
});

test('restart resumes saved pending votes but skips completed, withdrawn, and legacy scores',async t=>{
  const {store,feedback}=setup(t);let calls=0;
  store.put('feedback','f',{...feedback,assessment:{status:'pending',feedbackRevision:1,attemptId:'lost-process'}});
  store.put('feedback','old-score',{...feedback,id:'old-score',source:'rating'});
  store.put('feedback','up',{...feedback,id:'up',vote:'up'});
  resumeFeedbackAssessments({store,config,fetchImpl:async()=>{calls++;return reply(judge());}});await tick();
  assert.equal(calls,1);assert.equal(store.get('feedback','f').assessment.status,'completed');
  assert.equal(store.get('feedback','old-score').assessment,undefined);
  assert.equal(store.get('feedback','up').assessment,undefined);
});
