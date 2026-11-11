import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {once} from 'node:events';
import express from 'express';
import {RuntimeStore} from '../ask/runtime-store.js';
import {annotationVerdict,confirmedDefect,repairQueue} from './feedback-progress.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {annotationDimensions,findRequestRunId,registerReviewRoutes,reviewVisible} from './reviews.js';
import {saveCase,caseLibrary,confirmCase,activeCases,publishAnnotationCase} from '../ask/case-library.js';

async function open(store){
  const app=express();
  app.use(express.json());registerReviewRoutes(app,{store,activeConfig:()=>({provider:'mock'})});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  return {call:(path,method='GET',body)=>fetch(url+path,{method,headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)}),
    async close(){await new Promise(resolve=>server.close(resolve));store.close();}};
}
function seed(store){
  const run={id:'run-one',question:'销售额？',finalReply:'华北收入为 100 元。',promptVersion:'p1',status:'SUCCESS',
    conversationId:'sample-chat',workspace:'local',request:{question:'销售额？',taskRefs:[]},
    policyVersion:DEFAULT_POLICY.version,presentation:{answer:{requestId:'request-one'}},tasks:[]};
  store.put('agent_runs',run.id,run);
  store.recordRequest({id:'request-one',question:run.question,answer:{content:run.finalReply},policy:DEFAULT_POLICY,events:[]});
  return run;
}
async function admit(http,vote){
  const res=await http.call('/api/feedback/'+encodeURIComponent(vote.id)+'/triage','POST',{action:'accept'});
  assert.equal(res.status,200);
  return res.json();
}
const scores=Object.fromEntries(annotationDimensions.map(d=>[d,4]));

test('triage, repeat review and explicit publication reuse identities and freeze each published judgment',async t=>{
  const store=new RuntimeStore(':memory:'),run=seed(store),http=await open(store);t.after(()=>http.close());
  const click=async vote=>(await http.call('/api/feedback','POST',{runId:run.id,vote})).json();
  const vote=await click('down'),inbox='/api/feedback/'+encodeURIComponent(vote.id)+'/triage';
  const queue=async()=>(await(await http.call('/api/annotations?status=pending')).json()).items;
  assert.equal((await queue()).length,0);
  await http.call(inbox,'POST',{action:'decline'});
  assert.equal((await queue()).length,0);
  const sent=await admit(http,vote),path='/api/annotations/'+sent.annotationId;
  assert.equal((await queue())[0].id,sent.annotationId);
  const input={sourceAnnotation:sent.annotationId,turns:[run.question],expectedBehavior:'result',expected_metrics:['sales_amount'],
    coverage:{form:'direct',tasks:['metric']}};
  const publish=(values)=>publishAnnotationCase(store,sent.annotationId,values);
  assert.throws(()=>publish(input),/先完成/);
  const spec={status:'accepted',verdict:'defect',annotator:'测试',dimensions:scores,note:'范围与查询不符',expectedAnswer:'核对地区并给出查询结果'};
  const mark=await(await http.call(path,'PATCH',spec)).json();
  assert.equal(store.list('case_heads').length,0);
  const draft=saveCase(store,{...input,sourceAnnotationUpdatedAt:mark.updatedAt});
  const request={...input,id:draft.id,expectedRevision:draft.revision,sourceAnnotationUpdatedAt:mark.updatedAt};
  const reopened=await(await http.call(inbox,'POST',{action:'reopen',reason:'复核地区'})).json();
  assert.equal(reopened.annotationId,mark.id);assert.equal(reopened.reviewState,'recheck');
  assert.throws(()=>publish(request),/复核/);assert.throws(()=>confirmCase(store,draft.revision),/人工判定/);
  assert.equal((await http.call(path,'PATCH',{...spec,expectedUpdatedAt:mark.updatedAt})).status,409);
  const reviewed=await(await http.call(path,'PATCH',{...spec,expectedUpdatedAt:reopened.reviewToken})).json();
  assert.equal(reviewed.history[0].note,spec.note);
  assert.deepEqual(reviewed.history[0].recheck,{at:reopened.reviewToken,reason:'复核地区'});
  assert.throws(()=>publish(request),/来源标注已变化/);
  const final={...request,sourceAnnotationUpdatedAt:reviewed.updatedAt};
  const published=publish(final);
  assert.equal(publish(final).revision,published.revision);
  assert.equal(caseLibrary(store).find(h=>h.id===draft.id).active.sourceVerdict,'defect');
  await click('none');assert.equal((await(await http.call('/api/feedback/'+run.id)).json()).vote,'none');
  assert.ok(repairQueue(store)(store.get('cases',sent.caseId)));
  assert.equal(store.list('annotations').length,1);assert.equal(store.list('case_heads').length,1);
  assert.equal((await queue()).length,0);
});

test('only an explicit human verdict decides whether an accepted label identifies a defect',()=>{
  const legacy={status:'accepted',dimensions:{...scores,correctness:2}};
  assert.equal(confirmedDefect(legacy),false);assert.equal(annotationVerdict(legacy),null);
  assert.equal(annotationVerdict({...legacy,dimensions:scores}),null);
  assert.equal(confirmedDefect({...legacy,verdict:'meets_expectation'}),false);
  assert.equal(confirmedDefect({...legacy,dimensions:scores,verdict:'defect'}),true);
  assert.equal(confirmedDefect({...legacy,status:'rejected'}),false);
  assert.equal(annotationVerdict({status:'accepted',dimensions:{}}),null);
});

test('one dislike saves the published QA; admission creates exactly one unscored annotation and retains history',async t=>{
  const store=new RuntimeStore(':memory:'),run=seed(store),http=await open(store);t.after(()=>http.close());
  assert.equal(findRequestRunId(store,'request-one'),run.id);
  store.put('feedback','request-one',{id:'request-one',runId:run.id,requestId:'request-one',source:'rating',vote:'down',score:2,createdAt:'2025-01-01T00:00:00Z'});
  store.put('requests','request-one',{...store.get('requests','request-one'),question:'改写后的工具问题',answer:{content:'工具计算的附属答案'}});
  assert.deepEqual((await(await http.call('/api/ratings')).json()).items,[]);
  const click=async(body)=>await(await http.call('/api/feedback','POST',body)).json();
  const intake=await click({runId:run.id,vote:'down'});
  assert.equal(intake.reviewState,'unsubmitted');assert.equal(store.list('annotations').length,0);
  assert.equal((await http.call('/api/annotations','POST',{runId:run.id})).status,409);
  const initial=await admit(http,intake);assert.equal((await admit(http,intake)).annotationId,initial.annotationId);
  assert.equal(initial.reason,'');assert.equal(initial.score,null);
  assert.equal(initial.assessment.status,'unavailable');assert.equal(initial.assessment.outcome,undefined);
  const task=await(await http.call('/api/annotations/'+initial.annotationId)).json();
  assert.equal(task.feedbackId,initial.id);assert.equal(task.status,'pending');assert.equal(task.annotator,'');assert.deepEqual(task.dimensions,{});
  assert.equal(task.feedback.assessment.status,'unavailable');
  const second=await click({requestId:'request-one',vote:'down'});
  assert.equal(second.id,initial.id);assert.equal(second.revision,initial.revision);
  const details={runId:run.id,requestId:'request-one',vote:'down',tags:['答非所问','解释不清'],comment:'缺少范围'};
  const rating=await click(details);
  assert.deepEqual(rating.lastDislike.tags,details.tags);
  assert.equal((await click(details)).revision,rating.revision);
  assert.equal(rating.caseId,initial.caseId);assert.equal(rating.annotationId,initial.annotationId);assert.equal(rating.revision,2);
  assert.equal(rating.answer,run.finalReply);assert.equal(rating.question,run.question);
  assert.equal((await(await http.call('/api/feedback/'+run.id)).json()).id,rating.id);
  assert.equal(store.list('annotations').length,1);assert.equal(store.list('cases').length,1);
  const results=await (await http.call('/api/ratings?vote=down&problemType='+encodeURIComponent('答非所问'))).json();
  assert.equal((await (await http.call('/api/ratings?vote=down&problemType='+encodeURIComponent('解释不清'))).json()).items[0].id,rating.id);
  assert.equal(results.items.length,1);assert.equal(results.items[0].lifecycle.stage,'待标注');assert.equal((await(await http.call('/api/ratings?end=2000-01-02')).json()).items.length,0);
  for(const body of [{runId:run.id,score:2},{runId:run.id,requestId:'foreign',vote:'down'},{runId:'bad',vote:'down'},{runId:run.id,vote:'down',reason:'伪造标签'},{...details,tags:['未知标签']}]){
    assert.ok((await http.call('/api/feedback','POST',body)).status>=400);
  }
  assert.ok((await http.call('/api/ratings','POST',{runId:run.id,score:2})).status>=400);
  assert.equal(store.list('cases').length,1);assert.equal(store.get('feedback',rating.id).revision,2);
  assert.equal(store.get('feedback','request-one').source,'rating');
  const like=await click({runId:run.id,vote:'up'});assert.deepEqual(like.lastDislike,rating.lastDislike);
  assert.equal((await(await http.call('/api/ratings?vote=down')).json()).items[0].id,rating.id);
  // Archived actual thumbs without a Run are still visible under the original request.
  store.recordRequest({id:'archive',question:'曾经的问题',answer:{content:'历史答案'}});
  store.put('feedback','archive',{requestId:'archive',vote:'up',reason:'',comment:'',createdAt:'2020-01-01T00:00:00Z'});
  const old=(await(await http.call('/api/ratings?end=2020-01-02')).json()).items[0];
  assert.equal(old.vote,'up');assert.equal(old.score,null);assert.equal(old.runId,null);assert.equal(old.answer,'历史答案');
});

test('review, export, reopen and promotion preserve evidence, while a changed workspace policy hides it',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ops-reviews-')),file=join(dir,'reviews.sqlite');
  let store=new RuntimeStore(file),http=await open(store);
  t.after(async()=>{await http.close();assert.equal(dirname(dir),tmpdir());assert.ok(basename(dir).startsWith('ops-reviews-'));rmSync(dir,{recursive:true,force:true});});
  const run=seed(store),rating=await admit(http,await(await http.call('/api/feedback','POST',{runId:run.id,vote:'down'})).json());
  const draft=await(await http.call('/api/annotations/'+rating.annotationId)).json();
  assert.equal(draft.status,'pending');assert.equal(draft.caseId,rating.caseId);assert.equal(store.list('cases').length,1);
  assert.equal((await http.call('/api/annotations/'+draft.id,'PATCH',{status:'accepted'})).status,400);
  assert.equal((await http.call('/api/annotations','POST',{runId:run.id})).status,409);
  const data={status:'accepted',annotator:'王芳',problemType:'答非所问',note:'=公式,"原话"\n第二行',expectedAnswer:'应当明确华北范围和金额',dimensions:{...scores,completeness:2},expectedUpdatedAt:draft.updatedAt};
  assert.equal((await http.call('/api/annotations/'+draft.id,'PATCH',data)).status,400);
  const update=await http.call('/api/annotations/'+draft.id,'PATCH',{...data,verdict:'defect'});
  assert.equal(update.status,200);const approved=await update.json();
  assert.equal(approved.caseId,rating.caseId);assert.equal(approved.score,2);assert.equal(approved.verdict,'defect');
  const wrong=await http.call('/api/annotations/'+draft.id,'PATCH',{status:'rejected',expectedUpdatedAt:'stale'});assert.equal(wrong.status,409);
  // Use the existing case workflow and leave the new expectation in draft.
  const c=saveCase(store,{turns:[approved.question],type:'单指标',expectedKind:'result',expected_metrics:['sales_amount'],note:'人工核对',sourceAnnotation:approved.id});
  assert.equal(c.status,'draft');assert.equal(c.sourceIssue,approved.caseId);
  await http.close();store=new RuntimeStore(file);http=await open(store);
  assert.deepEqual(await(await http.call('/api/annotations/'+draft.id)).json(),approved);
  const {steps,...queueRow}=approved;assert.deepEqual(steps,[]);
  assert.deepEqual((await(await http.call('/api/annotations?status=accepted')).json()).items,[queueRow]);
  const response=await http.call('/api/annotations/export?status=accepted');assert.match(response.headers.get('content-type'),/text\/csv/);
  const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.subarray(0,3).toString('hex'),'efbbbf');
  const csv=bytes.toString('utf8');assert.ok(csv.includes('correctness,relevance,completeness,safety,tone,overall'));assert.ok(csv.includes('"\'=公式,""原话""\n第二行"'));
  assert.equal((await http.call('/api/annotations/'+draft.id,'PATCH',{dimensions:{...scores,overall:8}})).status,400);
  store.put('settings','workspace_policy',{...DEFAULT_POLICY,version:'narrower',regions:['华东']});
  assert.equal(reviewVisible(store,store.get('cases',approved.caseId)),false);
  assert.equal((await http.call('/api/annotations/'+draft.id)).status,403);
  assert.equal((await http.call('/api/ratings/'+encodeURIComponent(rating.id))).status,403);
  assert.deepEqual((await(await http.call('/api/annotations')).json()).items,[]);
  assert.deepEqual((await(await http.call('/api/ratings')).json()).items,[]);
  assert.ok(!(await(await http.call('/api/annotations/export')).text()).includes(approved.question));
});

test('a positive accepted annotation becomes a traceable evaluation draft without opening a Bad Case or confirming expectations',async t=>{
  const store=new RuntimeStore(':memory:'),run=seed(store),http=await open(store);t.after(()=>http.close());
  const review=await(await http.call('/api/annotations','POST',{runId:run.id,annotator:'运营',note:'可作为正向样本',dimensions:scores})).json();
  const input={sourceAnnotation:review.id,type:'单指标',expectedKind:'result',turns:[run.question],expected_metrics:['sales_amount'],note:'核对已知范围'};
  assert.throws(()=>saveCase(store,input),/已接受/);
  const updated=await(await http.call('/api/annotations/'+review.id,'PATCH',{status:'accepted',verdict:'meets_expectation',expectedAnswer:'华北收入为 100 元。',dimensions:{...scores,tone:2}})).json();
  assert.equal(updated.verdict,'meets_expectation');assert.equal(updated.caseId,null);
  const draft=saveCase(store,input),head=caseLibrary(store).find(c=>c.id===draft.id);
  assert.equal(head.active,null);assert.equal(head.draft.sourceAnnotation,updated.id);
  assert.equal(head.draft.sourceRunId,run.id);assert.equal(head.draft.sourceAnnotationUpdatedAt,updated.updatedAt);
  assert.equal(store.list('cases').length,0);
  await http.call('/api/annotations/'+review.id,'PATCH',{note:'复核后有补充'});
  assert.throws(()=>confirmCase(store,draft.revision),/来源标注已变化/);
  store.put('settings','workspace_policy',{...DEFAULT_POLICY,version:'restricted',regions:['华东']});
  assert.ok(!caseLibrary(store).some(c=>c.id===draft.id));assert.throws(()=>saveCase(store,input),/工作区访问策略/);
});

test('an accepted historical label without a verdict keeps its raw scores but cannot create, confirm, or run a linked case',async t=>{
  const store=new RuntimeStore(':memory:'),run=seed(store),http=await open(store);t.after(()=>http.close());
  const click=await admit(http,await(await http.call('/api/feedback','POST',{runId:run.id,vote:'down'})).json());
  const legacy={...store.get('annotations',click.annotationId),status:'accepted',dimensions:{...scores,correctness:1},expectedAnswer:'华北收入为 100 元。'};
  store.put('annotations',legacy.id,legacy);
  const [feedback]=(await(await http.call('/api/ratings')).json()).items;
  assert.equal(feedback.lifecycle.stage,'待补人工判定');assert.equal(feedback.annotationVerdict,null);
  const [mark]=(await(await http.call('/api/annotations?status=accepted')).json()).items;
  assert.equal(mark.dimensions.correctness,1);assert.ok(!('effectiveVerdict'in mark)&&!('verdictInferred'in mark));
  assert.ok(!repairQueue(store)(store.get('cases',click.caseId)));
  const input={sourceAnnotation:legacy.id,type:'单指标',expectedKind:'result',turns:[legacy.question],expected_metrics:['sales_amount'],note:'原标注的预期'};
  assert.throws(()=>saveCase(store,input),/人工判定|判定回答质量/);
  const oldCase={id:'historic-case',revision:'old',sourceAnnotation:legacy.id,sourceAnnotationUpdatedAt:legacy.updatedAt};
  store.put('case_versions','old',oldCase);store.put('case_heads',oldCase.id,{id:oldCase.id,draft:'old',active:'old'});
  assert.throws(()=>confirmCase(store,'old'),/人工判定/);assert.throws(()=>activeCases(store,[oldCase.id]),/确认/);
  assert.equal(caseLibrary(store).find(c=>c.id===oldCase.id).active.needsReview,true);
});

test('feedback diagnosis cites this reply’s trace, separates the symptom from responsibility and leaves insufficient evidence open',async t=>{
  const store=new RuntimeStore(':memory:'),run=seed(store);
  store.put('agent_runs',run.id,{...run,steps:[{stepId:'s01',type:'planner',name:'planner',status:'OK',output:{region:'华南'}}]});
  const http=await open(store);t.after(()=>http.close());
  const vote=await admit(http,await(await http.call('/api/feedback','POST',{runId:run.id,vote:'down',tags:['答非所问']})).json());
  const path='/api/annotations/'+vote.annotationId;
  const progress=async()=> (await(await http.call('/api/ratings?vote=down')).json()).items[0].lifecycle;
  const pending=await(await http.call(path,'PATCH',{status:'pending',verdict:'insufficient_evidence',annotator:'测试',
    note:'缺少原始口径说明。'})).json();
  assert.equal(pending.verdict,'insufficient_evidence');assert.equal((await progress()).stage,'证据不足，待补充');
  assert.equal(repairQueue(store)(store.get('cases',vote.caseId)),false);
  const fields={status:'accepted',verdict:'defect',dimensions:scores,problemType:'返回了另一地区的数字',expectedAnswer:'华北范围的数字。',
    note:'原问题为华北，规划输出是华南。',diagnosis:{stage:'planner',stepId:'s01',action:'执行前核对用户明确给出的地区。'}};
  assert.equal((await http.call(path,'PATCH',{...fields,diagnosis:{...fields.diagnosis,stepId:'other-step'}})).status,400);
  const saved=await(await http.call(path,'PATCH',fields)).json(),read=await(await http.call(path)).json();
  assert.equal(saved.id,vote.annotationId);assert.deepEqual(read.diagnosis,fields.diagnosis);
  assert.deepEqual(read.steps[0].output,{region:'华南'});assert.equal(read.feedback.tags[0],'答非所问');
  assert.equal((await progress()).stage,'已确认问题');assert.equal(store.list('cases').length,1);
  await http.call('/api/feedback','POST',{runId:run.id,vote:'up'});
  assert.equal((await progress()).stage,'已撤回点踩');assert.equal(repairQueue(store)(store.get('cases',vote.caseId)),true);
});

test('feedback reads the decisions and trace from its original annotation; ordinary edits retain the prior evidence',async t=>{
  const store=new RuntimeStore(':memory:'),run=seed(store);
  store.put('agent_runs',run.id,{...run,steps:[{stepId:'region',type:'planner',name:'planner',input:{region:'华北'},output:{region:'华南'}}]});
  const http=await open(store);t.after(()=>http.close());
  const vote=await(await http.call('/api/feedback','POST',{runId:run.id,vote:'down'})).json();
  const detail='/api/ratings/'+encodeURIComponent(vote.id),inbox='/api/feedback/'+encodeURIComponent(vote.id)+'/triage';
  const get=async path=>{const res=await http.call(path);assert.equal(res.status,200);return res.json();};
  const unreviewed=await get(detail);
  assert.equal(unreviewed.annotation,null);assert.equal(unreviewed.steps[0].input.region,'华北');
  assert.equal((await http.call(inbox,'POST',{action:'decline',reason:'x'.repeat(501)})).status,400);
  await http.call(inbox,'POST',{action:'decline',reason:'先核对销售范围'});
  const sent=await(await http.call(inbox,'POST',{action:'accept',reason:'发现两处地区不一致'})).json();
  const path='/api/annotations/'+sent.annotationId;
  assert.deepEqual((await get(detail)).triageHistory.map(({decision,reason})=>[decision,reason]),[['declined','先核对销售范围'],['accepted','发现两处地区不一致']]);
  const first={status:'accepted',verdict:'defect',annotator:'初核',dimensions:scores,note:'规划选错地区',expectedAnswer:'使用华北数据',
    problemType:'地区不符',diagnosis:{stage:'planner',stepId:'region',action:'核对地区'}};
  const save=async body=>{const res=await http.call(path,'PATCH',body);assert.equal(res.status,200);return res.json();};
  const original=await save(first);
  assert.deepEqual(original.history||[],[]); // Automatically admitting the task did not create a judgment.
  const updated=await save({expectedUpdatedAt:original.updatedAt,verdict:'meets_expectation',annotator:'复查人',note:'原答另有地区说明'});
  const expectedHistory=[{...first,updatedAt:original.updatedAt}];
  assert.deepEqual(updated.history,expectedHistory);
  assert.equal((await save({expectedUpdatedAt:updated.updatedAt,note:updated.note})).updatedAt,updated.updatedAt);
  assert.equal((await http.call(path,'PATCH',{expectedUpdatedAt:original.updatedAt,note:'过期表单'})).status,409);
  assert.equal((await http.call(path,'PATCH',{verdict:'defect',diagnosis:{stage:'planner',stepId:'foreign'}})).status,400);
  const [feedback,annotation]=await Promise.all([get(detail),get(path)]);
  assert.equal(feedback.annotation.verdict,'meets_expectation');
  assert.deepEqual(feedback.annotation.history,expectedHistory);assert.deepEqual(feedback.annotation.history,annotation.history);
  assert.deepEqual(feedback.steps,annotation.steps);assert.equal(feedback.steps[0].id,expectedHistory[0].diagnosis.stepId);
  await save({status:'pending',verdict:'insufficient_evidence',note:'还需要地区原始记录'});
  await http.call('/api/feedback','POST',{runId:run.id,vote:'none'});
  const withdrawn=await get(detail);
  assert.equal(withdrawn.annotation.verdict,'insufficient_evidence');assert.equal(withdrawn.annotation.history.length,2);
  const archive=await get(path);
  assert.equal(archive.archived,true);assert.deepEqual(archive.history,withdrawn.annotation.history);
  assert.ok((await get('/api/annotations')).items.some(m=>m.id===sent.annotationId&&m.archived));
  assert.equal((await get('/api/annotations?status=pending')).items.length,0);
  assert.equal((await http.call(path,'PATCH',{note:'已撤回的待办不能编辑'})).status,409);
  const foreign={...store.get('annotations',sent.annotationId),feedbackId:'different-feedback'};
  store.put('annotations',sent.annotationId,foreign);
  assert.equal((await http.call(detail)).status,409);
});
