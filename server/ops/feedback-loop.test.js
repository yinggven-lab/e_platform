import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from '../agent/runner.js';
import {caseDislikeId,saveFeedbackVote,triageFeedback,listRatings} from './reviews.js';
import {saveCase,confirmCase,activeCases,manageCase} from '../ask/case-library.js';
import {startEvaluation} from '../ask/evaluation.js';
import {linkIssues,relateExistingCase,updateIssue} from '../ask/issues.js';

test('a historical repair remains readable with a pending annotation and no passing report',async t=>{
  const store=new RuntimeStore(':memory:');
  t.after(()=>store.close());
  const run=await executeRun({question:'上月华北销售额是多少？',conversationId:'historical-feedback'},{store,config:{provider:'mock'}});
  const vote=triageFeedback(store,saveFeedbackVote(store,{runId:run.id,vote:'down'}).id,{action:'accept'});
  const old=store.get('cases',vote.caseId);
  store.put('cases',old.id,{...old,status:'已解决',review:'已核对商品字典和查询结果。'});
  const progress=()=>listRatings(store,{vote:'down'})[0].lifecycle;
  const life=progress();
  assert.equal(life.stage,'待标注');
  assert.equal(life.archivedRepair.review,'已核对商品字典和查询结果。');
  assert.equal(life.case,null);
  assert.equal(store.list('cases').length,1);
  assert.equal(store.list('annotations').length,1);
  store.put('cases',old.id,{...store.get('cases',old.id),feedbackId:'unrelated-feedback'});
  assert.equal(progress().archivedRepair,null);
});

test('feedback follows its reviewed case revision through failed and passing reruns without opening a duplicate repair',async t=>{
  const store=new RuntimeStore(':memory:'),config={provider:'mock'};t.after(()=>store.close());
  const question='上月华北销售额是多少？';
  const run=await executeRun({question,conversationId:'feedback-lifecycle'},{store,config});
  const vote=triageFeedback(store,saveFeedbackVote(store,{runId:run.id,vote:'down'}).id,{action:'accept'}),mark=store.get('annotations',vote.annotationId);
  const input={turns:[question],expectedKind:'result',type:'单指标',expected_metrics:['sales_amount'],
    expected_values:{sales_amount:0},sourceAnnotation:mark.id,note:'核对销售额及表达。'};
  const progress=()=>listRatings(store,{runId:run.id,vote:'down'})[0].lifecycle;
  assert.equal(progress().stage,'待标注');assert.throws(()=>saveCase(store,input),/已接受|已采纳/);
  store.put('annotations',mark.id,{...mark,status:'accepted',verdict:'defect',annotator:'测试',
    note:'核对金额',expectedAnswer:run.finalReply,updatedAt:'2026-11-04T01:00:00Z'});
  const initial=saveCase(store,input);assert.equal(initial.sourceFeedback,vote.id);assert.equal(initial.sourceIssue,vote.caseId);
  assert.equal(saveCase(store,input).revision,initial.revision);
  assert.equal(progress().stage,'用例待确认');confirmCase(store,initial.revision);
  assert.equal(progress().stage,'待回归');
  const evaluate=()=>startEvaluation({store,config,promptId:store.release().active,caseIds:[initial.id]}).promise;
  const failed=await evaluate();assert.equal(failed.results[0].pass,false);assert.equal(failed.results[0].issueId,vote.caseId);
  assert.equal(store.list('cases').length,1);assert.equal(progress().stage,'回归未通过');
  const revised=saveCase(store,{...input,expected_values:{sales_amount:run.presentation.answer.totals.sales_amount}});
  assert.equal(revised.id,initial.id);confirmCase(store,revised.revision);assert.equal(progress().stage,'待回归');
  const passed=await evaluate();assert.equal(passed.results[0].pass,true);assert.equal(progress().case.formal.id,passed.id);
  assert.equal(progress().stage,'回归通过');assert.notEqual(store.get('cases',vote.caseId).status,'已解决');
  store.put('annotations',mark.id,{...store.get('annotations',mark.id),updatedAt:'2026-11-04T02:00:00Z'});
  assert.throws(()=>activeCases(store,[initial.id]),/已经确认/);assert.equal(progress().stage,'用例待复核');
});

test('a case is attributed to a dislike only through the matching original vote and annotation, including derived copies',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const run=await executeRun({question:'上月华南销售额是多少？',conversationId:'eval-case-origin'},{store,config:{provider:'mock'}});
  const vote=triageFeedback(store,saveFeedbackVote(store,{runId:run.id,vote:'down'}).id,{action:'accept'});
  const mark=store.get('annotations',vote.annotationId);
  store.put('annotations',mark.id,{...mark,status:'accepted',verdict:'defect',expectedAnswer:'回答销售额。'});
  const item=saveCase(store,{turns:[run.question],expectedKind:'result',sourceAnnotation:mark.id,expected_metrics:['sales_amount']});
  const copy=manageCase(store,item.id,'copy',undefined,item.revision);
  assert.equal(caseDislikeId(store,item),vote.id);
  assert.equal(caseDislikeId(store,copy),vote.id);
  assert.equal(caseDislikeId(store,{sourceRunId:run.id}),null);
  assert.equal(caseDislikeId(store,{sourceIssue:vote.caseId}),null);
  assert.equal(caseDislikeId(store,{...item,sourceRunId:'another-run'}),null);
  assert.equal(caseDislikeId(store,{...item,sourceAnnotation:'another-label'}),null);
  saveFeedbackVote(store,{runId:run.id,vote:'up'});
  assert.equal(caseDislikeId(store,item),vote.id);
});

test('reusing a library test links its actual report without changing its origin, closing the complaint, or replacing its own draft',async t=>{
  const store=new RuntimeStore(':memory:'),config={provider:'mock'};t.after(()=>store.close());
  const run=await executeRun({question:'上月华南销售额多少？',conversationId:'related-test'},{store,config});
  const vote=triageFeedback(store,saveFeedbackVote(store,{runId:run.id,vote:'down'}).id,{action:'accept'}),mark=store.get('annotations',vote.annotationId);
  const issue=()=>store.get('cases',vote.caseId);
  const link=(id,prior=null)=>relateExistingCase(store,issue(),{caseId:id,expectedCaseId:prior});
  assert.throws(()=>link('E001'),/已核实/);
  store.put('annotations',mark.id,{...mark,status:'accepted',verdict:'defect',expectedAnswer:'回答华南销售额。'});
  assert.throws(()=>link('missing'),/其他可用用例/);
  link('E001');assert.throws(()=>link('E002'),/已变化/);
  const actual=await startEvaluation({store,config,promptId:store.release().active,caseIds:['E001']}).promise;
  const progress=()=>listRatings(store,{vote:'down'})[0].lifecycle;
  const shared=progress();
  assert.equal(shared.case,null);assert.equal(shared.stage,'已确认问题');
  assert.equal(shared.relatedCase.formal.id,actual.id);assert.equal(shared.relatedCase.formal.status,actual.results[0].status);
  assert.equal(store.list('case_heads').length,0);
  if(actual.results[0].status==='PASS')assert.throws(()=>updateIssue(store,vote.caseId,{status:'已解决',category:'理解错误',
    review:'验证相似问题',fixType:'计算规则',fixNote:'修正条件',regressionCaseId:'E001',verificationId:actual.id},config),/这条反馈/);
  const own=saveCase(store,{turns:[mark.question],expectedKind:'result',sourceAnnotation:mark.id,expected_metrics:['sales_amount']});
  const trial=await startEvaluation({store,config,promptId:store.release().active,suite:'draft',caseIds:[own.id]}).promise;
  const both=progress();
  assert.equal(both.case.trial.id,trial.id);assert.equal(both.case.trial.status,trial.results[0].status);
  assert.equal(both.case.formal,null);assert.equal(both.relatedCase.formal.id,actual.id);
  confirmCase(store,own.revision);assert.equal(progress().stage,'待回归');assert.equal(progress().relatedCase.id,'E001');
  assert.equal(store.list('annotations').length,1);assert.equal(store.list('cases').length,1);
  const secondRun=await executeRun({question:'上月华东销售额多少？',conversationId:'related-child'},{store,config});
  const second=triageFeedback(store,saveFeedbackVote(store,{runId:secondRun.id,vote:'down'}).id,{action:'accept'});
  linkIssues(store,vote.caseId,second.caseId);
  const child=listRatings(store,{runId:secondRun.id})[0].lifecycle;
  assert.equal(child.parentCase.id,own.id);assert.equal(child.case,null);assert.equal(child.relatedCase,null);
});
