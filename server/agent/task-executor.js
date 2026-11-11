import { collectFacts, runSkill, skillReply, skillSummaryFacts } from './evidence.js';
import { loadSkill } from '../skills/registry.js';
import { executeQuery } from '../ask/orchestrator.js';
import { presentOrders, presentSupply } from '../data/business-messages.js';
import { supplyResult } from '../data/supply-result.js';
import { repository } from '../data/repository.js';
import { environment } from '../ask/ops-context.js';
import { digestText } from './record.ts';
import { AS_OF,SEMANTIC_VERSION,DATA_VERSION,QUERY_CONTRACT_VERSION } from '../ask/catalog.js';
import { presentQueryResult } from '../../shared/answer-presentation.js';
import { scopeText } from '../ask/query.js';
import {diagnosticReply,relevantFindings} from './diagnostic-reply.js';
import {clarifyMarginWithSales} from './margin-choice.js';
import {mergeQueryEvidence} from '../data/query-evidence.js';
import {answerRule,presentRule} from './rule-answer.js';
import {executeRedirect} from './business-redirect.js';

export const withheld={withheld:true,reason:'候选回复不对外发布'};
export const answerMetadata=({defaults,policy,prompt,config})=>({semanticVersion:SEMANTIC_VERSION,dataVersion:DATA_VERSION,queryContractVersion:QUERY_CONTRACT_VERSION,defaultsVersion:defaults.version,policyVersion:policy.version,promptVersion:prompt.id,model:config.provider==='mock'?'离线演示':config.model,asOf:AS_OF,dataAsOf:AS_OF,isDemo:true});
export function stoppedTask(plan,context,metadata,status){
  const content=plan.response?.content||plan.reasoning||'本任务未执行。';
  const answer={...metadata,kind:plan.response?.kind||'clarification',content,choices:plan.response?.choices||[],...(plan.response?.actions&&{actions:plan.response.actions}),rows:[],columns:[],totals:{},context};
  if(context&&plan.draft.supply?.issue&&answer.kind==='clarification'){
    const supplyField=plan.draft.supply.issue.field;
    answer.choices=answer.choices.map(c=>({...c,context:{...context,supplyField}}));
  }
  return {status:status||(answer.kind==='no_data'?'NO_DATA':answer.kind==='clarification'?'NEEDS_INPUT':'BLOCKED'),content,presentation:{answer,context,clearContext:!context},outputs:[],outputSteps:[],candidates:[]};
}
export async function executeTask(plan,env){
  const {store,config,prompt,defaults,policy,registry,skills,request,run,options,step,call,stillAuthorized,bounded,emit}=env;
  const context=env.input.contextIssue?null:{kind:'agent',runId:run.id,taskId:plan.taskId},metadata=answerMetadata(env);
  if(plan.route==='off_topic'&&plan.disposition==='refuse')return executeRedirect(plan,env);
  if(plan.disposition!=='execute'){
    const result=stoppedTask(plan,context,metadata);
    if(plan.clarifications.some(c=>c.fields.includes('margin_metric'))&&plan.steps.length)
      return clarifyMarginWithSales(plan,call,result);
    return result;
  }
  const questionContext={...plan.draft,marginQuestion:plan.marginQuestion,marginFocus:plan.marginFocus,salesPremiseShown:plan.salesPremiseShown};
  const outputs=[],outputSteps=[],candidates=[],toolResults=[];
  async function tool(id,args){
    const output=await call(id,args);
    toolResults.push({id,input:args,output});
    const index=plan.draft.calls.findIndex((c,i)=>c.tool===id&&!Object.hasOwn(outputs,i));
    if(index>=0){outputs[index]=output;outputSteps[index]=run.steps.at(-1).stepId;}
    return output;
  }
  let content,presentation={},queryRecord,operationResult,status='SUCCESS';
  try{
    if(plan.route==='rule-consultation'){
      const args=plan.steps[0].input;
      const retrieved=await tool('retrieve_rules',args);
      const selection=await step('workflow','select-rule-evidence',{question:args.question,
        candidates:retrieved.passages.map(p=>p.id),authorities:retrieved.authorities.map(s=>s.id)},()=>
        bounded(options.skillTimeoutMs||45000,options.signal,signal=>answerRule({
          ...args,retrieved,config,signal,fetchImpl:options.fetchImpl,uncovered:plan.draft.businessTask.uncovered,
        }),'核对规则依据'),()=>withheld);
      operationResult=selection.evidence;
      candidates.push([run.steps.at(-1),operationResult]);
      const mayCheckStock=policy.groups.includes('inventory')&&env.settings.allowedTools.includes('query_product_supply')&&env.tools.some(t=>t.id==='query_product_supply'&&t.enabled);
      const a=presentRule({...selection,stockLookup:mayCheckStock?selection.stockLookup:undefined},retrieved.passages,args.question);
      a.context=context;
      content=a.content;presentation={answer:a,context};
      if(a.ruleCoverage!=='complete')status=a.ruleCoverage==='partial'?'PARTIAL':'DEGRADED';
    }else if(plan.route==='skills'||plan.route==='safety'){
      const facts=[],prior=[];
      for(const q of plan.steps.filter(s=>s.type==='tool'))collectFacts(q.capabilityId,await tool(q.capabilityId,q.input),q.input,plan.scope,facts,questionContext);
      const usable=facts.filter(f=>['data','comparison','headline'].includes(f.kind));
      const missingOnly=plan.route==='skills'&&usable.length>0&&usable.every(f=>f.missing);
      let result=missingOnly?{summaryIds:[]}:null;
      for(const id of missingOnly?[]:plan.selectedSkills){
        const skill=skills.find(s=>s.id===id);
        const input={question:plan.request,scope:plan.scope,risk:plan.risk,facts,priorDigests:prior.map(v=>digestText(JSON.stringify(v))),model:skill.model,version:skill.version,revision:skill.revision,temperature:skill.temperature,maxTokens:skill.maxTokens};
        result=await step('skill',id,input,async()=>{
          stillAuthorized();const loaded=loadSkill(id,{registry,store,expectedRevision:skill.revision});run.skillVersions[id]=skill.version;run.model=skill.model;
          return bounded(options.skillTimeoutMs||65000,options.signal,s=>runSkill({loaded,question:plan.request,plan,facts,prior,config,prompt,signal:s,fetchImpl:options.fetchImpl}),'Skill '+id);
        },v=>({...withheld,sha256:digestText(JSON.stringify(v))}));
        candidates.push([run.steps.at(-1),result]);prior.push(result);
      }
      if(!result)throw Object.assign(new Error('没有可执行的 Skill。'),{code:'MISSING_EXECUTION'});
      content=plan.route==='safety'?result.reply:skillReply(result,facts,plan.request);
      if(plan.route==='skills')presentation={scope:(facts.find(f=>f.kind==='comparison'||f.kind==='headline')||facts.find(f=>f.kind==='data'))?.scope||'',evidence:skillSummaryFacts(result,facts),context};
      if(plan.route==='skills'){
        const semantics=toolResults.filter(t=>t.id==='retrieve_metrics');
        const details=toolResults.filter(t=>['query_database','analyze_operations'].includes(t.id)).map(t=>{
          const q=t.input.plan,retrieved=semantics.filter(s=>s.input.metricIds.some(id=>q.metrics.includes(id)));
          const sources=[...new Map(retrieved.flatMap(s=>s.output.sources).map(s=>[s.doc+':'+s.index+':'+s.hash,s])).values()];
          const answer=t.id==='query_database'?{...presentQueryResult(t.output,q),scope:scopeText(q)}:t.output;
          return {label:answer.definitions.map(d=>d.label).join('、')||'查询依据',answer:{...metadata,...answer,sources,context}};
        });
        // Preserve actual query evidence; synthesized Skill prose never substitutes for SQL or source excerpts.
        const analysisTools=toolResults.filter(t=>['scan_business_signals','explain_margin_change'].includes(t.id));
        const knowledge=[...semantics,...analysisTools];
        const sources=[...new Map(knowledge.flatMap(s=>s.output.sources||[]).map(s=>[s.doc+':'+s.index+':'+s.hash,s])).values()];
        const definitions=[...new Map(knowledge.flatMap(s=>s.output.definitions||[]).map(d=>[d.id,d])).values()];
        const queryEvidence=mergeQueryEvidence(...analysisTools.map(t=>t.output.queryEvidence));
        details.push({label:'分析依据',scope:presentation.scope,evidence:presentation.evidence,
          answer:{...metadata,kind:'analysis',scope:presentation.scope,definitions,sources,queryEvidence,warehouse:analysisTools[0]?.output.warehouse,tables:[...new Set(queryEvidence.flatMap(q=>q.tables))],rows:[],columns:[],rules:[]}});
        presentation.answer={...metadata,kind:missingOnly?'no_data':'response',content,...(missingOnly||facts.some(f=>f.businessBrief)?{summaryContent:content}:{}),scope:presentation.scope,details,reasonFindings:facts.filter(f=>f.finding).map(f=>f.finding)};
      }
      if(result.status&&result.status!=='complete')status='DEGRADED';
    }else if(['demo-order','product-supply'].includes(plan.route)){
      const q=plan.steps[0],facts=await tool(q.capabilityId,q.input);
      if(plan.route==='product-supply')operationResult=supplyResult(facts,q.input,repository(options.database).warehouses);
      const a=plan.route==='demo-order'?presentOrders(facts):presentSupply(facts,plan.draft.supply?.task.arguments.quantities);
      if(a.kind==='result'&&(facts.orders||facts.products).some(item=>item.status!=='found'))status='PARTIAL';
      a.context=context;content=a.content;presentation={answer:a,context};
    }else{
      const confirmed=plan.steps.find(s=>s.type==='workflow')?.input;
      if(!confirmed?.plan)throw Object.assign(new Error('没有已校验的执行参数。'),{code:'INVALID_PLAN'});
      await step('workflow','query',confirmed,async()=>{
        queryRecord={taskId:plan.taskId,question:plan.request,context:request.context,plan:confirmed.plan,sessionId:run.conversationId,createdAt:run.createdAt,events:[],policy,snapshot:environment(config,store,options.database,registry),promptVersion:prompt.id};
        let a;
        for await(const ev of executeQuery({...confirmed,sessionId:run.conversationId,store,config,prompt,defaults,policy,currentPolicy:env.currentPolicy,database:options.database,signal:options.signal,callRegisteredTool:tool})){
          queryRecord.events.push(ev);
          if(ev.event==='meta')Object.assign(queryRecord,{id:ev.data.requestId,provider:ev.data.provider,model:ev.data.model});
          if(ev.event==='answer')a=ev.data;
          if(ev.event==='trace')emit('progress',{taskId:plan.taskId,message:plan.taskId+' · '+ev.data.title});
        }
        if(!a)throw new Error('查询执行未返回结果。');
        const brief=diagnosticReply(questionContext,a);
        if(a.reasonFindings?.length)a.reasonFindings=relevantFindings(questionContext,a);
        if(brief){a.content=brief;a.summaryContent=brief;}
        a.context=context;content=a.content;presentation={answer:a,context};
      },()=>withheld);
      candidates.push([run.steps.findLast(s=>s.type==='workflow'&&s.taskId===plan.taskId),{content,...presentation,trace:queryRecord.events.filter(e=>e.event==='trace').map(e=>e.data)}]);
    }
    if(presentation.answer){presentation.answer={...metadata,...presentation.answer};if(presentation.answer.kind==='no_data')status='NO_DATA';if(presentation.answer.kind==='clarification')status='NEEDS_INPUT';if(presentation.answer.kind==='refused')status='BLOCKED';}
    if(!content?.trim())throw Object.assign(new Error('没有可发布的回复。'),{code:'INVALID_REPLY'});
    if(status==='SUCCESS')for(const id of plan.mandatoryCapabilities.filter(id=>id!=='risk-check'&&env.tools.some(t=>t.id===id)))if(!run.steps.some(s=>s.taskId===plan.taskId&&s.type==='tool'&&s.name===id&&s.status==='OK'))throw Object.assign(new Error('必要工具未完成：'+id),{code:'MISSING_EXECUTION'});
    return {status,content,presentation,outputs,outputSteps,queryRecord,candidates,...(operationResult?{operationResult}:{})};
  }catch(e){
    if(e.code==='DATA_COVERAGE')
      return stoppedTask({...plan,response:{kind:'no_data',content:e.message}},context,metadata,'NO_DATA');
    if(e.timedOutTool){
      const facts=[];
      for(const t of toolResults){
        if(['query_database','analyze_operations','explain_margin_change','scan_business_signals'].includes(t.id))
          collectFacts(t.id,t.output,t.input,plan.scope,facts,questionContext);
      }
      const evidence=facts.filter(f=>['headline','comparison','data'].includes(f.kind)&&f.text);
      const content=evidence.map(f=>f.scope+'，'+f.text).join('\n\n');
      return {status:evidence.length?'PARTIAL':'ERROR',timedOutTool:e.timedOutTool,noticeCode:'TIMEOUT',errorCode:'STEP_TIMEOUT',
        content,presentation:{answer:{kind:'response',content},evidence,clearContext:true},outputs,outputSteps,candidates};
    }
    e.queryRecord=queryRecord;throw e;
  }
}
