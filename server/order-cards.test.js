import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOrderCards } from './order-cards.js';

const now = new Date('2026-10-22T04:00:00Z');
const line = { shipment_status: 'PREPARING', product_name: '测试商品', ordered_qty: 10, unit_name: '箱', warehouse_code: 'SH' };
const order = { order_no: 'TEST-ORDER', query_status: 'FOUND', order_status: 'ACTIVE', lines: [line],
  order_shipment_progress: 'PREPARING', fulfillment_state: 'WAITING_WITHIN_24H', t1_status: 'WITHIN_24H',
  ordered_at: '2026-10-21 10:00:00', allocated_at: '2026-10-21 13:00:00' };
const card = (changes = {}, limitations = []) => buildOrderCards({ orders: [{ ...order, ...changes }], limitations }, now)[0];

test('normal preparation has five real stages and no invented shipping or arrival time', () => {
  const value = card();
  assert.deepEqual(value.steps.map(step => step.state), ['complete', 'complete', 'current', 'pending', 'pending']);
  assert.equal(value.steps[1].label, '已成功分配');
  assert.equal(value.steps[4].label, '已送达');
  assert.equal(value.steps[1].time, '2026-10-21 13:00');
  assert.equal(value.steps[3].time, null);
  assert.equal(value.steps[4].time, null);
  assert.match(value.note, /分配成功后 24 小时内/);
});

test('overdue, invalid allocation and cancelled orders never claim normal elapsed time', () => {
  assert.match(card({ t1_status: 'OVER_24H' }).note, /已超过/);
  const invalid = card({ t1_status: 'ALLOCATION_TIME_INVALID', allocated_at: '2026-10-23 09:00:00',
    fulfillment_state: 'RESERVED_WAITING_SHIP' }, [{ scope: { order_no: 'TEST-ORDER' }, affects: ['allocation_sla'] }]);
  assert.equal(invalid.steps[1].time, null);
  assert.equal(invalid.status, '仓库备货中');
  assert.ok(!invalid.note.includes('仍在'));
  const cancelled = card({ order_status: 'CANCELLED' });
  assert.equal(cancelled.note, null);
  assert.equal(cancelled.status, '订单已取消');
  assert.ok(cancelled.steps.every(step => step.state !== 'current'));
});

test('delivery requires whole-order confirmed stage; partial shipments stay partial', () => {
  const delivered = card({ order_shipment_progress: 'SIGNED', t1_status: 'NOT_APPLICABLE',
    lines: [{ ...line, shipment_status: 'SIGNED', shipped_at: '2026-10-21 16:00:00', delivered_at: '2026-10-22 09:00:00' }] });
  assert.equal(delivered.status, '已送达');
  assert.ok(delivered.steps.every(step => step.state === 'complete'));
  assert.equal(delivered.steps[4].time, '2026-10-22 09:00');
  assert.equal(delivered.note, null);
  const partial = card({ order_shipment_progress: 'PARTIALLY_SHIPPED', t1_status: 'NOT_APPLICABLE',
    lines: [{ ...line, shipment_status: 'SIGNED' }, line] });
  assert.equal(partial.steps[3].label, '部分发货');
  assert.equal(partial.steps[3].state, 'current');
  assert.equal(partial.steps[4].state, 'pending');
  assert.equal(partial.steps.filter(step => step.state === 'current').length, 1);
});

test('unknown or conflicting progress never completes unverified milestones', () => {
  const value = card({ order_shipment_progress: 'UNKNOWN', t1_status: 'NOT_APPLICABLE' });
  assert.deepEqual(value.steps.map(step => step.state), ['complete', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(value.status, '履约进度待核实');
  assert.deepEqual(buildOrderCards({ orders: [{ order_no: 'MISSING', query_status: 'NOT_FOUND' }], limitations: [] }), []);
});
