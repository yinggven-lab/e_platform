import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {compareRegression,selectQualityBatches,versionQuality} from './version-quality.js';
import {RuntimeStore} from '../ask/runtime-store.js';
import {environment} from '../ask/ops-context.js';
import {activeCases} from '../ask/case-library.js';
import {createApp} from '../app.js';

const storeWithoutRuns = {get:()=>null};
const item = (id,extra={}) => ({id,revision:id+'-r1',status:'confirmed',question:'问题 '+id,category:'指标查询',expectedBehavior:'result',...extra});
const row = (c,status,side) => ({id:c.id,revision:c.revision,status,pass:status==='PASS'?true:status==='FAIL'?false:null,
  runId:side+'-'+c.id,executed:true,content:side+' 的真实回复',reason:'原始判定'});
function job(id,promptId,cases,statuses,extra={}) {
  return {id,promptId,suite:'regression',mode:'batch',fullSet:true,status:'done',total:cases.length,cases,
    evaluatorHash:'score-v1',judgeEnabled:true,params:{judge:{temperature:0},businessJudge:{temperature:0}},
    snapshot:{policy:{version:'workspace-default',regions:null},warehouseHash:'warehouse-1',dataVersion:'data-v1',
      fingerprint:id,model:{provider:'openai-compatible',model:'judge-1',baseURL:'https://fixture.invalid'}},
    results:cases.map((c,i)=>row(c,statuses[i],id)),...extra};
}
test('version comparison calculates route changes on the same measured turns even when final grading fails',()=>{
  const cases=[item('route',{turns:['取数','分析','未标注'],measurement:{routes:['metric','planner',null]}})];
  const before=job('a','p1',cases,['FAIL']),after=job('b','p2',cases,['ERROR']);
  before.results[0].runIds=['a-1','a-2'];after.results[0].runIds=['b-1','b-2'];
  const state={get:(_,id)=>({source:'evaluation',policyVersion:id==='a-2'?'different':'workspace-default',
    steps:[{type:'router',status:'OK',output:{route:id==='b-1'?'metric':'planner'}}]})};
  const measure=compareRegression(before,after,state).metrics.find(m=>m.key==='route');
  assert.deepEqual([measure.total,measure.paired,measure.before.rate,measure.after.rate,measure.delta],[3,1,0,1,1]);
});
test('same question revisions only; grade transitions use a paired decided denominator',()=>{
  const cases = ['regress','fixed','persistent','stable','review','error','pending-pass','revised','input','criteria','removed'].map(id=>item(id));
  const next = cases.filter(c=>c.id!=='removed').map(c=>c.id==='revised'?{...c,revision:'r2'}:
    c.id==='input'?{...c,question:'同 ID 与修订但不同输入'}:c.id==='criteria'?{...c,expectedKeywords:[['修改预期']]}:c).concat(item('new'));
  const before = job('before','p1',cases,['PASS','FAIL','FAIL','PASS','PASS','FAIL','REVIEW','FAIL','FAIL','FAIL','PASS']);
  const after = job('after','p2',next,['FAIL','PASS','FAIL','PASS','REVIEW','ERROR','PASS','PASS','PASS','PASS','PASS']);
  const frozen = structuredClone({before,after});
  const result = compareRegression(before,after,storeWithoutRuns);
  assert.equal(result.compared,7);
  assert.deepEqual(result.counts,{regress:1,fixed:1,persistent:1,stable:1,pending:3});
  assert.deepEqual(result.excluded,{added:1,removed:1,revised:3,criteria:0,evidence:0});
  assert.equal(result.pass.paired,4);assert.equal(result.pass.before.rate,0.5);assert.equal(result.pass.after.rate,0.5);
  assert.equal(result.pass.delta,0);assert.equal(result.pass.pending,3);
  assert.ok(result.rows.every(r=>!['revised','input','criteria','new','removed'].includes(r.caseId)));
  assert.equal(result.rows[0].question,'问题 regress');assert.equal(result.rows[0].before.turns[0].reply,'before 的真实回复');
  assert.deepEqual({before,after},frozen,'comparison never rewrites grades or expectations');
});
test('changed scorer, data or workspace excludes conclusions; runtime model/Skill changes alone do not exclude rule checks',()=>{
  const cases = [item('rule'),item('judged',{expectedReplySource:'reference'})];
  const before = job('a','p1',cases,['PASS','PASS']),after = job('b','p2',cases,['FAIL','FAIL']);
  for (const key of ['evaluatorHash','warehouseHash','policy','dataVersion']) {
    const revised=structuredClone(after);
    if(key==='evaluatorHash')revised[key]='score-v2';else revised.snapshot[key]=key==='policy'?{version:'other'}:'different';
    const report=compareRegression(before,revised,storeWithoutRuns);
    assert.equal(report.compared,0,key);assert.equal(report.pass.delta,null,key);assert.deepEqual(report.rows,[],key);
  }
  const changed=structuredClone(after);changed.snapshot.model.model='another-model';changed.snapshot.skills=[{revision:'new-skill'}];
  const report=compareRegression(before,changed,storeWithoutRuns);
  assert.equal(report.compared,1);assert.equal(report.rows[0].caseId,'rule');assert.equal(report.excluded.criteria,1);
  delete changed.evaluatorHash;assert.equal(compareRegression(before,changed,storeWithoutRuns).compared,0);
});
test('missing revision and reused Run evidence cannot produce regressions; multi-turn replies stay attached to their case',()=>{
  const cases = ['reused','revision','multi'].map(id=>item(id));
  const a=job('a','p1',cases,['PASS','PASS','PASS']),b=job('b','p2',cases,['FAIL','FAIL','FAIL']);
  b.results[0].runId=a.results[0].runId;delete b.results[1].revision;
  b.results[2].events=[{event:'final',turn:1,runId:'r1',data:{finalReply:'第一轮'}},{event:'final',turn:2,runId:'r2',data:{finalReply:'第二轮'}}];
  const result=compareRegression(a,b,storeWithoutRuns);
  assert.equal(result.excluded.evidence,2);assert.equal(result.counts.regress,1);
  assert.deepEqual(result.rows[0].after.turns.map(t=>t.reply),['第一轮','第二轮']);
});
test('auto-selection uses current runtime and exact previous activated Prompt; no draft, partial, A/B, repeated version or later run',()=>{
  const metadata=(id,promptId,start,extra={})=>({id,promptId,createdAt:`2026-11-06T${start}:00:00Z`,finishedAt:`2026-11-06T${start}:30:00Z`,
    suite:'regression',mode:'batch',fullSet:true,status:'done',fingerprint:'current',...extra});
  const previous=metadata('previous','p2','02',{fingerprint:'old'}),current=metadata('current','p3','05');
  const jobs=[metadata('older','p1','01',{fingerprint:'oldest'}),previous,current,
    metadata('repeat','p3','04'),metadata('draft','p3','06',{suite:'draft'}),metadata('partial','p3','06',{fullSet:false}),
    metadata('single','p3','06',{mode:'single'}),metadata('ab','p3','06',{mode:'ab'}),metadata('running','p3','06',{status:'running'}),
    metadata('future-previous','p2','07',{fingerprint:'old'}),metadata('stale','p3','06',{fingerprint:'stale'})];
  const release={active:'p3',previous:'p2'};
  assert.deepEqual(selectQualityBatches(jobs,release,'current'),{current,previous,latest:jobs.at(-1)});
  assert.equal(selectQualityBatches(jobs.filter(j=>j.id!=='previous'),release,'current').previous,null,'do not skip an untested previous release for an older release');
  const samePromptUpdate=metadata('same-prompt-runtime','p3','03',{fingerprint:'prior-model'});
  assert.equal(selectQualityBatches([...jobs,samePromptUpdate],release,'current').previous.id,samePromptUpdate.id);
  assert.equal(selectQualityBatches(jobs,release,'missing').current,null);
});
test('live endpoint reads real saved grades, excludes non-current baselines and never mutates the store',async t=>{
  const store=new RuntimeStore(':memory:'),config={provider:'mock'};
  const snapshot=environment(config,store),cases=activeCases(store),current=job('real-saved','p1',cases,cases.map((_,i)=>i===0?'ERROR':i===1?'FAIL':'PASS'),{
    snapshot,evaluatorHash:snapshot.evaluationRulesHash,createdAt:'2026-11-06T05:00:00Z',finishedAt:'2026-11-06T05:30:00Z'});
  store.put('evals',current.id,current);
  const serialize=()=>JSON.stringify(store.db.prepare('SELECT kind,id,body FROM records ORDER BY kind,id').all());
  const before=serialize();
  const server=createApp({askOptions:{store,config}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/eval/version-quality');
  assert.equal(response.status,200);const data=await response.json();
  assert.equal(data.state,'first');assert.equal(data.current.passed,cases.length-2);assert.equal(data.current.failed,1);assert.equal(data.current.errors,1);
  assert.equal(data.current.passRate,(cases.length-2)/(cases.length-1));assert.equal(data.comparison,null);assert.equal(data.rollback.available,false);
  assert.equal(serialize(),before,'GET must not write or regrade');
  store.put('evals',current.id,{...current,snapshot:{...snapshot,fingerprint:'historical'}});
  const stale=versionQuality(store,{config});assert.equal(stale.state,'no_current');assert.equal(stale.current,null);assert.equal(stale.latestReport.id,current.id);
  store.put('evals',current.id,{...current,snapshot:{...snapshot,policy:{version:'other-workspace'}}});
  assert.equal(versionQuality(store,{config}).latestReport,null,'cross-workspace reports must stay hidden');
});

test('a complete rerun retains baseline eligibility only with its identical frozen full case set',()=>{
  const base={id:'base',promptId:'p1',suite:'regression',mode:'batch',fullSet:true,status:'done',fingerprint:'old',
    createdAt:'2026-11-06T01:00:00Z',finishedAt:'2026-11-06T01:30:00Z',caseSetHash:'all-approved-revisions'};
  const rerun={...base,id:'rerun',promptId:'p2',fullSet:false,rerunOf:'base',fingerprint:'current',
    createdAt:'2026-11-06T02:00:00Z',finishedAt:'2026-11-06T02:30:00Z'};
  const release={active:'p2',previous:'p1'};
  assert.equal(selectQualityBatches([base,rerun],release,'current').current.id,'rerun');
  assert.equal(selectQualityBatches([base,{...rerun,caseSetHash:'subset'}],release,'current').current,null);
  assert.equal(selectQualityBatches([{...base,fingerprint:null},rerun],release,'current').previous,null);
});
