import { SEMANTIC_VERSION } from '../../shared/metrics.js';
import { resolveSemantics } from '../ask/retrieval.js';
import { workflowScope } from '../../shared/answer-provenance.js';
import { businessScope } from '../agent/business-scope.js';
import { supplyLabels, supplyOverview } from '../../shared/supply-quantities.js';
import {emptyRecords} from '../../shared/query-outcomes.js';
const col = (key, label, unit = '') => ({ key, label, unit, type: unit ? 'number' : 'text' });
const unique = a => [...new Set(a)];
const states = { cancelled: '已取消', shipped: '已全部出库', partially_shipped: '部分出库', not_shipped: '待出库' };
function base(asOf) { return { asOf, semanticVersion: SEMANTIC_VERSION, isDemo: true, hideTotals: true, hideChart: true, model: '业务事实查询', columns: [], rows: [], totals: {} }; }

export function presentOrders(facts) {
  const asOf=facts.asOf,context=base(asOf);
  const found = facts.orders.filter(o => o.status === 'found'), missing = facts.orders.filter(o => o.status === 'not_found');
  const summaries = found.map(o => `${o.orderId} ${states[o.dispatchState]}；已出库 ${o.rows.reduce((n, l) => n + l.shipped, 0)} 箱，待发 ${o.rows.reduce((n, l) => n + l.pending, 0)} 箱。${o.fulfillment.late ? '未在承诺发货日前全部出库。' : ''}${o.deliveryState === 'signed' ? '已全部签收。' : o.rows.some(l => l.inTransit) ? '部分出库商品尚无签收记录。' : ''}`);
  if (missing.length) summaries.push('订单 '+missing.map(o=>o.orderId).join('、')+' 在当前可见范围内'+emptyRecords);
  const rows = found.flatMap(o => o.rows.map(l => ({ orderId: o.orderId, ...l, sku_code: l.sku, warehouse: o.warehouse, status: states[o.dispatchState] })));
  const {definitions,sources} = resolveSemantics('订单是否按时出库，还有多少逾期待发', {metrics:['fulfillment','overdue_orders']});
  return { ...context, ...facts, kind: found.length ? 'result' : 'no_data',emptyResult:!found.length, content: businessScope({start:asOf,end:asOf},{metricIds:['overdue_orders']})+summaries.join('\n\n'), scope:workflowScope(facts),
    orderId: found.length === 1 ? found[0].orderId : undefined, status: found.length === 1 ? states[found[0].dispatchState] : undefined,
    shipments: found.flatMap(o => o.shipments), rows, pending: found.length?rows.reduce((n, l) => n + l.pending, 0):null, shipped: found.length?rows.reduce((n, l) => n + l.shipped, 0):null,
    tables: unique(facts.queryEvidence.flatMap(q=>q.tables)), definitions, sources:sources.filter(s=>definitions.some(d=>d.document===s.doc&&s.section===d.label)), detailTitle: '订单数量与履约事实',
    columns: [col('orderId', '订单'), col('sku_code', '商品编码'), col('product', '商品'), col('warehouse', '仓库'), ...['ordered', 'shipped', 'pending', 'reserved', 'signed', 'cancelled'].map((key, i) => col(key, ['订购', '已出库', '待发', '占用待发', '已签收', '已取消'][i], '箱'))],
    detailNotes: found.flatMap(o => [o.orderId + ' · 下单 ' + o.orderedAt + '；承诺发货 ' + o.dueAt,
      ...o.failures.map(f => `${f.at.slice(0, 10)} · ${f.sku} · ${f.reason} · ${f.qty} 箱（到期时记录）`),
      ...(o.allocationSla.overdue ? [`${o.orderId} 有 ${o.allocationSla.overdue} 箱已分配超过 24 小时仍未出库；该时效与按承诺日计算的履约率分别判断。`] : [])]) };
}

export function presentSupply(facts, quantities=supplyOverview) {
  const context=base(facts.asOf);
  const found = facts.products.filter(p => p.status === 'found'), missing = facts.products.filter(p => p.status === 'not_found');
  const hasValue=w=>quantities.some(k=>Number.isFinite(w[k]));
  const incomplete=facts.products.filter(p=>p.status==='incomplete'),available=facts.products.filter(p=>p.warehouses?.some(hasValue));
  const tables = unique(['dim_product','dim_warehouse',...facts.queryEvidence.flatMap(q => q.tables)]);
  const place=(facts.warehouseId&&found[0]?.warehouses[0]?.warehouse)||facts.region;
  const { definitions, sources } = resolveSemantics('合格库存与确认在途', {metrics:['on_hand','in_transit']});
  const values=(row,unit)=>quantities.filter(k=>Number.isFinite(row[k])).map(k=>supplyLabels[k]+'为 '+row[k]+' '+unit).join('，');
  return { ...context, ...facts, kind: available.length ? 'result' : 'no_data',emptyResult:!found.length&&!incomplete.length, scope:workflowScope(facts),
    content: [found.length?businessScope({start:facts.asOf,end:facts.asOf},{metricIds:['on_hand']})+found.map(p=>
      p.name+(place?'在'+place:'')+'的'+values(p.totals,p.unit)+'。').join('\n\n'):'',
      ...incomplete.map(p=>p.name+'：'+p.reason+(p.warehouses.some(hasValue)?' 已查到：'+p.warehouses.filter(hasValue).map(w=>w.warehouse+'的'+values(w,p.unit)).join('；')+'。':'')),
      ...missing.map(p=>facts.asOf+' 的商品目录中，商品 '+p.sku+' '+emptyRecords)].filter(Boolean).join('\n\n'),
    rows: available.flatMap(p => p.warehouses.filter(hasValue).map(w => ({ sku: p.sku, name: p.name, unit:p.unit, ...w }))), tables, definitions,
    sources: sources.filter(s => definitions.some(d => d.document === s.doc) && facts.queryEvidence.some(q => q.tables.some(table => s.excerpt.includes(table)))),
    columns: [col('sku','商品编码'),col('name','商品'),col('warehouse','仓库'),col('unit','单位'),...quantities.map(k=>({...col(k,supplyLabels[k]),type:'number'}))],
    detailTitle: '商品与仓库供给', detailNotes: ['合格库存与问数、看板口径一致，包含订单占用；未占用合格库存另列。', '确认在途是计划数量，不代表已到货或承诺发货。'] };
}
