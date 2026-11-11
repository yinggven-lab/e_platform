import { executeTask, stoppedTask, answerMetadata } from './task-executor.js';
import { normalizeTask } from './normalize-plan.js';
import { resolveBindings } from './dependencies.js';
import { validateTaskPlan } from './validator.ts';
import { isPlanningError } from './planning-errors.js';
import {technicalNotice} from './run-notices.js';

export async function scheduleTasks(plan,env){
  const {run,step,save,emit,setActive,safeError,hardStop,input,settings,skills,tools,defaults,policy,queryRecords,candidateSteps}=env;
  const meta=answerMetadata(env),completed=new Map();
  run.tasks=[];
  if(!plan.tasks.length){
    const answer=plan.response?.content||plan.reasoning,extra={clearContext:true};
    if(plan.disposition!=='cancel')extra.answer={...meta,kind:plan.response?.kind||'clarification',content:answer,choices:plan.response?.choices||[],rows:[],columns:[],totals:{}};
    return {answer,extra,results:[],status:extra.answer?.kind==='clarification'?'NEEDS_INPUT':'SUCCESS'};
  }
  for(const id of plan.order){
    let p=plan.tasks.find(t=>t.taskId===id),resolution=[];
    const result={taskId:id,request:p.request,plan:p,status:'RUNNING',content:'',outputs:[],outputSteps:[]};
    const state={taskId:id,request:p.request,status:'RUNNING',dependsOn:p.dependsOn};run.tasks.push(state);setActive(p);save();emit('task',state);
    try{
      const unavailable=p.dependsOn.filter(dep=>completed.get(dep)?.status!=='SUCCESS');
      if(env.unavailableJobs?.has(id)){result.status='BLOCKED';result.content='本项查询所需的能力已停用。';}
      else if(unavailable.length){
        result.status='BLOCKED';result.content='上游任务 '+unavailable.join('、')+' 未提供完整可用结果，本任务未执行。';
        const cause=unavailable.map(dep=>completed.get(dep)).find(t=>t?.noticeCode);
        if(cause)result.noticeCode=cause.noticeCode;
        if(cause?.timedOutTool)result.timedOutTool=cause.timedOutTool;
      }
      else{
        if(p.deferred){
          try{
            const binding=resolveBindings(p.draft,completed,input.historyResults);resolution=binding.records;
            p=await step('validator','resolve-dependencies',{taskId:id,bindings:p.draft.bindings},()=>{
              const resolved=normalizeTask(binding.draft,plan.understanding,{input,settings,skills,defaults,policy,contractVersion:plan.contractVersion,resolved:binding.resolved});
              const problems=validateTaskPlan(resolved,resolved.mandatoryCapabilities,plan.risk,skills,tools);
              if(resolved.validationErrors?.length)throw hardStop(resolved.validationErrors.map(x=>x.message).join('；'),'INVALID_PLAN');
              if(problems.length)throw hardStop(problems.map(x=>x.message).join('；'),problems.some(x=>isPlanningError(x.code))?'INVALID_PLAN':'BLOCKED');
              return resolved;
            });
          }catch(e){
            if(e.code)throw e;
            if(e.draft)p={...p,draft:e.draft};
            result.status='NEEDS_INPUT';result.content=safeError(e);
          }
        }
        result.plan=p;result.resolutions=resolution;setActive(p);
        if(result.status==='RUNNING')Object.assign(result,await executeTask(p,env));
        else Object.assign(result,stoppedTask({...p,response:{kind:'clarification',content:result.content}},{kind:'agent',runId:run.id,taskId:id},meta));
      }
    }catch(e){
      if(e.queryRecord)queryRecords.push({...e.queryRecord,answer:null,error:safeError(e)});
      if(plan.tasks.length===1||e.status===403||['BLOCKED','RISK_BLOCK','ACCESS_DENIED','CONFIG_CONFLICT','SKILL_DISABLED','TOOL_DISABLED','TOOL_UNAVAILABLE','CHECK_FAILED','INVALID_OUTPUT'].includes(e.code))throw e;
      result.status='ERROR';result.error=safeError(e);
      if(typeof e.code==='string')result.errorCode=e.code;
      result.noticeCode=technicalNotice(e);env.notify(result.noticeCode);
      setActive(p);
    }
    if(result.queryRecord)queryRecords.push({...result.queryRecord,answer:result.presentation?.answer});
    candidateSteps.push(...(result.candidates||[]));delete result.candidates;delete result.queryRecord;
    completed.set(id,result);state.status=result.status;save();emit('task',state);
  }
  setActive(null);
  const ordered=plan.tasks.map(p=>completed.get(p.taskId));
  if(ordered.length===1){
    const result=ordered[0];return {answer:result.content,extra:result.presentation||{clearContext:true},results:ordered,status:result.status==='NO_DATA'?'SUCCESS':result.status==='BLOCKED'?'DEGRADED':result.status};
  }
  const count=ordered.filter(t=>['SUCCESS','NO_DATA'].includes(t.status)).length;
  return {results:ordered,status:count===ordered.length?'SUCCESS':count>0||ordered.some(t=>t.status==='PARTIAL')?'PARTIAL':ordered.some(t=>t.status==='ERROR')?'ERROR':ordered.some(t=>t.status==='NEEDS_INPUT')?'NEEDS_INPUT':'DEGRADED'};
}
