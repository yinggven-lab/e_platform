import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { seedDatabase, openWarehouse, warehouseDigest } from './database.js';
import { repository } from './repository.js';
import { catalogSummary } from './catalog.js';
import { DEFAULT_POLICY } from '../ask/policy.js';
import { createApp } from '../app.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { queryDatabase } from '../ask/query.js';
import { rulePlan } from '../ask/plan.js';
import { inventoryAnalysis, financialAnalysis, buildDashboard } from '../analytics/dashboard.js';
import { snapshot } from '../analytics/model.js';
import { AS_OF, DEFAULT_FILTERS, TOPICS } from '../../shared/dashboard-config.js';

const root = mkdtempSync(join(tmpdir(), 'zhiying-storage-'));
const path = join(root, 'operations.sqlite');
seedDatabase(path);
after(() => {
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + '\\zhiying-storage-'));
  repository(path).close();
  rmSync(root, { recursive: true, force: true });
});

test('persisted business documents are linked, demo-labelled and sufficient for the active product', () => {
  const db = openWarehouse(path), summary = catalogSummary({database:path,policy:DEFAULT_POLICY});
  try {
    const active=openWarehouse();
    try { assert.equal(warehouseDigest(db),warehouseDigest(active),'相同种子应生成完全一致的数据文件'); } finally { active.close(); }
    assert.equal(db.prepare("SELECT value FROM metadata WHERE key='is_demo'").get().value, 'true');
    assert.equal(summary.entries.find(e => e.id === 'products').count, 60);
    assert.ok(summary.checks.every(c => c.passed));
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.ok(db.prepare("SELECT COUNT(*) n FROM orders WHERE json_array_length(body,'$.lines')>1").get().n > 15000);
    assert.ok(db.prepare('SELECT COUNT(*) n FROM shipments WHERE qty!=CAST(qty AS INTEGER)').get().n > 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM shipments s JOIN orders o ON o.id=s.order_id WHERE json_extract(o.body,'$.status')='已取消'").get().n, 0);
    assert.ok(db.prepare('SELECT COUNT(*) n FROM expense_entries').get().n > 0);
    assert.equal(db.prepare("SELECT type FROM sqlite_master WHERE name='fact_finance'").get().type, 'view');
  } finally { db.close(); }
  const cancelled=repository(path).createDataset(AS_OF).orders.find(o=>o.status==='已取消'&&o.orderedAt.startsWith('2026-10-20'));
  assert.ok(cancelled);
  assert.equal(repository(path).createDataset('2026-10-20').orders.find(o=>o.id===cancelled.id).status,'有效');
  assert.ok(!snapshot(AS_OF).overdue.some(o=>o.id===cancelled.id));
});

test('initialization never overwrites an existing dataset and SQL rejects invalid inventory writes', () => {
  const before = readFileSync(path);
  assert.throws(() => seedDatabase(path), /不覆盖/);
  assert.deepEqual(readFileSync(path), before);
  assert.ok(readdirSync(root).every(name => !name.endsWith('.tmp')));
  const db = new DatabaseSync(path);
  try {
    assert.throws(() => db.exec('UPDATE inventory_lots SET balance=-1'), /CHECK/);
    assert.throws(() => db.exec('UPDATE inventory_lots SET frozen=physical_balance+1'), /CHECK/);
    assert.throws(() => db.exec("UPDATE shipments SET order_id='nonexistent'"), /FOREIGN KEY/);
    const beforeFinance = db.prepare("SELECT SUM(revenue_cents) revenue,SUM(expense_cents) expense FROM fact_finance").get();
    db.exec('BEGIN; UPDATE fact_sales SET net_revenue_cents=net_revenue_cents*2;');
    const afterFinance = db.prepare("SELECT SUM(revenue_cents) revenue,SUM(expense_cents) expense FROM fact_finance").get();
    assert.equal(afterFinance.revenue, beforeFinance.revenue * 2);
    assert.equal(afterFinance.expense, beforeFinance.expense);
    db.exec('ROLLBACK');
  } finally { db.close(); }
  assert.deepEqual(readFileSync(path), before);
});

test('snapshot SQL and monitor agree for every product and warehouse, including frozen inventory', () => {
  const db = openWarehouse(path), r = repository(path);
  try {
    for (const day of ['2026-10-24', AS_OF]) {
      const values = inventoryAnalysis(day, '全部区域').rows;
      for (const p of r.products) for (const wh of r.warehouses) {
        const stock = db.prepare('SELECT SUM(balance) n FROM inventory_lots WHERE snapshot_date=? AND product_id=? AND warehouse_id=?').get(day,p.id,wh.id).n || 0;
        const row = values.find(v => v.sku === p.id && v.warehouseId === wh.id);
        if(row)assert.equal(row.onHand, stock);
        else assert.equal(stock, 0, '未展示的商品仓库组合不能有可用库存');
      }
    }
    const frozenDay=db.prepare('SELECT snapshot_date FROM inventory_lots WHERE frozen>0 ORDER BY snapshot_date DESC LIMIT 1').get().snapshot_date;
    const frozen=db.prepare('SELECT * FROM inventory_lots WHERE snapshot_date=? AND frozen>0').all(frozenDay);
    assert.ok(frozen.length>0);
    for(const lot of frozen){assert.equal(lot.balance,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM shipments WHERE lot_id=? AND substr(at,1,10)<=?').get(lot.id,frozenDay).n,0);}
    const q=queryDatabase(db,rulePlan('上月华东烘焙黑巧克力块销售额'));
    assert.equal(financialAnalysis({start:'2026-09-01',end:'2026-09-30',region:'华东'},'0104011007').current.sales_amount, q.totals.sales_amount);
  } finally { db.close(); }
});

test('data APIs support monitor filters and linked detail without leaking raw records or unit costs', async () => {
  const store = new RuntimeStore(':memory:');
  const server = createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => { const response = await fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}); assert.equal(response.status,200,url); return response.json(); };
  try {
    for (const url of ['/data/runtime/ask.sqlite','/data/warehouse/operations.sqlite','/@fs/D:/demo/e_platform/data/runtime/ask.sqlite','/.env.local','/server/data/demo.js','/configs/prompts.json']) {
      assert.equal((await fetch(base+url,{method:'HEAD'})).status,403,url);
    }
    const catalogResponse = await fetch(base+'/api/data/catalog'); assert.equal(catalogResponse.status,200);
    const catalog = await catalogResponse.json(); assert.equal(catalog.products.length,60);
    assert.ok(catalog.products.every(p => !('cost' in p) && !('price' in p)));
    const summary = await (await fetch(base+'/api/admin/catalog')).json(); assert.ok(summary.checks.every(c=>c.passed));
    for (const metric of Object.values(TOPICS).flatMap(t=>t.metrics)) {
      const data = await post('/api/analytics/dashboard',{filters:DEFAULT_FILTERS,metric});
      assert.equal(data.view.cards.find(c=>c.id===metric).value,buildDashboard(DEFAULT_FILTERS).cards.find(c=>c.id===metric).value);
      assert.ok(data.trend.length>0);
      assert.doesNotMatch(JSON.stringify(data), /"(?:price|financial_cost_cents|business_cost_cents)":/);
    }
    const filters = {start:'2026-10-01',end:AS_OF,region:'华东'};
    const candidate=repository().createDataset(AS_OF).orders.find(o=>o.warehouseId==='E'&&o.orderedAt.startsWith('2026-10-01')&&o.lines.length>1&&o.status==='有效');
    const order = await post('/api/analytics/detail',{filters,metric:'fulfillment',orderId:candidate.id});
    assert.equal(order.order.lines.length,candidate.lines.length); assert.equal(order.pending,0); assert.ok(order.shipments.length>=2);
    const detail = await post('/api/analytics/detail',{filters,metric:'gross_margin',sku:'0104011007'});
    assert.ok(detail.finance.rows.length>0);
    assert.doesNotMatch(JSON.stringify(detail), /"(?:price|financial_cost_cents|business_cost_cents)":/);
    const bad = await fetch(base+'/api/analytics/dashboard',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filters:{...filters,region:'不存在'},metric:'fulfillment'})});
    assert.equal(bad.status,400);
  } finally { await new Promise(resolve=>server.close(resolve)); store.close(); }
});
