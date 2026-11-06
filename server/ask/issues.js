import { randomUUID } from 'node:crypto';
import { caseLibrary } from './case-library.js';
import { environment } from './ops-context.js';
import { providerConfig } from './provider.js';
import { passedCaseResult } from './evaluation.js';
import { confirmedDefect,isUserFeedback,requireReviewAccess,reviewVisible } from '../ops/reviews.js';
export const issueStatuses = ['待处理','处理中','待验证','已解决','确认无问题'];
export const issueCategories = ['待核实','理解错误','数据缺失','口径不符','计算错误','表达不清','服务异常'];
const entry = (action, detail) => ({ at: new Date().toISOString(), action, detail });
export function issueDetail(store, issue) {
  const request = issue.requestId ? store.get('requests', issue.requestId) : null;
  const job = issue.evaluationId ? store.get('evals', issue.evaluationId) : null;
  const evaluation = job?.results.find(r=>r.id===issue.caseId);
  return { ...issue, request, evaluation, evaluationMeta: job ? { id: job.id, promptId: job.promptId, snapshot: job.snapshot } : null,
    linked: (issue.linkedIds || []).map(id=>{const c=store.get('cases',id);return reviewVisible(store,c) && {id:c.id,question:c.question,reason:c.reason,createdAt:c.createdAt};}).filter(Boolean) };
}
export function createIssue(store, { requestId, reason }) {
  const r = store.get('requests', requestId);
  if (!r || !reason?.trim() || reason.length > 1000) throw new Error('请选择运行记录并填写发现的问题。');
  requireReviewAccess(store,{requestId});
  const existing = store.list('cases').find(c=>c.requestId===requestId);
  if (existing) return existing;
  const id = randomUUID();
  return store.put('cases',id,{id,requestId,source:'人工发现',question:r.question,reason:reason.trim(),status:'待处理',category:'待核实',createdAt:new Date().toISOString(),history:[entry('创建问题',reason)]});
}
// A neighbouring test remains a library case; its pass cannot close this complaint.
export function relateExistingCase(store,issue,{caseId,expectedCaseId}){
  const feedback=requireReviewAccess(store,store.get('feedback',issue.feedbackId));
  const mark=requireReviewAccess(store,store.get('annotations',feedback.annotationId));
  if(!isUserFeedback(feedback)||(!feedback.lastDislike&&feedback.vote!=='down')||feedback.caseId!==issue.id||mark.feedbackId!==feedback.id||
    mark.caseId!==issue.id||!confirmedDefect(mark)||feedback.workspace==='coze')
    throw new Error('只能给已核实的本机点踩问题关联同类用例。');
  const previous=issue.relatedCaseId??null,catalog=caseLibrary(store);
  const visiblePrevious=catalog.some(c=>c.id===previous)?previous:null;
  if(expectedCaseId!==visiblePrevious)throw Object.assign(new Error('关联已变化，请刷新详情。'),{status:409});
  if(caseId!==null){
    const head=catalog.find(c=>c.id===caseId&&c.enabled);
    const v=head?.active||head?.draft;
    if(!v||v.needsReview||v.workspace==='coze'||v.sourceAnnotation===mark.id)
      throw new Error('请选择当前工作区已有的其他可用用例。');
  }
  if(previous!==caseId)store.put('cases',issue.id,{...issue,relatedCaseId:caseId,
    history:[...(issue.history||[]),entry(caseId?'关联同类用例':'取消同类用例关联',{before:visiblePrevious,after:caseId})]});
  return {caseId};
}
function repairEvidence(store,issue,value,c,job,{config,database,skillRegistry}){
  const result=c&&passedCaseResult(job,c.id,c.revision);
  if(!result)throw new Error('解决问题需要关联已确认的回归案例及该版本案例通过的完整验证记录。');
  let annotation;
  if(issue.feedbackId||issue.source==='用户反馈'){
    const feedback=store.get('feedback',issue.feedbackId);
    if(!isUserFeedback(feedback)||(!feedback.lastDislike&&feedback.vote!=='down')||feedback.caseId!==issue.id)throw new Error('这条修复没有可核实的原始点踩反馈。');
    annotation=store.get('annotations',feedback.annotationId);
    if(annotation?.recheck||!confirmedDefect(annotation)||annotation.feedbackId!==feedback.id||annotation.caseId!==issue.id)
      throw new Error('请先在本条反馈的数据标注中确认缺陷。');
    if(c.sourceFeedback!==feedback.id||c.sourceAnnotation!==annotation.id||c.sourceIssue!==issue.id)
      throw new Error('关单必须使用这条反馈的已采纳标注所生成的回归用例。');
    if(c.sourceAnnotationUpdatedAt!==annotation.updatedAt)
      throw new Error('数据标注已修改，请重新确认该标注的回归用例并运行验证。');
  }
  if(!['Prompt','Skill','数据','计算规则','服务配置'].includes(value.fixType)||!value.fixNote?.trim())
    throw new Error('请记录修复类型和实际改动。');
  const current=environment(config,store,database,skillRegistry);
  if(job.snapshot?.fingerprint!==current.fingerprint)throw new Error('验证环境与当前正式配置不一致，请重新验证生效配置。');
  if(job.promptId!==store.release()?.active||value.fixType==='Prompt'&&value.fixVersion!==job.promptId)
    throw new Error('修复验证应使用当前生效的 Prompt 版本。');
  const evidence={caseId:c.id,revision:c.revision,reportId:job.id,promptId:job.promptId,environmentFingerprint:current.fingerprint};
  if(annotation)Object.assign(evidence,{annotationId:annotation.id,annotationUpdatedAt:annotation.updatedAt});
  if(value.fixType==='Skill'){
    const currentSkill=current.skills.find(s=>s.id===value.fixSkillId&&s.revision===value.fixVersion);
    const uses=currentSkill&&(result.skillUses||[]).filter(s=>s.id===currentSkill.id&&s.version===currentSkill.version&&s.revision===currentSkill.revision);
    if(!uses?.length)throw new Error('所选 Skill 必须是该用例实际成功执行的当前技能版本。');
    evidence.skill={id:currentSkill.id,version:currentSkill.version,revision:currentSkill.revision,turns:[...new Set(uses.map(s=>s.turn))]};
    const original=issue.runId&&store.get('agent_runs',issue.runId);
    if(original){
      const revisions=[...new Set((original.steps||[]).filter(s=>s.type==='skill'&&s.name===currentSkill.id).map(s=>s.input?.revision).filter(Boolean))];
      if(revisions.includes(currentSkill.revision))throw new Error('所选 Skill 与原 Run 执行的是同一版本，不能归因为该技能的版本修复。');
      evidence.skill.originalRunId=original.id;
      evidence.skill.originalRevisions=revisions;
    }
  }
  return evidence;
}
export function updateIssue(store, id, value, config=providerConfig(process.env,store),database,skillRegistry) {
  const old = store.get('cases', id);
  if (!old || !issueStatuses.includes(value.status) || !issueCategories.includes(value.category) || !value.review?.trim() || value.review.length>2000) throw new Error('请填写状态、问题分类和核对依据。');
  const c = value.regressionCaseId && caseLibrary(store).find(c=>c.enabled&&c.id===value.regressionCaseId)?.active;
  if (value.regressionCaseId && !c) throw new Error('回归案例尚未确认。');
  if(c?.needsReview)throw new Error('数据标注已修改，请重新确认回归用例并运行验证。');
  const job = value.verificationId && store.get('evals', value.verificationId);
  const evidence=value.status==='已解决'?repairEvidence(store,old,value,c,job,{config,database,skillRegistry}):null;
  const next = { ...old, status:value.status,category:value.category,review:value.review.trim(),regressionCaseId:c?.id || null,verificationId:job?.id || null,fixType:value.fixType || '',fixVersion:value.fixVersion || '',fixNote:(value.fixNote || '').slice(0,1000),reviewedAt:new Date().toISOString(),history:[...(old.history || []),entry(old.status==='已解决'&&value.status==='待处理'?'重新打开':'复核', {from:old.status,to:value.status,review:value.review,fixVersion:value.fixVersion,verificationId:job?.id})] };
  next.fixSkillId=value.fixType==='Skill'?value.fixSkillId||null:null;
  next.repairEvidence=evidence;
  if(evidence)next.history.at(-1).detail.repairEvidence=evidence;
  store.put('cases',id,next); return next;
}
export function linkIssues(store, id, childId) {
  const parent=store.get('cases',id),child=store.get('cases',childId);
  if (!parent || !child || id===childId || parent.parentId || child.parentId || child.linkedIds?.length) throw new Error('请选择另一条尚未归并的问题；不支持循环归并。');
  store.db.exec('BEGIN');
  try { store.put('cases',id,{...parent,linkedIds:[...(parent.linkedIds||[]),childId],history:[...(parent.history||[]),entry('人工关联同类问题',childId)]}); store.put('cases',childId,{...child,parentId:id,history:[...(child.history||[]),entry('归并至问题',id)]}); store.db.exec('COMMIT'); } catch(e) {store.db.exec('ROLLBACK');throw e;}
  return {ok:true};
}
