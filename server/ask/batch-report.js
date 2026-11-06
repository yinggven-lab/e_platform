import {digest} from './ops-context.js';
import {isRunnableSuite,reportSuite,suiteLabels} from '../../shared/eval-suite.js';

// The public status vocabulary also applies to archived immutable reports.
export const batchState=status=>({completed:'done',failed:'error',interrupted:'error'})[status]||status;
const idsOf=job=>job.caseIds??(job.cases||job.results).map(c=>c.id);

export function resultStatus(row){
  return row.status||(row.unverified?'REVIEW':row.error?'ERROR':row.pass===true?'PASS':row.pass===false?'FAIL':'REVIEW');
}

export function batchStats(job){
  const totals={passed:0,failed:0,review:0,errors:0};
  const fields={PASS:'passed',FAIL:'failed',REVIEW:'review',ERROR:'errors'};
  let duration=0,timed=0;
  for(const row of job.results){
    totals[fields[resultStatus(row)]]++;
    const ms=row.durationMs??row.ms;
    if(row.executed!==false&&Number.isFinite(ms)){duration+=ms;timed++;}
  }
  const decided=totals.passed+totals.failed;
  return {...totals,remaining:job.total-job.results.length,executed:job.results.filter(r=>r.executed!==false).length,
    passRate:decided?totals.passed/decided:null,averageDurationMs:timed?duration/timed:null};
}

export function judgeDescription(job){
  const calls=[...job.results,...(job.baselineResults||[])].filter(r=>r.judgeCalls>0||r.checks?.some(c=>c.method==='model')).length;
  if(calls)return '规则评测，Judge 已调用（'+calls+' 条结果）';
  if(job.judgeEnabled)return '规则评测，Judge 已配置，本批尚未调用';
  if(job.judgeEnabled===undefined)return '历史报告未记录 Judge 配置';
  return '规则评测，Judge 未启用';
}

export function batchView(job){
  // Counts come exclusively from the persisted per-case results, never from
  // request counters or a previous batch's aggregate fields.
  const {results,...record}=job;
  const caseResults=results.map(r=>({...r,traceUrl:r.runId?'/runs/'+encodeURIComponent(r.runId):null,
    capabilityPath:(r.events||[]).filter(e=>e.event==='step'&&['skill','tool','workflow'].includes(e.data.type)&&e.data.status!=='RUNNING')
      .map(e=>({runId:e.runId,turn:e.turn||1,name:e.data.name,status:e.data.status,stepId:e.data.stepId}))}));
  return {...record,suite:reportSuite(job),status:batchState(job.status),caseIds:idsOf(job),caseSetHash:job.caseSetHash??job.setVersion??null,
    createdAt:job.createdAt??job.startedAt??null,...batchStats(job),caseResults,judgeMethod:judgeDescription(job)};
}

function sameSet(a,b){
  if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return false;
  const ids=new Set(b);
  return a.every(id=>ids.has(id));
}

export function compareBatches(before,after){
  const checks=[];
  const check=(key,label,a,b,equal=(x,y)=>x===y)=>{
    checks.push({key,label,before:a??null,after:b??null,same:a!=null&&b!=null&&equal(a,b)});
  };
  check('status','两批执行完成',batchState(before.status),batchState(after.status),(a,b)=>a==='done'&&b==='done');
  const leftSuite=reportSuite(before),rightSuite=reportSuite(after);
  check('suite','用例范围',suiteLabels[leftSuite],suiteLabels[rightSuite],()=>isRunnableSuite(leftSuite)&&leftSuite===rightSuite);
  check('caseIds','用例集合',idsOf(before),idsOf(after),sameSet);
  check('cases','用例快照',before.caseSetHash,after.caseSetHash);
  check('evaluator','评分器',before.evaluatorHash,after.evaluatorHash);
  check('skills','Skill 版本',before.skillHash,after.skillHash);
  check('provider','Provider',before.provider,after.provider);
  check('model','模型',before.provider==='mock'?'规则模式':before.model,after.provider==='mock'?'规则模式':after.model);
  check('params','调用参数',before.params,after.params,(a,b)=>digest(a)===digest(b));
  check('environment','数据、知识、工具、策略与运行环境',before.snapshot?.fingerprint,after.snapshot?.fingerprint);
  check('judge','Judge 配置',before.judgeEnabled,after.judgeEnabled);
  check('mode','执行方式',before.mode,after.mode);
  if(before.baselineId||after.baselineId)check('baselinePrompt','A/B 对照指令',before.baseline&&digest(before.baseline.modules),after.baseline&&digest(after.baseline.modules));
  const runIds=job=>new Set(job.results.flatMap(r=>r.runIds?.length?r.runIds:r.runId?[r.runId]:[]));
  const left=runIds(before),right=runIds(after);
  checks.push({key:'runs',label:'独立执行的 Run',before:left.size,after:right.size,
    same:left.size>0&&right.size>0&&![...left].some(id=>right.has(id))});
  const comparable=checks.every(c=>c.same);
  const entries=job=>new Map(job.results.map(row=>[row.id,row]));
  const old=entries(before),fresh=entries(after);
  const caseIds=[...new Set([...idsOf(before),...idsOf(after)])];
  const changes=caseIds.map(id=>{
    const a=old.get(id),b=fresh.get(id),from=a?resultStatus(a):null,to=b?resultStatus(b):null;
    const replyChanged=!!a&&!!b&&a.content!==b.content;
    let change='不可直接比较';
    if(comparable){
      if(from==='FAIL'&&to==='PASS')change='已修复';
      else if(from!=='FAIL'&&to==='FAIL')change='新增失败';
      else if(from===to)change=replyChanged?'状态不变但回复改变':'无变化';
      else change='状态变化';
    }
    return {caseId:id,name:(after.cases?.find(c=>c.id===id)||before.cases?.find(c=>c.id===id))?.name||b?.question||a?.question||id,
      change,replyChanged,before:from,after:to,beforeReply:a?.content??null,afterReply:b?.content??null,
      beforeRunId:a?.runId??null,afterRunId:b?.runId??null};
  });
  const summary=job=>({id:job.id,name:job.name,versionLabel:job.versionLabel,promptId:job.promptId,total:job.total,judgeMethod:judgeDescription(job),...batchStats(job)});
  const a=summary(before),b=summary(after);
  return {comparable,label:comparable?'可直接比较':'不可直接比较',checks,changes,before:a,after:b,
    averageDurationDeltaMs:a.averageDurationMs!=null&&b.averageDurationMs!=null?b.averageDurationMs-a.averageDurationMs:null};
}
