import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../app.js';
import {RuntimeStore} from '../ask/runtime-store.js';
import {openWarehouse} from '../data/database.js';
import {readEvents} from '../../shared/events.js';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {response, collectRun} from './test-helpers.js';
import {workspacePolicy} from '../ask/policy.js';
import {supplyResult} from '../data/supply-result.js';
import {setToolEnabled} from '../tools/index.js';

async function workbench(t,config={provider:'mock'},fetchImpl){
  const store=new RuntimeStore(':memory:');
  const server=createApp({askOptions:{store,config,fetchImpl}}).listen(0,'127.0.0.1');
  await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const ask=async(question,conversationId,context)=>{
    const result=await post('/api/agent/run',{question,conversationId,source:'workbench',context});
    assert.equal(result.status,200);let final;
    for await(const e of readEvents(result))if(e.event==='final')final=e.data;
    assert.ok(final);return {answer:final.presentation.answer,run:store.get('agent_runs',final.id)};
  };
  return {store,ask,post};
}
const toolCalls=run=>run.steps.filter(s=>s.name==='query_product_supply');
const realProtocol={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const propose=(q,args,extra={})=>({contractVersion:PLANNING_CONTRACT_VERSION,reasoning:'按商品快照查询。',understanding:{action:'new_task',confidence:1,
  risk:{level:'low',category:'none',reason:'查询'},tasks:[{taskId:'s',operation:'product_supply',request:q,arguments:args,...extra}]}});

test('published supply choices resume the exact field without a second model call and cannot be replayed',async t=>{
  const q='2026-10-24 滑动地区原料B的未占用库存';let modelCalls=0;
  const {ask,post,store}=await workbench(t,realProtocol,async(_url,req)=>{
    const input=JSON.parse(JSON.parse(req.body).messages[1].content);
    if(input.metricCatalog)return response({route:'planner'});
    modelCalls++;
    assert.ok(input.operations.some(o=>o.id==='product_supply'));assert.equal(input.tools,undefined);
    return response(propose(q,{products:['原料B'],region:'滑动地区',asOf:'2026-10-24',quantities:['unreserved']}));
  });
  const preview=await (await post('/api/planner/preview',{question:q,expectedVersion:'initial',expectedPromptVersion:store.release().active})).json();
  assert.equal(preview.executed,false);assert.equal(preview.plan.tasks[0].draft.supply.issue.field,'region');
  const first=await ask(q,'supply-test');assert.equal(first.run.status,'NEEDS_INPUT');assert.equal(toolCalls(first.run).length,0);
  const choice=first.answer.choices.find(c=>c.label==='华东');assert.equal(choice.context.supplyField,'region');
  const other=await ask(choice.question,'other-supply-test',choice.context);assert.equal(toolCalls(other.run).length,0);
  const fake=await ask('华南','supply-test',choice.context);assert.equal(toolCalls(fake.run).length,0);
  const reply=await ask(choice.question,'supply-test',choice.context);
  assert.equal(modelCalls,2);assert.equal(reply.run.status,'SUCCESS');assert.equal(toolCalls(reply.run).length,1);
  const input=toolCalls(reply.run)[0].input;
  assert.deepEqual(input,{skuCodes:['0104111002'],region:'华东',warehouseId:null,asOf:'2026-10-24'});
  const result=reply.run.tasks[0].operationResult;
  assert.ok(result.evidenceRefs.every(ref=>reply.answer.queryEvidence[Number(ref.split('/').at(-1))]?.parameterSets.length));
  const db=openWarehouse();t.after(()=>db.close());
  const balance=db.prepare('SELECT SUM(i.balance) n FROM inventory_lots i JOIN dim_warehouse w ON w.id=i.warehouse_id WHERE i.product_id=? AND i.snapshot_date=? AND w.region=?').get(input.skuCodes[0],input.asOf,input.region).n;
  const reservations=reply.answer.queryEvidence.find(e=>e.tables.includes('allocations'));
  const reserved=reservations.parameterSets.reduce((n,p)=>n+db.prepare(reservations.sql).get(...p).reserved,0);
  assert.equal(result.products[0].totals.unreserved,balance-reserved);assert.ok(reply.answer.content.includes('未占用合格库存为 '+(balance-reserved)));
  assert.deepEqual(reply.answer.columns.filter(c=>c.type==='number').map(c=>c.key),['unreserved']);
  const replay=await ask(choice.question,'supply-test',choice.context);assert.equal(toolCalls(replay.run).length,0);assert.equal(modelCalls,2);
  await ask(q,'append-online');
  const added=await ask('华东，顺便看在途量','append-online');
  assert.equal(modelCalls,3);assert.equal(added.run.status,'SUCCESS');
  assert.deepEqual(added.answer.columns.filter(c=>c.type==='number').map(c=>c.key),['unreserved','inTransit']);
});

test('unknown names, catalog misses and verified zero quantities have different evidence; partial scope needs a choice',async t=>{
  const {ask}=await workbench(t);
  const name=await ask('查华东仓淡奶油和橡皮糖的冻结库存','multiple');
  assert.equal(toolCalls(name.run).length,0);assert.match(name.answer.content,/橡皮糖/);
  const skip=name.answer.choices.find(c=>c.question.includes('跳过'));assert.ok(skip);
  const partial=await ask(skip.question,'multiple',skip.context);
  assert.equal(partial.run.status,'SUCCESS');assert.deepEqual(toolCalls(partial.run)[0].input.skuCodes,['0104011001']);
  assert.equal(partial.run.tasks[0].operationResult.warehouseId,'E');
  const mixed=await ask('查0104019999和0104011001的冻结库存','mixed');
  const output=mixed.run.tasks[0].operationResult;
  assert.deepEqual(output.products.map(p=>p.status),['not_found','found']);
  assert.deepEqual(output.products[0],{sku:'0104019999',status:'not_found'});
  const facts=toolCalls(mixed.run)[0].output;
  assert.ok(facts.products[1].warehouses.some(w=>w.frozen===0));
  const bad=structuredClone(facts);bad.products[1].totals.unreserved++;
  assert.throws(()=>supplyResult(bad,toolCalls(mixed.run)[0].input),{code:'CHECK_FAILED'});
  const typo=await ask('查滑动仓原料 B 的未占用库存','warehouse');
  assert.equal(toolCalls(typo.run).length,0);const warehouse=typo.answer.choices.find(c=>c.label==='华东仓');assert.ok(warehouse);
  const fixed=await ask(warehouse.question,'warehouse',warehouse.context);assert.equal(toolCalls(fixed.run)[0].input.warehouseId,'E');
});

test('supply clarification respects current authorization, actual dates, and an unsupported condition',async t=>{
  const {store,ask}=await workbench(t);
  const scoped=await ask('查询2026-09-20华东仓原料B库存只看加急客户','limited');
  assert.equal(toolCalls(scoped.run).length,0);
  const confirm=scoped.answer.choices[0];const after=await ask(confirm.question,'limited',confirm.context);
  assert.equal(after.run.status,'SUCCESS');assert.equal(toolCalls(after.run)[0].input.asOf,'2026-09-20');
  const time=await ask('上月原料B的未占用库存','month');assert.equal(time.run.status,'NEEDS_INPUT');assert.equal(toolCalls(time.run).length,0);
  const day=await ask('2026-09-18','month');assert.equal(toolCalls(day.run)[0].input.asOf,'2026-09-18');
  const missing=await ask('查询滑动地区原料B的未占用库存','restricted'),candidate=missing.answer.choices[0];
  store.put('settings','workspace_policy',{...workspacePolicy(store),version:'south',regions:['华南']});
  const stale=await ask(candidate.question,'restricted',candidate.context);assert.equal(toolCalls(stale.run).length,0);
  const denied=await ask('查华东的原料B库存','forbidden');assert.equal(toolCalls(denied.run).length,0);
  const askRegion=await ask('原料B的未占用库存','permitted');assert.deepEqual(askRegion.answer.choices.map(c=>c.label),['华南']);
  setToolEnabled('query_product_supply',{expectedVersion:'initial',enabled:false},store);
  const off=await ask('华南','permitted',askRegion.answer.choices[0].context);assert.equal(toolCalls(off.run).length,0);
});

test('a quantity added during clarification survives the region confirmation, while an explicit replacement selects just one quantity',async t=>{
  const {ask}=await workbench(t),q='查 2026-10-24 滑动地区原料 B 的未占用库存';
  const first=await ask(q,'append');assert.equal(first.run.status,'NEEDS_INPUT');
  const extra=await ask('顺便看在途量','append');assert.equal(toolCalls(extra.run).length,0);
  assert.deepEqual(extra.run.tasks[0].plan.draft.supply.task.arguments.quantities,['unreserved','inTransit']);
  const region=extra.answer.choices.find(c=>c.label==='华东');
  const done=await ask(region.question,'append',region.context);
  const supply=done.run.tasks[0].plan.draft.supply.task;
  assert.equal(supply.arguments.asOf,'2026-10-24');assert.deepEqual(supply.arguments.products,['原料 B']);
  assert.deepEqual(done.answer.columns.filter(c=>c.type==='number').map(c=>c.key),['unreserved','inTransit']);
  const together=await ask(q,'together');assert.equal(together.run.status,'NEEDS_INPUT');
  const updated=await ask('华东，顺便看在途量','together');
  assert.deepEqual(updated.answer.columns.filter(c=>c.type==='number').map(c=>c.key),['unreserved','inTransit']);
  const replace=await ask('只看在途量','together');
  assert.deepEqual(replace.answer.columns.filter(c=>c.type==='number').map(c=>c.key),['inTransit']);
});

test('a proposed operation cannot discard a second named product or use the previous raw supply protocol',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const q='查淡奶油和橡皮糖的冻结库存',missing=propose(q,{products:['淡奶油'],quantities:['frozen']});
  const firstMissing=propose('查华东仓橡皮糖和淡奶油的冻结库存',{warehouse:'华东仓',products:['淡奶油'],quantities:['frozen']});
  for(const d of [missing,firstMissing,{...missing,understanding:{...missing.understanding,tasks:[{taskId:'s',goal:'product_query',request:q,skills:[],bindings:[],dependsOn:[],evidence:[],unresolved:[],calls:[{tool:'query_product_supply',input:{skuCodes:['0104011001']}}]}]}}]){
    let calls=0;const {run}=await collectRun(d.understanding.tasks[0].request,{store,config:realProtocol,fetchImpl:async()=>{calls++;return response(d);}});
    assert.equal(calls,2);assert.equal(run.errorCode,'INVALID_PLAN');assert.equal(toolCalls(run).length,0);
  }
});
