import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from './runner.js';
import {setToolEnabled} from '../tools/index.js';

function setup(t){
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const turn=(question,context,conversationId='follow-ups')=>executeRun({question,context,conversationId},{store,config:{provider:'mock'}});
  return {store,turn};
}
const plan=r=>r.plan.tasks[0].draft.calls[0].input.plan;
test('result-bound actions keep historical dates, region, category and cost on every branch, including a breakdown',async t=>{
  const {turn}=setup(t),r=await turn('上月华北奶油类目毛利率');
  assert.equal(r.status,'SUCCESS',r.error||r.finalReply);
  const source=plan(r),ss=r.presentation.answer.suggestions;
  assert.equal(source.filters.product_line,'奶油');assert.equal(source.filters.region,'华北');
  assert.deepEqual(source.time,{start:'2026-09-01',end:'2026-09-30'});
  assert.equal(new Set(ss.map(s=>s.direction)).size,3);
  for(const s of ss){
    assert.deepEqual(Object.keys(s.context).sort(),['kind','runId','taskId','followUp'].sort());
    const f=await turn(s.question,s.context);
    assert.equal(f.status,'SUCCESS',f.error||f.finalReply);
    assert.deepEqual(plan(f).time,source.time);assert.deepEqual(plan(f).filters,source.filters);
    assert.deepEqual(plan(f).methods,source.methods);
    if(s.direction==='breakdown'){
      assert.deepEqual(plan(f).dimensions,['product']);assert.match(f.finalReply,/最高|均为/);
    }
    if(s.direction==='related'){
      assert.equal(plan(f).metrics[0],'gross_profit');
      assert.ok(!f.presentation.answer.suggestions.some(v=>v.direction==='related'&&v.label.includes('毛利率')),'不能换个说法再问已经查过的毛利率');
    }
  }
  const mismatched=await turn('换成华东',ss[0].context),foreign=await turn(ss[0].question,ss[0].context,'another-chat');
  for(const blocked of [mismatched,foreign]){
    assert.equal(blocked.status,'NEEDS_INPUT');assert.ok(!blocked.steps.some(s=>s.name==='query_database'));
  }
});
test('recommendations omit unavailable comparisons, inactive tools and a dimension already fixed to one value',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-28T12:00:00+08:00')});
  const {turn,store}=setup(t);
  const r=await turn('2024年11月华北销量');
  assert.ok(r.presentation.answer.suggestions.length<3);
  assert.ok(!r.presentation.answer.suggestions.some(s=>s.direction==='compare'));
  setToolEnabled('query_database',{enabled:false,expectedVersion:'initial'},store);
  const f=await turn('近7天华北履约情况如何');
  assert.equal(f.status,'SUCCESS',f.error||f.finalReply);
  const options=f.presentation.answer.suggestions;
  assert.ok(options.length>0&&options.every(s=>f.tasks[0].followUps.find(a=>a.direction===s.direction).task.operation==='analyze_fulfillment'));
});
test('order to supply uses the actual order lines, warehouse and snapshot; one direction does not produce one button per SKU',async t=>{
  const {turn}=setup(t),r=await turn('HRXC0000031233');
  assert.equal(r.status,'SUCCESS',r.error||r.finalReply);
  const [order]=r.tasks[0].outputs[0].orders,options=r.presentation.answer.suggestions;
  assert.equal(options.length,1);
  const f=await turn(options[0].question,options[0].context);
  assert.equal(f.status,'SUCCESS',f.error||f.finalReply);
  const args=f.plan.tasks[0].draft.calls[0].input;
  assert.equal(args.asOf,r.tasks[0].outputs[0].asOf);assert.equal(args.warehouseId,order.warehouseId);
  assert.deepEqual(new Set(args.skuCodes),new Set(order.rows.map(l=>l.sku)));
});
test('one compound reply offers distinct directions across tasks; clicking each preserves its own parent only',async t=>{
  const {turn}=setup(t),r=await turn('上月华北销量；本月华南毛利率');
  assert.equal(r.status,'SUCCESS',r.error||r.finalReply);
  const ss=r.presentation.answer.suggestions;
  assert.equal(new Set(ss.map(s=>s.direction)).size,3);assert.equal(new Set(ss.map(s=>s.context.taskId)).size,2);
  for(const s of ss){
    const parent=r.tasks.find(t=>t.taskId===s.context.taskId).plan.draft.calls[0].input.plan;
    const f=await turn(s.question,s.context);
    assert.equal(f.status,'SUCCESS',f.error||f.finalReply);assert.deepEqual(plan(f).time,parent.time);assert.deepEqual(plan(f).filters,parent.filters);
  }
});
