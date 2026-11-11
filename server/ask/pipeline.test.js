import { repository } from '../data/repository.js';
import {copyWarehouseFixture as seedDatabase} from '../data/test-helpers.js';
import test, { after } from 'node:test';


import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeStore } from './runtime-store.js';
import { collectRun, queryDraft, savedPlan } from '../agent/test-helpers.js';
const planFor = context => savedPlan(store, context);
import { rulePlan } from './plan.js';
import { resolveSemantics } from './retrieval.js';
import { metrics, emptyPlan } from './catalog.js';
import { clarifyQuery } from './clarification.js';
import { auditQuery, auditAnswer } from './validation.js';
import { auditFinance, auditInventory, auditFulfillment } from '../analytics/validation.js';
import { financialAnalysis, inventoryAnalysis, fulfillmentAnalysis, DEFAULT_FILTERS } from '../analytics/dashboard.js';
import { openWarehouse } from '../data/database.js';
import { queryDatabase } from './query.js';
import { DEFAULT_POLICY, validatePolicy, authorizePlan } from './policy.js';
import { createApp } from '../app.js';
import { readEvents } from '../../shared/events.js';

const directory=mkdtempSync(join(tmpdir(),'zhiying-pipeline-')),database=join(directory,'warehouse.sqlite');
seedDatabase(database);
const store=new RuntimeStore(':memory:'),config={provider:'mock'};
after(()=>{store.close();assert.ok(directory.startsWith(join(tmpdir(),'zhiying-pipeline-')));repository(database).close();rmSync(directory,{recursive:true,force:true});});
async function ask(question,options={}) { return collectRun(question,{store,config,database,...options}); }
const queried=events=>events.some(e=>e.event==='trace'&&['query','operations'].includes(e.data.id));

test('configured sales period enables retrieval; explicit follow-up changes the period and retains region',async()=>{
  const first=await ask('华东销售额和毛利率');
  assert.equal(first.answer.kind,'result');assert.equal(queried(first.events),true);
  assert.deepEqual(planFor(first.answer.context).time,{start:'2026-09-29',end:'2026-10-28'});
  assert.equal(planFor(first.answer.context).filters.region,'华东');
  const second=await ask('上月',{context:first.answer.context});
  assert.equal(second.answer.kind,'result');assert.equal(second.answer.verification.passed,true);
  const ids=second.events.filter(e=>e.event==='trace').map(e=>e.data.id);
  assert.ok(ids.indexOf('plan')<ids.indexOf('retrieve'));assert.ok(ids.indexOf('publish')>ids.indexOf('result'));
  const steps=second.run.steps;assert.ok(steps.findIndex(s=>s.name==='query_database')<steps.findIndex(s=>s.name==='compose-response'));assert.ok(steps.findIndex(s=>s.name==='risk-check')>steps.findIndex(s=>s.name==='compose-response'));
  const p=rulePlan('最近销售怎么样');p.issue='请明确查询的指标';
  assert.ok(clarifyQuery(p).choices.every(c=>!c.question.includes('原料B')&&!c.question.includes('各区域')));
});

test('all registered metrics have source documents; multiple required documents cannot crowd each other out',()=>{
  for(const id of Object.keys(metrics))assert.ok(resolveSemantics(metrics[id].label,{...emptyPlan(),metrics:[id]}).checks.every(c=>c.passed),id);
  const r=resolveSemantics('销售额毛利率费用库存',{...emptyPlan(),metrics:['sales_amount','gross_margin','expense_ratio','on_hand','fulfillment']});
  for(const id of ['sales_amount','gross_margin','expense_ratio','on_hand','fulfillment'])assert.ok(r.sources.some(s=>s.doc===metrics[id].document));
  const single=resolveSemantics('履约情况如何',{...emptyPlan(),metrics:['fulfillment']});
  assert.ok(single.sources.some(s=>s.section==='履约率'));
  assert.ok(single.sources.every(s=>s.doc===metrics.fulfillment.document));
  assert.ok(!single.sources.some(s=>s.section==='平均履约周期'));
  const empty=mkdtempSync(join(directory,'empty-docs-'));
  const absent=resolveSemantics('毛利率',{...emptyPlan(),metrics:['gross_margin']},{folder:empty});
  assert.equal(absent.checks.every(c=>c.passed),false);
});

test('SQL reconciliation detects wrong totals, ratios, group values and duplicate rows',()=>{
  const db=openWarehouse(database),p=rulePlan('上月各区域销售额和毛利率');
  try{
    const r=queryDatabase(db,p);assert.ok(r.validation.every(c=>c.passed));
    for(const damage of [x=>x.totals.sales_amount++,x=>x.totals.gross_margin=0,x=>x.rows[0].sales_amount++,x=>x.rows.push(x.rows[0])]) {
      const corrupt=structuredClone(r);damage(corrupt);assert.ok(auditQuery(db,p,corrupt).some(c=>!c.passed));
    }
  }finally{db.close();}
});

test('business checks detect broken attribution, supply balance and fulfillment ratio',()=>{
  const f={start:'2026-10-22',end:'2026-10-28',region:'全部区域'};
  const finance=structuredClone(financialAnalysis(f));assert.ok(auditFinance(finance).every(c=>c.passed));finance.groups[0].contribution+=10;assert.ok(auditFinance(finance).some(c=>!c.passed));
  const stock=structuredClone(inventoryAnalysis(f.end,f.region).rows);assert.ok(auditInventory(stock).every(c=>c.passed));stock[0].timeline[0].stock+=10;assert.ok(auditInventory(stock).some(c=>!c.passed));
  const fulfillment=structuredClone(fulfillmentAnalysis(f));assert.ok(auditFulfillment(fulfillment).every(c=>c.passed));fulfillment.current.rate=900;assert.ok(auditFulfillment(fulfillment).some(c=>!c.passed));
  assert.equal(auditAnswer({rows:[{x:NaN}],columns:[{key:'x',type:'number'}],scope:'范围',definitions:[{}],validation:[{label:'来源',passed:true}]}).passed,false);
});

test('workspace restrictions apply to followups and never silently broaden or narrow a query',async()=>{
  const policy=validatePolicy({regions:['华东'],groups:['finance','inventory']}); store.put('settings','workspace_policy',policy);
  const first=await ask('上月销售额',{policy});assert.equal(first.answer.kind,'clarification');assert.equal(queried(first.events),false);assert.deepEqual(first.answer.choices.map(c=>c.label),['华东']);
  const second=await ask('改为华东',{policy,context:first.answer.context});assert.equal(second.answer.kind,'result');assert.match(second.answer.scope,/华东/);
  for(const q of ['改为华南','近7天履约率']){const r=await ask(q,{policy,context:second.answer.context});assert.equal(r.answer.kind,'refused');assert.equal(queried(r.events),false);}
  const forged=rulePlan('上月华东销售额');forged.filters.warehouse='S';assert.throws(()=>authorizePlan(forged,policy),/不一致/); store.db.prepare("DELETE FROM records WHERE kind='settings' AND id='workspace_policy'").run();
});

test('a policy change during model composition blocks publication',async()=>{
  const q='上月华东销售额表现怎么样？',p=rulePlan(q);let calls=0;
  const real={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.example/v1',key:'fixture'};
  try {
    const result=await ask(q,{config:real,fetchImpl:async()=>{
      if(++calls===1)return Response.json({choices:[{message:{content:JSON.stringify(queryDraft(p,q))}}]});
      store.put('settings','workspace_policy',{...DEFAULT_POLICY,version:'changed'});
      return Response.json({choices:[{message:{content:JSON.stringify({paragraphs:[['f0']]})}}]});
    }});
    assert.equal(result.answer,undefined);assert.match(result.run.error,/访问策略已更新|访问范围已变更/);assert.equal(result.run.steps.find(s=>s.name==='compose-response').output.withheld,true);assert.equal(result.run.tasks.some(t=>t.content),false);
  }finally{store.db.prepare("DELETE FROM records WHERE kind='settings' AND id='workspace_policy'").run();}
});

test('HTTP rejects forged access and enforces the same scope for dashboard, detail and ask',async()=>{
  const app=createApp({askOptions:{store,config}}),server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  try{
    const before=await(await fetch(base+'/api/admin/pipeline')).json();assert.deepEqual(before.stages.slice(0,3).map(s=>s.id),['permission','router','planner']);assert.equal(before.stages.length,10);
    assert.equal((await post('/api/admin/policy',{expectedVersion:before.policy.version,policy:{regions:['华东'],groups:['inventory']}})).status,200);
    assert.equal((await post('/api/admin/policy',{expectedVersion:before.policy.version,policy:{regions:null,groups:['finance']}})).status,400);
    for(const path of ['/api/analytics/dashboard','/api/analytics/detail'])assert.equal((await post(path,{filters:{...DEFAULT_FILTERS,region:'华南'},metric:'shortage_skus'})).status,403);
    const restricted=await(await post('/api/analytics/dashboard',{filters:{...DEFAULT_FILTERS,region:'华东'},metric:'shortage_skus'})).json();
    assert.equal(restricted.view.finance,undefined);assert.equal(restricted.view.fulfillment,undefined);assert.ok(restricted.view.cards.every(c=>['shortage_skus','turnover_days','half_life_cost','slow_stock_cost'].includes(c.id)));
    assert.equal((await post('/api/agent/run',{question:'上月华东销售额',policy:DEFAULT_POLICY})).status,400); const response=await post('/api/agent/run',{question:'上月华东销售额'});const events=[];for await(const e of readEvents(response))events.push(e);assert.equal(events.find(e=>e.event==='final').data.presentation.answer.kind,'refused');assert.equal(events.some(e=>e.event==='step'&&e.data.name==='query_database'),false);
    const catalog=await(await fetch(base+'/api/data/catalog')).json();assert.ok(catalog.warehouses.every(w=>w.region==='华东'));
  }finally{store.db.prepare("DELETE FROM records WHERE kind='settings' AND id='workspace_policy'").run();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
