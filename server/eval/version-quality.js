import {isDeepStrictEqual as equal} from 'node:util';
import {batchStats,resultStatus} from '../ask/batch-report.js';
import {environment} from '../ask/ops-context.js';
import {providerConfig} from '../ask/provider.js';
import {activeCases} from '../ask/case-library.js';
import {workspacePolicy} from '../ask/policy.js';
import {assessSample,sampleMetric} from '../ask/sample-accuracy.js';
import {assessRoutes,routeCounts} from './routing-accuracy.js';

const decided = status => status === 'PASS' || status === 'FAIL';
const present = value => value !== undefined && value !== null;
const same = (a,b) => present(a) && present(b) && equal(a,b);
const runIds = row => row.runIds?.length ? row.runIds : row.runId ? [row.runId] : [];
// Display metadata can change without changing the question or its approved expectations.
const caseContract = ({name:_name,note:_note,tags:_tags,coverage:_coverage,createdAt:_createdAt,updatedAt:_updatedAt,...contract}) => contract;
const sameCase = (a,b) => Boolean(a && b && a.id === b.id && a.revision && a.revision === b.revision &&
  a.status === 'confirmed' && b.status === 'confirmed' && equal(caseContract(a),caseContract(b)));
const isFormal = job => job.suite === 'regression' && job.mode === 'batch' && job.status === 'done' && Boolean(job.fingerprint);
const time = job => Date.parse(job.startedAt || job.createdAt) || 0;

export function selectQualityBatches(jobs,release,fingerprint) {
  const byId = new Map(jobs.map(j=>[j.id,j]));
  // "Run the same cases again" captures explicit case IDs. Its frozen case
  // set must still equal the original full run, including every revision.
  function fullCoverage(job,seen=new Set()) {
    if (job.fullSet === true) return true;
    if (seen.has(job.id)) return false;
    seen.add(job.id);
    const origin = byId.get(job.rerunOf);
    return Boolean(origin && time(origin)<time(job) && same(job.caseSetHash,origin.caseSetHash) && fullCoverage(origin,seen));
  }
  const formal = jobs.filter(j=>isFormal(j) && fullCoverage(j)).sort((a,b)=>time(b)-time(a));
  const current = formal.find(j=>j.promptId === release.active && j.fingerprint === fingerprint);
  const latest = formal.find(j=>j.promptId === release.active);
  if (!current) return {current:null,previous:null,latest};
  // Repeated runs of one runtime are not a previous version. A runtime update
  // under the same Prompt can have its own earlier full regression baseline.
  const older = formal.filter(j=>j.id !== current.id && time(j)<time(current) &&
    Date.parse(j.finishedAt)<=time(current));
  const previous = older.find(j=>j.promptId === current.promptId && j.fingerprint && j.fingerprint !== current.fingerprint)
    || older.find(j=>j.promptId === release.previous);
  return {current,previous:previous || null,latest};
}

function summary(job) {
  return {id:job.id,promptId:job.promptId,versionLabel:job.versionLabel || job.promptId,model:job.model,
    fingerprint:job.snapshot.fingerprint,createdAt:job.createdAt,finishedAt:job.finishedAt,total:job.total,
    ...batchStats(job)};
}

function gradingDifferences(before,after) {
  const checks = [
    ['评分器',before.evaluatorHash,after.evaluatorHash],
    ['业务数据',before.snapshot?.warehouseHash,after.snapshot?.warehouseHash],
    ['数据版本',before.snapshot?.dataVersion,after.snapshot?.dataVersion],
    ['工作区范围',before.snapshot?.policy,after.snapshot?.policy],
  ];
  return checks.filter(([,a,b])=>!same(a,b)).map(([name])=>name);
}
function sameJudge(a,b,item) {
  const judged = item.rubric || item.expectedReplySource === 'reference' || item.llmJudgePrompt;
  if (!judged) return true;
  const setting = item.rubric ? 'businessJudge' : 'judge';
  return same(a.judgeEnabled,b.judgeEnabled) && same(a.snapshot?.model,b.snapshot?.model) && same(a.params?.[setting],b.params?.[setting]);
}
function changeOf(a,b) {
  if (a === 'PASS' && b === 'FAIL') return 'regress';
  if (a === 'FAIL' && b === 'PASS') return 'fixed';
  if (a === 'FAIL' && b === 'FAIL') return 'persistent';
  if (a === 'PASS' && b === 'PASS') return 'stable';
  return 'pending';
}
function answer(row) {
  const turns = (row.events || []).filter(e=>e.event === 'final').map(e=>({
    turn:e.turn || 1,reply:e.data?.finalReply || '',runId:e.runId || e.data?.id || null,
  }));
  return {status:resultStatus(row),reason:row.reason || '',score:row.score ?? null,
    turns:turns.length ? turns : [{turn:1,reply:row.content || '',runId:row.runId || null}]};
}
const count = rows => {
  const passed = rows.filter(r=>r === 'PASS').length,failed = rows.filter(r=>r === 'FAIL').length;
  return {passed,failed,decided:passed+failed,total:rows.length,pending:rows.length-passed-failed,
    rate:passed+failed ? passed/(passed+failed) : null};
};
function statusMetric(key,label,pairs) {
  const paired = pairs.filter(p=>decided(p.before.status) && decided(p.after.status));
  const before = count(paired.map(p=>p.before.status)),after = count(paired.map(p=>p.after.status));
  return {key,label,before,after,total:pairs.length,paired:paired.length,pending:pairs.length-paired.length,
    delta:before.rate !== null && after.rate !== null ? after.rate-before.rate : null};
}
function runFor(store,row,policy) {
  const run = row.runId && store.get('agent_runs',row.runId);
  return run?.source === 'evaluation' && run.policyVersion === policy ? run : null;
}
function accuracy(store,item,row,policy) {
  return assessSample(item,{...row,status:resultStatus(row),turnRuns:runIds(row)},runFor(store,row,policy)).state;
}
function accuracyMetric(key,label,pairs,store,policy) {
  const samples = pairs.filter(p=>sampleMetric(p.item.expectedBehavior) === key).map(p=>({
    before:accuracy(store,p.item,p.left,policy),after:accuracy(store,p.item,p.right,policy),
  }));
  const measured = s => s === 'hit' || s === 'miss';
  const paired = samples.filter(p=>measured(p.before) && measured(p.after));
  const side = name => {
    const result = count(paired.map(p=>p[name] === 'hit' ? 'PASS' : 'FAIL'));
    return {...result,rate:paired.length === samples.length ? result.rate : null};
  };
  const before = side('before'),after = side('after');
  return {key,label,before,after,total:samples.length,paired:paired.length,pending:samples.length-paired.length,
    delta:before.rate !== null && after.rate !== null ? after.rate-before.rate : null};
}
const coreMetrics = (pairs,store,policy) => [
  pairedRouting(pairs,store,policy),
  accuracyMetric('scope','口径准确率',pairs,store,policy),
  accuracyMetric('refusal','拒答正确率',pairs,store,policy),
  statusMetric('rules','规则检查通过率',pairs.filter(p=>!p.item.rubric)),
  statusMetric('rubric','业务评分表通过率',pairs.filter(p=>p.item.rubric)),
];

function pairedRouting(pairs,store,policy) {
  const left=[],right=[];
  let total=0;
  for(const {item,left:a,right:b} of pairs){
    const before=assessRoutes(item,a,store,policy),after=a===b?before:assessRoutes(item,b,store,policy);
    total+=before.length;
    before.forEach((turn,i)=>{
      if(['hit','miss'].includes(turn.state)&&['hit','miss'].includes(after[i].state)){
        left.push(turn);right.push(after[i]);
      }
    });
  }
  const side=turns=>{const {hit,rate}=routeCounts(turns);return {passed:hit,decided:turns.length,rate};};
  const before=side(left),after=side(right);
  return {key:'route',label:'路由准确率',unit:'轮',before,after,total,paired:left.length,pending:total-left.length,
    delta:left.length?after.rate-before.rate:null};
}
const sceneMetrics = pairs => [...new Set(pairs.map(p=>p.item.category || '未分类'))].map(label=>
  statusMetric(label,label,pairs.filter(p=>(p.item.category || '未分类') === label)));

export function compareRegression(before,after,store) {
  const differences = gradingDifferences(before,after),pairs = [];
  const excluded = {added:0,removed:0,revised:0,criteria:0,evidence:0};
  const old = new Map(before.cases.map(c=>[c.id,c])),fresh = new Map(after.cases.map(c=>[c.id,c]));
  const oldResults = new Map(before.results.map(r=>[r.id,r])),newResults = new Map(after.results.map(r=>[r.id,r]));
  for (const id of old.keys()) if (!fresh.has(id)) excluded.removed++;
  for (const item of after.cases) {
    const prior = old.get(item.id);
    if (!prior) { excluded.added++; continue; }
    if (!sameCase(prior,item)) { excluded.revised++; continue; }
    if (differences.length || !sameJudge(before,after,item)) { excluded.criteria++; continue; }
    const a = oldResults.get(item.id),b = newResults.get(item.id);
    if (!a || !b || a.revision !== prior.revision || b.revision !== item.revision ||
      !runIds(a).length || !runIds(b).length || runIds(a).some(id=>runIds(b).includes(id))) {
      excluded.evidence++; continue;
    }
    pairs.push({caseId:item.id,revision:item.revision,question:item.question,questions:item.turns || [item.question],
      category:item.category,before:answer(a),after:answer(b),change:changeOf(resultStatus(a),resultStatus(b)),item,left:a,right:b});
  }
  const counts = Object.fromEntries(['regress','fixed','persistent','stable','pending'].map(k=>[k,pairs.filter(p=>p.change === k).length]));
  const policy = after.snapshot.policy.version;
  return {comparable:pairs.length > 0,compared:pairs.length,excluded,differences,counts,
    pass:statusMetric('pass','共同题目通过率',pairs),metrics:coreMetrics(pairs,store,policy),scenes:sceneMetrics(pairs),
    rows:pairs.map(({item:_item,left:_left,right:_right,...row})=>row)};
}

function singleMetrics(job,store,policy) {
  const rows = new Map(job.results.map(r=>[r.id,r]));
  const pairs = job.cases.filter(c=>rows.has(c.id)).map(item=>{
    const r = rows.get(item.id),side = {status:resultStatus(r)};
    return {item,left:r,right:r,before:side,after:side};
  });
  return {metrics:coreMetrics(pairs,store,policy).map(m=>({...m,before:null,delta:null})),
    scenes:sceneMetrics(pairs).map(m=>({...m,before:null,delta:null}))};
}
function versionChanges(before,after) {
  const components = [
    ['Prompt',before.prompt?.modules,after.prompt?.modules],['模型',before.snapshot.model,after.snapshot.model],
    ['Planner',before.snapshot.plannerVersion,after.snapshot.plannerVersion],['Skills',before.snapshot.skills,after.snapshot.skills],
    ['工具配置',before.snapshot.tools,after.snapshot.tools],['业务默认值',before.snapshot.defaults,after.snapshot.defaults],
    ['运行程序',before.snapshot.engineHash,after.snapshot.engineHash],['知识',before.snapshot.knowledgeHash,after.snapshot.knowledgeHash],
    ['业务数据',before.snapshot.warehouseHash,after.snapshot.warehouseHash],['评分器',before.evaluatorHash,after.evaluatorHash],
  ];
  return components.filter(([,a,b])=>!same(a,b)).map(([label])=>label);
}

// This read-only reporting layer does not change frozen grades, runtime
// configuration, case expectations or the evaluator's version fingerprint.
export function versionQuality(store,{config=providerConfig(process.env,store),database,skillRegistry}={}) {
  const release = store.release(),snapshot = environment(config,store,database,skillRegistry),policy = workspacePolicy(store).version;
  const jobs = store.db.prepare(`SELECT id,json_extract(body,'$.promptId') promptId,json_extract(body,'$.suite') suite,
    json_extract(body,'$.mode') mode,json_extract(body,'$.fullSet') fullSet,json_extract(body,'$.status') status,
    json_extract(body,'$.rerunOf') rerunOf,json_extract(body,'$.caseSetHash') caseSetHash,
    json_extract(body,'$.createdAt') createdAt,json_extract(body,'$.startedAt') startedAt,json_extract(body,'$.finishedAt') finishedAt,
    json_extract(body,'$.snapshot.fingerprint') fingerprint FROM records WHERE kind='evals' AND json_extract(body,'$.snapshot.policy.version')=?`)
    .all(policy).map(j=>({...j,fullSet:j.fullSet === 1}));
  const selected = selectQualityBatches(jobs,release,snapshot.fingerprint);
  let current = selected.current && store.get('evals',selected.current.id);
  const cases = activeCases(store);
  const currentCases = current && current.cases.length === cases.length && cases.every(c=>sameCase(current.cases.find(s=>s.id === c.id),c));
  if (!currentCases) current = null;
  const previous = current && selected.previous && store.get('evals',selected.previous.id);
  const resultByCase=new Map(current?.results.map(r=>[r.id,r])||[]);
  const routeAccuracy=routeCounts(cases.flatMap(item=>assessRoutes(item,resultByCase.get(item.id),store,policy)));
  const comparison = current && previous ? compareRegression(previous,current,store) : null;
  const latest = selected.latest && store.get('evals',selected.latest.id);
  const state = !current ? 'no_current' : !previous ? 'first' : comparison.comparable ? 'compared' : 'incompatible';
  const reason = state === 'no_current' ? '当前生效配置或用例已变化，尚无覆盖当前用例的完整正式回归。'
    : state === 'first' ? '上一启用版本'+(release.previous ? ' '+release.previous+' ' : '')+'没有更早完成的全量正式回归，暂不计算版本涨跌。'
    : state === 'incompatible' ? '两版没有题目修订、评测口径和执行证据都满足条件的共同结果，暂不计算版本涨跌。'
    : `已自动对比 ${comparison.compared} 道同题同口径用例。`;
  return {state,reason,routeAccuracy,active:{promptId:release.active,previousPromptId:release.previous,model:config.model || '规则模式',fingerprint:snapshot.fingerprint},
    current:current ? summary(current) : null,previous:previous ? summary(previous) : null,
    latestReport:!current && latest ? summary(latest) : null,comparison,
    ...(current && !previous ? singleMetrics(current,store,policy) : {metrics:[],scenes:[]}),
    changes:previous ? versionChanges(previous,current) : [],
    rollback:{available:false,reason:'尚未保存可恢复的完整运行版本包，暂不可一键回滚。'}};
}
