import { applyAgentEvent } from '../agent/client.js';
import test from "node:test";
import assert from "node:assert/strict";
import {
  snapshot,
  inventoryReview,
  supplyPlan,
  sum,
  receiptETA,
  performance,
  pendingQty,
  shortDate,
} from "../../server/analytics/model.js";
import { createDataset } from "../../server/data/repository.js";
import { DAY, MIN_SHELF_DAYS, dateAt, stamp } from '../../shared/dates.js';

import { analysisAnswer } from "../../server/analytics/answer.js";
import { buildDashboard, fulfillmentAnalysis, metricTrend } from "../../server/analytics/dashboard.js";
import {
  newConversation,
  initialConversations,
  updateConversation,

  CONVERSATION_KEY,
} from "../conversations.js";

const view = snapshot("2026-10-24"), after = snapshot("2026-10-28");
const filters = { start: '2026-10-18', end: '2026-10-24', region: '全部区域' };
const context = { kind: 'dashboard', filters, metric: 'fulfillment', snapshotDate: '2026-10-24' };
test("stock ledger reconciles receipts and dispatches; no future or expired stock is dispatched", () => {
  for (const data of [view.data, after.data]) {
    for (const lot of data.lots) {
      const used = sum(
        data.shipments.filter((s) => s.lotId === lot.id),
        (s) => s.qty,
      );
      assert.equal(lot.qty - used, lot.balance);
      assert.ok(lot.balance >= 0);
    }
    for (const shipment of data.shipments) {
      const lot = data.receipts.find((r) => r.id === shipment.lotId);
      assert.ok(lot.arrivedAt <= shipment.at);
      assert.ok(
        Date.parse(lot.expiresAt) - Date.parse(shipment.at) >=
          MIN_SHELF_DAYS * DAY,
      );
    }
  }
});
test("fulfillment contribution reconciles to percentage point decline and distinct orders", () => {
  const a = fulfillmentAnalysis({...filters,start:'2026-10-01',end:'2026-10-28'}); const { current, previous, attribution: groups } = a;
  assert.ok(current.rate < previous.rate);
  assert.equal(
    sum(groups, (g) => g.current.length),
    current.late.length,
  );
  assert.ok(
    Math.abs(sum(groups, (g) => g.points) - (previous.rate - current.rate)) <
      1e-8,
  );
  for (const g of groups)
    for (const o of g.current) {
      assert.ok(
        after.data.failures.some((f) => f.orderId === o.id && f.sku === g.sku),
      );
    }
});
test("past ETA revisions are not known before their recorded change date", () => {
  const r = view.data.receipts.find((r) => r.revisions.length);
  assert.equal(receiptETA(r,new Date(Date.parse(r.revisions[0].at)-1).toISOString()),r.plannedAt);
  assert.equal(receiptETA(r,r.revisions[0].at),r.revisions[0].to);
});
test("incoming supply cannot be double allocated and late arrivals do not count as timely", () => {
  const sku='0104111002',day='2026-10-24',at=stamp(day);
  const orders=[25,26].map((d,i)=>({id:'HRXC'+(8000+i),warehouseId:'E',status:'有效',orderedAt:stamp('2026-10-20'),dueAt:stamp('2026-10-'+d),lines:[{id:'L'+i,sku,qty:10}]}));
  const receipt={id:'incoming',sku,warehouseId:'E',qty:12,createdAt:at,arrivedAt:null,plannedAt:stamp('2026-10-27'),expiresAt:stamp('2027-03-01'),revisions:[]};
  const data={day,asOf:at,orders,shipments:[],receipts:[receipt],lots:[{id:'now',sku,warehouseId:'E',qty:5,balance:5,frozen:0,expiresAt:stamp('2027-03-01')}]};
  const rows=supplyPlan(data,sku,'E'),allocations=rows.flatMap(r=>r.allocations);
  assert.ok(sum(allocations.filter(a=>a.receiptId==='incoming'),a=>a.qty)<=12);
  assert.equal(rows[0].gap,5);assert.equal(shortDate(rows[0].expectedAt),'10/27');assert.equal(rows[1].expectedAt,null);
  assert.ok(supplyPlan({...data,receipts:[]},sku,'E').every(r=>r.expectedAt===null));
});
test("coverage and projected shortage share demand records but do not double count confirmed demand", () => {
  const day='2026-10-24',sku='0104011001',orders=[],shipments=[];
  for(let i=0;i<28;i++){const due=dateAt(-i,day),id='HRXC'+(9000+i);orders.push({id,warehouseId:'E',status:'有效',dueAt:stamp(due),lines:[{id:id+'-L1',sku,qty:10}]});shipments.push({orderId:id,orderLineId:id+'-L1',sku,qty:10,at:stamp(due)});}
  const data={day,asOf:stamp(day),orders,shipments,lots:[{id:'stock',sku,warehouseId:'E',balance:70,qty:70,frozen:0,cost:100,producedAt:stamp('2026-10-01'),arrivedAt:stamp('2026-10-01'),expiresAt:stamp('2027-03-01')}],receipts:[{id:'next',sku,warehouseId:'E',qty:400,arrivedAt:null,plannedAt:stamp('2026-11-03'),expiresAt:stamp('2027-03-01'),revisions:[]}]};
  const r=inventoryReview(data,sku,'E');
  assert.equal(r.onHand,70);assert.equal(r.demand28,280);assert.equal(r.coverage,7);assert.equal(r.timeline[1].demand,10);assert.equal(r.firstGap.date,'2026-11-01');assert.equal(r.recovery.date,'2026-11-03');assert.equal(r.alert,true);
});
test("risk costs reconcile to deduplicated batch quantities, no loss claim or seasonal false positive", () => {
  assert.ok(
    Math.abs(
      sum(view.inventory, (r) => sum(r.risks, (l) => l.riskQty * l.cost)) -
        view.riskCost,
    ) < 1e-8,
  );
  for (const r of view.inventory)
    for (const l of r.risks)
      assert.ok(l.riskQty >= 0 && l.riskQty <= l.balance);
  assert.equal(view.inventory.find((r) => r.sku === "0104151006").riskCost, 0);
  const answer = analysisAnswer("预计损失多少？", context);
  assert.match(answer.content, /不等于预计损失/);
  assert.match(answer.content, /无法可靠估算损失/);
  assert.deepEqual(answer.definitions.map(d => d.id), ['risk_inventory_cost']);
});
test("risk leaving the rolling window is labelled overdue, not recovered", () => {
  assert.ok(view.overdue.some(o => view.supply.some(r => r.order.id === o.id && r.gap > 0)));
  assert.ok(view.futureRisk.every((r) => r.order.dueAt > view.data.asOf));
  assert.equal(
    view.riskOrders,
    new Set(view.futureRisk.map((r) => r.order.id)).size,
  );
});
test("replenishment clears backlog without rewriting historical late fulfillment or hiding remaining future gap", () => {
  assert.ok(view.overdue.length > 0);
  const recovered=view.overdue.filter(o=>o.lines.every(l=>pendingQty(after.data,o,l)===0));
  assert.ok(recovered.length>0);assert.ok(after.riskOrders>0);
  assert.ok(
    performance(after.data, view.data.day).rate === view.performance.rate,
  );
  assert.ok(after.performance.late.length > 0);
});
test("dashboard period values and ChatBI use the same selected scope", () => {
  const dashboard = buildDashboard(filters);
  const trend = metricTrend(dashboard, 'fulfillment');
  assert.equal(trend.at(-1).end, filters.end);
  const answer = analysisAnswer("淡奶油还能卖几天？", { ...context, metric: 'shortage_skus' });
  assert.equal(answer.context.sku, '0104011001');
  assert.equal(answer.rows.find(r => r.warehouse === '华东仓').coverage, inventoryReview(view.data,'0104011001','E').coverage);
  assert.equal(answer.asOf, '2026-10-24');
});
test("all routes retain explicit follow-up references on the answer, without a browser-wide active task", () => {
  for (const route of ['ask','demo-order','product-supply']) {
    const context={kind:'agent',runId:'r1',taskId:'t1'};
    const s=applyAgentEvent(newConversation(),'t','final',{route,status:'SUCCESS',finalReply:'查询完成',presentation:{answer:{context},context}},'2026-11-02');
    assert.deepEqual(s.messages[0].answer.context,context);assert.equal(Object.hasOwn(s,'analysisContext'),false);
    assert.equal(Object.hasOwn(s,'demoOrderContext'),false);
  }
});

test("checked query facts stay isolated by conversation", () => {
  const first = newConversation(),
    second = newConversation();
  let state = { activeId: second.id, sessions: [first, second] };
  const apply = (event, data) =>
    (state = updateConversation(state, first.id, (s) =>
      applyAgentEvent(s, "turn", event, data, "2026-10-24T12:00:00Z"),
    ));
  apply("run",{id:"run-proof"});apply("step",{stepId:"s01",name:"query_orders",status:"RUNNING"});apply("step",{stepId:"s01",name:"query_orders",status:"OK"});
  apply("final",{id:"run-proof",route:"demo-order",status:"SUCCESS",finalReply:"已查到订单",presentation:{answer:{orders:[{orderId:"HRXC001"}]},context:{kind:"agent",runId:"run-proof"}}});apply("done",{durationMs:22});
  assert.equal(state.sessions[0].messages.length, 1);
  assert.equal(state.sessions[0].messages[0].content, "已查到订单");
  assert.equal(state.sessions[0].messages[0].answer.orders[0].orderId, "HRXC001");
  assert.equal(state.sessions[1].messages.length, 0);
  assert.equal(state.activeId, second.id);
  const restored = initialConversations({
    getItem: (key) => (key === CONVERSATION_KEY ? JSON.stringify(state) : null),
  });
  assert.equal(restored.sessions[0].messages[0].runId, "run-proof");
  assert.equal(restored.sessions[0].messages[0].answer.orders[0].orderId, "HRXC001");
});
test("refresh preserves the question without publishing unfinished answers or service errors", () => {
  const s = newConversation();
  s.busy = true;
  s.messages = [
    { id: "q", role: "user", content: "查一下库存" },
    { id: "m", role: "assistant", content: "部分回复", streaming: true },
    { id: "e", role: "assistant", content: "故障", kind: "error" },
  ];
  const state = initialConversations({
    getItem: () => JSON.stringify({ activeId: s.id, sessions: [s] }),
  });
  assert.equal(state.sessions[0].busy, false);
  assert.deepEqual(state.sessions[0].messages,[s.messages[0]]);
});

test("warehouse scope and global follow-ups do not leak previous product filters", () => {
  const south = analysisAnswer("华南仓履约率为什么下降？", context);
  assert.match(south.content,new RegExp('履约率为 '+Number(fulfillmentAnalysis({...filters,region:'华南'}).current.rate.toFixed(1))+'%'));
  const loss = analysisAnswer("华南仓预计损失多少？", context);
  assert.equal(loss.context.filters.region,'华南');assert.match(loss.content,/不等于预计损失/);
  const global = analysisAnswer("整体履约率为什么下降？", { ...context, metric: 'shortage_skus', sku: '0104011001', warehouseId: 'E' });
  assert.equal(global.context.sku, undefined); assert.equal(global.context.warehouseId, undefined);
  assert.equal(global.rows.length, fulfillmentAnalysis(filters).attribution.length);
});
