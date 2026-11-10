import assert from 'node:assert/strict';
import test from 'node:test';
import { previousPeriod } from '../../shared/dashboard-config.js';
import { buildDashboard, metricTrend } from '../analytics/dashboard.js';
import { executeTool } from '../tools/index.js';
import { RuntimeStore } from './runtime-store.js';
import { openWarehouse } from '../data/database.js';
import { emptyPlan, SEMANTIC_VERSION } from './catalog.js';
import { evaluationCases } from './case-library.js';
import { rubricScopeMismatch } from './business-judge.js';
import { contextPlan } from './intent.js';
import { analysisAnswer } from '../analytics/answer.js';

test('comparison windows preserve calendar months or actual days and require full source coverage', () => {
  const previous = (start, end, grain) => previousPeriod({ start, end }, grain);
  assert.deepEqual(previous('2025-01-01','2025-01-31'), { start:'2024-12-01', end:'2024-12-31', days:31 });
  assert.deepEqual(previous('2026-01-01','2026-03-31'), { start:'2025-10-01', end:'2025-12-31', days:92 });
  assert.deepEqual(previous('2026-10-01','2026-10-28'), { start:'2026-09-03', end:'2026-09-30', days:28 });
  assert.equal(previous('2026-10-01','2026-10-28','month'), null);
  assert.equal(previous('2024-11-01','2024-11-30'), null);
});

test('September sales, finance, dashboard trend and diagnosis all reconcile to the full August ledger', async t => {
  const store = new RuntimeStore(':memory:'), db = openWarehouse();
  t.after(() => { store.close(); db.close(); });
  const time = { start:'2026-09-01', end:'2026-09-30' }, region = '华东';
  const prior = { start:'2026-08-01', end:'2026-08-31' };
  const sql = db.prepare('SELECT SUM(net_revenue_cents) revenue, 100.0*(SUM(net_revenue_cents)-SUM(financial_cost_cents))/SUM(net_revenue_cents) margin FROM fact_sales WHERE region=? AND date BETWEEN ? AND ?');
  const expected = sql.get(region, prior.start, prior.end);
  for (const [domain, metric] of [['sales','net_revenue'], ['finance','revenue']]) {
    const plan = { ...emptyPlan(), domain, metrics:[metric], time, filters:{ ...emptyPlan().filters, region }, intent:'performance' };
    const result = await executeTool('query_database', { plan }, { store });
    assert.deepEqual(result.comparisonPeriod, prior);
    assert.equal(Math.round(result.previousTotals[metric]*100), expected.revenue);
  }
  const dashboard = buildDashboard({ ...time, region });
  assert.equal(dashboard.previous.days, 31);
  assert.equal(Math.round(dashboard.finance.previous.net_revenue*100), expected.revenue);
  const trend = metricTrend(dashboard,'net_revenue');
  assert.equal(trend[0].beforeStart, prior.start);
  assert.equal(trend.at(-1).beforeEnd, prior.end);
  assert.equal(trend.at(-1).end, null);
  assert.equal(trend.at(-1).value, null);
  assert.equal(trend.reduce((sum, p) => sum + Math.round(p.before*100), 0), expected.revenue);
  const diagnosis = await executeTool('explain_margin_change', { scope:{ ...time, region, product:null, product_line:null, sales_cost:'actual' } }, { store });
  const rate = diagnosis.comparisons.find(c => c.metric === 'gross_margin');
  assert.deepEqual(rate.comparisonPeriod, prior);
  assert.ok(Math.abs(rate.previous-expected.margin)<1e-8);
});

test('ABC warehouse requests stop at the tool boundary, while SKU display keeps the regional class', async t => {
  const store = new RuntimeStore(':memory:');
  t.after(() => store.close());
  const run = (warehouse, product = null) => {
    const plan = { ...emptyPlan(), domain:'operations', metrics:['shortage_skus'], time:{ start:'2026-10-28', end:'2026-10-28' },
      filters:{ ...emptyPlan().filters, region:'华东', warehouse, product }, analysis:{ metric:'shortage_skus', focus:'result', subject:'abc' } };
    return executeTool('analyze_operations', { question:'列出商品的ABC分类', plan }, { store });
  };
  await assert.rejects(run('E'), e => e.code === 'INVALID_INPUT' && /单仓分类/.test(e.message));
  const all = await run(null), single = await run(null,'0104111002');
  assert.equal(single.rows.length, 1);
  assert.deepEqual(single.rows[0], all.rows.find(r => r.name === single.rows[0].name));
  assert.ok(single.content.includes(single.rows[0].name));
});

test('historical dashboard questions keep the selected end date, including when no separate point was clicked', () => {
  const context = { kind:'dashboard', metric:'half_life_cost', filters:{ start:'2026-09-01', end:'2026-09-30', region:'华东' } };
  assert.deepEqual(contextPlan(context).time, { start:'2026-09-30', end:'2026-09-30' });
  const answer = analysisAnswer('查看过半效期库存', context, { focus:'result', subject:'standard' });
  assert.equal(answer.asOf, '2026-09-30');
  assert.equal(contextPlan({ ...context, snapshotDate:'2026-09-23' }).time.end, '2026-09-23');
});

test('only the confirmed references to the old full-month baseline require review on the new engine', () => {
  const affected = ['R08','R09','R12'];
  const confirmed = evaluationCases().filter(c => c.rubric);
  assert.deepEqual(confirmed.filter(c => c.rubric.scope.semanticVersion).map(c => c.id), affected);
  for (const { id, rubric } of confirmed) {
    const s = rubric.scope;
    const env = { dataVersion:s.dataVersion, warehouseHash:s.dataHash, defaults:{ values:s.defaults },
      semanticVersion:SEMANTIC_VERSION, policy:{ regions:null, groups:['finance','inventory','fulfillment'] } };
    if (affected.includes(id)) assert.match(rubricScopeMismatch(rubric,env), /基期/);
    else assert.equal(rubricScopeMismatch(rubric,env), null);
  }
});
