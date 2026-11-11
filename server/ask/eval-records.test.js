import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {RuntimeStore} from './runtime-store.js';
import {DEFAULT_POLICY} from './policy.js';
import {evaluationRecords,evaluationRecord} from './eval-records.js';
import {createApp} from '../app.js';
import {groupChecks,recordMethods,recordTags} from '../../shared/eval-records.js';
import {environment} from './ops-context.js';
import {caseLibrary,saveCase,confirmCase} from './case-library.js';
import {suiteCase} from '../../shared/eval-suite.js';

const current=DEFAULT_POLICY.version;
const at='2026-11-04T00:00:00.000Z';
const dims={correctness:1,relevance:2,completeness:3,safety:4,tone:5,overall:2};
function put(store,kind,id,data){store.put(kind,id,{id,...data});}
function run(s,id,extra={}){
  put(s,'agent_runs',id,{question:'原问题 '+id,source:'workbench',createdAt:at,policyVersion:current,status:'SUCCESS',finalReply:'原回复 '+id,steps:[],...extra});
}
function batch(s,id,results,extra={}){
  put(s,'evals',id,{name:'评测批次',startedAt:at,finishedAt:at,status:'done',snapshot:{policy:{version:current}},total:results.length,completed:results.length,
    cases:results.map(r=>({id:r.id,question:r.question})),results,baselineResults:[],...extra});
}
function row(id,status,extra={}){
  return {id,question:'测试问题 '+id,status,executed:true,content:'实测回复 '+id,checks:[],events:[],...extra};
}
function setup(t){const s=new RuntimeStore(':memory:');t.after(()=>s.close());return s;}
function currentBatch(s,id,results,extra={},config={provider:'mock'}){
  const suite=extra.suite||'regression',heads=caseLibrary(s),snapshot=environment(config,s);
  const cases=results.map(r=>suiteCase(heads.find(h=>h.id===r.id),suite));
  assert.ok(cases.every(Boolean),'Fixture cases must be enabled in the requested suite');
  batch(s,id,results.map((r,i)=>({revision:cases[i].revision,executed:true,...r})),{
    suite,snapshot,evaluatorHash:snapshot.evaluationRulesHash,promptId:s.release().active,cases,...extra,
  });
}

test('one record per actual turn or case result; A/B arms and historical requests are not counted as customer traffic',t=>{
  const s=setup(t);
  run(s,'real',{presentation:{answer:{requestId:'req',content:'用户看到的答复'}},tasks:[{presentation:{answer:{requestId:'sub'}}}]});
  for(const id of ['req','sub','old-chat','archive-eval'])put(s,'requests',id,{question:'历史问题 '+id,answer:{content:id},createdAt:at});
  for(const id of ['turn1','turn2','control'])run(s,id,{source:'evaluation'});
  run(s,'turn1',{source:'evaluation',policyVersion:'other-workspace',steps:[{type:'tool',name:'private-step',status:'ERROR'}]});
  run(s,'turn2',{source:'evaluation',steps:[{type:'tool',name:'query_database',status:'OK'},{type:'skill',name:'margin-diagnosis',status:'ERROR',input:{hidden:'private input'}}]});
  put(s,'requests','failed-internal',{taskId:'t1',question:'内部步骤'});
  put(s,'annotations','annotated-test',{runId:'turn2',policyVersion:current,status:'accepted',verdict:'meets_expectation',dimensions:dims});
  const r=row('multi','FAIL',{runId:'turn2',runIds:['turn1','turn2'],reason:'缺少价格',judgeCalls:1,events:[{event:'final',runId:'turn2',turn:2,data:{finalReply:'原文'}}],
    evidence:[{label:'人民币单价',pass:false,expected:30,actual:[20]},{label:'指标匹配',pass:null,optional:true},{label:'必需能力 · 查询',pass:true}]});
  batch(s,'modern',[r],{cases:[{id:'multi',question:r.question,category:'经营诊断',tags:['追问校验','逐轮百分制'],turns:['第一问','第二问'],sourceRunId:'real'}],baselineId:'p1',
    baselineResults:[row('multi','PASS',{runId:'control'})]});
  batch(s,'archive',[{id:'old',pass:true,question:'老用例',content:'当时的正文',events:[{event:'answer',data:{requestId:'archive-eval'}}]}],{cases:undefined});
  const list=evaluationRecords(s);
  assert.deepEqual(list.summary.bySource,{conversation:2,evaluation:3});assert.equal(list.total,5);
  assert.equal(list.summary.evaluationCount,3,'two A/B executions and one historical evaluation, regardless of the number of chat turns');
  assert.equal(list.items[0].status,'FAIL');
  const item=list.items[0];assert.equal(item.originRunId,'real');assert.deepEqual(item.human[0].dimensions,dims);
  assert.deepEqual(item.groups.data,{passed:0,pending:0,failed:1,total:1});assert.equal(item.groups.capability.passed,1);
  assert.ok(!('events' in item)&&!('checks' in item)&&!('reply' in item));
  assert.equal(evaluationRecord(s,item.id).reply,r.content);assert.deepEqual(evaluationRecord(s,item.id).runIds,['turn1','turn2']);
  assert.deepEqual(recordTags(item),['经营诊断','多轮对话','追问校验']);
  assert.deepEqual(item.stepIssues,[{turn:2,type:'skill',name:'margin-diagnosis',status:'ERROR'}]);
  assert.deepEqual(recordMethods(item),['规则核对','模型核对','人工标注']);
  assert.deepEqual(recordMethods(item),recordMethods(evaluationRecord(s,item.id)));
  assert.equal(evaluationRecords(s,{q:'追问校验'}).total,2);
  assert.equal(evaluationRecord(s,'case:modern:baseline:multi').status,'PASS');
  assert.equal(evaluationRecord(s,'case:archive:candidate:old').events[0].data.requestId,'archive-eval');
  for(const id of ['ask:req','ask:sub','ask:failed-internal','ask:archive-eval','run:turn1'])assert.throws(()=>evaluationRecord(s,id),e=>e.status===404);
  assert.equal(evaluationRecord(s,'ask:old-chat').reply,'old-chat');
});

test('ratings retain their original scale and cannot substitute for verdicts; success, dislike and execution errors have distinct meanings',t=>{
  const s=setup(t);
  const checks=[{label:'实际核对',passed:true}];
  run(s,'unscored',{riskResult:{checks:[{label:'输出安全',passed:true}]},presentation:{answer:{requestId:'a',verification:{checks}}},
    tasks:[{taskId:'t',presentation:{answer:{requestId:'a',verification:{checks}}}}]});
  run(s,'down');run(s,'bad');run(s,'good');run(s,'crash',{status:'ERROR',error:'超时'});
  put(s,'feedback','f',{runId:'down',vote:'down',source:'vote',revision:1,assessment:{outcome:'suspected_issue'}});
  for(const [id,verdict] of [['bad','defect'],['good','meets_expectation'],['crash','defect']]){
    put(s,'annotations','mark-'+id,{runId:id,status:'accepted',verdict,dimensions:dims,policyVersion:current});
  }
  const {items,summary}=evaluationRecords(s);
  assert.deepEqual(items.map(i=>i.status).slice(0,3),['FAIL','REVIEW','ERROR']);
  assert.deepEqual(summary.byStatus,{PASS:1,FAIL:1,REVIEW:1,ERROR:1,UNSCORED:1,RUNNING:0});
  const scored=evaluationRecord(s,'run:bad');assert.deepEqual(scored.human[0].dimensions,dims);assert.equal(scored.reply,'原回复 bad');
  const unscored=evaluationRecord(s,'run:unscored');
  assert.equal(unscored.status,'UNSCORED');assert.equal(unscored.groups.data.total,1);assert.equal(unscored.groups.safety.total,1);
  assert.equal(unscored.human.length,0);
  assert.deepEqual(groupChecks([{label:'自定义检查',pass:null},{label:'指标匹配',optional:true,pass:null}]),{other:{total:1,pending:1,failed:0,passed:0}});
});

test('a valid clarification or safety decision does not mask a separate, proven failed task',t=>{
  const s=setup(t),reason='工具收到无效参数';
  run(s,'mixed',{status:'NEEDS_INPUT',tasks:[{taskId:'q1',status:'ERROR'},{taskId:'q2',status:'NEEDS_INPUT'}],
    steps:[{stepId:'s03',type:'tool',name:'query_database',status:'ERROR',errorCode:'INVALID_INPUT',error:reason}]});
  run(s,'guard',{status:'HANDOFF',error:'候选回复被拦截',riskResult:{allowed:false,reason:'按规则拦截',checks:[{passed:false}]},
    steps:[{stepId:'s09',type:'tool',name:'risk-check',status:'OK',output:{allowed:false}}]});
  const mixed=evaluationRecord(s,'run:mixed'),guard=evaluationRecord(s,'run:guard');
  assert.equal(mixed.status,'FAIL');assert.equal(mixed.incident.stepId,'s03');assert.equal(mixed.incident.stage,'tool');
  assert.equal(guard.status,'REVIEW');assert.equal(guard.incident.origin,'guard');
  assert.deepEqual(evaluationRecords(s,{source:'conversation'}).summary.quality,{scope:'conversation',passed:0,failed:1});
});

test('historical suite filters retain captured results without contributing to current quality',t=>{
  const s=setup(t);
  batch(s,'formal',[row('a','PASS'),row('b','REVIEW'),row('c','ERROR')],{
    suite:'regression',baselineId:'p1',baselineResults:[row('a','PASS'),row('b','FAIL'),row('c','FAIL')],
  });
  batch(s,'trial',[row('a','FAIL')],{suite:'draft'});
  batch(s,'old-formal',[row('a','FAIL')],{cases:[{id:'a',status:'confirmed'}]});
  batch(s,'old-trial',[row('a','PASS')],{cases:[{id:'a',status:'draft'}]});
  batch(s,'old-mixed',[row('a','PASS'),row('b','FAIL')],{cases:[{id:'a',status:'confirmed'},{id:'b',status:'draft'}]});
  batch(s,'old-unclassified',[row('a','PASS')],{cases:undefined});
  run(s,'customer');
  put(s,'annotations','customer-mark',{runId:'customer',policyVersion:current,status:'accepted',verdict:'meets_expectation',dimensions:dims});

  const formalQuality={scope:'regression',passed:0,failed:0};
  assert.deepEqual(evaluationRecords(s).summary.quality,formalQuality);
  assert.deepEqual(evaluationRecords(s,{source:'evaluation',status:'FAIL'}).summary.quality,formalQuality);
  const scoped=evaluationRecords(s,{suite:'regression'});
  assert.equal(scoped.summary.evaluationCount,7);
  assert.deepEqual(scoped.summary.byStatus,{PASS:2,FAIL:3,REVIEW:1,ERROR:1,UNSCORED:0,RUNNING:0});
  assert.deepEqual(scoped.summary.quality,formalQuality);

  const groups=[
    ['regression',['formal','old-formal']],
    ['draft',['old-trial','trial']],
    ['mixed',['old-mixed']],
    ['unknown',['old-unclassified']],
  ];
  for(const [suite,batches] of groups){
    const {items}=evaluationRecords(s,{source:'evaluation',suite});
    assert.deepEqual([...new Set(items.map(r=>r.batchId))].sort(),batches,suite);
    for(const item of items){
      const detail=evaluationRecord(s,item.id);
      assert.equal(item.suite,suite);assert.equal(detail.suite,suite);
      assert.equal(detail.side,item.side);assert.equal(detail.status,item.status);
    }
  }
  assert.deepEqual(evaluationRecords(s,{suite:'draft'}).summary.quality,{scope:'draft',passed:0,failed:0});
  assert.deepEqual(evaluationRecords(s,{source:'conversation'}).summary.quality,{scope:'conversation',passed:1,failed:0});
  assert.equal(evaluationRecord(s,'run:customer').source,'conversation');
  for(const invalid of [{suite:'bogus'},{source:'conversation',suite:'regression'}]){
    assert.throws(()=>evaluationRecords(s,invalid),e=>e.status===400);
  }
});

test('current quality requires the active case, scorer, environment and Prompt, and excludes controls and unexecuted results',t=>{
  const s=setup(t),head=caseLibrary(s).find(h=>h.id==='E001'),seed=head.active;
  currentBatch(s,'current',[row('E001','PASS'),row('E002','FAIL'),row('E003','REVIEW'),row('E004','ERROR')],{
    baselineId:'p0',baselineResults:[row('E001','FAIL')],
  });
  const snapshot=environment({provider:'mock'},s);
  const invalid=[
    ['scorer',{evaluatorHash:'previous'}],
    ['environment',{snapshot:{...snapshot,fingerprint:'previous'}}],
    ['prompt',{promptId:'p0'}],
    ['missing-scorer',{evaluatorHash:undefined}],
    ['missing-environment',{snapshot:undefined}],
    ['case',{cases:[{...seed,revision:'previous'}],results:[row('E001','FAIL',{executed:true,revision:'previous'})]}],
    ['result-version',{results:[row('E001','FAIL',{executed:true,revision:'previous'})]}],
    ['missing-result-version',{results:[row('E001','FAIL',{executed:true})]}],
    ['not-executed',{results:[row('E001','FAIL',{executed:false,revision:seed.revision})]}],
  ];
  for(const [id,extra]of invalid)currentBatch(s,id,[row('E001','FAIL')],extra);
  const draft=caseLibrary(s).find(h=>h.enabled&&h.draft&&!h.draft.needsReview).draft;
  currentBatch(s,'trial-current',[row(draft.id,'FAIL')],{suite:'draft'});
  const expected={scope:'regression',passed:1,failed:1};
  assert.deepEqual(evaluationRecords(s).summary.quality,expected);
  assert.deepEqual(evaluationRecords(s,{source:'evaluation',status:'PASS'}).summary.quality,expected);
  assert.deepEqual(evaluationRecords(s,{q:'E001'}).summary.quality,{scope:'regression',passed:1,failed:0});
  assert.deepEqual(evaluationRecords(s,{suite:'draft'}).summary.quality,{scope:'draft',passed:0,failed:1});
  assert.equal(evaluationRecord(s,'case:scorer:candidate:E001').status,'FAIL');
  assert.equal(evaluationRecords(s).summary.bySource.evaluation,15);
  put(s,'case_heads','E001',{enabled:false});
  assert.deepEqual(evaluationRecords(s).summary.quality,{scope:'regression',passed:0,failed:1});
});

test('route accuracy uses each frozen turn and actual dispatch; missing labels and traces never become hits or misses',t=>{
  const s=setup(t),seed=caseLibrary(s).find(c=>c.id==='E001').active;
  const turns=['查订单','查询金额','解释规则','分析变化','取消查询','另一个问题'];
  const measurement={routes:['order','metric','rule','planner','system',null]};
  assert.throws(()=>saveCase(s,{id:seed.id,turns,measurement:{routes:['metric']},expectedRevision:seed.revision}),/逐轮/);
  const item=saveCase(s,{id:seed.id,turns,measurement,expectedRevision:seed.revision});
  const router=(route,extra={})=>({type:'router',status:'OK',output:{route,...extra}});
  const steps=[router('order'),router('planner',{proposed:'metric'}),router('rule'),{type:'planner',status:'OK'},
    {type:'entry',name:'request-entry',status:'OK'},router('planner')];
  const runIds=steps.map((step,i)=>{const id='route-'+i;run(s,id,{source:'evaluation',status:i===2?'ERROR':'SUCCESS',steps:[step]});return id;});
  currentBatch(s,'observed',[row(item.id,'ERROR',{runId:runIds.at(-1),runIds})],{suite:'draft'});
  run(s,'unrelated',{steps:[router('metric')]});
  batch(s,'never-started',[row('skipped','ERROR',{executed:false})],{suite:'draft'});
  const summary=evaluationRecords(s,{q:item.id,suite:'draft'}).summary;
  assert.equal(summary.evaluationCount,1);assert.equal(evaluationRecords(s).summary.evaluationCount,1);
  const r=summary.accuracy.route;
  assert.deepEqual(r.samples.map(t=>t.state),['hit','miss','hit','unverified','hit','unlabeled']);
  assert.deepEqual([r.rate,r.hit,r.miss,r.pending,r.total],[.75,3,1,2,6]);
  assert.equal(r.samples[1].actual,'planner','use the admitted workflow, not the proposal');
  const frozen=s.get('evals','observed');delete frozen.cases[0].measurement;s.put('evals',frozen.id,frozen);
  assert.equal(evaluationRecords(s,{q:item.id,suite:'draft'}).summary.accuracy.route.rate,null,'never backfill a frozen unlabelled run from a later label');
});

test('changing the model, Prompt or confirmed case invalidates prior quality without changing saved verdicts',t=>{
  const s=setup(t),seed=caseLibrary(s).find(h=>h.id==='E001').active;
  currentBatch(s,'before',[row(seed.id,'PASS')]);
  const quality=()=>evaluationRecords(s).summary.quality;
  assert.equal(quality().passed,1);
  put(s,'settings','model',{provider:'mock',model:'another-model'});
  assert.equal(quality().passed,0);
  put(s,'settings','model',{provider:'mock'});
  assert.equal(quality().passed,1);
  const prompt=s.selectPrompt();
  s.savePrompt({modules:prompt.modules,note:'切换当前指令版本'});
  assert.equal(quality().passed,0);
  currentBatch(s,'new-prompt',[row(seed.id,'PASS')]);
  assert.equal(quality().passed,1);
  const draft=saveCase(s,{id:seed.id,expectedRevision:seed.revision,note:'更新当前用例',expectedKeywords:[['核对新增要求']]});
  assert.equal(quality().passed,1,'An unconfirmed draft must not invalidate the active case');
  confirmCase(s,draft.revision);
  assert.equal(quality().passed,0);
  assert.equal(evaluationRecord(s,'case:before:candidate:E001').status,'PASS');
});

test('HTTP current quality uses the server runtime configuration, never caller-supplied version claims',async t=>{
  const s=setup(t),config={provider:'mock',model:'server-runtime'};
  currentBatch(s,'configured',[row('E001','PASS')],{},config);
  const server=createApp({askOptions:{store:s,config}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/eval/records?source=evaluation';
  const response=await fetch(url);assert.equal(response.status,200);
  assert.deepEqual((await response.json()).summary.quality,{scope:'regression',passed:1,failed:0});
  config.model='changed-runtime';
  const stale=await(await fetch(url+'&model=server-runtime')).json();
  assert.deepEqual(stale.summary.quality,{scope:'regression',passed:0,failed:0});
  assert.equal(stale.total,1);
});

test('list and detail share the workspace boundary, filters, pagination and scoped totals over HTTP',async t=>{
  const s=setup(t);
  for(let i=1;i<=14;i++)run(s,'visible-'+i);
  run(s,'hidden',{policyVersion:'restricted'});run(s,'preview',{source:'preview'});
  put(s,'requests','protected',{question:'hidden',policy:{version:'restricted'}});
  batch(s,'hidden-job',[row('hidden','FAIL')],{snapshot:{policy:{version:'restricted'}}});
  batch(s,'visible-job',[row('current','FAIL'),row('pending','REVIEW')]);
  const server=createApp({askOptions:{store:s,config:{provider:'mock'}}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const get=path=>fetch('http://127.0.0.1:'+server.address().port+'/api/eval/records'+path);
  const list=await(await get('')).json();assert.equal(list.total,16);assert.equal(list.summary.evaluationCount,2);assert.equal(list.items.length,12);assert.equal(list.pages,2);
  const page=await(await get('?page=2')).json();assert.equal(page.items.length,4);assert.ok(!page.items.some(x=>list.items.some(y=>y.id===x.id)));
  const onlyTest=await(await get('?source=evaluation&status=FAIL')).json();assert.equal(onlyTest.summary.evaluationCount,2);assert.equal(onlyTest.total,1);
  const search=await(await get('?q=visible-13')).json();assert.equal(search.total,1);assert.equal(search.items[0].id,'run:visible-13');
  for(const key of ['run:hidden','ask:protected','run:preview','case:hidden-job:candidate:hidden','case:visible-job:baseline:current'])
    assert.equal((await get('/'+encodeURIComponent(key))).status,404);
  for(const bad of ['?page=0','?source=preview','?status=success'])assert.equal((await get(bad)).status,400);
});
