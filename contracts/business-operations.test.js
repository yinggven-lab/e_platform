import assert from 'node:assert/strict';
import test from 'node:test';
import Ajv from 'ajv';
import { operationContracts, taskDraftSchema } from './business-operations.js';

const ajv = new Ajv({ strict: true });
const acceptsTask = ajv.compile(taskDraftSchema);
const acceptsResult = Object.fromEntries(Object.entries(operationContracts)
  .map(([id, contract]) => [id, ajv.compile(contract.result)]));

test('the three operations preserve user scope and unmatched requests without granting tool calls', () => {
  const supply = {
    taskId: 's', request: '查滑动地区原料B的未占用库存', operation: 'product_supply',
    arguments: { products: ['原料B'], quantities: ['unreserved'], region: '滑动地区' },
    evidence: [{ field: 'region', source: 'user', quote: '滑动地区' }],
  };
  assert.ok(acceptsTask(supply));
  assert.ok(!acceptsTask({ ...supply, calls: ['query_database'] }));
  const rule = { taskId: 'r', request: '预留货能转售吗', operation: 'explain_rule', arguments: { topic: '订单占用与转售' } };
  assert.ok(acceptsTask(rule));
  const ranking = { taskId: 'c', request: '上月华东哪个类目的毛利率下降最多', operation: 'compare_category_margin', arguments: { period: '上月', region: '华东' } };
  assert.ok(acceptsTask(ranking));
  assert.ok(!acceptsTask({ ...ranking, arguments: { ...ranking.arguments, warehouse: '华东仓' } }));
  assert.ok(acceptsTask({ taskId: 'u', request: '预测下月利润', operation: null, issue: 'no_capability', reason: '缺少利润预测能力' }));
});

test('rule evidence and unavailable ranking results have distinct output contracts', () => {
  assert.ok(acceptsResult.explain_rule({ claims: [], sources: [], uncovered: ['缺少解除占用的授权制度'] }));
  assert.ok(!acceptsResult.explain_rule({ claims: [{ statement: '可以转售', sourceIds: [] }], sources: [], uncovered: [] }));
  const scope = { current: { start: '2026-09-01', end: '2026-09-30' }, previous: null, region: '华东', sales_cost: 'actual' };
  const unavailable = { scope, rows: [], outcome: 'no_comparable', leaders: [], evidenceRefs: ['coverage'] };
  assert.ok(acceptsResult.compare_category_margin(unavailable));
  assert.ok(!acceptsResult.compare_category_margin({ ...unavailable, leaders: ['奶油'] }));
});
