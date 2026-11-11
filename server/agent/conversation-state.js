import {randomUUID} from 'node:crypto';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {SESSION_IDLE_MS} from '../../shared/session-window.js';

// RunRecords own the facts. A conversation owns only the current task references
// and (for the remote workspace) its private continuation cursor.
const kind='conversations';
const problem=(status,message)=>Object.assign(new Error(message),{status});
const eligible=new Set(['SUCCESS','NEEDS_INPUT','NO_DATA','PARTIAL']);
const canContinue=t=>eligible.has(t.status)||Boolean(t.presentation?.answer?.pendingStock);
export function beginTurn(store,id,workspace,policyVersion) {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const old=store.get(kind,id);
    if(old&&old.workspace!==workspace)throw problem(409,'这段对话属于另一个工作区，请切换回原工作区或新建对话。');
    if(old?.turn){
      let alive=true;try{process.kill(old.turn.pid,0);}catch(e){alive=e.code!=='ESRCH';}
      if(alive)throw problem(409,'这段对话正在查询，请等待当前回答完成。');
    }
    const now=Date.now();
    const expired=old && (!old.lastActivityAt || now-old.lastActivityAt>=SESSION_IDLE_MS);
    const state=old||{id,workspace,refs:[]};
    if(!old||expired||state.policyVersion!==policyVersion||old?.turn){
      state.startedAt=new Date(now).toISOString();
      state.refs=[];state.resume=null;state.selection=null;
      if(workspace==='coze'){state.remoteSession=randomUUID();state.lastCloudRun=null;}
    }
    state.lastActivityAt=now;
    state.policyVersion=policyVersion;state.turn={id:randomUUID(),pid:process.pid};
    store.put(kind,id,state);store.db.exec('COMMIT');return state;
  }catch(e){store.db.exec('ROLLBACK');throw e;}
}
export function endTurn(store,state,update={}) {
  const next={...state,...update,lastActivityAt:Date.now(),turn:null};
  // A deleted conversation or superseded request must never be recreated by a late result.
  return store.db.prepare("UPDATE records SET body=? WHERE kind=? AND id=? AND json_extract(body,'$.turn.id')=?")
    .run(JSON.stringify(next),kind,state.id,state.turn.id).changes===1;
}
export const forgetConversation=(store,id)=>store.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind,id);

export function activeTasks(lookupRun,refs,conversationId,policyVersion,startedAt) {
  const cache=new Map(),candidates=[];
  for(const ref of refs){
    if(!cache.has(ref.runId))cache.set(ref.runId,lookupRun(ref.runId));
    const run=cache.get(ref.runId);
    const status=run?.status==='HANDOFF'&&run.supportRequest?run.handoff?.previousStatus:run?.status;
    if(!run||run.error||!run.finalReply||run.conversationId!==conversationId||run.policyVersion!==policyVersion||startedAt&&run.createdAt<startedAt||
      run.plan?.contractVersion!==PLANNING_CONTRACT_VERSION||!run.riskResult?.allowed||
      !(['SUCCESS','PARTIAL','NEEDS_INPUT','DEGRADED'].includes(status)||(status==='ERROR'&&!run.error&&run.noticeCodes?.length&&run.finalReply)))continue;
    const task=run.tasks?.find(t=>t.taskId===(ref.taskId||(run.tasks.length===1?run.tasks[0].taskId:null)));
    const dispatch=run.steps?.find(step=>step.type==='router'&&step.status==='OK')?.output;
    // A compound run can hand back several independently addressable tasks.
    // Retain a single fixed workflow's ownership across its clarifications.
    const workflow=run.tasks?.length===1&&['order','supply','metric','rule','planner'].includes(dispatch?.route)?dispatch.route:null;
    if(task?.plan?.draft&&canContinue(task))candidates.push({runId:run.id,result:task,workflow,question:task.request,summary:task.content.slice(0,800),pendingStock:task.presentation?.answer?.pendingStock,
      task:task.plan.draft,status:task.status,clarifications:task.plan.clarifications||[],
      marginQuestion:task.plan.marginQuestion,marginFocus:task.plan.marginFocus,
      // Only a published sales comparison (or its confirmed continuation)
      // establishes that the user has already seen this premise.
      salesPremiseShown:!!task.plan.salesPremiseShown||task.status==='NEEDS_INPUT'&&
        !!task.presentation?.answer?.comparisons?.some(c=>c.metric==='sales_qty'||c.metric==='sales_amount')});
  }
  return candidates;
}
// A chosen product fills only pending slots for the same literal mention in
// the same run. Completed metrics and independently worded subjects stay put.
export function samePendingProduct(a,b) {
  return a.status==='NEEDS_INPUT'&&b.status==='NEEDS_INPUT'&&a.runId===b.runId&&
    a.clarifications.some(x=>x.product&&b.clarifications.some(y=>y.product&&x.product.start===y.product.start&&x.product.end===y.product.end));
}
export function localContinuation(state,run){
  if(run.noticeCodes?.length&&!run.finalReply)return {};
  if(run.expiredPlanningRefs)return {refs:[],selection:null};
  if(['cancel','safety','off_topic'].includes(run.plan?.route))return {refs:[],selection:null};
  if(run.riskResult?.allowed&&run.plan?.understanding.action==='select_task')return {selection:{question:run.question,choices:run.plan.response.choices}};
  if(run.error||!run.riskResult?.allowed||run.keepPreviousTasks)return {};
  const refs=(run.tasks||[]).filter(t=>canContinue(t)&&t.presentation?.context).map(t=>({runId:run.id,taskId:t.taskId}));
  const follow=['answer_clarification','continue_task'].includes(run.plan?.understanding.action)&&
    state.refs.some(ref=>run.request.taskRefs.some(used=>used.runId===ref.runId&&(!used.taskId||used.taskId===ref.taskId)));
  // Keep the other branches of a compound answer when only one branch changes.
  return {refs:follow?[...refs,...state.refs.filter(p=>!(run.tasks||[]).some(t=>t.taskId===p.taskId))].slice(0,8):refs,selection:null};
}
