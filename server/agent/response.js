import { composeAnswer } from '../ask/provider.js';
import { metrics } from '../ask/catalog.js';
import { scopedConclusion } from './business-scope.js';
import { sourcesUnchanged } from '../ask/retrieval.js';
import { answerMetadata,withheld } from './task-executor.js';
import { publishFollowUps } from './follow-ups.js';

const sentence=s=>/[。！？]$/.test(s.trim())?s.trim():s.trim()+'。';
const businessLabels={rule_consultation:'规则与口径',order_query:'订单情况',product_query:'商品供给',diagnosis:'经营分析',business_overview:'经营概况',off_topic:'题外话'};
function answerSources(answer,packagedOnly=false) {
  // Rule citations are checked against the run's RAG snapshot at publication.
  const own=packagedOnly&&answer?.kind==='rule'?[]:answer?.sources||[];
  return [...own,...(answer?.details||[]).flatMap(d=>answerSources(d.answer,packagedOnly))];
}
export const hasBusinessOutcome=t=>t.status!=='ERROR'&&!t.noticeCode;
export function resultLabel(t){
  const q=t.plan.draft.calls.find(c=>c.input.plan)?.input.plan;
  return q?.metrics.map(id=>metrics[id]?.label||id).join('、')||businessLabels[t.plan.draft.goal]||'查询结果';
}
function scopedText(t){
  const a=t.presentation?.answer,q=t.plan.draft.calls.find(c=>c.input.plan)?.input.plan;
  if(a?.missingData)return sentence(a.missingData);
  if(a?.summaryContent)return sentence(a.summaryContent);
  if(!q)return sentence(t.content);
  return sentence(scopedConclusion({...q.time,...q.filters},t.content,{
    question:t.plan.marginQuestion||t.plan.draft.request,asOf:a?.dataAsOf,
    metricIds:q.metrics,comparisonPeriod:a?.comparisonPeriod,
  }));
}
function unavailable(t,results){
  if(t.presentation?.answer?.actions?.includes('access'))return t.content;
  if(t.plan.route==='rule-consultation'&&t.presentation?.answer?.ruleEvidence)return t.content;
  if(t.plan.draft.supply?.issue||t.plan.draft.boundary==='no_capability')return t.content;
  const subject=resultLabel(t);
  const unsupportedScope=t.plan.draft.unresolved?.find(v=>v.quote&&t.request.includes(v.quote)&&/不支持|无法按|没有.{0,16}(?:字段|维度)|无.{0,15}(?:字段|维度)/u.test(v.reason+' '+t.content));
  if(unsupportedScope&&['NEEDS_INPUT','BLOCKED'].includes(t.status))
    return '目前无法按你说的条件单独查询“'+unsupportedScope.quote+'”。';
  if(t.plan.draft.goal==='unsupported'&&t.plan.disposition==='handoff')return t.content;
  if(t.status==='DEGRADED')return sentence(t.content);
  if(t.status==='BLOCKED'){
    const parents=t.plan.dependsOn.map(id=>results.find(x=>x.taskId===id)).filter(Boolean);
    return parents.length?`由于${[...new Set(parents.map(resultLabel))].join('、')}尚未取得完整信息，暂时无法确认${subject}。`:`当前工作区未开放这项${subject}查询。`;
  }
  // Clarifications explain the missing business field; diagnostics remain in RunRecord.
  if(t.status==='NEEDS_INPUT'&&/工具|计划|calls\.|schema|Validator|Planner|上游|引用|字段/.test(t.content))return `查询${subject}还需要确认具体对象或范围，请补充商品、仓库或日期等条件。`;
  return sentence(t.content);
}

// Facts retain their scope as an indivisible unit; prose cannot swap values between tasks.
export function responseFacts(results){
  const facts=[];
  for(const t of results){
    if(!hasBusinessOutcome(t)){
      const label=resultLabel(t);
      facts.push({id:'f'+facts.length,taskId:t.taskId,required:true,role:'notice',purpose:'result',label,scope:'',
        text:t.status==='BLOCKED'?'查询'+label+'所需的信息没有取得，这一项未执行。':'本次没能查到'+label+'的结果。'});
      continue;
    }
    const valid=t.status==='SUCCESS'&&t.plan.route!=='off_topic',a=t.presentation?.answer;
    const scoped=valid||(t.status==='NO_DATA'&&a?.scope);
    const hasPreview=a?.kind==='clarification'&&a.queryEvidence?.length>0;
    const query=t.plan.draft.calls.find(c=>c.input.plan)?.input.plan;
    const purpose=a?.kind==='clarification'?'clarification':t.plan.draft.goal==='diagnosis'?'attribution':
      query?.analysis?.focus||query?.intent||'result';
    facts.push({id:'f'+facts.length,taskId:t.taskId,required:true,role:valid||hasPreview?'result':'notice',
      purpose,label:resultLabel(t),scope:a?.scope||t.presentation?.scope||'',text:scoped?scopedText(t):unavailable(t,results)});
  }
  return facts;
}

export async function prepareResponse(scheduled,env){
  const prepared=await composeResults(scheduled,env);
  const published=prepared.extra?.answer;
  if(published){
    const actions=[...new Set([...(published.actions||[]),...prepared.results.flatMap(t=>t.presentation?.answer?.actions||[])])];
    if(actions.length)published.actions=actions;
    published.suggestions=publishFollowUps(prepared.results,env);
    if(prepared.results.length===1){
      const t=prepared.results[0];
      t.presentation.answer=published;
      for(const r of env.queryRecords)if(r.taskId===t.taskId){r.answer=published;const ev=r.events.find(e=>e.event==='answer');if(ev)ev.data=published;}
    }
  }
  const findings=prepared.results.filter(t=>t.status==='SUCCESS').flatMap(t=>t.presentation?.answer?.reasonFindings||[]);
  if(!findings.length)return prepared;
  const a=prepared.extra.answer;
  const content=prepared.answer;
  const answer={...a,content,summaryContent:content,reasonFindings:findings};
  if(prepared.results.length===1){
    const t=prepared.results[0];t.content=content;t.presentation.answer=answer;
    for(const record of env.queryRecords)if(record.taskId===t.taskId){record.answer=answer;const ev=record.events.find(e=>e.event==='answer');if(ev)ev.data=answer;}
  }
  return {...prepared,answer:content,extra:{...prepared.extra,answer}};
}
async function composeResults(scheduled,env){
  const {results}=scheduled,{config,prompt,run,step,options,stillAuthorized}=env;
  if(!results.length)return scheduled;
  if(results.length>1&&results.every(t=>t.plan.route==='off_topic'))return {...scheduled,answer:results[0].content,extra:results[0].presentation};
  const sources=results.flatMap(t=>answerSources(t.presentation?.answer));
  const packaged=results.flatMap(t=>answerSources(t.presentation?.answer,true));
  if(!sourcesUnchanged(packaged))throw new Error('依据文档已更新，请重新查询。');
  const timeouts=results.filter(t=>t.timedOutTool);
  if(timeouts.length){
    const successful=results.filter(t=>hasBusinessOutcome(t)||t.timedOutTool&&t.status==='PARTIAL');
    const portions=successful.map(t=>t.timedOutTool?t.content:responseFacts([t])[0].text);
    const missing=results.filter(t=>t.timedOutTool||!hasBusinessOutcome(t)).map(t=>{
      const reason=t.status==='BLOCKED'?(t.timedOutTool?'前项超时，本项未执行':'前项未完成，本项未执行'):(t.timedOutTool?'查询超时':'查询失败');
      return t.request+'（'+reason+'）';
    });
    const content=[...portions,missing.length+' 项未返回：'+missing.join('、')+'。'].join('\n\n');
    const details=successful.filter(t=>t.presentation).map(t=>({label:resultLabel(t),...t.presentation}));
    return {...scheduled,answer:content,extra:{answer:{kind:'response',content,details,actions:['retry']},clearContext:true}};
  }
  if(results.length===1&&!results[0].presentation?.answer?.requestId){
    const t=results[0];
    if(t.status==='SUCCESS'||t.plan.route==='safety')return scheduled;
    const content=unavailable(t,results);
    return {...scheduled,answer:content,extra:t.presentation?.answer?{...scheduled.extra,answer:{...t.presentation.answer,content}}:scheduled.extra};
  }
  const facts=responseFacts(results);
  const composed=results.some(t=>t.presentation?.answer?.actions?.length||t.status==='NO_DATA')?
    {content:facts.map(f=>f.text).join('\n\n')}:
    await step('workflow','compose-response',{question:run.question,facts},()=>composeAnswer({question:run.question,facts,fixedWorkflow:env.fixedWorkflow,
    knowledge:sources.map(({doc,section,excerpt,hash})=>({doc,section,excerpt,hash})),config,prompt,signal:options.signal,fetchImpl:options.fetchImpl}),()=>withheld);
  stillAuthorized();
  if(!sourcesUnchanged(packaged))throw new Error('依据文档已更新，请重新查询。');
  const composition=composed.composition;
  // The trace receives the composed candidate only after the existing publication gate.
  if(run.steps.at(-1)?.name==='compose-response')env.candidateSteps.push([run.steps.at(-1),composed]);
  if(results.length===1){
    const result=results[0],answer={...result.presentation.answer,...composed};
    result.presentation.answer=answer;result.content=composed.content;
    for(const record of env.queryRecords)if(record.taskId===result.taskId){record.answer=answer;const ev=record.events.find(e=>e.event==='answer');if(ev)ev.data=answer;}
    return {...scheduled,answer:composed.content,extra:{...scheduled.extra,answer}};
  }
  const details=results.filter(t=>hasBusinessOutcome(t)&&t.presentation).flatMap(t=>t.presentation.answer?.kind==='response'?t.presentation.answer.details:[{label:resultLabel(t),...t.presentation}]);
  const choices=t=>(t.presentation?.answer?.choices||[]).map(c=>({...c,label:resultLabel(t)+' · '+c.label,context:c.context||t.presentation.context}));
  const pending=results.filter(t=>t.status==='NEEDS_INPUT').flatMap(choices);
  return {...scheduled,answer:composed.content,extra:{answer:{...answerMetadata(env),kind:'response',content:composed.content,details,choices:pending,composition},clearContext:true}};
}
