import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {deflateRawSync, inflateRawSync} from 'node:zlib';
import {SESSION_IDLE_MS} from '../../shared/session-window.js';

// Keep only the accepted tasks the existing planner may reference on the next
// turn. Model credentials, global settings, raw steps and prompts stay outside.
function carryRun(run, refs) {
  const {id, conversationId, policyVersion, createdAt, status, error, noticeCodes, finalReply} = run;
  const tasks = run.tasks.filter(t=>refs.some(ref=>ref.runId===id && ref.taskId===t.taskId)).map(t=>{
    const {taskId, request, content, status, plan, followUps, outputs, outputSteps, answeredQueries} = t;
    const {draft, clarifications, marginQuestion, marginFocus, salesPremiseShown} = plan;
    return {taskId, request, content:content.slice(0,800), status, plan:{draft, clarifications, marginQuestion, marginFocus, salesPremiseShown},
      followUps, outputs, outputSteps, answeredQueries, presentation:{answer:{comparisons:t.presentation?.answer?.comparisons}}};
  });
  return {id,conversationId,policyVersion,createdAt,status,error,noticeCodes,finalReply:!!finalReply,
    plan:{contractVersion:run.plan.contractVersion},riskResult:{allowed:run.riskResult.allowed},tasks};
}

export function sealContinuation(key, store, conversationId) {
  const state = store.get('conversations', conversationId);
  const runs = [...new Set(state.refs.map(ref=>ref.runId))].map(id=>carryRun(store.get('agent_runs',id),state.refs));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(conversationId));
  const content = deflateRawSync(Buffer.from(JSON.stringify({state,runs})));
  return Buffer.concat([iv,cipher.update(content),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}

export function restoreContinuation(key, store, conversationId, token) {
  if(typeof token!=='string' || !token)return;
  let payload;
  try {
    const sealed=Buffer.from(token,'base64url');
    const cipher=createDecipheriv('aes-256-gcm',key,sealed.subarray(0,12));
    cipher.setAAD(Buffer.from(conversationId));
    cipher.setAuthTag(sealed.subarray(-16));
    const content=Buffer.concat([cipher.update(sealed.subarray(12,-16)),cipher.final()]);
    payload=JSON.parse(inflateRawSync(content,{maxOutputLength:16*1024*1024}));
  } catch { return; }
  if(payload.state.id!==conversationId || Date.now()-payload.state.lastActivityAt>=SESSION_IDLE_MS)return;
  store.put('conversations',conversationId,payload.state);
  for(const run of payload.runs)store.put('agent_runs',run.id,run);
}
