import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { emptyPlan } from '../ask/catalog.js';
import { workspacePolicy } from '../ask/policy.js';
import { openWarehouse } from '../data/database.js';
import { executeTool } from '../tools/index.js';
import { planned, queryDraft, response } from './test-helpers.js';

const config={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const metricPlan=(metric,analysis=null)=>({...emptyPlan(),domain:metric==='on_hand'?'inventory':'sales',metrics:[metric],confidence:1,analysis,filters:{...emptyPlan().filters,product:'0104011001'}});
const model=draft=>async()=>response(draft);
const formatted=value=>new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1}).format(value);
const setup=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
async function selectRate(task,store) {
  assert.equal(task.disposition,'clarify');
  const previous={runId:'published',task:task.draft,question:task.request,status:'NEEDS_INPUT',clarifications:task.clarifications,marginQuestion:task.marginQuestion};
  const decision=await planned({question:'毛利率',previous},{store});
  assert.deepEqual(decision.errors,[]);assert.equal(decision.plan.disposition,'execute');
  return decision.plan.tasks[0].draft.calls[0];
}

test('evaluation plan preserves a shared product and independent stock/financial dates, with computed comparison but no invented attribution',async t=>{
  const store=setup(t),question='淡奶油还有多少库存，毛利怎么样';
  const draft=queryDraft(metricPlan('on_hand'),question),stock=draft.understanding.tasks[0];
  stock.request='淡奶油还有多少库存';
  const margin=queryDraft(metricPlan('gross_margin',{metric:'gross_margin',focus:'performance',subject:'standard'}),question).understanding.tasks[0];
  margin.taskId='margin';margin.request='毛利怎么样';draft.understanding.tasks.push(margin);
  const decision=await planned({question},{store,config,fetchImpl:model(draft)});
  assert.deepEqual(decision.errors,[]);assert.equal(decision.plan.tasks[0].disposition,'execute');
  const inventory=decision.plan.tasks[0].draft.calls[0],finance=await selectRate(decision.plan.tasks[1],store);
  assert.equal(inventory.tool,'query_database');assert.equal(finance.tool,'analyze_operations');
  assert.deepEqual(inventory.input.plan.time,{start:'2026-10-28',end:'2026-10-28'});
  assert.deepEqual(finance.input.plan.time,{start:'2026-09-29',end:'2026-10-28'});
  assert.equal(finance.input.plan.methods.sales_cost,'actual');
  assert.equal(inventory.input.plan.filters.product,finance.input.plan.filters.product);
  assert.deepEqual(finance.input.plan.analysis,{metric:'gross_margin',focus:'performance',subject:'standard'});
  const answer=await executeTool(finance.tool,finance.input,{store,policy:workspacePolicy(store)});
  const db=openWarehouse();t.after(()=>db.close());
  // The shared cost contract maps actual cost to financial_cost_cents.
  const sql=db.prepare('SELECT (SUM(net_revenue_cents)-SUM(financial_cost_cents))*100.0/SUM(net_revenue_cents) value FROM fact_sales WHERE product_id=? AND date BETWEEN ? AND ?');
  const current=sql.get('0104011001','2026-09-29','2026-10-28').value;
  const previous=sql.get('0104011001','2026-08-30','2026-09-28').value;
  assert.equal(answer.rows[0].margin,current);
  assert(answer.content.includes(formatted(current)+'%'));
  assert(answer.content.includes(formatted(Math.abs(current-previous))+' 个百分点'));
  assert(answer.content.includes(current<previous?'较前期下降':'较前期上升'));
  assert.doesNotMatch(answer.content,/原因|导致|造成|影响最大|贡献/);
  assert.equal(answer.rows.length,1);assert.equal(answer.rows[0].name,'醇香淡奶油 1L');
});

test('evaluation with unavailable comparison preserves the missing-period boundary instead of asserting improvement',async t=>{
  const store=setup(t),question='2024年11月淡奶油毛利怎么样';
  const p=metricPlan('gross_margin',{metric:'gross_margin',focus:'performance',subject:'standard'});
  p.time={start:'2024-11-01',end:'2024-11-30'};
  const decision=await planned({question},{store,config,fetchImpl:model(queryDraft(p,question))});
  assert.deepEqual(decision.errors,[]);
  const call=await selectRate(decision.plan.tasks[0],store);
  const answer=await executeTool(call.tool,call.input,{store,policy:workspacePolicy(store)});
  assert.equal(answer.comparisonPeriod,null);
  assert.match(answer.content,/缺少可比的前期数据/);
  assert.doesNotMatch(answer.content,/较前期(?:上升|下降|持平)/);
});
