import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {demoQuestions} from '../shared/demo-questions.js';

// Exercise the deployed product in a new, isolated visitor workspace.
const base=new URL(process.argv[2]||'https://zhiying-workbench.vercel.app');
const first=await fetch(new URL('/api/workspace',base),{method:'POST'});
if(first.headers.get('x-vercel-mitigated')==='challenge')throw new Error('Vercel 要求此网络通过浏览器验证。请在公网工作台操作；本次命令行核验未执行。');
assert.equal(first.status,204,'打开托管工作区');
const cookie=first.headers.getSetCookie()[0].split(';')[0];
async function request(path,body){
  const response=await fetch(new URL(path,base),{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},body:body&&JSON.stringify(body)});
  const text=await response.text();
  if(!response.ok)throw new Error(path+' '+response.status+' '+text.slice(0,180));
  return response.headers.get('content-type')?.includes('event-stream')?text:text?JSON.parse(text):null;
}
const ask=async(question,conversationId=randomUUID(),context)=>{
  const events=await request('/api/agent/run',{question,source:'workbench',conversationId,context});
  const start=JSON.parse(/event: run\ndata: ([^\n]+)/.exec(events)[1]);
  assert.ok(events.includes('event: done'));
  const run=await request('/api/runs/'+start.id);
  if(run.finalReply)await request('/api/runs/'+start.id+'/delivery',{event:'displayed',token:start.deliveryToken});
  return run;
};
const id=randomUUID(),stock=await ask(demoQuestions.stock.question,id);
assert.equal(stock.status,'NEEDS_INPUT');assert.equal(stock.sqlCounts.ok,0);
const choice=stock.presentation.answer.choices.find(o=>o.label.includes('0104011001'));
const confirmed=await ask(choice.question,id,choice.context);
assert.match(confirmed.finalReply,/195\.5 箱/);
assert.deepEqual(confirmed.presentation.answer.queryEvidence[0].parameterSets[0],['0104011001','E','2026-10-28']);
console.log('低置信度先澄清，确认后带原仓库、编码与日期查出 195.5 箱。');
const vote=await request('/api/feedback',{runId:confirmed.id,vote:'down',reason:'解释不清',comment:'独立工作区联调：核实运行及反馈关联。'});
const sent=await request('/api/feedback/'+encodeURIComponent(vote.id)+'/triage',{action:'accept'});
assert.equal((await request('/api/annotations/'+sent.annotationId)).runId,confirmed.id);
const repairs=await request('/api/admin/badcases');
assert.ok(!repairs.items.some(r=>r.id===sent.caseId),'仅送标的反馈不能当作已确认缺陷');
const known=repairs.items.find(r=>r.question===demoQuestions.order.question&&r.feedbackId);
assert.ok(known);assert.equal((await request('/api/admin/badcases/'+known.id)).status,'处理中');
assert.ok(JSON.stringify(await request('/api/ops/monitor')).includes(confirmed.id));
console.log('新反馈进入运营监控和数据标注；已人工确认的订单问题进入修复跟踪。');
const before=(await request('/api/tools')).tools.find(t=>t.id==='query_orders');
const gate=enabled=>request('/api/tools/query_orders/config',{enabled,expectedVersion:enabled?off.version:before.version});
const off=await gate(false);
assert.equal((await ask(demoQuestions.order.question)).status,'DEGRADED');
await gate(true);
assert.equal((await ask(demoQuestions.order.question)).status,'SUCCESS');
const p=await request('/api/admin/prompts');
const next=await request('/api/admin/prompts',{expectedActive:p.release.active,modules:p.versions[0].modules,note:'线上工程核对：保存与读回',author:'演示验证'});
assert.equal((await request('/api/ask/config')).promptVersion,next.id);
const rag=await request('/api/admin/rag');assert.ok(rag.canRollback);
const preview=await request('/api/admin/rag/preview',{expectedVersion:rag.version,question:demoQuestions.rule.question});
assert.ok(preview.left.answer&&preview.right.answer);
console.log('工具停用、恢复后前台行为不同；Prompt 保存可读回；知识库两个版本都返回试问结果。');
const reports=(await request('/api/admin/evals')).jobs;
const baselines=reports.filter(r=>r.total===30);assert.equal(baselines.length,2);
assert.ok(baselines.every(r=>r.passed+r.failed+r.review+r.errors===30));
// These cases have execution traces on the hosted warehouse. E001 has a
// separate fixed-value baseline and may correctly abstain before running.
const {batchId}=await request('/api/eval/batch/run',{caseIds:['E002','E008'],requestId:randomUUID(),name:'线上工程核对 · 同题复跑'});
let batch;
for(let attempt=0;attempt<40;attempt++){
  ({batch}=await request('/api/eval/batch/'+batchId));if(batch.status==='done')break;
  await delay(1000);
}
assert.equal(batch.status,'done');assert.equal(batch.completed,2);
for(const row of batch.caseResults)assert.equal((await request('/api/runs/'+row.runId)).id,row.runId);
console.log('两份 30 题报告与逐题统计可读；新批次完成，两条结果都可打开对应运行。',JSON.stringify(batch.caseResults.map(r=>[r.id,r.status])));
