import {answerBody} from '../../shared/answer-body.js';
import {environment,digest} from './ops-context.js';
import {workspacePolicy} from './policy.js';
import {judgeBusinessTurn,rubricScopeMismatch} from './business-judge.js';
import {scoreEvalCase} from './eval-score.js';
import {caseLibrary} from './case-library.js';

const kind='eval_calibrations';
export function savedCalibrations(store,key){
  return store.db.prepare(`SELECT body FROM records WHERE kind=? AND json_extract(body,'$.record')=?
    AND json_extract(body,'$.policyVersion')=? ORDER BY rowid DESC LIMIT 10`).all(kind,key,workspacePolicy(store).version).map(r=>JSON.parse(r.body));
}
// Calibrate the grader against an edited copy of the final turn. Earlier
// verdicts and the source trace remain frozen; no test Run or KPI is created.
export async function calibrateReply(store,record,input,{config,database,skillRegistry,fetchImpl}){
  if(Object.keys(input||{}).some(k=>k!=='reply')||typeof input?.reply!=='string'||!input.reply.trim()||input.reply.length>7900)
    throw new Error('请输入用于校验的末轮回答（1 至 7900 字）。');
  const [prefix,id,side,...keys]=record.split(':'),caseId=keys.join(':'),job=store.get('evals',id);
  const policy=workspacePolicy(store).version;
  if(prefix!=='case'||!['candidate','baseline'].includes(side)||!job||job.status!=='done'||job.snapshot.policy.version!==policy)
    throw new Error('请使用当前工作区已经完成的评测记录。');
  const result=(side==='candidate'?job.results:job.baselineResults)?.find(r=>r.id===caseId);
  const item=job.cases.find(c=>c.id===caseId),turn=item?.turns?.length;
  if(!item?.rubric||!result?.rubricResult||result.score==null||result.runIds?.length!==turn)
    throw new Error('校验需要已完成所有轮次且有总分的逐轮用例。');
  const env=environment(config,store,database,skillRegistry),sameVersion=env.fingerprint===job.snapshot.fingerprint;
  // A grader revision can be tested on a recorded trace. Never carry forward
  // old grades across that revision, or substitute a different dataset/model.
  const fixed=['warehouseHash','dataVersion','semanticVersion','queryContractVersion','model','policy','defaults','tools','skills','plannerVersion'];
  if(fixed.some(key=>digest(env[key])!==digest(job.snapshot[key])))throw new Error('数据、模型、业务口径或授权已变化，需重新实跑。');
  let scoringCase=item;
  if(!sameVersion){
    const active=caseLibrary(store).find(h=>h.id===caseId)?.active;
    const terms=c=>c&&([c.rubric?.version,c.rubric?.weights,c.rubric?.threshold,c.rubric?.rules,c.rubric?.script,
      c.rubric?.items.map(({key,dimensions,title,must,allow,hard,soft,softDimension,proof})=>({key,dimensions,title,must,allow,hard,soft,softDimension,proof}))]);
    if(!active?.rubric||digest(terms(active))!==digest(terms(item)))throw new Error('已确认的评分条件或脚本已修订，需重新实跑。');
    scoringCase=active;
  }
  const mismatch=rubricScopeMismatch(scoringCase.rubric,env);
  if(mismatch)throw new Error(mismatch);
  const runs=result.runIds.map(rid=>store.get('agent_runs',rid));
  if(runs.some(r=>!r||r.policyVersion!==policy||r.source!=='evaluation'))throw new Error('来源运行材料不完整。');
  const last=runs.at(-1),before=answerBody({content:last.finalReply,answer:last.presentation?.answer}),after=input.reply.trim();
  if(before===after)throw new Error('请修改末轮正文后再校验。');
  const key=digest([env.evaluationRulesHash,scoringCase.revision,record,after]),existing=store.get(kind,key);
  if(existing&&existing.result.score!=null)return existing;
  let previous=result.rubricResult.items.filter(r=>r.turn<turn),referenceScore=null,priorError=null;
  if(!sameVersion){
    const controls=await Promise.all(runs.map((run,i)=>judgeBusinessTurn({rubric:scoringCase.rubric,turn:i+1,run,
      history:runs.slice(0,i),click:result.clicks?.find(c=>c.turn===i+1),config,fetchImpl})));
    const rows=controls.flatMap(d=>d.rows),error=controls.find(d=>d.error)?.error;
    priorError=controls.slice(0,-1).find(d=>d.error)?.error;
    referenceScore=scoreEvalCase(scoringCase,{runs,observations:rows,error}).rubricResult;
    previous=referenceScore.items.filter(r=>r.turn<turn);
  }
  last.finalReply=after;
  if(last.presentation?.answer){
    last.presentation.answer.content=after;
    if(Object.hasOwn(last.presentation.answer,'summaryContent'))last.presentation.answer.summaryContent=after;
  }
  const judged=await judgeBusinessTurn({rubric:scoringCase.rubric,turn,run:last,history:runs.slice(0,-1),config,fetchImpl,
    click:result.clicks?.find(c=>c.turn===turn)});
  const scored=scoreEvalCase(scoringCase,{runs,observations:[...previous,...judged.rows],error:priorError||judged.error,judgeCalls:judged.called?1:0});
  if(environment(config,store,database,skillRegistry).fingerprint!==env.fingerprint)throw new Error('校验期间环境发生变化，请重新运行。');
  return store.put(kind,key,{id:key,record,policyVersion:policy,sourceRunId:last.id,turn,revision:scoringCase.revision,
    sourceEvaluatorHash:job.evaluatorHash,evaluatorHash:env.evaluationRulesHash,sourceRevision:item.revision,referenceScore,
    model:config.model,createdAt:new Date().toISOString(),before,after,result:scored.rubricResult});
}
