import {randomUUID} from 'node:crypto';
import {runWorkflow} from '../coze.js';
import {newRecord,newStep,redact} from './record.ts';
import {assessInput,publicationText} from './risk.ts';
import {assertToolEnabled,executeTool} from '../tools/index.js';
import {workspacePolicy} from '../ask/policy.js';
import {accessDenied,businessFailure,technicalNotice} from './run-notices.js';

// An explicitly selected cloud workspace uses the original workflow directly.
// Only the private conversation state may hold a remote interruption token.
export async function executeCozeRun(input,{store,signal,conversationState:state,coze={},onOrchestration},emit){
  const started=performance.now(),policy=workspacePolicy(store),risk=assessInput(input.question);
  const r=Object.assign(newRecord(redact(input.question),input.source,state.id,'coze',null),{
    workspace:'coze',ownerPid:process.pid,policyVersion:policy.version,annotations:[],handoff:null,
  });
  const save=()=>{r.durationMs=Math.round(performance.now()-started);store.put('agent_runs',r.id,r);onOrchestration?.(r);};
  save();emit('run',{id:r.id});
  let resume=null,contacted=false,step,stepStart;
  let update={};
  try{
    assertToolEnabled('risk-check',store);
    let content,cards=[],evidence=[];
    if(risk.level==='high'){
      content='这项请求涉及安全风险。请不要转账或提供验证码、密码等敏感信息，请通过官方渠道核实。';
    }else{
      if(policy.regions||!['inventory','fulfillment'].every(g=>policy.groups.includes(g)))throw Object.assign(new Error('当前访问范围无法在 Coze 云端核实，未发送查询。'),{code:'ACCESS_DENIED'});
      const token=coze.token??process.env.COZE_API_TOKEN,workflowId=coze.workflowId??process.env.COZE_WORKFLOW_ID;
      if(!token||!workflowId)throw new Error('Coze 查询尚未配置，请在服务端配置工作流后重试。');
      step=newStep(0,'workflow',state.resume?'coze-resume':'coze-run',{source:'Coze 云端工作流'});stepStart=performance.now();r.steps.push(step);save();
      const messages=new Map();contacted=true;
      for await(const {event,data} of runWorkflow({message:r.question,resume:state.resume,conversationName:state.remoteSession,token,workflowId,signal,fetchImpl:coze.fetchImpl})){
        if(event==='message')messages.set(data.id,(messages.get(data.id)||'')+data.content);
        else if(event==='cards'){cards.push(...data.cards);evidence.push(...data.references);}
        else if(event==='interrupt')resume=data;
      }
      content=[...messages.values()].map(s=>s.trim()).filter(Boolean).join('\n\n');
      Object.assign(step,{durationMs:Math.round(performance.now()-stepStart),status:'OK',output:{needsInput:!!resume}});save();
    }
    const answer={kind:'response',content,details:risk.level==='high'?[]:[{label:'Coze 云端工作流',scope:'来源：Coze 查询工作区 · 原工作流返回',evidence}],suggestions:[],evidenceLabel:'数据来源与查询依据'};
    const presentation={answer,cards};signal?.throwIfAborted();
    step=newStep(r.steps.length,'tool','risk-check',{source:'Coze 查询'});r.steps.push(step);
    stepStart=performance.now();save();
    r.riskResult=await executeTool('risk-check',{question:r.question,risk,reply:content+'\n'+publicationText(presentation)},{store,signal});
    Object.assign(step,{output:r.riskResult,status:r.riskResult.allowed?'OK':'BLOCKED',durationMs:Math.round(performance.now()-stepStart)});
    if(!r.riskResult.allowed)throw Object.assign(new Error('Coze 回复未通过发布检查。'),{code:'RISK_BLOCK'});
    if(workspacePolicy(store).version!==policy.version)throw new Error('工作区访问范围已变化，请重新查询。');
    r.finalReply=content;r.presentation=presentation;r.status=resume?'NEEDS_INPUT':'SUCCESS';
    update={resume,...(risk.level==='high'?{remoteSession:randomUUID()}:{})};
  }catch(error){
    r.error=redact(error.name==='TypeError'?'Coze 连接失败。':String(error.message)).slice(0,300);
    if(step?.status==='RUNNING')Object.assign(step,{status:'ERROR',error:r.error,durationMs:Math.round(performance.now()-stepStart)});
    r.finalReply=businessFailure(error)||'';
    if(accessDenied(error))r.presentation={answer:{kind:'refused',content:r.finalReply,actions:['access']}};
    r.errorCode=typeof error.code==='string'?error.code:technicalNotice(error);
    if(!r.finalReply){const code=technicalNotice(error);r.noticeCodes=[code];emit('notice',{code});}
    r.riskResult||={allowed:false,level:risk.level,reason:'未发布云端业务结果。'};r.status='ERROR';
    // After dispatch, the cloud may already have consumed the interruption.
    if(contacted)update={resume:null,remoteSession:randomUUID()};
  }
  save();emit('final',{id:r.id,status:r.status,finalReply:r.finalReply,presentation:r.presentation||{}});
  emit('done',{id:r.id,status:r.status,durationMs:r.durationMs});
  return {run:r,update};
}
