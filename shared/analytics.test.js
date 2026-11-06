import {copyWarehouseFixture as seedDatabase, salesAmount, sourceScalar} from '../server/data/test-helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildDashboard, classifyABC, DEFAULT_FILTERS, inventoryAnalysis, financialAnalysis, fulfillmentAnalysis, metricTrend, metricRows, previousPeriod, turnover, validFilters } from '../server/analytics/dashboard.js';
import { analysisAnswer, safeDashboardContext } from '../server/analytics/answer.js';
import { salesRecords, salesTotals } from '../server/analytics/sales.js';
import { createDataset, products } from '../server/data/repository.js';
import { DAY, START } from './dates.js';
import { inventoryReview, sum, performance } from '../server/analytics/model.js';
import { openWarehouse } from '../server/data/database.js';
import { queryDatabase } from '../server/ask/query.js';
import { rulePlan } from '../server/ask/plan.js';
import { metrics } from './metrics.js';

const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-7, `${message || ''}: ${a} != ${b}`);
test('sales recognition consumes the same actual outbound quantities and matching batch cost; credit is applied once', () => {
  const data = createDataset('2026-10-28'), rows = salesRecords();
  assert.equal(rows.filter(r => r.type === '发货确认').length, data.shipments.length);
  const sales=new Map(rows.filter(r=>r.type==='发货确认').map(r=>[r.shipmentId,r])),batches=new Map(data.receipts.map(r=>[r.id,r]));
  for (const s of data.shipments) {
    const r=sales.get(s.id);
    assert.equal(r.qty, s.qty); assert.equal(r.orderId, s.orderId);
    assert.equal(r.financial_cost_cents, Math.round(Math.round(batches.get(s.lotId).cost*100)*s.qty));
  }
  const credits = rows.filter(r => r.type === '售后折让');
  assert.ok(credits.length>500);for(const credit of credits){assert.equal(credit.qty,0);assert.equal(credit.financial_cost_cents,0);assert.ok(credit.net_revenue_cents<0);}
  assert.equal(credits.length,sourceScalar('SELECT COUNT(*) FROM sales_adjustments'));
});
test('SQL, dashboard and ChatBI reconcile revenue and gross margin for the same date and region', () => {
  const path = mkdtempSync(join(tmpdir(), 'monitor-ledger-'));
  try {
    const file = join(path, 'demo.sqlite'); seedDatabase(file); const db = openWarehouse(file);
    for (const region of ['华东', '华南', '华北', '西南', '全部区域']) {
      const filters = { ...DEFAULT_FILTERS, region }, dashboard = buildDashboard(filters);
      const p = rulePlan('2026-10-22至2026-10-28净销售收入和毛利额和毛利率');
      p.filters.region = region === '全部区域' ? null : region;
      const result = queryDatabase(db, p);
      for (const id of ['net_revenue', 'gross_profit', 'gross_margin']) close(result.totals[id], dashboard.finance.current[id], id);
      const answer = analysisAnswer('毛利变化来自哪些商品？', { kind: 'dashboard', metric: 'gross_margin', filters });
      close(sum(answer.rows, r => r.revenue), dashboard.finance.current.net_revenue);
      assert.equal(answer.context.filters.region, region);
      const inventory = queryDatabase(db, rulePlan(`当前${region === '全部区域' ? '' : region}库存`));
      close(inventory.totals.on_hand, dashboard.inventory.onHand);
    }
    db.close();
  } finally { assert.ok(path.startsWith(join(tmpdir(), 'monitor-ledger-'))); rmSync(path, { recursive: true, force: true }); }
});
test('margin uses net income, rejects non-positive income and missing costs, and does not average row ratios', () => {
  const rows = [{ net_revenue_cents: 10000, financial_cost_cents: 8000, qty: 1 }, { net_revenue_cents: 90000, financial_cost_cents: 45000, qty: 10 }];
  close(salesTotals(rows).gross_margin, 47);
  assert.equal(salesTotals([{ net_revenue_cents: -100, financial_cost_cents: 0 }]).gross_margin, null);
  assert.equal(salesTotals([{ net_revenue_cents: 100, financial_cost_cents: null }]).gross_margin, null);
  assert.equal(salesTotals([{ net_revenue_cents: 100, financial_cost_cents: null }]).gross_profit, null);
});
test('product contributions and price/cost/quantity decomposition reconcile, including credits', () => {
  for (const region of ['全部区域', '华东', '华南']) {
    const a = financialAnalysis({ start: '2026-10-18', end: '2026-10-24', region });
    close(sum(a.groups, g => g.contribution), a.current.gross_margin - a.previous.gross_margin);
    close(sum(a.groups, g => g.rateEffect + g.mixEffect + g.nonComparableEffect), a.current.gross_margin - a.previous.gross_margin);
    for (const g of a.groups.filter(g => g.current.gross_margin == null || g.previous.gross_margin == null)) {
      assert.equal(g.rateEffect, null); assert.equal(g.mixEffect, null);
      close(g.nonComparableEffect, g.contribution);
    }
    for (const g of a.groups.filter(g => g.priceEffect != null)) close(g.priceEffect + g.costEffect + g.volumeEffect, g.current.gross_profit - g.previous.gross_profit);
  }
});
test('ABC uses complete previous three months and stable monthly boundary assignments; no-history remains unclassified', () => {
  const a = classifyABC('2026-10-01'), b = classifyABC('2026-10-28');
  assert.equal(a.start, '2026-07-01'); assert.equal(a.end, '2026-09-30');
  assert.deepEqual(a.rows, b.rows);
  assert.equal(classifyABC('2026-07-01').rows.find(r => r.id === '0104141059').abc, '未分级');
  close(sum(a.rows, r => r.share), 1);
  for (const [i, r] of a.rows.entries()) if (r.abc !== '未分级') {
    const before = i ? a.rows[i - 1].cumulative : 0;
    assert.equal(r.abc, before < .8 ? 'A' : before < .95 ? 'B' : 'C');
  }
  assert.ok(classifyABC('2025-01-01').rows.every(r => r.abc === '未分级'));
  assert.ok(sum(classifyABC('2026-10-28','华南').rows,r=>r.revenue)<sum(a.rows,r=>r.revenue));
});
test('half-life warning is strictly greater than half and independent of incoming date and sell-through', () => {
  const start = '2026-09-01T00:00:00+08:00';
  const sample = t => ({ day: new Date(t).toISOString().slice(0, 10), asOf: new Date(t).toISOString(), orders: [], receipts: [], shipments: [], lots: [{ id: 'boundary', sku: '0104011001', warehouseId: 'E', balance: 10, qty: 10, cost: 190, producedAt: start, expiresAt: '2026-11-01T00:00:00+08:00', arrivedAt: '2026-09-30T00:00:00+08:00' }] });
  const mid = (Date.parse(start) + Date.parse('2026-11-01T00:00:00+08:00')) / 2;
  assert.equal(inventoryReview(sample(mid), '0104011001', 'E').risks[0].halfLife, false);
  assert.equal(inventoryReview(sample(mid + 1), '0104011001', 'E').risks[0].halfLife, true);
  const data = sample(mid + DAY); data.lots[0].producedAt = null;
  assert.equal(inventoryReview(data, '0104011001', 'E').risks[0].lifeRatio, null);
  for (const l of createDataset('2026-10-28').lots) assert.ok(l.producedAt <= l.arrivedAt && l.producedAt < l.expiresAt);
});
test('inventory follows the selected end date and all four regional totals reconcile', () => {
  const a = buildDashboard(DEFAULT_FILTERS), b = buildDashboard({ ...DEFAULT_FILTERS, start: '2026-09-01', end: '2026-09-30' });
  assert.equal(b.asOf,'2026-09-30');
  close(b.inventory.onHand,inventoryAnalysis('2026-09-30').onHand);assert.equal(b.inventory.abc.version,'2026-09');
  assert.notEqual(a.finance.current.net_revenue, b.finance.current.net_revenue);
  const regions=['华东','华南','华北','西南'].map(region=>buildDashboard({...DEFAULT_FILTERS,region}));
  close(sum(regions,r=>r.finance.current.net_revenue),a.finance.current.net_revenue);
  close(sum(regions,r=>r.inventory.halfCost),a.inventory.halfCost);
});
test('fulfillment denominator, completed cycle and overdue backlog keep separate meanings; later dispatch does not repair history', () => {
  const f = { start: '2026-10-18', end: '2026-10-24', region: '全部区域' }, a = fulfillmentAnalysis(f);
  const completed = a.current.completed;
  close(a.current.averageCycle, sum(completed, c => (Date.parse(c.at) - Date.parse(c.order.orderedAt)) / DAY) / completed.length);
  assert.ok(completed.length < a.current.total); assert.ok(a.overdue.length > 0);
  const after = performance(createDataset('2026-10-28'), f.end, f.start);
  assert.equal(a.current.rate, after.rate);
  close(sum(a.attribution, g => g.points), a.previous.rate - a.current.rate);
  const noOrders = performance({ ...createDataset('2026-10-24'), orders: [] }, f.end, f.start);
  assert.equal(noOrders.rate, null); assert.equal(noOrders.averageCycle, null);
});
test('A class gaps are flagged; severity outranks ABC and no-history cannot bypass demand checks', () => {
  const a = inventoryAnalysis('2026-10-24');
  assert.ok(a.shortages.some(r => r.abc === 'A' && r.alert));
  assert.ok(a.rows[0].severity === 2);
  const data = structuredClone(createDataset('2026-10-24'));
  data.lots = data.lots.filter(r => r.sku !== '0104151006');
  data.receipts = data.receipts.filter(r => r.sku !== '0104151006');
  assert.equal(inventoryReview(data, '0104151006', 'E').alert, true);
});
test('trend points use aligned previous periods; historical stock drill and follow-up use the actual point date', () => {
  const view = buildDashboard(DEFAULT_FILTERS), trend = metricTrend(view, 'gross_margin');
  close(trend[0].before, financialAnalysis({ ...DEFAULT_FILTERS, start: '2026-10-15', end: '2026-10-15' }).current.gross_margin);
  const point = { start: '2026-10-24', end: '2026-10-24' };
  const rows = metricRows(view, 'half_life_cost', point);
  const answer = analysisAnswer('过半效期库存的明细是什么？', { kind: 'dashboard', metric: 'half_life_cost', filters: DEFAULT_FILTERS, snapshotDate: point.end });
  close(sum(rows, r => r.value), sum(answer.rows, r => r.value));
  assert.equal(answer.asOf, point.end);
  const cycle = metricTrend(view, 'turnover_days').at(-1);
  close(cycle.value, turnover({ ...DEFAULT_FILTERS, start: cycle.start, end: cycle.end }).value);
});
test('metric records have uniform plain-language fields and input scopes reject invalid dates or forged context', () => {
  for (const m of Object.values(metrics)) {
    for (const key of ['id', 'name', 'businessDefinition', 'formula', 'constraints', 'unit', 'dimensions', 'source', 'refresh', 'version', 'timeMode']) assert.ok(m[key], `${m.id}.${key}`);
    assert.doesNotMatch(m.formula, /SUM\(|_cents/);
  }
  assert.equal(validFilters({ ...DEFAULT_FILTERS, start: '2026-02-30' }), false);
  assert.equal(safeDashboardContext({ kind: 'dashboard', metric: 'raw_cost', filters: DEFAULT_FILTERS }), null);
  assert.equal(previousPeriod({ ...DEFAULT_FILTERS, start: START }), null);
});
