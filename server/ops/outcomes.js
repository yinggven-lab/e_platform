import {randomUUID} from 'node:crypto';
import {SESSION_IDLE_MS} from '../../shared/session-window.js';
import {runIncident} from '../agent/run-incident.js';

const kind='answer_delivery';
const businessRoutes=new Set(['ask','demo-order','product-supply','skills','composite','handoff']);
const continuing=new Set(['continue_task','answer_clarification','select_task','cancel']);
export function startDelivery(store,runId,state){
  const row={id:runId,conversationId:state.id,segment:state.startedAt,policyVersion:state.policyVersion,
    inquiryId:runId,createdAt:new Date().toISOString(),token:randomUUID()};
  return store.put(kind,runId,row);
}
export function interruptUnfinishedDelivery(store,id,reason){
  const row=store.get(kind,id);
  if(!row||row.finishedAt)return;
  const run=store.get('agent_runs',id);
  Object.assign(row,{finishedAt:Date.now(),stopReason:row.stopReason||reason,business:false,question:run?.question});
  store.put(kind,id,row);
}

function taskOutcome(t){
  if(t.status==='NEEDS_INPUT')return 'waiting';
  if(t.status==='SUCCESS')return 'complete';
  if(t.status==='NO_DATA'){
    const a=t.presentation?.answer;
    // A verified lookup with no matches is an answer. A date outside of the
    // warehouse's coverage or missing source data cannot settle the question.
    if(a?.orders?.length||a?.products?.length||a?.queryEvidence?.length && t.plan?.disposition==='execute')return 'complete';
  }
  return 'unresolved';
}
export function finishDelivery(store,row,run,state,reason){
  if(!row)return;
  row.finishedAt=Date.now();
  row.stopReason=store.get(kind,row.id)?.stopReason || reason;
  row.question=run.question;
  if(run.noticeCodes?.length&&!run.finalReply){
    row.failureOrigin=runIncident(run)?.origin||'runtime';
    row.stopReason||=run.noticeCodes.includes('TIMEOUT')?'timeout':'serverError';
    if(row.failureOrigin!=='agent'){row.business=false;store.put(kind,row.id,row);return;}
  }
  const action=run.plan?.understanding.action;
  const refs=run.request?.taskRefs || [];
  const resumed=state.resume || continuing.has(action);
  const parentIds=state.resume||action==='cancel'||action==='select_task'
    ? [...refs,...state.refs].map(ref=>ref.runId) : refs.map(ref=>ref.runId);
  if(state.resume&&state.lastCloudRun)parentIds.push(state.lastCloudRun);
  let continued;
  if(resumed){
    for(const id of new Set(parentIds)){
      const parent=store.get(kind,id);
      if(parent?.segment!==row.segment||!parent.business)continue;
      // A clicked reference may predate a later answer to the same inquiry.
      const last=store.db.prepare(`SELECT body FROM records WHERE kind=? AND json_extract(body,'$.inquiryId')=?
        AND json_extract(body,'$.finishedAt') IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(kind,parent.inquiryId);
      const latest=last&&JSON.parse(last.body);
      if(!latest?.open || Date.parse(row.createdAt)-(latest.receivedAt||latest.finishedAt)>=SESSION_IDLE_MS)continue;
      row.inquiryId=parent.inquiryId;continued=latest;break;
    }
  }
  const tasks=(run.tasks||[]).filter(t=>!['off_topic','safety'].includes(t.plan?.route));
  const boundaryOnly=run.tasks?.length>0 && !tasks.length;
  row.business=run.workspace==='coze' ? run.riskResult?.level!=='high' :
    (tasks.length>0 || run.status==='NEEDS_INPUT' || !!run.error || businessRoutes.has(run.plan?.route) ||
      action==='cancel'&&row.inquiryId!==row.id) && !boundaryOnly && !['off_topic','safety'].includes(run.plan?.route);
  row.cancelled=action==='cancel';
  row.scopeSelection=action==='select_task';
  row.outcomes=Object.fromEntries(tasks.map(t=>[t.taskId,taskOutcome(t)]));
  if(!Object.keys(row.outcomes).length && !row.scopeSelection && row.business && !row.cancelled){
    row.outcomes._=run.status==='NEEDS_INPUT'?'waiting':
      run.workspace==='coze'&&run.status==='SUCCESS'&&run.riskResult?.allowed?'complete':'unresolved';
  }
  const waiting=new Set(continued?.waitingTasks||[]);
  if(tasks.length)waiting.delete('_');
  for(const [id,result] of Object.entries(row.outcomes)) {
    if(result==='waiting')waiting.add(id);else waiting.delete(id);
  }
  row.waitingTasks=[...waiting];
  row.open=!row.cancelled && (row.scopeSelection||waiting.size>0||run.status==='PARTIAL');
  store.put(kind,row.id,row);
}

export function receipt(store,id,token,event,now=Date.now()){
  const row=store.get(kind,id);
  if(!row||row.token!==token||!['displayed','disconnected','cancelled'].includes(event))return false;
  if(row.receivedAt)return true;
  if(event==='displayed'){
    if(!row.finishedAt||row.failureOrigin||row.stopReason&&!row.business)return false;
    if(now-row.finishedAt>=SESSION_IDLE_MS)return true;
    row.receivedAt=now;
    const state=store.get('conversations',row.conversationId);
    if(state?.startedAt===row.segment&&!state.turn&&now-state.lastActivityAt<SESSION_IDLE_MS){
      state.lastActivityAt=now;store.put('conversations',state.id,state);
    }
  }else if(!row.stopReason || event==='cancelled') row.stopReason=event;
  store.put(kind,id,row);return true;
}

const rate=(count,total)=>({count,total,percent:total?Math.round(count/total*1000)/10:null});
export const inquiryOutcomes=['complete','lapsed','waiting','partial','ongoing','unresolved','handoff','cancelled','interrupted','unknown'];
export function outcomeReport(store,{start,end,policyVersion,outcome:filter='',inquiryPage=1},now=Date.now()){
  const within=date=>(!start||date>=start)&&(!end||date<=end);
  const rows=store.db.prepare(`SELECT d.body,json_extract(r.body,'$.handoff.at') handoff FROM records d
    LEFT JOIN records r ON r.kind='agent_runs' AND r.id=d.id
    WHERE d.kind=? AND json_extract(d.body,'$.policyVersion')=? AND json_extract(d.body,'$.archivedAt') IS NULL
    ORDER BY json_extract(d.body,'$.createdAt'),d.rowid`).all(kind,policyVersion).map(({body,handoff})=>({...JSON.parse(body),handoff}));
  const groups=new Map(),deliveries={displayed:0,interrupted:0,timeout:0,disconnected:0,cancelled:0,restarted:0,serverError:0,unknown:0,pending:0};
  for(const row of rows){
    const ended=!!row.finishedAt;
    if(within(row.createdAt)){
      if(row.receivedAt && !['timeout','restarted'].includes(row.stopReason))deliveries.displayed++;
      else if(row.stopReason==='cancelled')deliveries.cancelled++;
      else if(row.stopReason){deliveries.interrupted++;deliveries[row.stopReason]++;}
      else if(ended&&now-row.finishedAt>=SESSION_IDLE_MS)deliveries.unknown++;
      else deliveries.pending++;
    }
    if(!row.business && ended)continue;
    let group=groups.get(row.inquiryId);
    if(!group){
      group={id:row.inquiryId,start:row.createdAt,question:row.question,branches:new Map(),promptAt:0};
      groups.set(group.id,group);
    }
    group.latest=row;
    // Only a displayed prompt starts the user's observation window.
    if(row.receivedAt){
      if(group.branches.get('_')==='waiting' && Object.keys(row.outcomes||{}).some(k=>k!=='_'))group.branches.delete('_');
      if(row.scopeSelection||Object.values(row.outcomes||{}).includes('waiting')){
        group.promptAt=row.receivedAt;
      }
      for(const [id,outcome] of Object.entries(row.outcomes||{}))group.branches.set(id,outcome);
    }
  }
  let closed=0,complete=0,eligiblePrompts=0,lapsed=0;
  const cases=[];
  for(const group of groups.values()){
    if(!within(group.start))continue;
    const row=group.latest, statuses=[...group.branches.values()];
    const hasWaiting=statuses.includes('waiting')||row.scopeSelection;
    // A later branch may be answered while another is still waiting.
    const windowStart=hasWaiting&&row.receivedAt ? Math.max(group.promptAt,row.receivedAt) : group.promptAt;
    const elapsed=group.promptAt&&now-windowStart>=SESSION_IDLE_MS;
    let outcome;
    if(!row.finishedAt)outcome='ongoing';
    else if(row.handoff)outcome='handoff';
    else if(row.cancelled||row.stopReason==='cancelled')outcome='cancelled';
    else if(row.failureOrigin==='agent')outcome='unresolved';
    else if(row.stopReason&&(!row.receivedAt||row.stopReason==='timeout'||row.stopReason==='restarted'))outcome='interrupted';
    else if(!row.receivedAt)outcome=now-row.finishedAt>=SESSION_IDLE_MS?'unknown':'ongoing';
    else if(hasWaiting)outcome=elapsed?'lapsed':'waiting';
    else if(statuses.length && statuses.every(s=>s==='complete'))outcome='complete';
    else if(statuses.includes('complete'))outcome='partial';
    else outcome='unresolved';
    if(!['ongoing','waiting'].includes(outcome)){closed++;if(outcome==='complete')complete++;}
    if(elapsed){
      eligiblePrompts++;if(outcome==='lapsed')lapsed++;
    }
    if(!filter||outcome===filter)cases.push({runId:row.id,question:group.question||row.question,createdAt:group.start,outcome,
      partial:statuses.includes('complete')&&statuses.some(s=>s!=='complete')});
  }
  return {completion:rate(complete,closed),clarification:rate(lapsed,eligiblePrompts),
    interruption:rate(deliveries.interrupted,deliveries.displayed+deliveries.interrupted+deliveries.cancelled+deliveries.unknown),
    deliveries,caseCount:cases.length,cases:cases.reverse().slice((inquiryPage-1)*10,inquiryPage*10)};
}
