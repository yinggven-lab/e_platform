import {copyWarehouseFixture as seedDatabase} from '../data/test-helpers.js';
import test, { after } from 'node:test';


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { RuntimeStore } from '../ask/runtime-store.js';
import { executeTool, listTools, setToolEnabled, toolConfig } from './index.js';
import { repository } from '../data/repository.js';
import { collectRun, queryDraft, response } from '../agent/test-helpers.js';
import { ruleInterpret } from '../ask/intent.js';
import { catalogSummary, catalogDetail } from '../data/catalog.js';
import { DEFAULT_POLICY, validatePolicy } from '../ask/policy.js';
import { environment } from '../ask/ops-context.js';
import { createApp } from '../app.js';

const directory = mkdtempSync(join(tmpdir(), 'zhiying-tools-')), database = join(directory, 'business.sqlite');
seedDatabase(database);
after(() => { assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + '\\zhiying-tools-')); repository(database).close(); rmSync(directory, { recursive: true, force: true }); });
const example = (store, id) => structuredClone(listTools(store).find(t => t.id === id).testInput);
const toggle = (store, id, enabled) => setToolEnabled(id, { enabled, expectedVersion: toolConfig(id, store).version }, store);

test('each registered tool reads data, validates results and never writes business data', async () => {
  const store = new RuntimeStore(':memory:'), before = readFileSync(database);
  try {
    for (const tool of listTools(store)) {
      assert.ok(tool.name && tool.description && tool.inputSchema && tool.outputSchema);
      const output = await executeTool(tool.id, tool.testInput, { store, database });
      assert.ok((output.checks || output.validation).every(c => c.passed));
      if (output.sources) assert.ok(output.sources.every(s => readFileSync(new URL('../../data/knowledge/' + s.doc, import.meta.url), 'utf8').includes(s.excerpt)));
      if (tool.id==='scan_business_signals') {
        const observed=output.signals.filter(s=>Number.isFinite(s.value));
        assert.ok(output.headline.includes(observed.length+' 项可核对的经营指标中有 '+observed.filter(s=>s.status!=='normal').length+' 项触发预警或异常'));
        assert.ok(output.definitions.every(d=>output.sources.some(s=>s.doc===d.document)));
        for(const table of ['fact_sales','orders','shipments','inventory_lots','daily_stock'])
          assert.ok(output.queryEvidence.some(q=>q.tables.includes(table)&&q.parameterSets.length),table);
      }
    }
    assert.deepEqual(readFileSync(database), before);
  } finally { store.close(); }
});

test('configuration persists, rejects stale writes and changes the evaluation environment', () => {
  const file = join(directory, 'runtime.sqlite');
  let store = new RuntimeStore(file);
  try {
    const before = environment({ provider: 'mock' }, store).fingerprint;
    toggle(store, 'query_database', false);
    assert.notEqual(environment({ provider: 'mock' }, store).fingerprint, before);
    assert.throws(() => setToolEnabled('query_database', { enabled: true, expectedVersion: 'initial' }, store), e => e.code === 'CONFIG_CONFLICT');
    store.close(); store = new RuntimeStore(file);
    assert.equal(toolConfig('query_database', store).enabled, false);
    assert.ok(store.list('audit').some(a => a.action === '更新工具状态'));
    toggle(store, 'query_database', true);
  } finally { store.close(); }
});

test('disabled tools block direct execution and the unified Agent, including changes during composition',async()=>{
 const store=new RuntimeStore(':memory:');try{
  for(const id of ['retrieve_metrics','query_database','analyze_operations']){
   toggle(store,id,false);await assert.rejects(executeTool(id,example(store,id),{store,database}),e=>e.code==='TOOL_DISABLED');
   const q=id==='analyze_operations'?'华东哪些商品缺货':'上月华东销售额';
   const r=await collectRun(q,{store,database,config:{provider:'mock'}});assert.equal(r.answer,undefined);assert.ok(r.run.validationErrors.some(e=>e.capability===id&&e.code==='DISABLED'));toggle(store,id,true);
  }
  let calls=0;const q='上月华东销售额表现怎么样？';
  const r=await collectRun(q,{store,database,config:{provider:'openai-compatible',baseURL:'https://test.invalid',key:'fixture',model:'fixture'},fetchImpl:async()=>{
   if(++calls===1)return response(queryDraft(ruleInterpret(q),q));toggle(store,'query_database',false);return response({paragraphs:[['f0']]});
  }});
  assert.equal(r.answer,undefined);assert.match(r.run.error,/已停用|状态已变化/);
 }finally{store.close();}
});

test('schema, unresolved conditions, permissions, coverage and sensitive inputs are enforced at the tool boundary', async () => {
  const store = new RuntimeStore(':memory:'), base = example(store, 'query_database');
  try {
    await assert.rejects(executeTool('missing', {}, { store }), e => e.code === 'TOOL_NOT_FOUND');
    await assert.rejects(executeTool('query_database', { ...base, sql: 'SELECT * FROM fact_sales' }, { store }), e => e.code === 'INVALID_INPUT' && e.details.length > 0);
    const missing = structuredClone(base); missing.plan.time.start = null;
    await assert.rejects(executeTool('query_database', missing, { store }), e => e.code === 'INVALID_INPUT');
    const range = structuredClone(base); range.plan.time.start = '2020-01-01';
    await assert.rejects(executeTool('query_database', range, { store }), e => e.code === 'DATA_COVERAGE');
    const sensitive = structuredClone(base); sensitive.plan.metrics = ['financial_cost_cents'];
    await assert.rejects(executeTool('query_database', sensitive, { store }), e => e.code === 'INVALID_INPUT');
    const policy = validatePolicy({ regions: ['华南'], groups: ['inventory'] });
    await assert.rejects(executeTool('query_database', base, { store, policy }), e => e.code === 'ACCESS_DENIED');
    await assert.rejects(executeTool('analyze_operations', example(store, 'analyze_operations'), { store, policy }), e => e.code === 'ACCESS_DENIED');
    await assert.rejects(executeTool('retrieve_metrics', example(store, 'retrieve_metrics'), { store, policy }), e => e.code === 'ACCESS_DENIED');
    await assert.rejects(executeTool('retrieve_metrics', { question: '毛利率', metricIds: ['gross_margin'], methods: { sales_cost: 'unsupported' } }, { store }), e => e.code === 'INVALID_INPUT');
  } finally { store.close(); }
});

test('query tool and catalog reflect changed persisted records, with consistent regional totals and snapshot grain', async () => {
  const store = new RuntimeStore(':memory:'), input = example(store, 'query_database'), writer = new DatabaseSync(database);
  try {
    const before = await executeTool('query_database', input, { store, database });
    const row = writer.prepare("SELECT id FROM fact_sales WHERE region='华东' AND date BETWEEN '2026-09-01' AND '2026-09-30' LIMIT 1").get();
    writer.prepare('UPDATE fact_sales SET sales_amount_cents=sales_amount_cents+10000 WHERE id=?').run(row.id);
    const after = await executeTool('query_database', input, { store, database });
    assert.equal(after.totals.sales_amount, before.totals.sales_amount + 100);
    assert.notEqual(after.fingerprint, before.fingerprint);
    const summary = catalogSummary({ database, policy: DEFAULT_POLICY, region: '华东' });
    const sales = summary.entries.find(e => e.id === 'sales');
    const total = writer.prepare("SELECT SUM(sales_amount_cents)/100.0 amount FROM fact_sales WHERE region='华东'").get().amount;
    assert.equal(sales.aggregates.find(a => a.key === 'salesAmount').value, total);
    const stock = summary.entries.find(e => e.id === 'inventory');
    assert.equal(stock.count, writer.prepare("SELECT COUNT(*) n FROM inventory_lots WHERE snapshot_date=? AND warehouse_id IN ('E','E2')").get(summary.asOf).n);
    assert.ok(stock.count < writer.prepare('SELECT COUNT(*) n FROM inventory_lots').get().n);
    writer.prepare('UPDATE fact_sales SET sales_amount_cents=sales_amount_cents-10000 WHERE id=?').run(row.id);
  } finally { writer.close(); store.close(); }
});

test('catalog hides forbidden domains, restricts all rows and avoids costs, raw JSON and internal descriptions', () => {
  const policy = validatePolicy({ regions: ['华东'], groups: ['inventory'] });
  const summary = catalogSummary({ database, policy });
  assert.ok(!summary.entries.some(e => ['sales', 'expenses'].includes(e.id)));
  assert.deepEqual(summary.regions, ['华东']);
  assert.throws(() => catalogDetail('sales', { database, policy }), e => e.status === 403);
  assert.throws(() => catalogSummary({ database, policy, region: '华南' }), e => e.status === 403);
  assert.throws(() => catalogDetail('unknown', { database, policy }), e => e.status === 404);
  assert.throws(() => catalogDetail('orders', { database, policy, page: -1 }), e => e.status === 400);
  for (const entry of summary.entries) {
    const detail = catalogDetail(entry.id, { database, policy });
    if (entry.id !== 'products') assert.ok(detail.rows.every(r => r.region === '华东'));
    assert.ok(detail.rows.length <= 20);
    assert.doesNotMatch(JSON.stringify(detail), /"(?:cost|price|body|financial_cost_cents|business_cost_cents)":|海融业务|演示数据/);
  }
  const first = catalogDetail('orders', { database, policy }), second = catalogDetail('orders', { database, policy, page: 2 });
  assert.equal(new Set([...first.rows, ...second.rows].map(r => r.id)).size, first.rows.length + second.rows.length);
});

test('HTTP controls enforce config and scope, return safe errors and record tool test outcomes', async () => {
  const store = new RuntimeStore(':memory:'), server = createApp({ askOptions: { store, database, config: { provider: 'mock' } } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`, post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const list = await (await fetch(base + '/api/tools')).json(); assert.ok(['query_orders','query_product_supply','query_database','analyze_operations'].every(id=>list.tools.some(t=>t.id===id)));
    for (const t of list.tools) {
      const response = await post(`/api/tools/${t.id}/test`, { input: t.testInput });
      assert.equal(response.status, 200); assert.equal((await response.json()).ok, true);
    }
    const id = 'query_database';
    assert.equal((await post(`/api/tools/${id}/config`, { enabled: false, expectedVersion: 'initial' })).status, 200);
    const disabled = await post(`/api/tools/${id}/test`, { input: example(store, id) });
    assert.equal(disabled.status, 409); assert.equal((await disabled.json()).code, 'TOOL_DISABLED');
    const stream = await (await post('/api/agent/run', { question: '上月华东销售额' })).text();
    assert.match(stream, /已停用/); assert.doesNotMatch(stream, /"status":"SUCCESS"/);
    toggle(store, id, true);
    const forged = await post(`/api/tools/${id}/test`, { input: example(store, id), policy: DEFAULT_POLICY }); assert.equal(forged.status, 400);
    store.put('settings', 'workspace_policy', validatePolicy({ regions: ['华东'], groups: ['inventory'] }));
    assert.equal((await post(`/api/tools/${id}/test`, { input: example(store, id) })).status, 403);
    assert.equal((await fetch(base + '/api/admin/catalog/sales')).status, 403);
    assert.equal((await fetch(base + '/api/admin/catalog/orders?region=华南')).status, 403);
    const summary = await (await fetch(base + '/api/admin/catalog')).json(); assert.equal(summary.scope, '华东');
    assert.equal((await fetch(base + '/api/admin/dataset')).status, 404);
    assert.ok(store.list('audit').some(r => r.action === '运行工具测试' && !r.detail.ok));
    assert.equal((await fetch(base + '/server/tools/index.js')).status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
});
