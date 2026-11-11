import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readEvents } from '../../shared/events.js';
import { openWarehouse } from './database.js';
import { operationsPath } from './paths.js';
import { verifyDataset } from './verify.js';
import { listDemoOrders } from './demo-orders.js';
import { presentOrders } from './business-messages.js';
import { executeTool } from '../tools/index.js';
import { DEFAULT_POLICY } from '../ask/policy.js';
import { createApp } from '../app.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { collectRun } from '../agent/test-helpers.js';
import { validOrderNumber, validSkuCode } from '../../shared/identifiers.js';
import { AS_OF, dateAt } from '../../shared/dates.js';
import { metricRows } from '../analytics/dashboard.js';

test('complete synthetic source ledger passes scale, identifier, time, scenario and conservation checks',()=>{
  const report=verifyDataset(operationsPath);
  assert.deepEqual(report.checks.filter(c=>!c.passed),[]);
});
test('demo order details reconcile each line to the same persisted shipments and preserve historical knowledge',async()=>{
  const store=new RuntimeStore(':memory:');
  const lookup=async({orderId,asOf=AS_OF,...rest})=>presentOrders(await executeTool('query_orders',{orderIds:[orderId],asOf},{...rest,store}));
  const db=openWarehouse();
  try {
    const candidates=db.prepare("SELECT body FROM orders WHERE ordered_at LIKE '2026-10-%' ORDER BY id LIMIT 200").all();
    for(const row of candidates){
      const o=JSON.parse(row.body),result=await lookup({orderId:o.id,policy:DEFAULT_POLICY});
      assert.equal(result.orderId,o.id);assert.ok(validOrderNumber(o.id));
      for(const line of result.rows){
        assert.ok(validSkuCode(line.sku_code));
        const actual=db.prepare("SELECT COALESCE(SUM(qty),0) qty FROM shipments WHERE json_extract(body,'$.orderLineId')=?").get(line.lineId).qty;
        assert.equal(line.shipped,actual);assert.equal(line.pending,result.status==='已取消'?0:line.ordered-actual);
      }
      assert.deepEqual(new Set(result.rows.map(l=>l.sku_code)),new Set(o.lines.map(l=>l.sku)));
    }
    const overdue=metricRows({filters:{start:'2026-10-01',end:AS_OF,region:'全部区域'}},'overdue_orders');
    assert.ok(overdue.some(o=>o.skus[0]!==o.pendingProducts[0]?.sku),'exercise a multi-product order whose first product is already shipped');
    for(const o of overdue){
      const answer=await lookup({orderId:o.id,policy:DEFAULT_POLICY});
      assert.deepEqual(o.pendingProducts,answer.rows.filter(l=>l.pending>0).map(l=>({sku:l.sku_code,qty:l.pending})));
      assert.deepEqual(o.skus,[...new Set(answer.rows.map(l=>l.sku_code))]);
    }
    const recent=listDemoOrders({policy:DEFAULT_POLICY});assert.equal(recent.rows.length,12);assert.ok(recent.total>30000);
    const first=recent.rows[0],before=dateAt(-1,first.orderedAt.slice(0,10));
    assert.equal((await lookup({orderId:first.id,asOf:before,policy:DEFAULT_POLICY})).kind,'no_data');
    assert.equal((await lookup({orderId:'HRXC999999999999',policy:DEFAULT_POLICY})).kind,'no_data');
    for(const input of [{orderIds:['DEMO-123'],asOf:AS_OF},{orderIds:['OUBWJ123x'],asOf:AS_OF},{orderIds:[first.id],asOf:'2026-02-30'},{orderIds:[first.id],asOf:'2026-10-29'}])await assert.rejects(executeTool('query_orders',input,{store}),e=>e.status===400);
    const old=await lookup({orderId:JSON.parse(candidates[0].body).id,asOf:'2026-10-05',policy:DEFAULT_POLICY});
    assert.ok((old.shipments||[]).every(s=>s.at.slice(0,10)<='2026-10-05'));
  }finally{db.close();store.close();}
});
test('fixed order and product queries use the same Validator and business data',async()=>{
  const store=new RuntimeStore(':memory:');
  try { for(const question of ['HRXC12345678','0104011001']) {
    const {run}=await collectRun(question,{store,config:{provider:'mock'}});
    const prefix=question==='HRXC12345678'?['lookup_orders','plan-validator']:['offline-router','plan-validator'];
    assert.equal(run.steps[0].output.route,question==='HRXC12345678'?'order':'supply');
    assert.deepEqual(run.steps.slice(0,prefix.length).map(s=>s.name),prefix);
    assert.ok(run.steps.some(s=>['query_orders','query_product_supply'].includes(s.name)));
  }}finally{store.close();}
});

test('demo HTTP uses the shared catalogue, enforces access and never contacts Coze',async()=>{
  const store=new RuntimeStore(':memory:');let called=false;
  const server=createApp({token:'test',workflowId:'test',fetchImpl:async()=>{called=true;throw new Error('Coze must not be called');},askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');
  await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
  const run=async question=>{const response=await fetch(base+'/api/agent/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question})});const events=[];for await(const ev of readEvents(response))events.push(ev);return events.find(ev=>ev.event==='final').data;};
  try {
    const list=await(await fetch(base+'/api/demo/orders')).json();
    const answer=(await run(list.rows[0].id)).presentation.answer;
    const catalog=await(await fetch(base+'/api/data/catalog')).json();
    assert.equal(answer.dataVersion,catalog.dataVersion);assert.equal(answer.asOf,AS_OF);assert.ok(answer.rows.every(l=>catalog.products.some(p=>p.id===l.sku_code)));
    store.put('settings','workspace_policy',{...DEFAULT_POLICY,groups:['inventory']});
    const denied=await run(list.rows[0].id);assert.equal(denied.status,'DEGRADED');assert.match(denied.finalReply,/没有这项查询的权限/);
    assert.equal(denied.presentation.answer.kind,'refused');assert.deepEqual(denied.presentation.answer.actions,['access']);
    assert.equal(called,false);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();}
});
