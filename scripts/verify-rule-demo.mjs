import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {operationsPath} from '../server/data/paths.js';
import {RuntimeStore, runtimeStore, promptReleaseKey} from '../server/ask/runtime-store.js';
import {providerConfig, publicConfig} from '../server/ask/provider.js';
import {workspacePolicy} from '../server/ask/policy.js';
import {businessDefaults} from '../server/ask/default-settings.js';
import {knowledgeInventory, verifyRuleResult} from '../server/ask/rule-knowledge.js';
import {executeTool} from '../server/tools/index.js';
import {saveCase} from '../server/ask/case-library.js';
import {startEvaluation} from '../server/ask/evaluation.js';

// Read completed workbench runs through the same permission-checked API as the operator.
// Print only this demonstration's questions, published evidence and selected trace fields.
const ids=process.argv.slice(2);
if(ids.length!==4 || !ids.every(id=>/^[a-f0-9-]{36}$/i.test(id))) {
  throw new Error('依次传入留货转售、毛利率、运费和华东销售额四次工作台运行的 ID。');
}
const base='http://127.0.0.1:'+Number(process.env.PORT||5173);
const get=async(path,options)=>{
  const response=await fetch(base+path,{...options,signal:AbortSignal.timeout(60000)});
  if(!response.ok)throw new Error(path+' HTTP '+response.status);
  return response.json();
};
const current=runtimeStore(),policy=workspacePolicy(current),defaults=businessDefaults(current);
const config=providerConfig(process.env,current),active=current.selectPrompt();
assert.ok(publicConfig(config).realModel,'本次演示需要工作区真实模型');
const questions=[
  '给老客户留的货还能卖给别人吗？','两个期间的毛利率差用百分点还是百分比？',
  '供应商退货运费由哪一方承担？','上月华东销售额是多少，退货折让算进去了吗？',
];
const operations=r=>r.plan.tasks.map(t=>t.draft.businessTask.operation);
function answers(answer) {
  return [answer,...(answer.details||[]).flatMap(d=>d.answer?answers(d.answer):[])];
}
function candidate(p) {
  return {id:p.id,doc:p.doc,section:p.section,revision:p.hash,keywordRank:p.keywordRank,vectorRank:p.vectorRank,
    cosineDistance:p.cosineDistance,rrfScore:p.rrfScore,catalogPriority:p.catalogPriority};
}
function captureRun(r,index) {
  assert.equal(r.question,questions[index]); assert.equal(r.source,'workbench');
  assert.equal(r.provider,'openai-compatible'); assert.equal(r.model,config.model); assert.equal(r.promptVersion,active.id);
  assert.equal(r.riskResult.allowed,true); assert.deepEqual(r.noticeCodes||[],[]);
  const parts=answers(r.presentation.answer);
  const rule=parts.find(a=>a.ruleEvidence)?.ruleEvidence;
  assert.ok(rule); verifyRuleResult(rule,policy,defaults);
  const retrieval=r.steps.filter(s=>s.name==='retrieve_rules');
  assert.equal(retrieval.length,1);
  const step=retrieval[0],selected=r.steps.find(s=>s.taskId===step.taskId && s.name==='select-rule-evidence');
  assert.deepEqual(selected.output,rule); assert.equal(step.output.retrieval.method,'rrf');
  const found=new Set([...step.output.passages,...step.output.authorities].map(s=>s.id));
  assert.ok(rule.sources.every(s=>found.has(s.id)));
  const queries=r.steps.filter(s=>s.name==='query_database');
  assert.ok(operations(r).includes('explain_rule'));
  let businessQuery=null;
  if(index!==3) {
    assert.deepEqual(r.sqlCounts,{ok:0,failed:0}); assert.equal(queries.length,0);
  } else {
    assert.ok(operations(r).includes('summarize_metrics')); assert.equal(queries.length,1);
    const {input,output}=queries[0],p=input.plan;
    assert.deepEqual(p.metrics,['sales_amount']); assert.equal(p.filters.region,'华东');
    assert.ok(r.sqlCounts.ok>0 && r.sqlCounts.failed===0);
    const database=new DatabaseSync(operationsPath,{readOnly:true});
    try {
      const {cents}=database.prepare('SELECT sum(sales_amount_cents) AS cents FROM fact_sales WHERE region=? AND date>=? AND date<=?')
        .get(p.filters.region,p.time.start,p.time.end);
      assert.equal(Math.round(output.totals.sales_amount*100),cents);
      assert.equal(Math.round(parts.find(a=>a.totals?.sales_amount!==undefined).totals.sales_amount*100),cents);
      assert.ok(r.finalReply.replaceAll(',','').includes((cents/100).toFixed(2)));
      businessQuery={database:output.warehouse.file,scope:parts.find(a=>a.kind==='result').scope,
        sql:output.sql,params:output.params,checkedCents:cents};
    } finally {database.close();}
  }
  if(index===0)assert.ok(rule.claims.length && rule.uncovered.length && r.status==='PARTIAL');
  if(index===1)assert.ok(rule.claims.some(c=>c.statement.includes('百分点')) && !rule.uncovered.length);
  if(index===2)assert.ok(!rule.claims.length && !rule.sources.length && rule.uncovered.length);
  if(index===3)assert.ok(rule.claims.some(c=>c.statement.includes('折让')));
  return {id:r.id,createdAt:r.createdAt,question:r.question,answer:r.finalReply,status:r.status,origin:r.source,
    model:r.model,prompt:r.promptVersion,contract:r.planningContractVersion,operations:operations(r),sqlCounts:r.sqlCounts,businessQuery,
    tools:r.steps.filter(s=>s.type==='tool').map(s=>s.name),retrieval:step.output.retrieval,reference:step.input.reference??null,
    passages:step.output.passages.map(candidate),evidence:rule};
}
const runs=(await Promise.all(ids.map(id=>get('/api/runs/'+id)))).map(captureRun);
const planner=await get('/api/planner');
const preview=await get('/api/planner/preview',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({question:questions[1],expectedVersion:planner.configuration.version,expectedPromptVersion:active.id})});
assert.ok(preview.validation.valid && preview.executed===false); assert.deepEqual(operations(preview),['explain_rule']);

const isolated=new RuntimeStore(':memory:');
try {
  // Pin the identical active prompt and policy without importing conversations or model credentials.
  const row=current.db.prepare('SELECT id,body FROM prompt_versions WHERE id=?').get(Number(active.id.slice(1)));
  isolated.db.prepare('INSERT OR REPLACE INTO prompt_versions(id,body) VALUES(?,?)').run(row.id,row.body);
  isolated.put('settings',promptReleaseKey,{active:active.id});
  for(const key of ['planner','workspace_policy','business_defaults']) {
    const value=current.get('settings',key); if(value)isolated.put('settings',key,value);
  }
  for(const tool of current.list('tool_config'))isolated.put('tool_config',tool.id,tool);
  const draft=saveCase(isolated,{name:'演示回放 · 期间毛利率',question:questions[1],category:'指标口径与比较',
    expectedBehavior:'rule',requiredCapabilities:['retrieve_rules'],forbiddenCapabilities:['query_database'],note:'4.5 隔离探索'});
  const job=await startEvaluation({store:isolated,config,promptId:active.id,caseIds:[draft.id],suite:'draft',trialRevision:draft.revision}).promise;
  const trial=job.results[0],run=isolated.get('agent_runs',trial.runId);
  assert.equal(trial.status,'PASS',trial.reason); assert.deepEqual(operations(run),['explain_rule']);
  verifyRuleResult(run.presentation.answer.ruleEvidence,policy,defaults);
  assert.ok(run.presentation.answer.ruleEvidence.claims.some(c=>c.statement.includes('百分点')));
  const tools=run.steps.filter(s=>s.type==='tool').map(s=>s.name);
  assert.ok(!tools.includes('query_database')&&tools.includes('retrieve_rules'));

  const question='账面上这批货能熬多少天才见底？';
  const probe=await executeTool('retrieve_rules',{question,topic:question},{store:isolated,policy});
  assert.ok(probe.passages.some(p=>p.section==='库存覆盖天数'&&p.keywordRank===null&&p.vectorRank>0));
  const restricted={...policy,groups:['fulfillment']},warehouseQuestion='履约和毛利的口径是什么？';
  const visible=await executeTool('retrieve_rules',{question:warehouseQuestion,topic:warehouseQuestion},{store:isolated,policy:restricted});
  const inventory=knowledgeInventory();
  assert.ok(visible.passages.length && visible.passages.every(p=>inventory.find(s=>s.locator===p.doc+'#'+p.section)?.groups.every(g=>restricted.groups.includes(g))));
  await assert.rejects(executeTool('retrieve_rules',{question:'毛利率怎么算？',topic:'毛利率',reference:{kind:'metric',id:'gross_margin'}},
    {store:isolated,policy:restricted}),error=>error.code==='ACCESS_DENIED');
  console.log(JSON.stringify({capturedAt:new Date().toISOString(),dataAsOf:(await get('/api/ask/config')).asOf,runs,
    preview:{executed:preview.executed,valid:preview.validation.valid,prompt:preview.promptVersion,operations:operations(preview)},
    evaluation:{storage:'memory',suite:job.suite,runId:run.id,question:run.question,prompt:run.promptVersion,model:run.model,
      status:trial.status,operations:operations(run),tools,sources:run.presentation.answer.ruleEvidence.sources.map(s=>s.locator)},
    semanticProbe:{question,reference:null,passages:probe.passages.map(candidate)},
    permissionProbe:{groups:restricted.groups,returned:visible.passages.map(s=>s.doc+'#'+s.section),deniedReference:'metric:gross_margin',code:'ACCESS_DENIED'}
  },null,2));
} finally {isolated.close();}
