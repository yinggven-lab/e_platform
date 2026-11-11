import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { executeTool, setToolEnabled } from '../tools/index.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { ruleInterpret } from '../ask/intent.js';
import { DEFAULT_POLICY } from '../ask/policy.js';
import { repository } from './repository.js';
import { openWarehouse } from './database.js';
import { copyWarehouseFixture } from './test-helpers.js';
import { AS_OF, dateAt } from '../../shared/dates.js';
import { presentOrders, presentSupply } from './business-messages.js';
import { collectRun } from '../agent/test-helpers.js';
import { fulfillmentAnalysis, buildDashboard } from '../analytics/dashboard.js';
import { createApp } from '../app.js';
import { readEvents } from '../../shared/events.js';

test('order facts reconcile independent source SQL, preserve historical lateness, and distinguish shipment from signing', async () => {
  const db = openWarehouse(), store = new RuntimeStore(':memory:');
  try {
    const ids = db.prepare("SELECT DISTINCT o.id FROM orders o JOIN shipments s ON s.order_id=o.id WHERE substr(o.ordered_at,1,10)>='2026-10-01' ORDER BY o.id DESC LIMIT 20").all().map(o => o.id);
    const result = await executeTool('query_orders', { orderIds: ids, asOf: AS_OF }, { store });
    for (const o of result.orders) for (const l of o.rows) {
      const shipped = db.prepare("SELECT COALESCE(SUM(qty),0) n FROM shipments WHERE json_extract(body,'$.orderLineId')=? AND substr(at,1,10)<=?").get(l.lineId, AS_OF).n;
      const signed = db.prepare("SELECT COALESCE(SUM(d.qty),0) n FROM delivery_receipts d JOIN shipments s ON s.id=d.shipment_id WHERE json_extract(s.body,'$.orderLineId')=? AND substr(d.at,1,10)<=?").get(l.lineId, AS_OF).n;
      assert.equal(l.shipped, shipped); assert.equal(l.signed, signed);
      assert.equal(l.ordered, l.shipped + l.pending + l.cancelled);
      assert.equal(l.pending, l.reserved + l.unallocated);
      assert.equal(l.shipped, l.signed + l.inTransit);
    }
    assert.ok(result.orders.some(o => o.rows.some(l => l.inTransit > 0)));
    const a = fulfillmentAnalysis({ start: dateAt(-27, AS_OF), end: AS_OF, region: '全部区域' });
    const lateComplete = a.current.completed.find(c => a.current.late.some(o => o.id === c.order.id));
    assert.ok(lateComplete);
    const current = (await executeTool('query_orders', { orderIds: [lateComplete.order.id], asOf: AS_OF }, { store })).orders[0];
    assert.equal(current.dispatchState, 'shipped'); assert.equal(current.fulfillment.onTime, false);
    const before = dateAt(-1, lateComplete.at.slice(0, 10));
    const historical = (await executeTool('query_orders', { orderIds: [current.orderId], asOf: before }, { store })).orders[0];
    assert.notEqual(historical.dispatchState, 'shipped');
    for (const records of [historical.shipments, historical.allocations, historical.deliveries]) assert.ok(records.every(r => r.at.slice(0, 10) <= before));
  } finally { db.close(); store.close(); }
});

test('supply details reconcile stock query for each warehouse and keep reserved stock out of free stock', async () => {
  const store = new RuntimeStore(':memory:'), db = openWarehouse();
  try {
    const p = db.prepare("SELECT l.product_id sku,o.warehouse_id warehouseId,w.region FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN orders o ON o.id=a.order_id JOIN dim_warehouse w ON w.id=o.warehouse_id WHERE NOT EXISTS(SELECT 1 FROM shipments s WHERE json_extract(s.body,'$.allocationId')=+a.id) LIMIT 1").get();
    assert.ok(p);
    const supply = await executeTool('query_product_supply', { skuCodes: [p.sku], asOf: AS_OF, region: p.region, warehouseId: null }, { store });
    const plan = ruleInterpret(`${AS_OF} ${p.region} ${p.sku} 库存和在途量`);
    const metric = await executeTool('query_database', { plan }, { store });
    assert.equal(supply.products[0].totals.onHand, metric.totals.on_hand);
    assert.equal(supply.products[0].totals.inTransit, metric.totals.in_transit);
    assert.ok(supply.products[0].totals.reserved > 0);
    for (const w of supply.products[0].warehouses) {
      assert.equal(w.onHand, w.reserved + w.unreserved);
      const expected = db.prepare('SELECT COALESCE(SUM(balance),0) n FROM inventory_lots WHERE snapshot_date=? AND product_id=? AND warehouse_id=?').get(AS_OF, p.sku, w.warehouseId).n;
      assert.equal(w.onHand, expected);
    }
  } finally { db.close(); store.close(); }
});

test('multi-order query preserves partial misses; permissions, invalid dates, and tool switches remain authoritative', async () => {
  const store = new RuntimeStore(':memory:'), r = repository();
  try {
    const order = r.createDataset().orders.find(o => o.warehouseId === 'E');
    const answer = presentOrders(await executeTool('query_orders',{orderIds:[order.id,'HRXC999999999999'],asOf:AS_OF},{store,policy:DEFAULT_POLICY}));
    assert.equal(answer.orders.length, 2); assert.equal(answer.orders[0].status, 'found'); assert.equal(answer.orders[1].status, 'not_found');
    assert.match(answer.content, /HRXC999999999999 在当前可见范围内未查询到符合条件的记录/);
    const denied = await executeTool('query_orders', { orderIds: [order.id], asOf: AS_OF }, { store, policy: { ...DEFAULT_POLICY, regions: ['华南'] } });
    assert.deepEqual(denied.orders, [{ orderId: order.id, status: 'not_found' }]);
    assert.ok(answer.sources.some(s=>s.section==='履约率'&&s.hash&&s.excerpt));
    const proofDb=openWarehouse();
    try {
      for(const q of denied.queryEvidence) for(const args of q.parameterSets)assert.deepEqual(proofDb.prepare(q.sql).all(...args),[]);
      const signing=answer.queryEvidence.find(q=>q.tables.includes('delivery_receipts'));
      const receipts=proofDb.prepare(signing.sql).all(...signing.parameterSets[0]).map(r=>JSON.parse(r.body));
      assert.deepEqual(receipts,answer.orders[0].deliveries);
    } finally {proofDb.close();}
    await assert.rejects(executeTool('query_orders', { orderIds: [order.id], asOf: '2026-02-30' }, { store }), e => e.code === 'DATA_COVERAGE');
    await assert.rejects(executeTool('query_product_supply', { skuCodes: ['0104011001'], asOf: AS_OF, region: null, warehouseId: null }, { store, policy: { ...DEFAULT_POLICY, regions: ['华东'] } }), e => e.code === 'ACCESS_DENIED');
    setToolEnabled('query_orders', { enabled: false, expectedVersion: 'initial' }, store);
    await assert.rejects(executeTool('query_orders',{orderIds:[order.id],asOf:AS_OF},{store,policy:DEFAULT_POLICY}), e => e.code === 'TOOL_DISABLED');
  } finally { store.close(); }
});

test('published fulfillment SQL reproduces both periods from the selected order lines and shipment dates', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date(AS_OF+'T12:00:00+08:00')});
  const db=openWarehouse(), store=new RuntimeStore(':memory:');
  t.after(()=>{db.close();store.close();});
  const question='最近7天华东履约率是多少', plan=ruleInterpret(question);
  const answer=await executeTool('analyze_operations',{question,plan},{store});
  const reads=answer.queryEvidence;
  const orderQuery=reads.find(q=>q.label==='期间到期订单及其明细行');
  const shipmentQuery=reads.find(q=>q.label==='订单出库记录');
  const model=fulfillmentAnalysis({...plan.time,region:'华东'});
  for (const [i,expected] of [model.current,model.previous].entries()) {
    const [orders,shipments]=[orderQuery,shipmentQuery].map(q=>{
      const args=q.parameterSets[i];
      assert.ok([expected.start,expected.end,'华东'].every(v=>args.includes(v)));
      return db.prepare(q.sql).all(...args).map(r=>JSON.parse(r.body));
    });
    const active=orders.filter(o=>o.status==='有效'||o.cancelledAt>orderQuery.parameterSets[i][0]);
    const onTime=active.filter(o=>o.lines.every(line=>shipments.filter(s=>s.orderLineId===line.id&&s.at<=o.dueAt).reduce((n,s)=>n+s.qty,0)>=line.qty));
    assert.equal(expected.total,active.length);
    assert.equal(expected.onTime,onTime.length);
  }
});

test('published supply evidence replays the selected SKU, warehouses and snapshot only', async t => {
  const db = openWarehouse(), store = new RuntimeStore(':memory:');
  t.after(() => { db.close(); store.close(); });
  const day = dateAt(-1, AS_OF), sku = '0104011001';
  const args = {skuCodes:[sku,'0104019999'],asOf:day,region:'华东',warehouseId:null};
  const answer = presentSupply(await executeTool('query_product_supply', args, {store,policy:{...DEFAULT_POLICY,regions:['华东']}}));
  assert.match(answer.scope, new RegExp(day));
  assert.deepEqual(answer.definitions.map(d => d.id), ['on_hand','in_transit']);
  const citations = answer.sources.map(s => s.excerpt).join('\n');
  assert.match(citations,/inventory_lots/);
  assert.match(citations,/inbound_plans/);
  assert.ok(answer.sources.every(s => s.hash && s.section && s.doc === 'metric_inventory.md'));
  const rows = answer.products.find(p => p.sku === sku).warehouses;
  const [balances, reserved, inbound, catalog, coverage] = answer.queryEvidence;
  assert.equal(answer.queryEvidence.length, 5);
  assert.deepEqual(catalog.parameterSets,args.skuCodes.map(id=>[id,day]));
  assert.deepEqual(db.prepare(catalog.sql).all(...catalog.parameterSets[1]),[]);
  assert.deepEqual(coverage.parameterSets,[[day,day,day,JSON.stringify([sku]),args.region]]);
  assert.deepEqual(db.prepare(coverage.sql).all(...coverage.parameterSets[0]),[],'no selected SKU/warehouse pair lacks a dated snapshot');
  for (const q of answer.queryEvidence) {
    assert.ok(q.tables.every(table => q.sql.includes(table) && answer.tables.includes(table)));
    if(q===catalog||q===coverage)continue;
    assert.equal(q.parameterSets.length, rows.length);
    assert.deepEqual(q.parameterSets.map(params => params.slice(0,2)), rows.map(w => [sku,w.warehouseId]));
    assert.ok(q.parameterSets.every(params => params.slice(2).every(v => v.startsWith(day))));
  }
  for (const [i,w] of rows.entries()) {
    assert.equal(db.prepare(balances.sql).get(...balances.parameterSets[i]).onHand,w.onHand);
    assert.equal(db.prepare(reserved.sql).get(...reserved.parameterSets[i]).reserved,w.reserved);
    assert.equal(db.prepare(inbound.sql).all(...inbound.parameterSets[i]).reduce((sum,p) => sum+p.qty,0),w.inTransit);
  }
  const missing = await executeTool('query_product_supply',{...args,skuCodes:['0104019999']},{store});
  assert.equal(missing.queryEvidence.length,1);
  assert.deepEqual(missing.queryEvidence[0].parameterSets,[['0104019999',day]]);
  assert.deepEqual(db.prepare(missing.queryEvidence[0].sql).all('0104019999',day),[]);
});

test('fixed supply entry never drops unknown conditions or unsupported scope', async () => {
  const store = new RuntimeStore(':memory:');
  try {
    for (const question of ['东北0104011001库存', '0104011001库存只看加急客户', '0104011001华东华南库存']) {
      const {answer} = await collectRun(question,{store,config:{provider:'mock'}});
      assert.equal(answer.kind, 'clarification', question); assert.equal(answer.rows.length, 0);
    }
    const answer = presentSupply(await executeTool('query_product_supply',{skuCodes:['0104011001','0104111002'],asOf:AS_OF,region:'华东',warehouseId:null},{store}));
    assert.equal(answer.kind, 'result'); assert.equal(answer.products.length, 2);
    assert.ok(answer.rows.every(r => r.region === '华东'));
  } finally { store.close(); }
});

test('order Tool, analysis Tool, and dashboard HTTP all honor the configured warehouse instead of the default cache', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date(AS_OF+'T12:00:00+08:00')});
  const root = mkdtempSync(join(tmpdir(), 'zhiying-source-')), database = join(root, 'scoped-example.sqlite'), store = new RuntimeStore(':memory:');
  copyWarehouseFixture(database);
  const db = new DatabaseSync(database);
  const candidate = db.prepare("SELECT id,body FROM orders WHERE json_extract(body,'$.status')='有效' AND substr(json_extract(body,'$.dueAt'),1,10) BETWEEN '2026-10-22' AND '2026-10-28' LIMIT 1").get();
  const order = JSON.parse(candidate.body); order.dueAt = '2026-11-10T18:00:00+08:00';
  db.prepare('UPDATE orders SET body=? WHERE id=?').run(JSON.stringify(order), order.id); db.close();
  const source = repository(database), filters = { start: '2026-10-22', end: AS_OF, region: '全部区域' };
  const baseline = fulfillmentAnalysis(filters), changed = fulfillmentAnalysis(filters, undefined, source);
  assert.equal(changed.current.total, baseline.current.total - 1);
  const server = createApp({ askOptions: { store, database, config: { provider: 'mock' } } }).listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const result = (await executeTool('query_orders', { orderIds: [order.id], asOf: AS_OF }, { store, database })).orders[0];
    assert.equal(result.dueAt, order.dueAt); assert.equal(result.fulfillment.due, false);
    const plan = ruleInterpret('最近7天履约率是多少');
    const analysis = await executeTool('analyze_operations', { question: '最近7天履约率是多少', plan }, { store, database });
    assert.equal(analysis.warehouse.file,'scoped-example.sqlite');
    assert.match(analysis.content, new RegExp(Number(changed.current.rate.toFixed(1)) + '%'));
    const view = await (await post('/api/analytics/dashboard', { filters, metric: 'fulfillment' })).json();
    assert.equal(view.view.cards.find(c => c.id === 'fulfillment').value, changed.current.rate);
    assert.equal(buildDashboard(filters).cards.find(c => c.id === 'fulfillment').value, baseline.current.rate);
    const events = [];
    for await (const event of readEvents(await post('/api/agent/run', { question: order.id }))) events.push(event);
    const final = events.find(e => e.event === 'final').data;
    assert.equal(final.status, 'SUCCESS'); assert.equal(final.presentation.answer.orders[0].dueAt, order.dueAt);
    assert.equal(final.presentation.answer.warehouse.file,'scoped-example.sqlite');
    // A catalogue entry and other products' stock at the warehouse don't prove a zero.
    const partialDb=new DatabaseSync(database);
    try{assert.ok(partialDb.prepare('DELETE FROM inventory_lots WHERE snapshot_date=? AND warehouse_id=? AND product_id=?').run('2026-10-24','E','0104111002').changes>0);}finally{partialDb.close();}
    const mixed=await executeTool('query_product_supply',{skuCodes:['0104111002','0104011001'],region:'华东',warehouseId:null,asOf:'2026-10-24'},{store,database});
    assert.deepEqual(mixed.products.map(p=>p.status),['incomplete','found']);
    assert.deepEqual(mixed.products[0].missingWarehouses,['E']);assert.equal(mixed.products[0].totals,undefined);
    const limited=presentSupply(mixed);assert.match(limited.content,/华东仓缺少.*库存快照/);assert.ok(limited.rows.some(r=>r.sku==='0104011001'));
    const query=ruleInterpret('2026-10-24 华东 0104111002 库存和在途量');
    const aggregate=await executeTool('query_database',{plan:query},{store,database});
    assert.deepEqual(aggregate.totals,{});assert.match(aggregate.missingData,/华东仓缺少.*库存快照/);
    // Remove one complete warehouse/day only in the isolated fixture. Absence
    // of that snapshot must not look like an observed inventory of zero.
    const isolated=new DatabaseSync(database);
    try{assert.ok(isolated.prepare('DELETE FROM inventory_lots WHERE snapshot_date=? AND warehouse_id=?').run('2026-10-24','E').changes>0);}finally{isolated.close();}
    const missing=await collectRun('2026-10-24华东仓原料B的未占用库存',{store,database,config:{provider:'mock'}});
    assert.equal(missing.run.tasks[0].status,'NO_DATA');assert.equal(missing.answer.kind,'no_data');
    assert.match(missing.answer.content,/华东仓缺少库存快照/);assert.deepEqual(missing.answer.rows,[]);
  } finally {
    server.closeAllConnections(); await new Promise(r => server.close(r)); source.close(); store.close();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'zhiying-source-')); rmSync(root, { recursive: true, force: true });
  }
});
