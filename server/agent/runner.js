import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import { randomUUID } from 'node:crypto';
import { newRecord, newStep, redact, digestText } from './record.ts';
import { routeRequest, validateConfiguredPlan } from './planning-service.js';
import { plannerConfiguration } from './planner-config.js';
import { listSkills,loadSkill,skillRegistry } from '../skills/registry.js';
import { listTools,executeTool,toolConfig } from '../tools/index.js';
import { runtimeStore } from '../ask/runtime-store.js';
import { workspacePolicy } from '../ask/policy.js';
import { providerConfig } from '../ask/provider.js';
import { contextPlan } from '../ask/intent.js';
import { safeDashboardContext } from '../analytics/answer.js';
import { businessDefaults } from '../ask/default-settings.js';
import {onQuestionDate,questionDate} from '../ask/question-period.js';
import {verifyRuleResult} from '../ask/rule-knowledge.js';
import {activeRag,ragToken} from '../ask/rag-settings.js';
import { publicationText } from './risk.ts';
import { scheduleTasks } from './task-scheduler.js';
import { prepareResponse,hasBusinessOutcome } from './response.js';
import { activeTasks,samePendingProduct } from './conversation-state.js';
import { sqlObservation } from '../data/sql-observation.js';
import { skillEvidenceIssues } from '../../shared/skill-evidence-issues.js';
import { isPlanningError } from './planning-errors.js';
import {accessDenied,businessFailure,technicalNotice} from './run-notices.js';

export const RUNS='agent_runs';
const elapsed=t=>Math.max(0,Math.round(performance.now()-t));
const failureCode=e=>e.name==='AbortError'?'CANCELLED':e.name==='TimeoutError'?'STEP_TIMEOUT':
  typeof (e.errorCode??e.code)==='string'?(e.errorCode??e.code):undefined;
const safeError=e=>redact(e?.name==='TimeoutError'?'步骤超时，已停止执行。':e?.name==='AbortError'?'运行已中断。':e?.name==='TypeError'?'服务连接或数据格式异常，请重试。':String(e?.message||'执行失败。')).slice(0,700);
const metadata=s=>({stepId:s.stepId,taskId:s.taskId,type:s.type,name:s.name,status:s.status,durationMs:s.durationMs,error:s.error});
const hardStop=(message,code='BLOCKED',errorCode=code)=>Object.assign(new Error(message),{code,errorCode});
async function bounded(ms,parent,fn,label){
  const deadline=AbortSignal.timeout(ms),signal=parent?AbortSignal.any([parent,deadline]):deadline;
  signal.throwIfAborted();
  let stop;
  const aborted=new Promise((_,reject)=>{stop=()=>reject(deadline.aborted?Object.assign(new Error(label+'超时，已终止本步骤。'),{code:'STEP_TIMEOUT'}):signal.reason);signal.addEventListener('abort',stop,{once:true});});
  try{return await Promise.race([fn(signal),aborted]);}finally{signal.removeEventListener('abort',stop);}
}
export function executeRun(request,options={},emit=()=>{}){
  const received=new Date();
  const businessDay=request.retryOf&&request.questionDate?new Date(request.questionDate+'T12:00:00+08:00'):received;
  return onQuestionDate(businessDay,()=>runQuestion(request,options,emit,received.toISOString()));
}
async function runQuestion(request,options,emit,createdAt) {
  const store=options.store||runtimeStore(), registry=options.skillRegistry||skillRegistry,config=options.config||providerConfig(process.env,store);
  const policy=workspacePolicy(store), defaults=businessDefaults(store), start=performance.now(), signal=options.signal;
  const rag=activeRag(store);
  const input={...request,question:redact(request.question)};

  const r=Object.assign(newRecord(input.question,input.source||'workbench',input.conversationId||randomUUID(),config.provider,config.model||null,createdAt),{ownerPid:process.pid,policyVersion:policy.version,retryOf:input.retryOf||null,annotations:[],handoff:null});
  r.planningContractVersion=PLANNING_CONTRACT_VERSION;r.workspace='local';r.defaultsVersion=defaults.version;r.defaultsSnapshot=defaults;
  const state=options.conversationState;
  if(options.observeSql) r.sqlCounts={ok:0,failed:0};
  // An old button may still be visible in retained chat history. A new
  // session must interpret its text afresh, without reviving prior scope.
  if(input.context?.kind==='agent' && state?.startedAt){
    const origin=store.get(RUNS,input.context.runId);
    const pendingSupply=origin?.tasks?.some(t=>t.taskId===input.context.taskId&&t.status==='NEEDS_INPUT'&&t.plan?.draft.supply?.issue);
    if(origin?.plan?.contractVersion===PLANNING_CONTRACT_VERSION && origin.conversationId===r.conversationId && origin.createdAt<state.startedAt&&!input.context.supplyField&&!pendingSupply)delete input.context;
  }
  if(input.context===undefined&&state?.selection){
    const choices=state.selection.choices.filter(c=>c.label===input.question||input.question.length>=2&&c.label.includes(input.question));
    if(choices.length===1){input.context=choices[0].context;input.question=state.selection.question;}
  }
  const refs=input.context?.kind==='agent'?[input.context]:input.context===undefined?state?.refs||[]:[];
  const lookupRun=options.lookupRun||(id=>store.get(RUNS,id));
  const candidates=activeTasks(lookupRun,refs,r.conversationId,policy.version,state?.startedAt);
  if(input.context?.kind==='agent'&&candidates.length===1&&candidates[0].clarifications.some(c=>c.product)&&state?.refs?.some(r=>r.runId===input.context.runId&&r.taskId===input.context.taskId)){
    const clicked=candidates[0],siblings=state.refs.filter(r=>r.runId===clicked.runId&&r.taskId!==clicked.task.taskId);
    candidates.push(...activeTasks(lookupRun,siblings,r.conversationId,policy.version,state.startedAt).filter(c=>samePendingProduct(clicked,c)));
  }
  input.historyResults=new Map(candidates.map(c=>[c.runId+':'+c.task.taskId,c.result]));
  input.candidates=candidates.map(({result:_result,...item})=>item);
  const pending=input.candidates.filter(c=>c.status==='NEEDS_INPUT');
  input.previous=input.candidates.length===1?input.candidates[0]:input.context?.kind==='agent'?input.candidates.find(c=>c.task.taskId===input.context.taskId)||null:pending.length===1?pending[0]:null;
  if(input.context===undefined&&refs.length&&!candidates.length&&refs.some(ref=>{const old=lookupRun(ref.runId);return old?.conversationId===r.conversationId&&old.plan&&old.plan.contractVersion!==PLANNING_CONTRACT_VERSION;})){
    input.contextIssue='上次查询使用了旧版规划，请重新说明要查的指标、对象和范围。';r.expiredPlanningRefs=true;
  }
  if(input.context?.kind==='agent'&&!input.previous)input.contextIssue='原任务已失效或不属于当前对话，请结束当前任务后重新说明完整查询条件。';
  if(input.context?.kind==='agent'&&state&&(input.context.supplyField||input.previous?.pendingStock||input.previous?.status==='NEEDS_INPUT'&&input.previous.task.supply?.issue)&&!state.refs?.some(ref=>ref.runId===input.context.runId&&ref.taskId===input.context.taskId))
    input.contextIssue='这个供给选项已失效，请从当前回答中选择，或重新说明查询条件。';
  if(input.context?.followUp&&!input.contextIssue){
    const result=input.historyResults.get(input.context.runId+':'+input.context.taskId);
    input.followUp=result?.followUps?.find(a=>a.direction===input.context.followUp&&a.task.request===input.question);
    if(!input.followUp)input.contextIssue='这条追问不属于所选回答，请从原回答下选择可用的建议。';
  }
  if(input.context?.kind==='dashboard') {
    const dashboard=safeDashboardContext(input.context);
    if(dashboard)input.dashboard={plan:contextPlan(dashboard)};
    else input.contextIssue='看板范围已失效，请重新从有效指标发起查询。';
  }
  r.request={question:input.question,questionDate:questionDate(),...(input.context!==undefined?{context:input.context}:{}),taskRefs:refs};
  if(input.contextIssue)r.keepPreviousTasks=true;
  const save=()=>{r.durationMs=elapsed(start);if(options.record!==false)store.put(RUNS,r.id,r);options.onOrchestration?.(r);};
  function notify(code){
    r.noticeCodes??=[];
    if(!r.noticeCodes.includes(code)){r.noticeCodes.push(code);emit('notice',{code});}
  }
  let extra={},riskAttempted=false,activeTool,activeTask=null,initialSkills=[],initialTools=[];
  const candidateSteps=[],queryRecords=[];
  function finishStep(s,t,status,output,error=null){Object.assign(s,{status,output,durationMs:elapsed(t),error});save();emit('step',metadata(s));}
  async function step(type,name,inputData,fn,project=x=>x){
    const s={...newStep(r.steps.length,type,name,inputData),...(activeTask?{taskId:activeTask.taskId}:{})},t=performance.now();
    if(type==='skill')s.displayName=initialSkills.find(skill=>skill.id===name)?.name;
    r.steps.push(s);save();emit('step',metadata(s));
    try{signal?.throwIfAborted();const value=await fn();finishStep(s,t,'OK',project(value));return value;}
    catch(e){
      s.errorCode=failureCode(e);
      if(type==='skill' && Object.hasOwn(skillEvidenceIssues,e.evidenceIssue))s.evidenceIssue=e.evidenceIssue;
      finishStep(s,t,e.code==='BLOCKED'?'BLOCKED':'ERROR',null,safeError(e));throw e;
    }
  }
  async function call(id,args){
    const snapshot=initialTools.find(t=>t.id===id);
    const risk=id==='risk-check';
    const protectedArgs=risk?{question:r.question,risk:args.risk,replyDigest:digestText(args.reply)}:args;
    return step('tool',id,protectedArgs,async()=>{
      if(!r.plan?.selectedTools.includes(id))throw hardStop('计划未授权工具：'+id);
      if(!risk&&!activeTask?.selectedTools.includes(id))throw hardStop('本任务未授权工具：'+id);
      if(!risk)stillAuthorized();
      if(!snapshot||toolConfig(id,store).version!==snapshot.version)throw hardStop('工具配置已改变：'+id);
      r.toolVersions[id]=snapshot.implementationRevision+'@'+snapshot.version;
      if(id==='retrieve_rules')r.ragVersion=rag.token;
      activeTool=id;
      const invoke=toolSignal=>(options.executeTool||executeTool)(id,args,{store,policy,database:options.database,signal:toolSignal,rag});
      let output;
      try{
        output=await bounded(options.toolTimeoutMs||45000,signal,toolSignal=>r.sqlCounts?sqlObservation.run(r.sqlCounts,()=>invoke(toolSignal)):invoke(toolSignal),id);
      }catch(e){
        if(!risk&&!signal?.aborted&&technicalNotice(e)==='TIMEOUT')e.timedOutTool=id;
        throw e;
      }
      activeTool=null;
      return output;
    });
  }
  function stillAuthorized(){
    if(r.plan?.selectedTools.includes('retrieve_rules')&&ragToken(store)!==rag.token)throw hardStop('规则知识配置已改变，请重新提问。','CONFIG_CONFLICT');
    if(businessDefaults(store).version!==defaults.version)throw hardStop('默认取值已更新，请重新运行。');
    if(workspacePolicy(store).version!==policy.version)throw hardStop('访问范围已变更，请重新查询。');
    if(plannerConfiguration(store,initialSkills,initialTools).version!==r.plannerVersion)throw hardStop('Planner 配置已变化，请重新运行。');
    for(const id of new Set([...(activeTask?.selectedSkills||[]),...Object.keys(r.skillVersions)])){const before=initialSkills.find(s=>s.id===id);loadSkill(id,{registry,store,expectedRevision:before.revision});}
    for(const id of Object.keys(r.toolVersions)){const live=toolConfig(id,store);if(!live.enabled||live.version!==initialTools.find(t=>t.id===id)?.version)throw hardStop('工具状态已变化，本次未发布：'+id);}
  }
  async function checkReply(reply,payload){
    riskAttempted=true;
    // Screen every user-visible field, including cards, choices and attached detail.
    const screened=[reply,publicationText(payload)].join('\n');
    const out=await call('risk-check',{question:r.question,reply:screened,risk:r.plan.risk});
    r.riskResult=out;
    if(!out.allowed)throw hardStop(out.reason,'RISK_BLOCK');
  }
  save();emit('run',{id:r.id});
  try{
    const prompt=options.prompt||store.selectPrompt(r.conversationId);
    if(prompt.planningContractVersion!==PLANNING_CONTRACT_VERSION)throw hardStop('所选 Prompt 的规划契约不匹配，请选择当前版本。','INVALID_PLAN');
    r.promptVersion=prompt.id;
    r.promptSnapshot={id:prompt.id,planningContractVersion:prompt.planningContractVersion,routingContractVersion:prompt.routingContractVersion,modules:prompt.modules};
    initialSkills=listSkills({registry,store});initialTools=listTools(store);
    const settings=plannerConfiguration(store,initialSkills,initialTools);
    r.plannerVersion=settings.version;r.plannerSnapshot=settings;
    const path=await routeRequest({input,settings,defaults,policy,ragConfig:rag.config,skills:initialSkills,tools:initialTools,config,prompt,fetchImpl:options.fetchImpl},signal,
      (data,classify)=>step('router',config.provider==='mock'?'offline-router':'intent-router',
        {question:data.question,context:data.context,...(config.provider!=='mock'&&{promptVersion:prompt.id})},
        ()=>bounded(options.routerTimeoutMs||30000,signal,classify,'Router'),result=>result.routing));
    const buildDecision=async()=>{
      const planned=path.fixedWorkflow?await path.decide(signal):await bounded(options.plannerTimeoutMs||60000,signal,path.decide,'Planner');
      if(planned.planningError)throw hardStop(planned.planningError,planned.planningErrorCode);
      return planned;
    };
    let decision;
    if(path.routing.source==='bound'&&path.routing.route==='planner'){
      await step('router','bound-action',{question:input.question},()=>path.routing);
    }
    if(path.routing.source==='direct'||path.routing.source==='bound'&&path.fixedWorkflow){
      decision=await step('router',path.routing.source==='direct'?'lookup_orders':'bound-action',{question:input.question},buildDecision,()=>path.routing);
    }else if(path.fixedWorkflow){
      decision=await buildDecision();
    }else{
      const system=path.routing.source==='system';
      decision=await step(system?'entry':'planner',system?'request-entry':'planner',
        {question:input.question,taskRefs:refs,previous:input.previous||null,dashboard:input.dashboard||null,
          enabledSkills:initialSkills.filter(s=>s.availability.loadable).map(s=>s.id),enabledTools:initialTools.filter(t=>t.enabled).map(t=>t.id)},
        buildDecision,d=>({draft:d.proposal||d.draft,error:null}));
    }
    if(input.contextIssue)r.keepPreviousTasks=true;
    let issues=[];
    const unavailableJobs=new Set();
    await step('validator','plan-validator',{draft:decision.draft},()=>{
      try{issues=validateConfiguredPlan(decision,settings,listSkills({registry,store}),listTools(store),{input,defaults,policy});}
      catch(e){throw hardStop(safeError(e),'INVALID_PLAN');}
      r.plan=decision.plan;r.validationErrors=issues;save();emit('plan',r.plan);
      const blocking=issues.filter(e=>{
        if(e.code!=='DISABLED'||r.plan.tasks.length<2||settings.mandatoryCapabilities.includes(e.capability)||e.capability==='risk-check')return true;
        const affected=r.plan.tasks.filter(t=>[...t.selectedTools,...t.selectedSkills,...t.mandatoryCapabilities].includes(e.capability));
        for(const t of affected)unavailableJobs.add(t.taskId);return !affected.length;
      });
      if(blocking.length)throw Object.assign(hardStop(blocking.map(e=>e.message).join('；'),blocking.some(e=>isPlanningError(e.code))?'INVALID_PLAN':'BLOCKED'),{issues:blocking});
      return {valid:true,plan:r.plan,unavailableTasks:[...unavailableJobs],errors:issues};
    }).catch(e=>{r.steps.at(-1).output={valid:false,errors:issues};throw e;});
    const scheduled=await scheduleTasks(r.plan,{store,config,prompt,defaults,policy,registry,skills:initialSkills,tools:initialTools,request:input,input,settings,unavailableJobs,run:r,options,step,call,stillAuthorized,bounded,emit,notify,save,safeError,hardStop,queryRecords,candidateSteps,currentPolicy:()=>workspacePolicy(store),setActive:p=>{activeTask=p;activeTool=null;}});
    const business=scheduled.results.filter(hasBusinessOutcome);
    if(scheduled.results.length&&!business.length&&!scheduled.results.some(t=>t.timedOutTool)){
      r.tasks=scheduled.results;
      const failed=scheduled.results.find(t=>t.status==='ERROR')||scheduled.results[0];
      throw Object.assign(new Error(failed.error||'查询未完成。'),{code:failed.errorCode||'EXECUTION_FAILED',noticeCode:failed.noticeCode});
    }
    for(const id of settings.mandatoryCapabilities.filter(x=>x!=='risk-check'))if(!r.steps.some(s=>s.name===id&&s.status==='OK'))throw hardStop('本次未完成全局必需能力：'+id,'BLOCKED','MISSING_EXECUTION');
    const prepared=await prepareResponse(scheduled,{store,config,prompt,defaults,policy,ragConfig:rag.config,input,settings,skills:listSkills({registry,store}),tools:listTools(store),run:r,fixedWorkflow:path.fixedWorkflow,step,options,stillAuthorized,candidateSteps,queryRecords});
    const {answer}=prepared;extra=prepared.extra;
    if(!answer?.trim())throw hardStop('没有可发布的回复。','BLOCKED','INVALID_REPLY');
    stillAuthorized();await checkReply(answer,extra);stillAuthorized();
    for(const task of scheduled.results){
      if(task.plan.route==='rule-consultation'&&task.operationResult)verifyRuleResult(task.operationResult,policy,defaults,rag.config);
    }
    for(const [s,out]of candidateSteps)s.output=out;
    for(const record of queryRecords){record.elapsedMs=elapsed(start);if(options.record!==false&&options.recordQueries!==false)store.recordRequest(record);}
    r.queryEvents=queryRecords.flatMap(record=>record.events.map(e=>({...e,taskId:record.taskId})));
    r.tasks=scheduled.results;r.finalReply=answer;r.presentation=extra;r.status=scheduled.status;
  }catch(e){
    r.errorCode=failureCode(e);
    r.status=['BLOCKED','RISK_BLOCK','ACCESS_DENIED','SKILL_DISABLED','TOOL_DISABLED','CONFIG_CONFLICT'].includes(e.code)||e.status===403?'DEGRADED':'ERROR';r.error=safeError(e);
    if(activeTool&&activeTool!=='risk-check')r.error='工具 '+activeTool+'：'+r.error;
    r.finalReply=businessFailure(e)||'';
    if(accessDenied(e))r.presentation={answer:{kind:'refused',content:r.finalReply,actions:['access']}};
    if(!r.finalReply)notify(e.noticeCode||technicalNotice(e));
    if(r.finalReply&&!riskAttempted&&r.plan?.selectedTools.includes('risk-check')&&!signal?.aborted){
      try{await checkReply(r.finalReply,null);}catch{ /* Never release the rejected candidate. */ }
    }
    r.riskResult||={allowed:false,level:r.plan?.risk.level||'unknown',category:r.plan?.risk.category||'unavailable',reason:'未发布业务查询结果。'};
    for(const record of queryRecords)if(record.id&&options.record!==false&&options.recordQueries!==false)store.recordRequest({...record,events:record.events.filter(e=>!['answer','done'].includes(e.event)),answer:null,error:r.error,elapsedMs:elapsed(start)});
    r.queryEvents=queryRecords.flatMap(record=>record.events.filter(e=>!['answer','done'].includes(e.event)));
  }
  save();if(r.error)emit('error',{message:r.error,status:r.status});emit('risk',r.riskResult);
  emit('final',{id:r.id,status:r.status,finalReply:r.finalReply,presentation:r.presentation||{},validationErrors:r.validationErrors,route:r.plan?.route});
  emit('done',{id:r.id,status:r.status,durationMs:r.durationMs});return r;
}
