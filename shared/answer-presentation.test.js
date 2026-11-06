import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSupplyRisk } from './supply-risk.js';
import { analysisAnswer, analysisScopeIssue } from '../server/analytics/answer.js';
import { inventoryAnalysis, DEFAULT_FILTERS, financialAnalysis } from '../server/analytics/dashboard.js';
import { presentQueryResult } from './answer-presentation.js';
import { createDataset } from '../server/data/repository.js';
import { inventoryReview } from '../server/analytics/model.js';
import { readFileSync } from 'node:fs';

const context = { kind: 'dashboard', metric: 'shortage_skus', filters: DEFAULT_FILTERS, snapshotDate: '2026-10-24' };
const sample = timeline => ({ product: { leadDays: 5 }, timeline });
const order = (date, gap, need = gap) => ({ order: { id: date, dueAt: date + 'T18:00:00+08:00' }, gap, need });
test('daily balance and displayed shortage refer to the same date, not a later peak', () => {
  const r = assessSupplyRisk(sample([{ date: '2026-10-30', stock: 20 }, { date: '2026-11-01', stock: -5 }, { date: '2026-11-02', stock: -40 }]), [], '2026-10-30');
  assert.deepEqual(r.risk.primaryGap, { date: '2026-11-01', quantity: 5 });
  assert.deepEqual(r.peakGap, { date: '2026-11-02', quantity: 40 });
});
test('distant confirmed orders cannot create a zero-gap warning inside a shorter monitor window', () => {
  const r = assessSupplyRisk(sample([{ date: '2026-10-30', stock: 20 }, { date: '2026-11-06', stock: 0 }]), [order('2026-11-15', 10)], '2026-10-30');
  assert.equal(r.risk, null); assert.equal(r.affected.length, 0); assert.equal(r.maxGap, 0);
});
test('urgency follows replenishment time, not whether demand is already an order', () => {
  const imminent = assessSupplyRisk(sample([{ date: '2026-10-31', stock: -10 }]), [], '2026-10-30');
  const futureOrder = assessSupplyRisk(sample([{ date: '2026-11-06', stock: -10 }]), [order('2026-11-06', 10)], '2026-10-30');
  assert.equal(imminent.risk.type, 'forecast'); assert.equal(imminent.severity, 2);
  assert.equal(futureOrder.risk.type, 'order'); assert.equal(futureOrder.severity, 1);
});
test('order gap uses allocated supply and order demand, with no extra forecast shortage added', () => {
  const r = assessSupplyRisk(sample([{ date: '2026-11-01', stock: -35 }]), [order('2026-11-01', 10, 40), order('2026-11-01', 5, 20)], '2026-10-30');
  assert.deepEqual(r.risk.primaryGap, { date: '2026-11-01', quantity: 15, demand: 60, supply: 45 });
  assert.equal(r.risk.forecastGap.quantity, 35);
});
test('risk cards reconcile to dashboard stock, counts, risk dates and warehouse context', () => {
  const a = analysisAnswer('哪些商品缺货？', context), source = inventoryAnalysis('2026-10-24');
  assert.equal(a.riskCards.length, source.shortages.length);
  assert.match(a.content, new RegExp(`${new Set(source.shortages.map(r => r.sku)).size} 款缺货风险商品`));
  for (const card of a.riskCards) {
    const row = source.shortages.find(r => r.id === card.id);
    assert.equal(card.stock, row.onHand); assert.deepEqual(card.gap, row.risk.primaryGap);
    assert.equal(card.selection.warehouseId, row.warehouseId);
    assert.equal(card.selection.snapshotDate, '2026-10-24');
  }
  assert.equal(a.rows.length, 0); // No duplicate table beneath the same cards.
  assert.doesNotMatch(a.content + JSON.stringify(a.definitions) + JSON.stringify(a.rules), /ABC|可供/);
  assert.ok(a.definitions.some(d => d.id === 'coverage_days'));
  assert.ok(a.definitions.some(d => d.id === 'order_gap_qty'));
  assert.ok(a.definitions.some(d => d.id === 'supply_gap_qty'));
});
test('coverage and loss questions answer their own subject, not inherited fulfillment or shortage summaries', () => {
  const a = analysisAnswer('淡奶油还能卖几天？', context);
  const shortest = Math.min(...a.rows.map(r => r.coverage).filter(v => v != null));
  assert.match(a.content,new RegExp('覆盖.*'+Number(shortest.toFixed(1))+' 天')); assert.equal(a.rows.find(r=>r.warehouse==='华东仓').coverage,inventoryReview(createDataset('2026-10-24'),'0104011001','E').coverage);
  const loss = analysisAnswer('预计损失多少？', { ...context, metric: 'fulfillment' });
  assert.match(loss.content, /无法可靠估算损失/); assert.doesNotMatch(loss.content, /履约率/);
});
test('formulas are discoverable only when relevant; asking for the method opens it without repeating risk cards', () => {
  for (const q of ['缺口量如何计算？', '库存覆盖天数如何计算？', '为什么紧急？', '怎么判断缺货？']) {
    assert.equal(analysisScopeIssue(q), null);
    const a = analysisAnswer(q, context);
    assert.equal(a.explanationOpen, true); assert.equal(a.riskCards.length, 0); assert.equal(a.rows.length, 0);
  }
  const coverage = analysisAnswer('库存覆盖天数如何计算？', context);
  assert.deepEqual(coverage.definitions.map(d => d.id), ['coverage_days', 'on_hand']);
});
test('an overall metric keeps underlying records in evidence; asking for details shows those same records',()=>{
  const c={...context,metric:'average_cycle'};
  const overall=analysisAnswer('平均履约周期表现如何？',c),detail=analysisAnswer('查看平均履约周期明细',c);
  assert.ok(overall.rows.length>0);assert.equal(overall.rowsPurpose,'evidence');
  assert.equal(detail.rowsPurpose,'result');assert.deepEqual(detail.rows,overall.rows);
});
test('simple query puts calculated values in the answer and does not repeat formula boilerplate or totals cards', () => {
  const a = presentQueryResult({ rows: [{ expense_ratio: 12.5 }], totals: { expense_ratio: 12.5 }, columns: [{ key: 'expense_ratio', label: '费用率', type: 'number', unit: '%' }] }, { metrics: ['expense_ratio'], dimensions: [], methods: {} });
  assert.equal(a.content, '费用率为 12.5%。'); assert.equal(a.hideTotals, true);
  assert.equal(a.definitions[0].id, 'expense_ratio'); assert.equal(a.explanationOpen, false);
});
test('asking for one financial metric does not add unrelated metrics to summary and definitions', () => {
  const a = analysisAnswer('查看净销售收入', { ...context, metric: 'net_revenue' });
  const source = financialAnalysis(DEFAULT_FILTERS);
  assert.ok(Math.abs(a.rows.reduce((n,r)=>n+r.revenue,0)-source.current.net_revenue)<0.000001);
  assert.doesNotMatch(a.content, /毛利/); assert.deepEqual(a.definitions.map(d => d.id), ['net_revenue']);
});
test('daily inventory evidence reconciles after demand, arrivals and expiry without double subtracting backlog', () => {
  for (const day of ['2026-10-24', '2026-10-28']) for (const sku of ['0104011001', '0104111002', '0104121003']) {
    const r = inventoryReview(createDataset(day), sku, 'E');
    for (const t of r.timeline) assert.ok(Math.abs(t.opening + t.incoming - t.demand - t.excluded - t.stock) <= .051);
    if (r.recovery) assert.ok(r.timeline.filter(t => t.date >= r.recovery.date).every(t => t.stock >= 0));
  }
});
test('time questions answer the confirmed supply date first and preserve the selected warehouse', () => {
  const source=inventoryAnalysis('2026-10-28').shortages.find(r=>r.affected.some(o=>o.expectedAt));
  assert.ok(source,'至少有一组订单缺口对应已确认来货');
  const a=analysisAnswer('补货预计何时能覆盖订单？',{...context,snapshotDate:'2026-10-28',sku:source.sku,warehouseId:source.warehouseId});
  assert.match(a.content,/预计|仍未覆盖|尚无/);assert.equal(a.context.warehouseId,source.warehouseId);
  assert.ok(!Object.hasOwn(a,'suggestions'),'后续建议由发布层按已执行结果生成');
});
test('all user questions share the Agent endpoint without client-side intent rules',()=>{
 const code=readFileSync(new URL('../src/useConversations.js',import.meta.url),'utf8');
 assert.ok(code.includes("'/api/agent/run'"));assert.doesNotMatch(code,/routeMessage|workflowHint|destination/);
});
