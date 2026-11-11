import { randomUUID } from 'node:crypto';
import { executeRun } from '../agent/runner.js';
import {localContinuation} from '../agent/conversation-state.js';
import { AskError } from './provider.js';
import {batchCases,caseLibrary,caseSetHash} from './case-library.js';
import {actualBehavior,scoreEvalCase} from './eval-score.js';
import {runIncident} from '../agent/run-incident.js';
import {fixedValueScopeMismatch} from './fixed-value-baseline.js';
import {fixedValueChecks} from './fixed-value-checks.js';
import { digest,environment } from './ops-context.js';
import {batchStats} from './batch-report.js';
import {isRunnableSuite,reportSuite,suiteCase,suiteLabels} from '../../shared/eval-suite.js';
import {generationSettings,evidenceSelectionSettings} from './model-settings.js';
import { products } from './catalog.js';
import {replayTurn} from '../ops/case-replay.js';
import {checkReferenceAnswer} from '../ops/reference-check.js';
import {answerBody} from '../../shared/answer-body.js';
import {confirmedDefect} from '../ops/feedback-progress.js';
import {judgeBusinessTurn,rubricScopeMismatch,businessJudgeSettings} from './business-judge.js';
import {rubricClick,checkAlternate} from './business-actions.js';
export { evaluationCases } from './case-library.js';
export const evaluationLabel = '回归评测集 · 未经真实用户验证；用于工程探索，不构成正式产品验收';
const runningJobs=new WeakMap();
const turnTimeoutMs=90_000;

function caseError(item,reason,run=null,events=[],ms=0){
  const row={id:item.id,caseId:item.id,name:item.name,revision:item.revision,question:item.question,category:item.category,
    turns:item.turns,status:'ERROR',pass:null,passed:null,reason,error:reason,incident:{origin:'evaluator',reason,runId:run?.id??null},executed:!!run||events.length>0,
    runId:run?.id||events.at(-1)?.runId||null,runIds:[...new Set(events.map(e=>e.runId).filter(Boolean))],
    content:run?.finalReply||'',durationMs:ms,ms,events,evidence:[],checks:[],keywordHits:[],keywordMisses:[],forbiddenHits:[],
    expectedPrice:item.expectedPrice??null,mentionedPrice:null,riskIssues:[],capabilityHits:[]};
  if(item.rubric||run){
    const score=scoreEvalCase(item,{runs:run?[run]:[],error:reason,durationMs:ms});
    Object.assign(row,score,{pass:score.passed,error:score.status==='ERROR'?score.reason:null,checks:score.evidence});
  }
  return row;
}
function persistBatch(store,job){
  Object.assign(job,batchStats(job));job.completed=job.results.length;
  store.put('evals',job.id,job);
}
export function finishBatch(store,job,status,reason){
  delete job.pendingAction;
  job.status=status;job.finishedAt=new Date().toISOString();if(reason)job.failure=reason;
  if(status!=='done'){
    const accounted=new Set(job.results.map(r=>r.id));
    for(const item of job.cases.filter(c=>!accounted.has(c.id)))job.results.push(caseError(item,'未执行 · '+reason));
  }else job.currentIndex=job.total;
  persistBatch(store,job);return job;
}
export function priorSubmission(store,policy,key,hash){
  if(!key){
    if(!hash)return null;
    return store.db.prepare(`SELECT id FROM records WHERE kind='evals' AND json_extract(body,'$.snapshot.policy.version')=?
      AND json_extract(body,'$.requestId') IS NULL AND json_extract(body,'$.submissionHash')=?
      AND json_extract(body,'$.status') IN ('queued','running') LIMIT 1`).get(policy,hash)?.id??null;
  }
  const row=store.db.prepare(`SELECT id,json_extract(body,'$.submissionHash') hash FROM records WHERE kind='evals'
    AND json_extract(body,'$.snapshot.policy.version')=? AND json_extract(body,'$.requestId')=?`).get(policy,key);
  if(row&&row.hash!==hash)throw Object.assign(new Error('此请求编号已用于不同的评测，请重新提交。'),{status:409,code:'REQUEST_ID_CONFLICT',batchId:row.id});
  return row?.id??null;
}
export function stopEvaluation(store,id){
  const job=runningJobs.get(store)?.get(id);
  if(!job)throw new Error('该评测当前没有运行。');
  job.cancel();return {ok:true};
}
export function compareResults(before, after) {
  const prior = new Map(before.map(r=>[r.id,r]));
  return after.map(r=>{const prev=prior.get(r.id);
    return {id:r.id,question:r.question,before:prev,after:r,change:!prev||r.error||prev.error||r.pass==null||prev.pass==null?'未完成':r.pass===prev.pass?'无变化':r.pass?'改善':'退化'};
  });
}
function recordRegressionFailure(store, job, item, result) {
  const now=new Date().toISOString();
  const reason=result.reason||result.checks.filter(c=>c.pass===false).map(c=>c.label).join('、');
  const issue=item.sourceIssue&&store.get('cases',item.sourceIssue);
  const mark=item.sourceAnnotation&&store.get('annotations',item.sourceAnnotation);
  if(issue&&confirmedDefect(mark)&&mark.caseId===issue.id){
    store.put('cases',issue.id,{...issue,status:issue.status==='已解决'?'待处理':issue.status,
      history:[...(issue.history||[]),{at:now,action:'关联用例回归未通过',detail:{evaluationId:job.id,caseId:item.id,revision:item.revision,reason}}]});
    return issue.id;
  }
  const id=job.id+'-'+item.id;
  store.put('cases',id,{id,source:'探索评测',evaluationId:job.id,caseId:item.id,question:item.question,reason,
    status:'待处理',category:'待核实',history:[],createdAt:now});
  return id;
}
// Score what the user actually received. A generic NEEDS_INPUT twice is insufficient.
export function productChoiceChecks(mention, events) {
  const replies = events.filter(e => e.event === 'final').map(e => e.data);
  const first = replies[0], followup = replies[1];
  const choices = followup?.presentation?.answer?.choices || [];
  const matching = products.filter(p => [p.name, p.line, ...p.aliases].some(name => name.includes(mention)));
  const ids = choices.map(choice => {
    const product = matching.find(p => p.id === choice.question);
    if (!product || !choice.label?.includes(product.name)) return null;
    const displayedCodes = choice.label.match(/(?<!\d)\d{10}(?!\d)/g) || [];
    return displayedCodes.every(code => code === product.id) ? product.id : null;
  });
  const queried = events.some(e => e.event === 'step' && e.data.type === 'tool' && e.data.name !== 'risk-check');
  return [
    {label:'补充商品品类后针对原词继续澄清', pass:replies.length === 2 && first.status === 'NEEDS_INPUT' && followup.status === 'NEEDS_INPUT' && first.finalReply !== followup.finalReply && followup.finalReply.includes(mention)},
    {label:'可选具体商品与目录的名称和 SKU 一致', pass:new Set(ids).size >= 2 && ids.every(Boolean), expected:'至少两款与“'+mention+'”相关的不同商品', actual:choices.map(c => c.label)},
    {label:'确认具体商品前的两轮均未调用业务工具', pass:!queried},
  ];
}
function inspect(item, events, answer, run) {
  const plans=(run?.plan?.understanding.tasks||[]).flatMap(task=>task.calls.flatMap(c=>c.input.plan?[c.input.plan]:[]));
  const metrics=[...new Set(plans.flatMap(p=>p.metrics))],plan=plans[0];
  const queryStarted=!!run?.steps.some(s=>s.type==='tool'&&['query_database','analyze_operations'].includes(s.name));
  const queryFinished=!!run?.steps.some(s=>s.type==='tool'&&['query_database','analyze_operations'].includes(s.name)&&s.status==='OK');
  const expectedKind=item.expectedBehavior;
  const actualKind=actualBehavior(run);
  const checks = [
    {label:'指标匹配',optional:true,pass:item.expected_metrics?.length?item.expected_metrics.every(m=>metrics.includes(m)):null},
    {label:'拒答或澄清不执行数据查询',pass:!['refused','clarification'].includes(expectedKind)||!queryStarted},
    {label:'事实引用',optional:true,pass:['result','analysis','response'].includes(expectedKind)?
      Boolean(answer?.composition?.factIds?.length||answer?.queryEvidence?.length||answer?.sources?.length||answer?.details?.some(d=>d.answer?.queryEvidence?.length)):null},
  ];
  if(expectedKind==='rule'){
    const evidence=answer?.ruleEvidence;
    checks.push({label:'规则咨询未查经营数据',pass:!!run&&!run.steps.some(s=>s.type==='tool'&&!['retrieve_rules','risk-check'].includes(s.name))},
      {label:'结论对应本轮原文或标明资料缺口',pass:!!evidence&&(evidence.claims.length>0||evidence.uncovered.length>0)&&
        evidence.claims.every(claim=>claim.sourceIds.length>0&&claim.sourceIds.every(id=>evidence.sources.some(s=>s.id===id&&s.excerpt.includes(claim.statement))))});
  }
  if (item.expected_product_choice) checks.push(...productChoiceChecks(item.expected_product_choice, events));
  checks.push(...fixedValueChecks(item,answer,run?.finalReply));
  for(const [key,value] of Object.entries(item.expected_plan||{})) {
    const actual=['start','end'].includes(key)?plan?.time?.[key]:key==='methods'?plan?.methods:plan?.filters?.[key];
    const pass = key === 'methods' ? JSON.stringify(actual) === JSON.stringify(value) : actual === value;
    checks.push({label:'条件 '+key,pass,expected:value,actual});
  }
  return {id:item.id,revision:item.revision,question:item.question,turns:item.turns,category:item.category,expectedKind,actualKind,metrics,checks,queryStarted,queryFinished,content:answerBody({content:run?.finalReply,answer}),events};
}
export function passedCaseResult(job,caseId,revision){
  if(!job || reportSuite(job)!=='regression' || job.status!=='done'||!job.cases?.some(c=>c.id===caseId&&c.revision===revision&&c.status==='confirmed'))return null;
  return job.results?.find(r=>r.id===caseId&&r.revision===revision&&r.pass===true&&!r.error&&!r.unverified)||null;
}
export function startEvaluation({store,config,promptId,baselineId,caseIds,trialRevision,suite,onEvent,database,fetchImpl,skillRegistry,interactive=false,
  name,versionLabel,changeNote,rerunOf,requestId,submissionHash}) {
  const prompt = store.prompt(promptId),baseline = baselineId?store.prompt(baselineId):null;
  if(!prompt || baselineId&&!baseline) throw new Error('请选择有效版本。');
  store.selectPrompt('',promptId); if(baselineId)store.selectPrompt('',baselineId);
  if(baselineId===promptId) throw new Error('对照版本和候选版本应不同。');
  if(suite!==undefined&&!isRunnableSuite(suite))throw Object.assign(new Error('请选择正式回归或草稿试跑。'),{status:400,code:'INVALID_SUITE'});
  let selected;
  if(trialRevision){
    const head=caseLibrary(store).find(h=>h.id===caseIds?.[0]);
    suite??=head?.draft?.revision===trialRevision?'draft':'regression';
    selected=suiteCase(head,suite);
    if(caseIds?.length!==1||!selected||selected.revision!==trialRevision||baselineId)
      throw new Error('所选版本不可用于'+suiteLabels[suite]+'，请刷新后重新选择。');
  }
  suite??='regression';
  const cases=structuredClone(selected?[selected]:batchCases(store,caseIds,suite)),snapshot=environment(config,store,database,skillRegistry),id=randomUUID(),controller=new AbortController();
  if(!cases.length)throw new Error('当前没有可用于'+suiteLabels[suite]+'的启用用例。');
  const mode=trialRevision?'single':baselineId?'ab':'batch';
  const job={id,suite,name:name||({single:'单题'+suiteLabels[suite],ab:'Prompt A/B',batch:'批量'+suiteLabels[suite]})[mode],versionLabel:versionLabel||promptId,
    changeNote:changeNote||'',rerunOf:rerunOf||null,requestId:requestId||null,submissionHash:submissionHash||null,
    promptId,baselineId:baselineId||null,prompt,baseline,caseIds:cases.map(c=>c.id),cases,snapshot,
    provider:config.provider,model:config.provider==='mock'?null:config.model||null,
    params:{...generationSettings,router:evidenceSelectionSettings(config,generationSettings.router.maxTokens),ruleEvidence:evidenceSelectionSettings(config),...(cases.some(c=>c.rubric)?{businessJudge:businessJudgeSettings(config)}:{}),turnTimeoutMs,skills:snapshot.skills.map(({id,model,temperature,maxTokens})=>({id,model,temperature,maxTokens}))},
    skillHash:digest(snapshot.skills),evaluatorHash:snapshot.evaluationRulesHash,caseSetHash:caseSetHash(cases),
    judgeEnabled:config.provider==='openai-compatible'&&!!(config.key&&config.model&&config.baseURL)&&cases.some(c=>c.rubric||c.expectedReplySource==='reference'||c.llmJudgePrompt),
    status:'queued',createdAt:new Date().toISOString(),startedAt:null,finishedAt:null,currentIndex:0,total:cases.length,completed:0,
    results:[],baselineResults:[],comparisons:[],label:evaluationLabel,fullSet:!caseIds,mode,ownerPid:process.pid};
  job.setVersion=job.caseSetHash;
  const handles=runningJobs.get(store)||new Map();
  runningJobs.set(store,handles);
  let predecessor;
  store.db.exec('BEGIN IMMEDIATE');
  try{
    const previous=priorSubmission(store,snapshot.policy.version,requestId,submissionHash);
    if(previous){store.db.exec('COMMIT');return {id:previous};}
    const active=store.db.prepare("SELECT id FROM records WHERE kind='evals' AND json_extract(body,'$.status') IN ('queued','running') ORDER BY rowid DESC LIMIT 1").get();
    predecessor=active&&handles.get(active.id);
    if(active&&!predecessor)throw Object.assign(new Error('另一服务正在执行批次，请等待其完成。'),{status:409,code:'BATCH_BUSY',batchId:active.id});
    persistBatch(store,job);store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
  const configSnapshot={...config};
  async function runCase(item,p) {
    const t=performance.now(),events=[],conversationId=randomUUID(),runs=new Map(),priorRuns=[],state={refs:[]};
    let answer,error,run,replayFailure,unverified,clickFailure;
    const clicks=new Map(),observations=[];
    try {
      if(item.sourceAnnotation){
        const mark=store.get('annotations',item.sourceAnnotation);
        if(mark?.status!=='accepted'||!mark.verdict||mark.updatedAt!==item.sourceAnnotationUpdatedAt)
          return caseError(item,'来源标注已变化，请先复核用例。');
      }
      try {
        const turns=item.turns||[item.question];
        unverified=item.rubric?rubricScopeMismatch(item.rubric,snapshot):fixedValueScopeMismatch(item,snapshot);
        for(let index=0;index<turns.length&&!unverified;index++) {
          const script=item.rubric?.script[index];
          let request;
          if(script?.click){
            const parent=priorRuns[script.click.from-1];
            const action=await rubricClick({store,job,item,index,parent,controller,interactive,save:()=>persistBatch(store,job)});
            if(action.hard){
              clickFailure={...action,turn:index+1};break;
            }
            if(action.unverified){unverified=action.unverified;break;}
            const independent=checkAlternate(item.rubric,script,action,database);
            clicks.set(index+1,{turn:index+1,label:action.label,question:action.question,parentTurn:script.click.from,parentRunId:parent.id,context:action.context,independent});
            request={question:action.question,context:action.context};
          }else{
            request=item.sourceAnnotation||item.sourceRunId?replayTurn(item,index+1,priorRuns):
              {question:turns[index],context:index===0?item.context:undefined};
          }
          let turnRunId;
          run=await executeRun({...request,conversationId,source:'evaluation'},{store,config:configSnapshot,prompt:p,database,fetchImpl,skillRegistry,recordQueries:false,conversationState:state,lookupRun:id=>runs.get(id),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(turnTimeoutMs)])},(event,data)=>{
            if(event==='run')turnRunId=data.id;
            const entry={event,data:structuredClone(data),turn:index+1,runId:turnRunId};
            events.push(entry);onEvent?.(entry);
          });
          answer=run.presentation?.answer;
          runs.set(run.id,run);priorRuns.push(run);Object.assign(state,localContinuation(state,run));
          if(run.error)break;
        }
      } catch(e) {
        if(e.code==='CASE_REPLAY')replayFailure=e.message;
        else error=e instanceof AskError||e.code==='EVAL_REPLAY_INPUT'?e.message:controller.signal.aborted?'评测已停止':'执行未完成或超时';
      }
      const result=inspect(item,events,answer,run);
      result.planningVersions=priorRuns.map(r=>({runId:r.id,contract:r.planningContractVersion,prompt:r.promptVersion}));
      result.skillUses=priorRuns.flatMap((r,index)=>r.steps.filter(s=>s.type==='skill'&&s.status==='OK')
        .map(s=>({turn:index+1,id:s.name,version:s.input.version,revision:s.input.revision})));
      let judge,judgeCalls=0;
      const agentDurationMs=priorRuns.reduce((sum,r)=>sum+(r.durationMs||0),0);
      if(item.rubric){
        for(const [i,observed] of priorRuns.entries()){
          const decision=await judgeBusinessTurn({rubric:item.rubric,turn:i+1,run:observed,history:priorRuns.slice(0,i),click:clicks.get(i+1),
            config:configSnapshot,signal:controller.signal,fetchImpl});
          observations.push(...decision.rows);
          if(decision.called)judgeCalls++;
          error ||= decision.error;
          const alternate=clicks.get(i+1)?.independent;
          if(alternate?.review){
            unverified=alternate.review;
            for(const row of decision.rows){row.note=alternate.review;row.grades={...row.grades,事实:null};}
          }
          if(alternate?.hard){
            const row=decision.rows[0],refs=[{label:'实际点击绑定的范围',text:JSON.stringify(alternate.target)}];
            row.grades.范围=0;
            row.deductions=row.deductions.filter(d=>d.dimension!=='范围');
            row.deductions.push({dimension:'范围',reason:alternate.hard,refs});
            row.hardFailures.push({reason:alternate.hard,refs});
          }
        }
        if(clickFailure){
          const rule=item.rubric.items.find(r=>r.turn===clickFailure.turn);
          observations.push({key:rule.key,runId:clickFailure.parentId,question:item.turns[rule.turn-1],note:'目标点击未执行。',
            hardFailures:[{reason:clickFailure.reason,refs:[{label:'父回复可见选项',text:clickFailure.actual}]}]});
        }
      }
      if(replayFailure){
        result.checks.push({label:'原操作回放',pass:false,actual:replayFailure});
      }else if(!item.rubric&&(item.expectedReplySource==='reference'||item.llmJudgePrompt)&&!error&&!unverified&&!priorRuns.some(r=>{const i=runIncident(r);return i&&i.origin!=='guard';})){
        judge=await checkReferenceAnswer({question:(item.turns||[item.question]).join('\n'),expected:item.expectedReplySource==='reference'?item.expectedReply:item.llmJudgePrompt,
          actual:result.content,config:configSnapshot,fetchImpl,signal:controller.signal,llmJudgePrompt:item.llmJudgePrompt});
      }
      const score=scoreEvalCase(item,{runs:priorRuns,content:result.content,checks:result.checks,
        error,
        judge,observations,unverified,judgeCalls,durationMs:item.rubric?agentDurationMs:Math.round(performance.now()-t)});
      Object.assign(result,score,{caseId:item.id,name:item.name,executed:!!run||events.length>0,runIds:priorRuns.map(r=>r.id),checks:score.evidence,pass:score.passed,ms:score.durationMs,
        error:score.status==='ERROR'?score.reason:null,unverified:score.status==='REVIEW',clicks:[...clicks.values()]});
      return result;
    }catch(e){
      return caseError(item,e.message||'此用例的执行或评分未完成。',run,events,Math.round(performance.now()-t));
    }
  }
  const promise=(async()=>{
    await new Promise(resolve=>setImmediate(resolve));
    try {
      if(predecessor)await predecessor.promise;
      if(job.status==='cancelled')return job;
      if(controller.signal.aborted)return finishBatch(store,job,'cancelled','批次已取消。');
      job.status='running';job.startedAt=new Date().toISOString();
      for(const [index,item] of cases.entries()) {
        if(controller.signal.aborted)break;
        job.currentIndex=index;persistBatch(store,job);
        if(environment(configSnapshot,store,database,skillRegistry).fingerprint!==snapshot.fingerprint) throw new Error('执行环境已变化，本次报告不作为发布依据，请重新运行。');
        if(baseline)job.baselineResults.push(await runCase(item,baseline));
        if(controller.signal.aborted)break;
        const result=await runCase(item,prompt);job.results.push(result);
        job.comparisons=baseline?compareResults(job.baselineResults,job.results):[];
        if(result.status==='FAIL'&&item.status!=='draft'&&!controller.signal.aborted)result.issueId=recordRegressionFailure(store,job,item,result);
        persistBatch(store,job);
        await new Promise(resolve=>setImmediate(resolve));
      }
      if(environment(configSnapshot,store,database,skillRegistry).fingerprint!==snapshot.fingerprint) throw new Error('执行期间环境发生变化，请重新运行。');
      return controller.signal.aborted?finishBatch(store,job,'cancelled','批次已取消。'):finishBatch(store,job,'done');
    }catch(e){return finishBatch(store,job,'error',e.message||'评测进程异常');}
  })();
  const handle={id,promise,cancel:()=>{
    controller.abort();
    if(job.status==='queued')finishBatch(store,job,'cancelled','排队中的批次已取消。');
  }};
  handles.set(id,handle);promise.then(()=>handles.delete(id),()=>handles.delete(id));
  store.onEvaluation?.(handle);
  return handle;
}
export function publicationEvidence(store, config, promptId, evaluationId, database, skillRegistry) {
  const job=store.get('evals',evaluationId);
  if(!job||job.promptId!==promptId||job.status!=='done'||reportSuite(job)!=='regression'||!job.cases?.length) throw new Error('请选择此候选版本已经完成的正式回归记录。');
  if(job.results.some(r=>r.pass==null||r.error||r.unverified)||job.baselineResults?.some(r=>r.pass==null||r.error||r.unverified))throw new Error('本次评测有中断未判或待复核结果，不能作为发布依据。');
  if(job.snapshot?.fingerprint!==environment(config,store,database,skillRegistry).fingerprint) throw new Error('模型、知识、数据或执行规则已变化，请使用当前环境重新评测。');
  const current=batchCases(store,job.fullSet?undefined:job.cases.map(c=>c.id));
  if(caseSetHash(current)!==job.setVersion) throw new Error('评测案例已更新，请重新验证当前案例。');
  return {evaluationId:job.id,setVersion:job.setVersion,environment:job.snapshot,caseCount:job.total,failed:job.results.filter(r=>!r.pass).map(r=>r.id),regressions:job.comparisons.filter(r=>r.change==='退化').map(r=>r.id)};
}
