// Rebuild the small public exhibits. Never export runtime records or credentials.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {RuntimeStore} from '../server/ask/runtime-store.js';
import {executeRun} from '../server/agent/runner.js';
import {localContinuation} from '../server/agent/conversation-state.js';
import {startEvaluation} from '../server/ask/evaluation.js';
import {setToolEnabled, toolConfig} from '../server/tools/index.js';
import {demoQuestions} from '../shared/demo-questions.js';
import {DATA_PROFILE} from '../shared/data-profile.js';
import {taskMarkdown} from '../src/demo/tasks.js';

const file = name => new URL('../'+name,import.meta.url);
const baseline=JSON.parse(await readFile(file('evidence/baselines/formal-20261106153221/batch.json'),'utf8'));
const store=new RuntimeStore(':memory:'), config={provider:'mock'};
const ask=(question,conversationId=randomUUID(),context=null,state={refs:[]}) =>
  executeRun({question,source:'workbench',conversationId,context},{store,config,observeSql:true,conversationState:state});
const trace = run => ({id:run.id,status:run.status,reply:run.finalReply,sql:run.sqlCounts,
  steps:run.steps.map(({name,status,durationMs})=>({name,status,durationMs}))});
const result = (job,row) => ({batch:job.id,run:row.runId,prompt:job.promptId,provider:job.provider,model:job.model,
  finishedAt:job.finishedAt,status:row.status,answer:row.content,failedChecks:row.checks.filter(c=>c.pass===false).map(c=>c.label)});
try {
  const id=randomUUID(), first=await ask(demoQuestions.stock.question,id);
  assert.equal(first.status,'NEEDS_INPUT');
  assert.deepEqual(first.sqlCounts,{ok:0,failed:0});
  const choice=first.presentation.answer.choices.find(c=>c.label.includes('0104011001'));
  assert.ok(choice);
  const confirmed=await ask(choice.question,id,choice.context,localContinuation({refs:[]},first));
  assert.equal(confirmed.status,'SUCCESS');
  const supply=confirmed.steps.find(s=>s.name==='query_product_supply');
  assert.deepEqual(supply.input,{skuCodes:['0104011001'],warehouseId:'E',region:'华东',asOf:DATA_PROFILE.asOf});
  const params=confirmed.presentation.answer.queryEvidence[0].parameterSets[0];
  assert.deepEqual(params,['0104011001','E',DATA_PROFILE.asOf]);
  assert.match(confirmed.finalReply,/195\.5 箱/);

  const gate=[],tool='query_orders';
  for(const enabled of [false,true]) {
    const change=setToolEnabled(tool,{enabled,expectedVersion:toolConfig(tool,store).version},store);
    const run=await ask(demoQuestions.order.question);
    assert.equal(run.status,enabled?'SUCCESS':'DEGRADED');
    gate.push({enabled,version:change.version,updatedAt:change.updatedAt,run:run.id,status:run.status,
      reason:run.validationErrors.map(e=>e.code),calls:run.steps.filter(s=>s.name===tool).length,reply:run.finalReply});
  }
  const original=baseline.results.find(r=>r.id==='E008'), promptId=store.selectPrompt().id;
  const replay=await startEvaluation({store,config,promptId,caseIds:[original.id],suite:'regression'}).promise;
  const current=replay.results[0];
  assert.equal(current.revision,original.revision); assert.equal(current.question,original.question);
  const counts=Object.fromEntries(['PASS','FAIL','REVIEW','ERROR'].map(status=>[status,baseline.results.filter(r=>r.status===status).length]));
  assert.equal(Object.values(counts).reduce((a,b)=>a+b),baseline.total);
  const data={dataVersion:DATA_PROFILE.version,capturedAt:new Date().toISOString(),
    clarification:{choice:choice.label,first:trace(first),confirmed:trace(confirmed),parameters:params},
    gate:{tool,changes:gate},baseline:{batch:baseline.id,date:baseline.finishedAt,prompt:baseline.promptId,model:baseline.model,
      total:baseline.total,counts,caseSet:baseline.caseSetHash,evaluator:baseline.evaluatorHash},
    caseReplay:{caseId:original.id,revision:original.revision,question:original.question,
      original:result(baseline,original),replay:result(replay,current)}};
  await writeFile(file('src/demo/records.json'),JSON.stringify(data,null,2)+'\n');
  await writeFile(file('static/demo-tasks.md'),taskMarkdown());
  console.log('已采集两轮澄清、两次工具准入结果、历史批次和同题复跑：'+current.status);
} finally {store.close();}
