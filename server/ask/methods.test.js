import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore,promptReleaseKey } from './runtime-store.js';
import { rulePlan, clarifyPlan } from './plan.js';
import { collectRun, queryDraft, planned, response } from '../agent/test-helpers.js';
import { queryDatabase } from './query.js';
import { openWarehouse } from '../data/database.js';
import { buildDashboard, metricRows, metricTrend, financialAnalysis } from '../analytics/dashboard.js';
import { salesTotals } from '../analytics/sales.js';
import { auditFinance } from '../analytics/validation.js';
import { executeTool } from '../tools/index.js';
const store=new RuntimeStore(':memory:');after(()=>store.close());
const config={provider:'openai-compatible',baseURL:'https://model.example/v1',model:'protocol-fixture',key:'test-secret'};
const filters={start:'2026-10-01',end:'2026-10-28',region:'华东'};
const base=()=>rulePlan('本月华东毛利率');
const fetchDraft=draft=>async(_,init)=>{const input=JSON.parse(JSON.parse(init.body).messages[1].content);return response(input.facts?{paragraphs:[input.facts.filter(f=>f.required).map(f=>f.id)]}:draft);};
const ask=(q,p,opts={})=>collectRun(q,{store,config,fetchImpl:fetchDraft(queryDraft(p,q)),...opts});

test('the only Planner selects a cost method semantically; the executor reconciles it with SQL',async()=>{
 const q='本月华东毛利率，这次换成商品档案里预设的那套核算，再算一下',p=base();p.methods={sales_cost:'standard'};
 const r=await ask(q,p);assert.equal(r.answer.kind,'result');assert.deepEqual(r.plan.methods,{sales_cost:'standard'});assert.doesNotMatch(r.answer.scope,/成本/);
 assert.equal(r.answer.definitions[0].selectedMethods[0].optionId,'standard');assert.equal(r.answer.warehouse.file,'operations.sqlite');
 assert.equal(r.run.plan.understanding.tasks[0].evidence.find(e=>e.field.endsWith('sales_cost')).quote,q);
 const db=openWarehouse();try{
  const expected=db.prepare("SELECT (SUM(net_revenue_cents)-SUM(business_cost_cents))*100.0/SUM(net_revenue_cents) AS value FROM fact_sales WHERE date BETWEEN ? AND ? AND region=?").get(filters.start,filters.end,filters.region);
  assert.equal(r.answer.totals.gross_margin,expected.value);
 }finally{db.close();}
});

test('default SQL, dashboard totals, details and trend use the same actual batch cost',()=>{
 const plan=rulePlan('本月华东毛利率和毛利额');assert.equal(clarifyPlan(plan),null);const db=openWarehouse();
 try{const result=queryDatabase(db,plan),dashboard=buildDashboard(filters);
  for(const id of plan.metrics)assert.equal(result.totals[id],dashboard.finance.current[id]);
  assert.ok(Math.abs(metricRows(dashboard,'gross_profit').reduce((n,r)=>n+r.value,0)-result.totals.gross_profit)<1e-6);
  assert.ok(metricTrend(dashboard,'gross_margin').every(point=>point.value===financialAnalysis({...filters,start:point.start,end:point.end}).current.gross_margin));
 }finally{db.close();}
});

test('follow-up retains confirmed method; reset and independent tasks adopt current defaults',async()=>{
 const q='本月华东毛利率，按标准成本',p=base();p.methods={sales_cost:'standard'};
 const first=await planned({question:q},{store,config,fetchImpl:fetchDraft(queryDraft(p,q))});const prior=first.plan.understanding.tasks[0];
 for(const [question,action,method]of [['那华南呢','continue_task','standard'],['恢复默认','continue_task','actual'],['另外查本月华东毛利率','new_task','actual'],['只看销售额','continue_task',null]]){
  const next=structuredClone(p);if(question==='那华南呢')next.filters.region='华南';
  if(question==='恢复默认'||action==='new_task')next.methods={};
  if(method===null){next.metrics=['sales_amount'];next.methods={};}
  const result=await planned({question,previous:{task:prior}},{store,config,fetchImpl:fetchDraft(queryDraft(next,question,{previous:prior,action}))});
  assert.equal(result.plan.disposition,'execute',result.plan.response?.content);
  assert.deepEqual(result.plan.understanding.tasks[0].calls[0].input.plan.methods,method?{sales_cost:method}:{});
 }
});

test('mentioning or negating a method never causes a second keyword-based selection',async()=>{
 const q='本月华东毛利率，不要标准成本，也不是要更换算法',p=base();p.methods={};
 const r=await ask(q,p);assert.equal(r.answer.kind,'result');assert.deepEqual(r.plan.methods,{sales_cost:'actual'});
});

test('unsupported, ambiguous, conflicting or ungrounded methods stop before querying',async()=>{
 const q='本月华东毛利率，换个算法';
 for(const mutate of [d=>{d.understanding.tasks[0].arguments.sales_cost='replacement';},d=>{d.understanding.tasks[0].uncovered=['换个算法'];},d=>{d.understanding.tasks[0].evidence.find(e=>e.field.endsWith('sales_cost')).quote='invented';},d=>{d.understanding.tasks[0].arguments.unknown='actual';},d=>{d.understanding.tasks[0].evidence.push({...d.understanding.tasks[0].evidence.at(-1)});}]){
  const draft=queryDraft(base(),q);mutate(draft);
  const r=await collectRun(q,{store,config,fetchImpl:fetchDraft(draft)});
  if(draft.understanding.tasks[0].uncovered)assert.equal(r.answer.kind,'clarification');else{assert.equal(r.run.errorCode,'INVALID_PLAN');assert.equal(r.answer,undefined);}assert.ok(!r.run.steps.some(s=>['query_database','analyze_operations'].includes(s.name)));
 }
});

test('standard-cost analysis and linked dashboard preserve the method and reconcile contributions',async()=>{
 const q='用标准成本看本月华东毛利率变化',p=base();p.methods={sales_cost:'standard'};p.analysis={metric:'gross_margin',focus:'performance',subject:'standard'};
 const r=await ask(q,p);assert.equal(r.answer.kind,'analysis');assert.doesNotMatch(r.answer.scope,/成本/);assert.ok(r.answer.verification.passed);
 assert.equal(r.answer.definitions.find(d=>d.selectedMethods.length).selectedMethods[0].optionId,'standard');
 assert.equal(r.answer.warehouse.file,'operations.sqlite');
 const link=r.answer.operation.links[0].selection;assert.deepEqual(link.methods,{sales_cost:'standard'});
 const view=buildDashboard(link.filters,link.methods),analysis=financialAnalysis(filters,undefined,link.methods);
 assert.equal(view.finance.current.gross_margin,analysis.current.gross_margin);assert.notEqual(view.finance.current.gross_margin,buildDashboard(filters).finance.current.gross_margin);
 assert.ok(auditFinance(analysis).every(c=>c.passed));
 for(const row of r.answer.rows)assert.equal(row.margin,view.finance.groups.find(g=>g.name===row.name).current.gross_margin);
 assert.ok(metricTrend(view,'gross_margin').every(point=>point.value===financialAnalysis({...filters,start:point.start,end:point.end},undefined,link.methods).current.gross_margin));
});

test('tool defaults match model defaults and unsupported method identifiers cannot reach calculation', async () => {
  const result = await executeTool('retrieve_metrics', { question: '毛利率', metricIds: ['gross_margin'], methods: {} }, { store });
  assert.equal(result.definitions[0].selectedMethods[0].optionId, 'actual');
  const p = rulePlan('本月华东毛利率');
  for (const methods of [{ sales_cost: 'invalid' }, { unrelated: 'actual' }]) {
    await assert.rejects(executeTool('query_database', { plan: { ...p, methods } }, { store }), e => e.code === 'INVALID_INPUT');
  }
});

test('missing actual cost never falls back to standard cost or zero', () => {
  const rows = [{ net_revenue_cents: 10000, financial_cost_cents: null, business_cost_cents: 6000, qty: 1 }];
  assert.equal(salesTotals(rows).gross_margin, null);
  assert.equal(salesTotals(rows, { sales_cost: 'standard' }).gross_margin, 40);
  assert.throws(() => salesTotals(rows, { sales_cost: 'invalid' }));
});

test('obsolete prompt contracts cannot execute; no automatic fallback or old-version activation', () => {
  const local=new RuntimeStore(':memory:');
  try {
    const {contractVersion:_version,...old}=local.selectPrompt();
    const row=local.db.prepare('INSERT INTO prompt_versions(body) VALUES (?)').run(JSON.stringify(old));
    const legacyId='p'+row.lastInsertRowid;
    assert.throws(()=>local.selectPrompt('',legacyId),/当前查询契约/);
    local.put('settings',promptReleaseKey,{active:legacyId});
    assert.throws(()=>local.selectPrompt(),/当前查询契约/);
    const saved=local.savePrompt({...local.prompt('p1'),note:'重新保存有效模板'});
    assert.equal(local.selectPrompt().id,saved.id);
  } finally {local.close();}
});
