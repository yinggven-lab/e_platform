import {workspacePolicy} from '../ask/policy.js';
import {caseLibrary} from '../ask/case-library.js';
import {batchSummaries,caseResultKey} from '../ask/eval-history.js';
export const annotationVerdicts=['defect','meets_expectation'];

export function annotationVerdict(mark){
  return mark?.status==='accepted'&&annotationVerdicts.includes(mark.verdict)?mark.verdict:null;
}
export function confirmedDefect(mark){return annotationVerdict(mark)==='defect';}
export function hasReviewed(mark){
  return Boolean(mark && (mark.status !== 'pending' || mark.annotator || mark.note || mark.verdict));
}
export function intakeDecision(vote,mark){
  return vote?.triage?.decision ?? (hasReviewed(mark) ? 'accepted' : 'pending');
}
export function reviewState(vote,mark){
  if(mark?.recheck)return 'recheck';
  if(mark && mark.status!=='pending')return 'completed';
  return vote?.vote==='down' && intakeDecision(vote,mark)==='accepted' ? 'queued' : 'unsubmitted';
}

export function repairQueue(store) {
  const accepted=new Set(store.list('annotations').filter(a=>confirmedDefect(a)&&a.caseId).map(a=>a.caseId));
  // Operational failures have independent evidence. A user complaint only
  // moves from intake to repair tracking once a human has reviewed it.
  return issue=>!['用户反馈','数据标注','人工标注'].includes(issue.source)||accepted.has(issue.id);
}

// The queue displays pointers into the case library and evaluation reports.
// It does not maintain its own copy of their workflow states.
export function feedbackProgress(store,canReadIssue) {
  const policy=workspacePolicy(store).version;
  const tracked=repairQueue(store);
  const cases=caseLibrary(store), latest=new Map();
  const batches=new Map(batchSummaries(store,latest).map(b=>[b.id,b]));
  function result(head,suite,version){
    const hit=version&&!version.needsReview&&latest.get(caseResultKey(suite,head.id,version.revision));
    if(!hit)return null;
    const batch=batches.get(hit.batchId);
    return {id:hit.batchId,status:hit.status,batchStatus:hit.batchStatus,score:hit.score,at:batch.finishedAt||batch.startedAt};
  }
  function details(head){
    if(!head)return null;
    const version=head.draft||head.active;
    return {id:head.id,name:version.name||version.question,enabled:head.enabled,rewritten:version.sourceReplay==='rewritten',
      activeRevision:head.active?.revision??null,draftRevision:head.draft?.revision??null,
      stale:Boolean(version.needsReview),formal:result(head,'regression',head.active),trial:result(head,'draft',head.draft)};
  }
  const changes=store.db.prepare(`
    SELECT d.id,json_extract(d.body,'$.status') status,s.value sample
    FROM records d,json_each(d.body,'$.samples') s WHERE d.kind='improvement_drafts'
    ORDER BY d.rowid DESC`).all();
  for(const change of changes) change.sample=JSON.parse(change.sample);

  return row=>{
    const annotation=row.annotationId&&store.get('annotations',row.annotationId);
    const linked=row.caseId&&store.get('cases',row.caseId);
    const issue=linked && canReadIssue(linked) && (!linked.feedbackId || linked.feedbackId===row.id) ? linked : null;
    const head=issue&&annotation?.feedbackId===row.id&&cases.find(c=>{
      const v=c.draft||c.active;
      return !v.copiedFrom&&v.sourceAnnotation===annotation.id&&v.sourceFeedback===row.id&&v.sourceIssue===issue.id;
    });
    const direct=details(head),report=direct?.formal;
    const related=issue?.relatedCaseId&&cases.find(c=>c.id===issue.relatedCaseId&&c.id!==head?.id);
    const parent=issue?.parentId&&store.get('cases',issue.parentId);
    let parentTest;
    if(parent&&canReadIssue(parent)&&tracked(parent)&&parent.linkedIds?.includes(issue.id)){
      parentTest=cases.find(c=>{const v=c.draft||c.active;return !v.copiedFrom&&v.sourceIssue===parent.id;})
        ||cases.find(c=>c.id===parent.regressionCaseId)||cases.find(c=>c.id===parent.relatedCaseId);
    }
    const change=row.caseId&&changes.find(c=>(!c.sample.policyVersion||c.sample.policyVersion===policy)&&
      (c.sample.issueId===row.caseId||c.sample.issueIds?.includes(row.caseId)));
    let stage='待标注';
    if(row.vote!=='down') stage=row.lastDislike?'已撤回点踩':row.vote==='up'?'已点赞':'未表态';
    else if(row.reviewState==='unsubmitted') stage=row.triageDecision==='declined'?'不采纳':'待初审';
    else if(annotation?.recheck) stage='待复核';
    else if(annotation?.status==='rejected') stage='已驳回';
    else if(annotation?.status==='pending'&&annotation.verdict==='insufficient_evidence') stage='证据不足，待补充';
    else if(annotation?.status==='accepted') {
      const verdict=annotationVerdict(annotation);
      stage=verdict==='defect'?'已确认问题':verdict==='meets_expectation'?'已标注为正例':'待补人工判定';
      if(verdict){
        if(direct&&!direct.enabled) stage='用例已停用';
        else if(direct?.stale) stage='用例待复核';
        else if(direct?.draftRevision) stage='用例待确认';
        else if(direct?.activeRevision) stage=!report?'待回归':report.batchStatus!=='done'?'回归未完成':
          ({PASS:'回归通过',FAIL:'回归未通过',ERROR:'回归中断未判',REVIEW:'回归待复核'})[report.status];
      }
    }
    // A withdrawn vote or a later annotation can remove a case from the work
    // queue. Its recorded handling is still part of this feedback's history.
    const archived=issue && !tracked(issue) && (issue.review || issue.fixNote || issue.reviewedAt || issue.repairEvidence);
    return {stage,issueStatus:issue?.status??null,archivedRepair:archived?{
      status:issue.status,review:issue.review,fixNote:issue.fixNote,fixType:issue.fixType,fixVersion:issue.fixVersion,
      reviewedAt:issue.reviewedAt,repairEvidence:issue.repairEvidence&&{reportId:issue.repairEvidence.reportId}
    }:null,
      case:direct,relatedCase:details(related),parentCase:parentTest&&parentTest.id!==head?.id&&parentTest.id!==related?.id?details(parentTest):null,
      improvement:change?{id:change.id,status:change.status}:null};
  };
}
