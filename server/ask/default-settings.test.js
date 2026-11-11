import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { RuntimeStore } from './runtime-store.js';
import { businessDefaults, saveBusinessDefaults } from './default-settings.js';
import { timeDefault } from '../../shared/business-defaults.js';
import { clarifyPlan } from './plan.js';
import { ruleInterpret } from './intent.js';
import { emptyPlan } from './catalog.js';
import { planned, queryDraft, collectRun } from '../agent/test-helpers.js';

import { createApp } from '../app.js';
import { executeRun } from '../agent/runner.js';
import { executeTool } from '../tools/index.js';

import { workspacePolicy } from './policy.js';

const model={provider:'openai-compatible',key:'fixture',model:'fixture',baseURL:'https://model.invalid'};
const intent=(extra={})=>({...emptyPlan(),domain:'sales',metrics:['gross_margin'],confidence:0.95,...extra});
const answer=value=>Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
function setup(t){const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;}
const save=(store,changes)=>saveBusinessDefaults(store,{expectedVersion:businessDefaults(store).version,changes});

test('defaults persist with snapshots; invalid values and stale saves leave current version intact',t=>{
  const folder=mkdtempSync(join(tmpdir(),'zhiying-defaults-')),path=join(folder,'runtime.sqlite');
  t.after(()=>{assert.ok(resolve(folder).startsWith(resolve(tmpdir())+sep+'zhiying-defaults-'));rmSync(folder,{recursive:true,force:true});});
  let store=new RuntimeStore(path);
  try {
    const current=save(store,{salesDays:14,salesCost:'standard'});
    assert.equal(store.get('business_default_versions','initial').values.salesDays,30);
    for(const changes of [{salesDays:0},{fulfillmentDays:1.5},{turnoverDays:367},{salesCost:'<script>'},{unknown:7}])assert.throws(()=>save(store,changes));
    assert.throws(()=>saveBusinessDefaults(store,{expectedVersion:'initial',changes:{salesDays:9}}),e=>e.status===409);
    assert.deepEqual(businessDefaults(store),current);
    store.close();store=new RuntimeStore(path);
    assert.deepEqual(businessDefaults(store),current);
  } finally {store.close();}
});
test('time defaults distinguish sales, fulfillment, snapshots and monthly finance; explicit dates win',()=>{
  assert.deepEqual(timeDefault(['gross_margin'],'sales'),{start:'2026-09-29',end:'2026-10-28'});
  assert.deepEqual(timeDefault(['fulfillment'],'operations'),{start:'2026-10-22',end:'2026-10-28'});
  assert.deepEqual(timeDefault(['on_hand'],'inventory'),{start:'2026-10-28',end:'2026-10-28'});
  assert.equal(timeDefault(['expense_ratio'],'finance'),null);
  const cfg={salesDays:14,fulfillmentDays:10,turnoverDays:5,salesCost:'standard'};
  assert.equal(ruleInterpret('销售额',null,cfg).time.start,'2026-10-15');
  assert.equal(ruleInterpret('履约率',null,cfg).time.start,'2026-10-19');
  assert.equal(ruleInterpret('上月销售额',null,cfg).time.start,'2026-09-01');
  assert.ok(clarifyPlan(ruleInterpret('上月库存',null,cfg)));
  assert.ok(clarifyPlan(ruleInterpret('费用率',null,cfg)));
  const previous=ruleInterpret('上月华东毛利率',null,cfg);
  assert.equal(ruleInterpret('改为华南',previous,cfg).time.start,'2026-09-01');

});
test('model input receives config and unset values resolve server-side with versioned evidence',async t=>{
 const store=setup(t);save(store,{salesDays:14,salesCost:'standard'});let payload;
 const result=await planned({question:'毛利率'},{store,config:model,fetchImpl:async(_,init)=>{payload=JSON.parse(JSON.parse(init.body).messages[1].content);return answer(queryDraft(intent(),'毛利率'));}});
 assert.equal(payload.defaults.values.salesDays,14);
 const task=result.plan.understanding.tasks[0],p=task.calls[0].input.plan;
 assert.deepEqual(p.time,{start:'2026-10-15',end:'2026-10-28'});assert.equal(p.methods.sales_cost,'standard');
 assert.ok(task.evidence.filter(e=>e.source==='default').every(e=>e.version===businessDefaults(store).version));
 const explicit=intent({time:{start:'2026-09-01',end:'2026-09-30'},methods:{sales_cost:'actual'}}),q='上月按实际成本计算毛利率';
 const next=await planned({question:q},{store,config:model,fetchImpl:async()=>answer(queryDraft(explicit,q))});
 assert.equal(next.plan.understanding.tasks[0].calls[0].input.plan.methods.sales_cost,'actual');
});

test('API config changes feed dashboard, tools and agent trace from the same settings',async t=>{
  const store=setup(t),server=createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  let response=await post('/api/admin/semantic/defaults',{expectedVersion:'initial',changes:{salesDays:14,salesCost:'standard'}});
  assert.equal(response.status,200);const settings=await response.json();
  response=await post('/api/admin/semantic/defaults',{expectedVersion:'initial',changes:{salesDays:5}});assert.equal(response.status,409);
  const catalog=await(await fetch(base+'/api/admin/semantic')).json();
  const metric=catalog.metrics.find(m=>m.id==='gross_margin');
  assert.equal(metric.defaults.find(r=>r.key==='salesDays').value,14);assert.equal(metric.calculationMethods[0].defaultOption,'standard');
  const run=await executeRun({question:'毛利率',conversationId:'defaults-engineering'},{store,config:{provider:'mock'}});
  assert.equal(run.status,'SUCCESS',run.error);assert.equal(run.defaultsVersion,settings.version);
  const plan=run.steps.find(s=>s.type==='tool'&&s.name==='query_database').input.plan;
  assert.equal(plan.time.start,'2026-10-15');assert.equal(plan.methods.sales_cost,'standard');
  const result=await executeTool('query_database',{plan:{...plan,methods:{}}},{store});
  response=await post('/api/analytics/dashboard',{filters:{...plan.time,region:'全部区域'},metric:'gross_margin',methods:{}});
  assert.equal(response.status,200);const dashboard=await response.json();
  assert.equal(dashboard.view.methods.sales_cost,'standard');
  assert.ok(Math.abs(dashboard.view.cards.find(c=>c.id==='gross_margin').value-result.totals.gross_margin)<0.01);
});
test('changed config blocks publication; defaults never silently narrow region permissions',async t=>{
 const store=setup(t);
 const r=await collectRun('毛利率',{store,config:{provider:'mock'},executeTool:async(id,args,context)=>{
  const result=await executeTool(id,args,context);
  if(id==='query_database')save(store,{salesDays:14});
  return result;
 }});
 assert.match(r.run.error,/默认取值已更新/);assert.equal(r.answer,undefined);
 store.put('settings','workspace_policy',{...workspacePolicy(store),regions:['华东']});
 const next=await collectRun('毛利率',{store,config:{provider:'mock'}});
 assert.equal(next.answer.kind,'clarification');assert.match(next.answer.content,/区域|华东/);assert.ok(!next.run.steps.some(s=>s.name==='query_database'));
});
