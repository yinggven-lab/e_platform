import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {workspacePolicy,DEFAULT_POLICY} from '../ask/policy.js';
import {answerBody} from '../../shared/answer-body.js';
import {feedbackTagOptions,feedbackTags,feedbackReviewStates} from '../../shared/feedback-tags.js';
import {cancelFeedbackAssessment,scheduleFeedbackAssessment,resumeFeedbackAssessments} from './feedback-assessment.js';
import {annotationVerdict,annotationVerdicts,confirmedDefect,feedbackProgress,hasReviewed,intakeDecision,reviewState} from './feedback-progress.js';
import {humanDimensions} from '../../shared/eval-records.js';
import {annotationTrace} from './annotation-trace.js';
import {executionStages} from '../../shared/eval-diagnosis.js';
import {hasAnnotationRecord} from '../../shared/annotation-decision.js';
export {confirmedDefect};
export const annotationDimensions=Object.keys(humanDimensions);

const statuses=['pending','accepted','rejected'];
const categories={'口径错误':'口径不符','答非所问':'理解错误','解释不清':'表达不清','数据缺失':'数据缺失'};
const fault=(status,message)=>Object.assign(new Error(message),{status});
const now=()=>new Date().toISOString();

function stringValue(value,max,description,required=false){
  if(value==null&&!required)return '';
  if(typeof value!=='string'||value.length>max||required&&!value.trim())throw fault(400,'请填写有效的'+description+'。');
  return value.trim();
}
function validScore(v){return Number.isInteger(v)&&v>=1&&v<=5;}
function transaction(store,work){
  store.db.exec('BEGIN IMMEDIATE');
  try{const result=work();store.db.exec('COMMIT');return result;}
  catch(error){store.db.exec('ROLLBACK');throw error;}
}

// Historical query feedback stores the request ID. Only an actual published
// answer carrying that ID establishes ownership, never the previous-turn context.
export function findRequestRunId(store,requestId){
  if(!requestId)return null;
  const context=store.get('requests',requestId)?.answer?.context;
  const owner=context?.kind==='agent'?context.runId:null;
  const where=`kind='agent_runs' AND
    (json_extract(runs.body,'$.presentation.answer.requestId')=? OR EXISTS (
      SELECT 1 FROM json_each(runs.body,'$.tasks') AS task
      WHERE json_extract(task.value,'$.presentation.answer.requestId')=?))`;
  if(owner){
    const found=store.db.prepare(`SELECT id FROM records AS runs WHERE id=? AND ${where}`).get(owner,requestId,requestId);
    if(found)return found.id;
  }
  return store.db.prepare(`SELECT id FROM records AS runs WHERE ${where} LIMIT 1`).get(requestId,requestId)?.id??null;
}
function requestPolicy(request){
  return request?.policy?.version??request?.snapshot?.policy?.version??DEFAULT_POLICY.version;
}
export function reviewVisible(store,row){
  if(!row)return false;
  const policy=workspacePolicy(store).version;
  if(row.runId){
    const runPolicy=store.db.prepare("SELECT json_extract(body,'$.policyVersion') AS version FROM records WHERE kind='agent_runs' AND id=?").get(row.runId);
    return runPolicy?.version===policy&&(!row.policyVersion||row.policyVersion===policy);
  }
  if(row.policyVersion)return row.policyVersion===policy;
  if(row.requestId){
    const runId=findRequestRunId(store,row.requestId);
    if(runId)return reviewVisible(store,{runId});
    const request=store.get('requests',row.requestId);
    return !!request&&requestPolicy(request)===policy;
  }
  if(row.evaluationId){
    const job=store.db.prepare("SELECT json_extract(body,'$.snapshot.policy.version') AS version FROM records WHERE kind='evals' AND id=?").get(row.evaluationId);
    return !!job && (job.version??DEFAULT_POLICY.version)===policy;
  }
  return true;
}
export function requireReviewAccess(store,row){
  if(!row)throw fault(404,'记录不存在。');
  if(!reviewVisible(store,row))throw fault(403,'工作区访问策略已变化，不能查看这条记录。');
  return row;
}
function targetSnapshot(store,runId,requestId){
  const explicitRun=!!runId;
  runId ||= findRequestRunId(store,requestId);
  const run=runId&&store.get('agent_runs',runId);
  if(runId&&!run)throw fault(404,'运行记录不存在。');
  if(run){
    requireReviewAccess(store,{runId:run.id});
    if(run.status==='RUNNING')throw fault(409,'运行尚未完成。');
  }
  const request=requestId&&store.get('requests',requestId);
  if(requestId&&!request&&requestId!==run?.presentation?.answer?.requestId)throw fault(400,'这条历史回复没有服务端执行记录。');
  if(requestId&&runId&&findRequestRunId(store,requestId)!==runId)throw fault(400,'回复不属于这条运行。');
  if(!run&&!request)throw fault(400,'请选择已结束的运行。');
  if(request&&!run)requireReviewAccess(store,{requestId});
  const whole=run&&(explicitRun||run.presentation?.answer?.requestId===requestId);
  const question=whole?run.question:request.question;
  const answer=whole?answerBody({content:run.finalReply,answer:run.presentation?.answer}):answerBody({answer:request.answer,error:!!request.error});
  if(!answer.trim())throw fault(409,'这条回复没有已发布的答案。');
  return {runId:run?.id??null,requestId:whole?run.presentation?.answer?.requestId??null:request.id,
    workspace:run?.workspace??'local',policyVersion:run?.policyVersion??requestPolicy(request),question,answer,
    promptVersion:run?.promptVersion??request?.promptVersion??null,model:run?.model??request?.model??null};
}
function sameReply(row,snapshot){
  return (snapshot.requestId?row.requestId===snapshot.requestId:row.runId===snapshot.runId&&!row.requestId)
    &&(!row.runId||!snapshot.runId||row.runId===snapshot.runId);
}
function reviewIssue(store,sample,source,{originalVote=false}={}){
  const linked=sample.caseId&&store.get('cases',sample.caseId);
  const prior=linked&&sameReply(linked,sample)&&reviewVisible(store,linked)?linked:
    store.list('cases').find(row=>sameReply(row,sample)&&reviewVisible(store,row));
  const at=originalVote?sample.createdAt:now(), reason=sample.problemType||sample.note||sample.comment||(source==='用户反馈'?'用户点踩，等待标注':'标注发现回复问题');
  const id=prior?.id??sample.requestId??randomUUID();
  const initial={id,source,reason,question:sample.question,status:'待处理',category:categories[sample.problemType]||'待核实',review:'',createdAt:at};
  const entry={at,action:source==='用户反馈'?'用户点踩':'数据标注',detail:{id:sample.id,reason,note:sample.note??sample.comment}};
  const next={...initial,...prior,runId:sample.runId||prior?.runId||null,requestId:prior?.requestId||sample.requestId,policyVersion:sample.policyVersion,promptVersion:sample.promptVersion,
    history:originalVote?prior?.history||[]:[...(prior?.history||[]),entry]};
  if(source==='用户反馈'){next.feedbackId=sample.id;next.comment=sample.comment;next.feedbackVote=sample.vote;
    if(!originalVote&&prior?.source==='用户反馈'&&!prior.review)Object.assign(next,{reason,category:categories[sample.problemType]||'待核实'});}
  store.put('cases',id,next);
  return id;
}
export const isUserFeedback=row=>Boolean(row&&row.source!=='rating'&&row.score==null&&['down','up','none'].includes(row.vote));
export function caseDislikeId(store,version){
  if(!version?.sourceFeedback || !version.sourceAnnotation)return null;
  const vote=store.get('feedback',version.sourceFeedback);
  const mark=store.get('annotations',version.sourceAnnotation);
  if(!isUserFeedback(vote) || !(vote.vote==='down'||vote.lastDislike?.at) || !reviewVisible(store,vote))return null;
  if(!mark || mark.feedbackId!==vote.id || vote.annotationId!==mark.id || !reviewVisible(store,mark))return null;
  if(!(mark.runId||mark.requestId) || (version.sourceRunId && version.sourceRunId!==mark.runId))return null;
  return sameReply(vote,mark)?vote.id:null;
}
function existingVote(store,snapshot){
  return store.list('feedback').find(row=>isUserFeedback(row)&&sameReply(row,snapshot)&&reviewVisible(store,row));
}
function pendingAnnotation(store,feedback,snapshot){
  const matches=store.list('annotations').filter(row=>sameReply(row,snapshot)&&reviewVisible(store,row));
  const prior=matches.find(row=>row.id===feedback.annotationId&&row.feedbackId===feedback.id)||
    matches.find(row=>row.feedbackId===feedback.id)||matches.find(row=>!row.feedbackId&&!hasReviewed(row));
  const at=feedback.lastDislike?.at||feedback.createdAt||now();
  const item=prior||{...snapshot,id:randomUUID(),status:'pending',dimensions:{},score:null,annotator:'',note:'',expectedAnswer:'',
    problemType:'',createdAt:at,updatedAt:at};
  // Keep any human decision when the customer adds details or sends the same vote again.
  if(item.feedbackId!==feedback.id||item.caseId!==feedback.caseId)
    store.put('annotations',item.id,{...item,feedbackId:feedback.id,caseId:feedback.caseId});
  return item.id;
}

export function saveFeedbackVote(store,input){
  return transaction(store,()=>{
    if(!input||Object.keys(input).some(key=>!['requestId','runId','vote','reason','tags','comment','expectedRevision'].includes(key))||!['up','down','none'].includes(input.vote))throw fault(400,'请选择点赞、点踩或撤回。');
    const requestId=stringValue(input.requestId,100,'回复编号');
    const runId=stringValue(input.runId,100,'运行编号');
    const snapshot=targetSnapshot(store,runId,requestId);
    const old=existingVote(store,snapshot);
    const id=old?.id??(old?.requestId||'vote:'+(snapshot.requestId||snapshot.runId));
    const vote=input.vote;
    const previousTags=feedbackTags(old);
    let tags=previousTags;
    if(vote==='down' && input.tags!==undefined){
      if(!Array.isArray(input.tags)||input.tags.length>feedbackTagOptions.length||input.tags.some(tag=>!feedbackTagOptions.includes(tag)))throw fault(400,'反馈标签无效。');
      tags=[...new Set(input.tags)];
      if(input.reason!==undefined && input.reason!==(tags[0]||''))throw fault(400,'主要原因与反馈标签不一致。');
    }else if(vote==='down' && input.reason!==undefined){
      const primary=stringValue(input.reason,100,'反馈原因');
      if(primary&&!feedbackTagOptions.includes(primary))throw fault(400,'反馈原因无效。');
      tags=primary?[primary]:[];
    }
    const reason=tags[0]||'';
    const comment=vote==='down'&&input.comment!==undefined?stringValue(input.comment,1000,'反馈说明'):old?.comment||'';
    if(old?.id && old.vote===vote && old.comment===comment && JSON.stringify(previousTags)===JSON.stringify(tags))return old;
    if(vote==='none' && !old)throw fault(409,'这条回复尚未表态。');
    if(input.expectedRevision!=null && input.expectedRevision!==(old?.revision??0))throw fault(409,'反馈已变化，请重新操作。');
    const at=now(),revision=(old?.revision??0)+1;
    const item={...snapshot,...old,id,vote,score:null,source:'vote',tags,reason,problemType:reason,comment,
      createdAt:old?.createdAt??at,updatedAt:at,revision,caseId:old?.caseId??null,annotationId:old?.annotationId??null};
    if(vote==='down'){
      item.lastDislike={at:old?.vote==='down'?(old.lastDislike?.at||old.createdAt):at,reason,tags,comment};
      if(old?.vote!=='down' && !hasReviewed(store.get('annotations',item.annotationId)))item.triage=null;
    }else{
      if(item.assessment?.status==='pending')item.assessment={...item.assessment,status:'unavailable',finishedAt:at,reason:'点踩已撤回，本次初评已停止。'};
      if(!hasReviewed(store.get('annotations',item.annotationId)))item.triage=null;
    }
    if(item.caseId){
      const issue=store.get('cases',item.caseId);
      if(issue && issue.feedbackId===item.id)store.put('cases',issue.id,{...issue,feedbackVote:vote,comment});
    }
    return store.put('feedback',id,item);
  });
}

function ratingRecord(store,row){
  if(!row.id){
    const request=store.get('requests',row.requestId);
    if(!request)return null;
    const issue=store.list('cases').find(c=>c.requestId===row.requestId);
    row={...targetSnapshot(store,null,row.requestId),...row,id:row.requestId,source:'vote',score:null,
      updatedAt:row.createdAt,problemType:row.reason||'',caseId:issue?.id??null};
  }
  const linked=row.annotationId&&store.get('annotations',row.annotationId);
  const mark=linked?.feedbackId===row.id&&reviewVisible(store,linked)?linked:null;
  return {...row,triageDecision:intakeDecision(row,mark),reviewState:reviewState(row,mark),
    reviewToken:mark?.recheck?.at||mark?.updatedAt||row.triage?.at||row.updatedAt,annotationStatus:mark?.status??null,
    annotationVerdict:mark?.status==='pending'&&mark.verdict==='insufficient_evidence'?mark.verdict:annotationVerdict(mark)};
}

// Intake changes the existing feedback and only creates a task on the first admission.
export function triageFeedback(store,id,{action,reason,expectedState}){
  return transaction(store,()=>{
    const raw=requireReviewAccess(store,store.get('feedback',id));
    if(!isUserFeedback(raw))throw fault(400,'请选择真实点踩反馈。');
    const feedback=ratingRecord(store,raw);
    const mark=feedback.annotationId && store.get('annotations',feedback.annotationId);
    if(mark && (mark.feedbackId!==id || !reviewVisible(store,mark)))throw fault(409,'反馈与标注不匹配。');
    if(!['accept','decline','reopen'].includes(action))throw fault(400,'请选择初审操作。');
    const alreadyDone={reopen:Boolean(mark?.recheck),accept:feedback.triageDecision==='accepted',decline:feedback.triageDecision==='declined'};
    if(alreadyDone[action])return feedback;
    const token=mark?.recheck?.at||mark?.updatedAt||raw.triage?.at||feedback.updatedAt;
    if(expectedState && expectedState!==token)throw fault(409,'反馈状态已变化，请刷新后重试。');
    if(action==='reopen'){
      if(!mark || mark.status==='pending')throw fault(409,'只有已完成的标注才能重新送标。');
      const note=stringValue(reason,500,'复核原因',true);
      store.put('annotations',mark.id,{...mark,recheck:{at:now(),reason:note}});
    }else{
      if(feedback.vote!=='down')throw fault(409,'点踩已撤回，无需初审。');
      if(action==='decline' && feedback.triageDecision==='accepted')throw fault(409,'反馈已送标，请在标注任务中处理。');
      const note=stringValue(reason,500,'审核说明');
      const decision={decision:action==='accept'?'accepted':'declined',at:now(),...(note?{reason:note}:{})};
      const row={...raw,id:feedback.id,triage:decision,triageHistory:[...(raw.triageHistory||[]),decision]};
      if(action==='accept'){
        const snapshot=Object.fromEntries(['runId','requestId','workspace','policyVersion','question','answer','promptVersion','model'].map(k=>[k,feedback[k]??null]));
        Object.assign(row,snapshot);
        row.caseId=reviewIssue(store,{...feedback,...row},'用户反馈',{originalVote:true});
        row.annotationId=pendingAnnotation(store,row,snapshot);
      }
      store.put('feedback',id,row);
    }
    return ratingRecord(store,store.get('feedback',id));
  });
}
function filters(query,{feedback=false}={}){
  const parseDay=(day,end)=>{
    if(!day)return null;
    if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)throw fault(400,'日期应为有效的 YYYY-MM-DD。');
    return Date.parse(day+(end?'T23:59:59.999+08:00':'T00:00:00+08:00'));
  };
  const start=parseDay(query.start,false),end=parseDay(query.end,true);
  if(start!==null&&end!==null&&start>end)throw fault(400,'结束日期不能早于开始日期。');
  if(query.vote&&!['up','down'].includes(query.vote))throw fault(400,'反馈筛选无效。');
  if(query.status&&!statuses.includes(query.status))throw fault(400,'标注状态无效。');
  if(query.reviewState && !Object.hasOwn(feedbackReviewStates,query.reviewState))throw fault(400,'标注状态无效。');
  return row=>{
    if(!row)return false;
    const time=Date.parse(feedback?(row.lastDislike?.at||row.createdAt):row.createdAt);
    const tags=feedbackTags(row.lastDislike||row);
    const typeMatches=feedback?(query.problemType==='untagged'?!tags.length:tags.includes(query.problemType)):row.problemType===query.problemType;
    return (!query.runId||row.runId===query.runId)&&(!query.requestId||row.requestId===query.requestId)
    &&(!query.vote||row.vote===query.vote||query.vote==='down'&&row.lastDislike)&&(!query.problemType||typeMatches)&&(!query.reviewState||row.reviewState===query.reviewState)
    &&(!query.status||(row.recheck?'pending':row.status)===query.status)&&(start===null||time>=start)&&(end===null||time<=end);
  };
}
export function listRatings(store,query={}){
  const match=filters(query,{feedback:true});
  const progress=feedbackProgress(store,issue=>reviewVisible(store,issue));
  return store.list('feedback').filter(row=>isUserFeedback(row)&&reviewVisible(store,row)).map(row=>ratingRecord(store,row)).filter(match)
    .sort((a,b)=>(b.lastDislike?.at||b.createdAt).localeCompare(a.lastDislike?.at||a.createdAt)).map(row=>({...row,lifecycle:progress(row)}));
}
function annotationAccess(store,mark){
  if(!mark.feedbackId)return 'active';
  const vote=store.get('feedback',mark.feedbackId);
  if(!vote||vote.annotationId!==mark.id||!sameReply(mark,vote)||!reviewVisible(store,vote))return null;
  if(reviewState(vote,mark)!=='unsubmitted')return 'active';
  return hasAnnotationRecord(mark)||mark.history?.length?'archived':null;
}
export function admittedAnnotation(store,mark){
  return annotationAccess(store,mark)==='active';
}
export function listAnnotations(store,query={}){
  const match=filters(query);
  return store.list('annotations').filter(mark=>reviewVisible(store,mark)&&match(mark)).flatMap(mark=>{
    const access=annotationAccess(store,mark);
    return !access||access==='archived'&&query.status?[]:[annotationRecord(store,mark,false,access)];
  }).sort((a,b)=>(b.recheck?.at||b.createdAt).localeCompare(a.recheck?.at||a.createdAt));
}
function annotationRecord(store,row,withTrace=false,access='active'){
  const feedback=row.feedbackId&&store.get('feedback',row.feedbackId);
  return {...row,feedback:feedback&&reviewVisible(store,feedback)?feedback:null,
    ...(access==='archived'?{archived:true}:{}),...(withTrace?{steps:annotationTrace(store,row)}:{})};
}
function decisionFields(mark){
  return {status:mark.status,verdict:mark.verdict??null,dimensions:mark.dimensions??{},diagnosis:mark.diagnosis??null,
    annotator:mark.annotator??'',note:mark.note??'',expectedAnswer:mark.expectedAnswer??'',problemType:mark.problemType??''};
}
function decisionSnapshot(mark){
  return {...decisionFields(mark),updatedAt:mark.updatedAt,...(mark.recheck?{recheck:mark.recheck}:{})};
}
function feedbackDetail(store,id){
  const raw=requireReviewAccess(store,store.get('feedback',id));
  if(!isUserFeedback(raw)||raw.vote!=='down'&&!raw.lastDislike)throw fault(404,'没有这条点踩反馈。');
  const feedback=ratingRecord(store,raw);
  if(!feedback)throw fault(404,'没有这条反馈的原问答。');
  const mark=feedback.annotationId?requireReviewAccess(store,store.get('annotations',feedback.annotationId)):null;
  if(mark&&(mark.feedbackId!==feedback.id||!sameReply(mark,feedback)))throw fault(409,'反馈与标注不匹配。');
  return {...feedback,lifecycle:feedbackProgress(store,issue=>reviewVisible(store,issue))(feedback),
    annotation:mark?{...decisionSnapshot(mark),history:mark.history||[]}:null,steps:annotationTrace(store,feedback)};
}
function saveAnnotation(store,input,id){
  return transaction(store,()=>{
    const original=id?requireReviewAccess(store,store.get('annotations',id)):null;
    const snapshot=original??targetSnapshot(store,stringValue(input.runId,100,'运行编号'),stringValue(input.requestId,100,'回复编号'));
    const old=original??store.list('annotations').find(row=>sameReply(row,snapshot)&&reviewVisible(store,row));
    const vote=old?.feedbackId ? requireReviewAccess(store,store.get('feedback',old.feedbackId)) : existingVote(store,snapshot);
    if(vote && (old?.feedbackId===vote.id || !old && vote.vote==='down') && (!old || vote.annotationId!==old.id || !['queued','recheck','completed'].includes(reviewState(vote,old))))
      throw fault(409,'请先在反馈记录采纳并送标。');
    if(old&&input.expectedUpdatedAt!=null&&input.expectedUpdatedAt!==(old.recheck?.at||old.updatedAt))throw fault(409,'标注已更新，请刷新后重试。');
    if(!id&&old)throw fault(409,'这条回复已有数据标注，请在数据标注队列打开并编辑。');
    if(old&&(input.runId&&input.runId!==old.runId||input.requestId&&input.requestId!==old.requestId))throw fault(400,'标注所属运行和回复不能更改。');
    const dimensions={...old?.dimensions,...input.dimensions};
    const status=input.status??old?.status??'pending';
    if(!statuses.includes(status))throw fault(400,'标注状态无效。');
    const choice=input.verdict===undefined?old?.verdict:input.verdict;
    const insufficient=status==='pending'&&choice==='insufficient_evidence';
    const verdict=status==='accepted'?choice:insufficient?'insufficient_evidence':null;
    if(status==='accepted'&&!annotationVerdicts.includes(verdict))throw fault(400,'请明确判定回答存在缺陷或符合预期。');
    if(Object.entries(dimensions).some(([k,v])=>!annotationDimensions.includes(k)||!validScore(v))||
      (status==='accepted'&&!annotationDimensions.every(k=>validScore(dimensions[k]))))throw fault(400,'标注维度应为 1 至 5 的整数；接受样本须填写六个维度。');
    let diagnosis=null;
    if(status==='accepted'&&verdict==='defect'){
      const value=input.diagnosis===undefined?old?.diagnosis:input.diagnosis;
      if(value!=null){
        if(typeof value!=='object'||Array.isArray(value)||!['unknown',...Object.keys(executionStages)].includes(value.stage))
          throw fault(400,'请选择有效的问题环节。');
        const stepId=stringValue(value.stepId,150,'执行步骤');
        if(stepId&&!annotationTrace(store,snapshot).some(s=>s.id===stepId))throw fault(400,'这一步不属于当前问答的执行记录。');
        diagnosis={stage:value.stage,stepId:stepId||null,action:stringValue(value.action,1000,'改进建议')};
      }
    }
    const at=new Date(Math.max(Date.now(),old?Date.parse(old.updatedAt)+1:0,old?.recheck?Date.parse(old.recheck.at)+1:0)).toISOString();
    const item={...snapshot,id:old?.id??randomUUID(),status,verdict,dimensions,score:Object.keys(dimensions).length?Math.min(...Object.values(dimensions)):null,
      diagnosis,annotator:stringValue(input.annotator??old?.annotator,100,'标注人',status!=='pending'||insufficient),
      expectedAnswer:stringValue(input.expectedAnswer??old?.expectedAnswer,4000,'参考答法',status==='accepted'),
      note:stringValue(input.note??old?.note,2000,'标注依据',status!=='pending'||insufficient),problemType:stringValue(input.problemType??old?.problemType,100,'问题类型'),
      createdAt:old?.createdAt??at,updatedAt:at,feedbackId:old?.feedbackId??null,caseId:old?.caseId??null};
    if(old){
      if(!old.recheck&&isDeepStrictEqual(decisionFields(old),decisionFields(item)))return old;
      if(hasAnnotationRecord(old))item.history=[...(old.history||[]),decisionSnapshot(old)];
      delete item.recheck;
    }
    if(confirmedDefect(item)&&!item.caseId)item.caseId=reviewIssue(store,item,'数据标注');
    return store.put('annotations',item.id,item);
  });
}
const csvFields=['id','runId','requestId','feedbackId','status','verdict','annotator','createdAt','updatedAt','problemType','stage','stepId','action','note','question','answer','expectedAnswer',...annotationDimensions,'caseId'];
function csvCell(value){
  let text=String(value??'');
  if(/^[\t\r\n]|^\s*[=+@-]/u.test(text))text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
function annotationCsv(items){
  const rows=items.map(item=>csvFields.map(key=>csvCell(item.dimensions?.[key]??item.diagnosis?.[key]??item[key])).join(','));
  return '\uFEFF'+[csvFields.join(','),...rows].join('\r\n')+'\r\n';
}

function readVote(store,id){
  const raw=store.get('feedback',id);
  let item=isUserFeedback(raw)?requireReviewAccess(store,raw):null;
  if(!item){
    const forRun=store.get('agent_runs',id);
    if(forRun){
      requireReviewAccess(store,{runId:id});
      item=existingVote(store,{runId:id,requestId:forRun.presentation?.answer?.requestId??null});
    }else item=existingVote(store,{requestId:id});
  }
  return item?ratingRecord(store,item):null;
}
export function registerReviewRoutes(app,{store,activeConfig,fetchImpl}){
  const route=fn=>(req,res)=>{
    try{fn(req,res);}
    catch(error){res.status(error.status||500).json({error:error.status?error.message:'读取或保存运营记录失败。'});}
  };
  const assessOptions={store,config:activeConfig,fetchImpl};
  resumeFeedbackAssessments(assessOptions);
  app.get('/api/feedback/:id',route((req,res)=>res.json(readVote(store,req.params.id))));
  app.post('/api/feedback',route((req,res)=>{
    const feedback=saveFeedbackVote(store,req.body);
    if(feedback.vote!=='down')cancelFeedbackAssessment(store,feedback.id);
    const result=feedback.vote==='down'?scheduleFeedbackAssessment({...assessOptions,feedback}):feedback;
    res.json(ratingRecord(store,result));
  }));
  app.post('/api/feedback/:id/assess',route((req,res)=>{
    const feedback=readVote(store,req.params.id);
    if(!feedback||feedback.vote!=='down')throw fault(404,'没有可初评的点踩反馈。');
    res.json(ratingRecord(store,scheduleFeedbackAssessment({...assessOptions,feedback:store.get('feedback',feedback.id),retry:true})));
  }));
  app.post('/api/feedback/:id/triage',route((req,res)=>res.json(triageFeedback(store,req.params.id,req.body||{}))));
  app.get('/api/ratings',route((req,res)=>res.json({items:listRatings(store,req.query)})));
  app.get('/api/ratings/:id',route((req,res)=>res.json(feedbackDetail(store,req.params.id))));
  app.get('/api/annotations',route((req,res)=>res.json({items:listAnnotations(store,req.query)})));
  app.post('/api/annotations',route((req,res)=>res.status(201).json(annotationRecord(store,saveAnnotation(store,req.body||{}),true))));
  app.get('/api/annotations/export',route((req,res)=>{
    const result=annotationCsv(listAnnotations(store,req.query));
    res.attachment('annotations.csv').type('text/csv; charset=utf-8').send(result);
  }));
  app.get('/api/annotations/:id',route((req,res)=>{
    const mark=requireReviewAccess(store,store.get('annotations',req.params.id));
    const access=annotationAccess(store,mark);
    if(!access)throw fault(409,'这条反馈尚未送标，请在反馈记录处理。');
    res.json(annotationRecord(store,mark,true,access));
  }));
  app.patch('/api/annotations/:id',route((req,res)=>res.json(annotationRecord(store,saveAnnotation(store,req.body||{},req.params.id),true))));
}
