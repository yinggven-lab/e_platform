import {answerBody} from '../../shared/answer-body.js';
import {isRunnableSuite,reportSuite,suiteCase,suiteLabels} from '../../shared/eval-suite.js';
import {behaviors,incidentDescription} from '../../shared/eval-case.js';
import {runIncident} from '../agent/run-incident.js';
import {caseRecordId,groupChecks,recordStatuses,recordTags,sourceLabels} from '../../shared/eval-records.js';
import {annotationVerdict} from '../ops/feedback-progress.js';
import {admittedAnnotation,isUserFeedback,reviewVisible} from '../ops/reviews.js';
import {resultStatus} from './batch-report.js';
import {DEFAULT_POLICY,workspacePolicy} from './policy.js';
import {savedCalibrations} from './score-calibration.js';
import {caseLibrary} from './case-library.js';
import {caseResultKey} from './eval-history.js';
import {assessSample,sampleMetric} from './sample-accuracy.js';
import {assessRoutes,routeCounts} from '../eval/routing-accuracy.js';
import {environment} from './ops-context.js';
import {providerConfig} from './provider.js';

const fault=(status,message)=>Object.assign(new Error(message),{status});
const parse=(json,otherwise=[])=>json==null?otherwise:JSON.parse(json);
const pageSize=12;
const priority={FAIL:0,REVIEW:1,ERROR:2};
const order=(a,b)=>(priority[a.status]??3)-(priority[b.status]??3)||(b.at||'').localeCompare(a.at||'')||a.id.localeCompare(b.id);
const entryLabels={workbench:'工作台',dashboard:'经营看板',api:'接口问答'};
const modes={single:'单题测试',ab:'版本对照',batch:'批量测试'};

// Join records by stored ownership, never question text or conversation ID.
// In particular, a previous-turn context is not the Run that owns the answer.
function dialogueLinks(store){
  const owners=new Map();
  const rows=store.db.prepare(`SELECT r.id, json_extract(r.body,'$.presentation.answer.requestId') requestId
    FROM records r WHERE r.kind='agent_runs'
    UNION ALL SELECT r.id,json_extract(t.value,'$.presentation.answer.requestId')
    FROM records r,json_each(r.body,'$.tasks') t WHERE r.kind='agent_runs'`).all();
  for(const {id,requestId} of rows)if(requestId)owners.set(requestId,id);
  // Older evaluations have an answer event but no Agent Run. If that same
  // answer was stored as a query, it is still one test, not a customer turn.
  const testRequests=new Set();
  for(const path of ['results','baselineResults']){
    const ids=store.db.prepare(`SELECT json_extract(a.value,'$.data.requestId') id
      FROM records e,json_each(e.body,'$.${path}') r,json_each(r.value,'$.events') a
      WHERE e.kind='evals' AND json_extract(r.value,'$.runId') IS NULL
      AND json_extract(a.value,'$.event')='answer' AND json_type(a.value,'$.data.requestId')='text'`).all();
    for(const {id} of ids)testRequests.add(id);
  }
  const marks=new Map(),votes=new Map();
  function add(index,row){
    if(!reviewVisible(store,row))return;
    const runId=row.runId||owners.get(row.requestId),id=runId?'run:'+runId:'ask:'+row.requestId;
    if(!index.has(id))index.set(id,[]);
    index.get(id).push(row);
  }
  for(const row of store.list('annotations'))if(admittedAnnotation(store,row))add(marks,row);
  for(const row of store.list('feedback'))if(isUserFeedback(row))add(votes,row);
  return {owners,testRequests,marks,votes};
}

function dialogueOutcome(r,marks,votes,checks,incident){
  if(r.state==='RUNNING')return ['RUNNING','这条回复还在生成。'];
  if(incident?.origin==='runtime')return ['ERROR',incidentDescription(incident)];
  if(marks.some(m=>m.recheck))return ['REVIEW','这条回复已送回复核。'];
  const defect=marks.find(m=>annotationVerdict(m)==='defect');
  if(defect)return ['FAIL',defect.note||'数据标注确认这条回复存在问题。'];
  if(incident?.origin==='agent')return ['FAIL',incidentDescription(incident)];
  if(marks.some(m=>m.status==='pending'||m.status==='accepted'&&!annotationVerdict(m)))return ['REVIEW','等待人工核对这条回复。'];
  if(votes.some(v=>v.vote==='down'&&v.triage?.decision!=='declined'&&!marks.some(m=>m.id===v.annotationId&&m.status!=='pending')))return ['REVIEW','用户点了踩，尚无人工结论。'];
  // Only a verdict on the whole answer can establish a positive result.
  if(marks.some(m=>annotationVerdict(m)==='meets_expectation'&&(!r.runId||!m.requestId||m.requestId===r.requestId)))return ['PASS','人工核对：原答符合预期。'];
  if(incident)return ['REVIEW',incidentDescription(incident)];
  if(['DEGRADED','PARTIAL','HANDOFF'].includes(r.state)||checks.some(c=>c.pass===false))return ['REVIEW','本次执行未完整完成或有检查未通过，需要复核实际回复。'];
  return ['UNSCORED',null];
}
function reviewsFor(links,ids){
  const marks=ids.flatMap(id=>links.marks.get(id)||[]),votes=ids.flatMap(id=>links.votes.get(id)||[]);
  return {marks,votes,human:marks.map(m=>({id:m.id,status:m.status,dimensions:m.dimensions||{},question:m.question,verdict:annotationVerdict(m)})),
    vote:votes.some(v=>v.vote==='down')?'down':votes.some(v=>v.vote==='up')?'up':null};
}
function dialogueRow(r,links,store){
  const reviews=reviewsFor(links,[r.id]),{marks,votes}=reviews;
  const published=parse(r.verification),tasks=parse(r.taskChecks);
  // The top-level answer can be a view of a task's answer. Count it only once.
  const checks=(published.length?published:tasks.flatMap(t=>(t.checks||[]).map(c=>({...c,task:t.task}))))
    .map(c=>({...c,dimension:'data',pass:c.passed}));
  for(const c of parse(r.gate))checks.push({...c,dimension:c.label==='回复不为空'?'answer':'safety',pass:c.passed});
  const anomalous=r.error||r.failedBranch||['ERROR','PARTIAL','DEGRADED','HANDOFF'].includes(r.state);
  const incident=anomalous?runIncident(r.runId?store.get('agent_runs',r.runId):{id:r.requestId,error:r.error}):null;
  if(incident?.origin==='agent')checks.push({label:'Agent 执行要求',dimension:'capability',pass:false,actual:incident.reason,runId:r.runId,stepId:incident.stepId});
  const [status,reason]=dialogueOutcome(r,marks,votes,checks,incident);
  return {id:r.id,source:'conversation',entry:r.workspace==='coze'?'Coze 查询':entryLabels[r.entry]||'历史问答',question:r.question,
    route:r.route||null,annotationTags:marks.filter(m=>m.status==='accepted'&&m.problemType).map(m=>m.problemType),hasRuleChecks:checks.length>0,
    at:r.at,status,reason,incident,runId:r.runId||null,durationMs:r.durationMs,promptId:r.promptId,groups:groupChecks(checks),
    checks,...reviews};
}

function dialogues(store,policy,links,target){
  // Archived evidence stays accessible from feedback details, outside the live feed.
  const match=target?' AND r.id=?':" AND json_extract(r.body,'$.archivedAt') IS NULL",args=target?[policy,target]:[policy];
  const runs=store.db.prepare(`SELECT 'run:'||id id,id runId,json_extract(body,'$.source') entry,
    json_extract(body,'$.plan.route') route,
    json_extract(body,'$.workspace') workspace,json_extract(body,'$.createdAt') at,json_extract(body,'$.durationMs') durationMs,
    json_extract(body,'$.status') state,json_extract(body,'$.question') question,json_extract(body,'$.error') error,
    CASE WHEN body->>'status'='NEEDS_INPUT' THEN EXISTS(SELECT 1 FROM json_each(r.body,'$.tasks') t WHERE t.value->>'status'='ERROR') END failedBranch,
    json_extract(body,'$.promptVersion') promptId,json_extract(body,'$.presentation.answer.requestId') requestId,
    json_extract(body,'$.riskResult.checks') gate,json_extract(body,'$.presentation.answer.verification.checks') verification,
    (SELECT json_group_array(json_object('task',json_extract(t.value,'$.taskId'),'checks',json_extract(t.value,'$.presentation.answer.verification.checks')))
     FROM json_each(r.body,'$.tasks') t WHERE json_type(t.value,'$.presentation.answer.verification.checks')='array') taskChecks
    FROM records r WHERE kind='agent_runs' AND json_extract(body,'$.source') IN ('api','workbench','dashboard')
    AND json_extract(body,'$.policyVersion')=? ${match}`).all(...args);
  const asks=store.db.prepare(`SELECT 'ask:'||id id,id requestId,json_extract(body,'$.question') question,
    json_extract(body,'$.createdAt') at,json_extract(body,'$.elapsedMs') durationMs,json_extract(body,'$.error') error,
    json_extract(body,'$.promptVersion') promptId,json_extract(body,'$.answer.verification.checks') verification
    FROM records r WHERE kind='requests' AND COALESCE(json_extract(body,'$.policy.version'),json_extract(body,'$.snapshot.policy.version'),?)=?
    AND json_extract(body,'$.taskId') IS NULL AND COALESCE(json_extract(body,'$.answer.context.kind'),'')!='agent' ${match}`).all(DEFAULT_POLICY.version,...args);
  return [...runs,...asks.filter(r=>!links.owners.has(r.requestId)&&!links.testRequests.has(r.requestId))].map(r=>dialogueRow(r,links,store));
}

function resultRow(j,r,c,side,checks,links,reviewIds){
  const status=resultStatus(r),batchName=j.name||modes[j.mode]||(j.baselineId?'版本对照':'批量测试');
  const failing=checks.filter(c=>c.pass===false).map(c=>c.label);
  const behavior=failing.includes('回答状态')&&behaviors[r.expectedKind]&&behaviors[r.actualKind]?
    '应当'+behaviors[r.expectedKind]+'，本次却'+behaviors[r.actualKind]+'。':null;
  return {id:caseRecordId(j.id,side,r.id),source:'evaluation',entry:j.baselineId?(side==='baseline'?'对照版本':'候选版本'):modes[j.mode]||'批量测试',
    status,suite:reportSuite(j),score:r.score??null,rubricVersion:r.rubricVersion||r.rubricResult?.version||null,
    incident:r.incident||null,reason:r.incident?(status==='FAIL'?r.reason:incidentDescription(r.incident)):
      r.error||(r.rubricVersion||r.rubricResult?r.reason:behavior||(failing.length?'未通过：'+failing.join('、'):r.reason))||null,question:r.question||c?.question||r.name||r.id,
    name:r.name||c?.name||null,category:r.category||c?.category||c?.type||null,at:r.at||j.finishedAt||j.startedAt||j.createdAt,
    durationMs:r.durationMs??r.ms??null,groups:groupChecks(checks),tags:c?.tags||[],
    turnCount:c?.turns?.length||c?.turnCount||(Array.isArray(r.runIds)?r.runIds.length:null),
    judgeCalls:r.judgeCalls??null,hasJudge:r.judgeCalls>0||checks.some(c=>c.method==='model'),
    hasRuleChecks:checks.some(c=>c.method!=='model'&&c.pass!=null),
    rubricDimensions:r.rubricDimensions||r.rubricResult?.dimensions||[],
    blockingItems:r.blockingItems||r.rubricResult?.items?.filter(i=>i.hardFailures?.length).map(i=>({turn:i.turn,title:i.title}))||[],
    originRunId:c?.sourceRunId||null,batchId:j.id,batchName,caseId:r.id,side,runId:r.runId||null,
    promptId:side==='baseline'?j.baselineId:j.promptId,...reviewsFor(links,reviewIds)};
}

// Return compact check summaries for the list. Frozen prompts, SSE events,
// expected/actual values and SQL are read only after opening one record.
function caseRows(store,policy,links){
  const rows=[];
  for(const [side,path] of [['candidate','results'],['baseline','baselineResults']]){
    const query=store.db.prepare(`WITH jobs AS MATERIALIZED (
      SELECT e.id batchId,e.rowid sequence,json_extract(e.body,'$.name') batchName,json_extract(e.body,'$.mode') mode,json_extract(e.body,'$.suite') suite,
      (SELECT json_group_array(DISTINCT v.value->>'status') FROM json_each(e.body,'$.cases') v) caseStatuses,
      json_extract(e.body,'$.promptId') promptId,json_extract(e.body,'$.baselineId') baselineId,
      e.body->>'evaluatorHash' evaluatorHash,e.body->>'$.snapshot.fingerprint' environmentFingerprint,
      json_extract(e.body,'$.finishedAt') finishedAt,json_extract(e.body,'$.startedAt') startedAt,json_extract(e.body,'$.createdAt') createdAt,
      jsonb_extract(e.body,'$.${path}') results,jsonb_extract(e.body,'$.cases') cases
      FROM records e WHERE e.kind='evals' AND coalesce(json_extract(e.body,'$.snapshot.policy.version'),?)=?)
      SELECT e.batchId,e.sequence,e.batchName,e.mode,e.suite,e.caseStatuses,e.promptId,e.baselineId,e.finishedAt,e.startedAt,e.createdAt,
      e.evaluatorHash,e.environmentFingerprint,
      json_extract(s.value,'$.id') id,json_extract(s.value,'$.question') question,json_extract(s.value,'$.name') name,
      json_extract(s.value,'$.category') category,json_extract(s.value,'$.expectedKind') expectedKind,json_extract(s.value,'$.actualKind') actualKind,
      json_extract(s.value,'$.status') status,json_extract(s.value,'$.pass') pass,
      json_extract(s.value,'$.score') score,json_extract(s.value,'$.rubricResult.version') rubricVersion,
      json_extract(s.value,'$.rubricResult.dimensions') rubricDimensions,
      json_extract(s.value,'$.judgeCalls') judgeCalls,
      (SELECT json_group_array(json_object('turn',json_extract(i.value,'$.turn'),'title',json_extract(i.value,'$.title')))
       FROM json_each(s.value,'$.rubricResult.items') i WHERE json_array_length(i.value,'$.hardFailures')>0) blockingItems,
      json_extract(s.value,'$.error') error,json_extract(s.value,'$.unverified') unverified,json_extract(s.value,'$.reason') reason,
      json_extract(s.value,'$.incident') incident,
      json_extract(s.value,'$.runId') runId,json_extract(s.value,'$.runIds') runIds,
      coalesce(s.value->>'executed',s.value->>'runId' IS NOT NULL OR json_array_length(s.value,'$.events')>0) executed,
      s.value->>'revision' resultRevision, c.value->>'revision' caseRevision,
      (SELECT json_group_array(json_extract(a.value,'$.data.requestId')) FROM json_each(s.value,'$.events') a
        WHERE json_extract(s.value,'$.runId') IS NULL AND json_extract(a.value,'$.event')='answer' AND json_type(a.value,'$.data.requestId')='text') requestIds,
      coalesce(json_extract(s.value,'$.durationMs'),json_extract(s.value,'$.ms')) durationMs,
      json_extract(c.value,'$.name') caseName,json_extract(c.value,'$.type') type,json_extract(c.value,'$.category') caseCategory,
      json_extract(c.value,'$.sourceRunId') sourceRunId,json_extract(c.value,'$.tags') caseTags,
      json_extract(c.value,'$.measurement.routes') expectedRoutes,
      json_array_length(c.value,'$.turns') turnCount,
      (SELECT json_group_array(json_object('label',json_extract(k.value,'$.label'),'pass',json_extract(k.value,'$.pass'),
       'optional',json_extract(k.value,'$.optional'),'method',json_extract(k.value,'$.method'),'dimension',json_extract(k.value,'$.dimension')))
       FROM json_each(coalesce(json_extract(s.value,'$.evidence'),json_extract(s.value,'$.checks'))) k) checks
      FROM jobs e,json_each(e.results) s LEFT JOIN json_each(e.cases) c ON json_extract(c.value,'$.id')=json_extract(s.value,'$.id')`);
    for(const r of query.all(DEFAULT_POLICY.version,policy)){
      const bool=v=>v==null?null:!!v;
      const checks=parse(r.checks).map(c=>({...c,pass:bool(c.pass)}));
      const turnRuns=parse(r.runIds);
      const record=resultRow({...r,id:r.batchId,name:r.batchName,caseStatuses:parse(r.caseStatuses)},{...r,incident:parse(r.incident,null),runIds:turnRuns,pass:bool(r.pass),blockingItems:parse(r.blockingItems),rubricDimensions:parse(r.rubricDimensions)},
        {name:r.caseName,type:r.type,category:r.caseCategory,sourceRunId:r.sourceRunId,tags:parse(r.caseTags),turnCount:r.turnCount},side,checks,links,reviewIds(r.runId,turnRuns,parse(r.requestIds)));
      rows.push({...record,turnRuns,expectedRoutes:parse(r.expectedRoutes),sequence:r.sequence,caseRevision:r.caseRevision,
        evaluatorHash:r.evaluatorHash,environmentFingerprint:r.environmentFingerprint,
        matchingRevision:!!r.resultRevision&&r.resultRevision===r.caseRevision,executed:r.executed===1});
    }
  }
  return rows;
}
function reviewIds(runId,runIds,requestIds){
  return [...new Set([...runIds,runId].filter(Boolean).map(id=>'run:'+id).concat(requestIds.filter(Boolean).map(id=>'ask:'+id)))];
}

// Restrict the join to the visible page. No step inputs, outputs or auxiliary
// events are sent to the list, and a different workspace's Run is never joined.
function recordPage(store,records,policy){
  const refs=records.flatMap(row=>{
    if(row.turnRuns?.length)return row.turnRuns.map((runId,index)=>({id:row.id,runId,turn:index+1}));
    return row.runId?[{id:row.id,runId:row.runId,turn:null}]:[];
  });
  const issues=new Map();
  if(refs.length){
    const failed=store.db.prepare(`SELECT targets.value->>'id' recordId,targets.value->>'turn' turn,
      s.value->>'name' name,s.value->>'type' type,s.value->>'status' status
      FROM json_each(?) targets JOIN records r ON r.kind='agent_runs' AND r.id=targets.value->>'runId'
      JOIN json_each(r.body,'$.steps') s
      WHERE r.body->>'policyVersion'=? AND s.value->>'status' IN ('ERROR','BLOCKED')
      ORDER BY targets.key,s.key`).all(JSON.stringify(refs),policy);
    for(const {recordId,...step} of failed){
      if(!issues.has(recordId))issues.set(recordId,[]);
      issues.get(recordId).push(step);
    }
  }
  return records.map(({checks:_checks,marks:_marks,votes:_votes,turnRuns:_turnRuns,expectedRoutes:_routes,sequence:_sequence,matchingRevision:_match,caseRevision:_version,executed:_ran,
    evaluatorHash:_evaluator,environmentFingerprint:_environment,...row})=>({...row,stepIssues:issues.get(row.id)||[]}));
}

// Historical records remain readable, but cannot describe the active product.
// Missing version evidence is ineligible, never inferred from a saved verdict.
function currentResults(store,rows,heads,{config=providerConfig(process.env,store),database,skillRegistry}={}) {
  const snapshot=environment(config,store,database,skillRegistry),promptId=store.release()?.active;
  const revisions=new Set(heads.flatMap(head=>['regression','draft'].flatMap(suite=>{
    const item=suiteCase(head,suite);
    return item?[caseResultKey(suite,item.id,item.revision)]:[];
  })));
  return rows.filter(row=>row.side==='candidate'&&row.executed&&row.matchingRevision&&
    row.evaluatorHash===snapshot.evaluationRulesHash&&row.environmentFingerprint===snapshot.fingerprint&&row.promptId===promptId&&
    revisions.has(caseResultKey(row.suite,row.caseId,row.caseRevision)));
}

function accuracySummary(store,rows,heads,suite,term,policy) {
  if (!isRunnableSuite(suite)) return null;
  const latest = new Map();
  for (const row of rows) {
    if (row.suite!==suite || row.side!=='candidate' || !row.executed || !row.matchingRevision || !row.caseRevision) continue;
    const key = caseResultKey(suite,row.caseId,row.caseRevision);
    const prior = latest.get(key);
    if (!prior || row.sequence>prior.sequence) latest.set(key,row);
  }
  const group = () => ({hit:0,miss:0,pending:0,total:0,samples:[]});
  const stats = {suite,scope:group(),refusal:group()};
  const routes = [];
  for (const head of heads) {
    const item = suiteCase(head,suite);
    if (!item) continue;
    const metric = sampleMetric(item.expectedBehavior);
    const row = latest.get(caseResultKey(suite,item.id,item.revision));
    if (term && ![item.id,item.name,item.question,item.category,...(item.tags||[]),row?.batchName,...(row?recordTags(row):[])].some(v=>v?.toLowerCase().includes(term))) continue;
    const annotated=row?{...item,measurement:{routes:row.expectedRoutes}}:item;
    for(const turn of assessRoutes(annotated,row&&{...row,runIds:row.turnRuns},store,policy)){
      routes.push({caseId:item.id,name:item.name||item.question,recordId:row?.id||null,...turn});
    }
    if (!metric) continue;
    const run = row?.runId && row.status!=='ERROR' ? store.get('agent_runs',row.runId) : null;
    const visible = run?.source==='evaluation' && run.policyVersion===policy ? run : null;
    const result = assessSample(item,row,visible);
    const counts = stats[metric];
    counts.total++;
    counts[result.state==='hit'||result.state==='miss'?result.state:'pending']++;
    counts.samples.push({caseId:item.id,name:item.name||item.question,recordId:row?.id||null,...result});
  }
  for (const counts of [stats.scope,stats.refusal]) {
    counts.rate = counts.total && !counts.pending ? counts.hit/counts.total : null;
  }
  return {...stats,route:{...routeCounts(routes),samples:routes}};
}

export function evaluationRecords(store,{source,status,suite,q='',page='1'}={},options={}){
  if(source&&!Object.hasOwn(sourceLabels,source)||status&&!Object.hasOwn(recordStatuses,status)||typeof q!=='string'||q.length>250)
    throw fault(400,'记录筛选条件无效。');
  if(suite&&(!Object.hasOwn(suiteLabels,suite)||source==='conversation'))throw fault(400,'所选评测范围无效。');
  const p=Number(page);
  if(!Number.isSafeInteger(p)||p<1)throw fault(400,'页码无效。');
  const policy=workspacePolicy(store).version;
  const links=dialogueLinks(store);
  const records=[...caseRows(store,policy,links),...dialogues(store,policy,links)];
  const byStatus=Object.fromEntries(Object.keys(recordStatuses).map(s=>[s,0])),bySource={evaluation:0,conversation:0};
  const term=q.trim().toLowerCase(),matching=records.filter(r=>!term||[r.question,r.name,r.batchName,r.caseId,...recordTags(r)].some(s=>s?.toLowerCase().includes(term)));
  for(const r of matching)bySource[r.source]++;
  const scoped=matching.filter(r=>(!source||source===r.source)&&(!suite||r.suite===suite));
  for(const r of scoped)byStatus[r.status]++;
  // Formal quality is measured only on formal candidate runs. Reading the whole
  // activity feed must not add trial grades or A/B baselines to that figure.
  const qualityScope=suite||(source==='conversation'?'conversation':'regression');
  const heads=caseLibrary(store);
  const eligible=qualityScope==='conversation'?[]:currentResults(store,records,heads,options);
  const eligibleIds=new Set(eligible.map(row=>row.id));
  const quality={scope:qualityScope,passed:0,failed:0};
  for(const row of scoped){
    if(qualityScope==='conversation'?row.source!=='conversation':row.suite!==qualityScope||!eligibleIds.has(row.id))continue;
    if(row.status==='PASS')quality.passed++;
    if(row.status==='FAIL')quality.failed++;
  }
  const filtered=scoped.filter(r=>!status||r.status===status).sort(order);
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize)),current=Math.min(p,pages);
  const accuracy=accuracySummary(store,eligible,heads,qualityScope,term,policy);
  const evaluationCount=matching.filter(r=>r.source==='evaluation'&&r.executed&&(!suite||r.suite===suite)).length;
  return {summary:{evaluationCount,bySource,byStatus,quality,accuracy},total:filtered.length,page:current,pages,pageSize,
    items:recordPage(store,filtered.slice((current-1)*pageSize,current*pageSize),policy)};
}

export function evaluationRecord(store,key){
  const policy=workspacePolicy(store).version,missing=()=>fault(404,'当前工作区没有这条评测记录。');
  if(key.startsWith('case:')){
    const [,id,side,...rest]=key.split(':'),caseId=rest.join(':'),job=store.get('evals',id);
    if(!job||(job.snapshot?.policy?.version??DEFAULT_POLICY.version)!==policy||!['baseline','candidate'].includes(side))throw missing();
    const row=(side==='baseline'?job.baselineResults:job.results)?.find(r=>r.id===caseId);
    if(!row)throw missing();
    const c=job.cases?.find(c=>c.id===caseId),checks=row.evidence||row.checks||[];
    const requestIds=(row.events||[]).filter(e=>e.event==='answer').map(e=>e.data.requestId);
    return {...resultRow(job,row,c,side,checks,dialogueLinks(store),reviewIds(row.runId,row.runIds||[],requestIds)),checks,
      reply:row.content||'',test:c||null,issueId:row.issueId||null,rubricResult:row.rubricResult||null,clicks:row.clicks||[],
      calibrations:row.rubricResult?savedCalibrations(store,key):[],
      judge:row.rubricResult?(row.judgeCalls>0?'逐轮评分 · 已调用模型核对 '+row.judgeCalls+' 轮':row.judgeCalls===0?'逐轮评分 · 本次没有调用模型核对':'逐轮评分 · 未记录是否调用模型核对'):checks.some(c=>c.method==='model')?'规则评测，已调用模型核对':job.judgeEnabled===false?'规则评测，Judge 未启用':
        job.judgeEnabled===true?'规则评测，本条未调用模型核对':'历史记录未标明模型核对配置',
      events:row.events||[],runIds:row.runIds?.length?row.runIds:row.runId?[row.runId]:[],error:row.error||null,
      evidence:{keywordHits:row.keywordHits,keywordMisses:row.keywordMisses,forbiddenHits:row.forbiddenHits,
        expectedPrice:row.expectedPrice,mentionedPrice:row.mentionedPrice,risk:row.risk,riskIssues:row.riskIssues,capabilityHits:row.capabilityHits}};
  }
  if(!key.startsWith('run:')&&!key.startsWith('ask:'))throw missing();
  const id=key.slice(4),row=dialogues(store,policy,dialogueLinks(store),id).find(r=>r.id===key);
  if(!row)throw missing();
  const r=store.get(row.runId?'agent_runs':'requests',id);
  return {...row,reply:answerBody({content:r.finalReply,answer:r.presentation?.answer||r.answer}),
    runIds:row.runId?[row.runId]:[],events:r.events||[],error:r.error||null,executionState:r.status||null};
}
