import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, ChevronLeft, ChevronRight, CircleHelp, Package, Truck, X, MessageSquareText } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AS_OF, START, TOPICS, REGIONS, DEFAULT_FILTERS, POLICIES, validFilters, periodPreset, metricTopic } from '../../shared/dashboard-config.js';
import { metrics, explainMetric, rules } from '../../shared/metrics.js';
import { methodsForMetrics, applicableMethods, methodScope } from '../../shared/calculation-methods.js';
import SupplyRiskCard from '../ask/SupplyRiskCard.jsx';
import MetricExplanation from '../ask/MetricExplanation.jsx';
import { useAnalytics } from './api.js';
import { useResource } from '../admin/api.js';
import './dashboard.css';

const icons = { finance: BarChart3, fulfillment: Truck, inventory: Package };
const CatalogContext = createContext(null);
const lookups = catalog => ({
  productName: id => catalog?.products.find(p=>p.id===id)?.name || id,
  warehouseName: id => catalog?.warehouses.find(w=>w.id===id)?.name || id,
  customer: id => catalog?.customers.find(c=>c.id===id) || {name:id},
});
export const display = (n, unit = '') => n == null ? '—' : `${unit === '元' ? '¥' : ''}${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: unit === '款' || unit === '单' ? 0 : 1 }).format(n)}${unit === '%' ? '%' : ''}`;
const toneText = { normal: '正常', warn: '需关注', bad: '异常' };
const rangeLabel = f => `${f.start} — ${f.end}`;
const matchingPreset = f => ['7', '30', 'month', 'lastmonth', 'year', 'lastyear', 'all'].find(key => { const p = periodPreset(key); return p.start === f.start && p.end === f.end; }) || 'custom';
function Difference({ card }) {
  if (card.before == null || card.value == null) return <small>{card.time === 'end' ? '期末时点，不累计' : '无完整可比前期'}</small>;
  const delta = card.value - card.before;
  const ratio = metrics[card.id].unit === '%';
  const change = ratio ? Math.abs(delta) : card.before !== 0 ? Math.abs(delta / card.before * 100) : null;
  return <small>{card.time === 'snapshot' ? '较昨日' : '较前期'} <b>{delta === 0 ? '持平' : `${delta < 0 ? '↓' : '↑'} ${change == null ? display(Math.abs(delta)) : display(change)} ${change == null ? metrics[card.id].unit : ratio ? '个百分点' : '%'}`}</b></small>;
}
export function DataTable({ columns, rows, label = '关联明细' }) {
  const [page, setPage] = useState(0);
  const total = Math.max(1, Math.ceil(rows.length / 8));
  useEffect(() => setPage(0), [rows]);
  return <div className="monitor-table-wrap">
    <div className="monitor-table-scroll"><table aria-label={label}><thead><tr>{columns.map(c => <th key={c.label}>{c.label}</th>)}</tr></thead><tbody>{rows.slice(page * 8, page * 8 + 8).map((r, i) => <tr key={r.id || i}>{columns.map(c => <td key={c.label}>{c.render(r)}</td>)}</tr>)}</tbody></table></div>
    {!rows.length && <div className="monitor-empty">当前范围没有符合条件的记录。</div>}
    <div className="monitor-table-footer"><span>共 {rows.length} 条记录</span>{total > 1 && <div><button aria-label="上一页明细" disabled={page === 0} onClick={() => setPage(p => p - 1)}><ChevronLeft size={15} /></button><span>{page + 1} / {total}</span><button aria-label="下一页明细" disabled={page >= total - 1} onClick={() => setPage(p => p + 1)}><ChevronRight size={15} /></button></div>}</div>
  </div>;
}
function Modal({ title, onClose, children, onBack }) {
  const dialog = useRef(null);
  useEffect(() => { const d = dialog.current; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={dialog} className="monitor-dialog" onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === dialog.current) onClose(); }}>
    <header>{onBack && <button className="icon-button" aria-label="返回上一级明细" onClick={onBack}><ArrowLeft size={18} /></button>}<h2>{title}</h2><button className="icon-button" aria-label="关闭明细" onClick={onClose} autoFocus><X size={19} /></button></header><div className="monitor-dialog-body">{children}</div>
  </dialog>;
}
export function MetricGuide({ initial, onClose, methods = {} }) {
  const [id, setId] = useState(initial || 'fulfillment');
  const d = explainMetric(id, methods);
  const definitions = [d, ...(id === 'shortage_skus' ? ['order_gap_qty', 'supply_gap_qty', 'coverage_days', 'on_hand'].map(key => explainMetric(key)) : [])];
  return <Modal title="指标口径" onClose={onClose}><label className="monitor-guide-select">选择指标<select value={id} onChange={e => setId(e.target.value)}>{Object.values(metrics).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
    <MetricExplanation definitions={definitions} rules={[...new Set(definitions.flatMap(m => m.ruleIds || []))].map(id => rules[id])} open />
    <dl className="monitor-definitions"><dt>业务定义</dt><dd>{d.definition}</dd><dt>时间含义</dt><dd>{d.timeMode}</dd><dt>统计对象</dt><dd>{d.grain}</dd><dt>可分析维度</dt><dd>{d.dimensions.join(' / ')}</dd><dt>数据依据</dt><dd>{d.source}</dd><dt>更新情况</dt><dd>{d.refresh}</dd></dl>
  </Modal>;
}
function Trend({ data, id, onPoint, title, forecast = false }) {
  const unit = forecast ? '箱' : metrics[id].unit;
  const pointFor = date => data.find(point => point.date === date);
  function dateLabel(date) {
    const point = pointFor(date);
    if (!point || forecast) return date;
    const window = (start, end) => start === end ? end : start + ' 至 ' + end;
    return [
      point.end && '本期 ' + window(point.start, point.end),
      point.beforeEnd && '前期 ' + window(point.beforeStart, point.beforeEnd),
    ].filter(Boolean).join(' / ');
  }
  const values = data.flatMap(p => forecast ? [p.stock] : [p.value, p.before]).filter(v => typeof v === 'number' && Number.isFinite(v));
  // Include zero; nearly identical floating point cycle values must not create duplicate ticks.
  const domain = [Math.floor(Math.min(0, ...values)), Math.max(unit === '%' ? 100 : 1, Math.ceil(Math.max(0, ...values) * (unit === '%' ? 1 : 1.05)))];
  return <div className="monitor-chart" role="img" aria-label={title}>
    <ResponsiveContainer width="100%" height={220} minWidth={0}>
      <LineChart data={data} margin={{ top: 16, right: 24, left: 3, bottom: 0 }} onClick={state => { const point = state?.activePayload?.[0]?.payload || pointFor(state?.activeLabel); if (point?.end && onPoint) onPoint(point); }}>
        <CartesianGrid vertical={false} stroke="#eeebf3" strokeDasharray="3 3" /><XAxis dataKey="date" tickFormatter={v => (pointFor(v)?.end === null ? '前期 ' : '') + v.slice(5)} tick={{ fill: '#8a8598', fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={20} /><YAxis width={64} tick={{ fill: '#8a8598', fontSize: 11 }} tickFormatter={v => unit === '元' && Math.abs(v) >= 10000 ? `${+(v / 10000).toFixed(1)}万` : +v.toFixed(1)} tickLine={false} axisLine={false} domain={domain} />
        <Tooltip labelFormatter={dateLabel} formatter={(v, name) => [display(v, unit) + (unit === '%' || unit === '元' ? '' : ` ${unit}`), name]} contentStyle={{ border: '1px solid #eae7f0', borderRadius: 10, fontSize: 12 }} />
        {id === 'fulfillment' && <ReferenceLine y={POLICIES.fulfillmentFloor} stroke="#d7a15b" strokeDasharray="4 4" label={{ value: '参考 95%', fontSize: 10, fill: '#ae7a35', position: 'insideBottomRight' }} />}
        {id === 'gross_margin' && <ReferenceLine y={POLICIES.marginFloor} stroke="#d7a15b" strokeDasharray="4 4" label={{ value: '参考 20%', fontSize: 10, fill: '#ae7a35', position: 'insideTopRight' }} />}
        {forecast && <ReferenceLine y={0} stroke="#cf606d" strokeDasharray="4 4" />}
        {!forecast && <Line dataKey="before" name="前期对应区间" stroke="#c7c0d5" strokeWidth={1.5} strokeDasharray="4 4" dot={false} connectNulls={false} isAnimationActive={false} />}
        <Line type="linear" dataKey={forecast ? 'stock' : 'value'} name={forecast ? '预计供需余额' : '本期'} stroke="#8660b9" strokeWidth={2.5} dot={data.length < 10 ? { r: 3, fill: '#fff', strokeWidth: 2 } : false} activeDot={onPoint ? { r: 5, onClick: (_, point) => onPoint(point.payload) } : { r: 5 }} connectNulls={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  </div>;
}

function ObjectDetails({ record, metric, view, range, onAsk, onClose }) {
  const {productName,warehouseName,customer}=lookups(useContext(CatalogContext));
  const topic = metricTopic(metric);
  const f = range ? { ...view.filters, start: range.start, end: range.end } : view.filters;
  const sku = record.sku;
  const context = { kind: 'dashboard', metric, methods: applicableMethods([metric], view.methods), filters: f, sku, warehouseId: record.warehouseId, snapshotDate: topic === 'inventory' && metric !== 'turnover_days' ? range?.end || f.end : undefined };
  const title = record.orderId || (record.producedAt ? record.id : productName(sku));
  const ask = q => { onClose(); onAsk(q, context); };
  const needsDetail=!!record.orderId||topic==='finance'||(!record.producedAt&&metric!=='turnover_days');
  const remote=useAnalytics('/api/analytics/detail',needsDetail?{filters:view.filters,methods:view.methods,metric,range,sku,warehouseId:record.warehouseId,orderId:record.orderId}:null);
  if(needsDetail&&!remote.data)return <Modal title={title} onClose={onClose}>{remote.error?<><p>{remote.error}</p><button onClick={remote.reload}>重新读取</button></>:<p>正在读取关联明细…</p>}</Modal>;
  let content;
  if (record.orderId) {
    const order=remote.data.order, movements=remote.data.shipments;
    content = <><div className="monitor-object-meta"><span>{customer(order.customerId).name}</span><span>{warehouseName(order.warehouseId)}</span><span>承诺发货 {order.dueAt.slice(0, 10)}</span></div><dl className="monitor-definitions"><dt>下单时间</dt><dd>{order.orderedAt.slice(0, 16).replace('T', ' ')}</dd><dt>待发数量</dt><dd>{remote.data.pending} 箱</dd><dt>分配依据</dt><dd>{remote.data.failures.map(r => `${r.at.slice(0, 10)} · ${productName(r.sku)} · ${r.reason} · ${r.qty} 箱`).join('；') || '到期分配未记录库存不足'}</dd></dl><button className="monitor-ask" onClick={() => { onClose(); onAsk(`查询订单 ${order.id}，截至 ${f.end}`, null); }}>在演示订单查询中核对</button><h3>实际出库记录</h3><DataTable rows={movements} columns={[{ label: '单据', render: r => r.id }, { label: '商品', render: r => productName(r.sku) }, { label: '出库日期', render: r => r.at.slice(0, 10) }, { label: '数量', render: r => `${r.qty} 箱` }, { label: '来源批次', render: r => r.lotId }]} /></>;
  } else if (topic === 'finance') {
    const a = remote.data.finance, g = a.groups[0];
    content = <><div className="monitor-object-meta"><span>{rangeLabel(f)}</span><span>{f.region}</span><span>{methodScope(['gross_margin'], view.methods)}</span></div><div className="monitor-mini-facts"><div><span>净销售收入</span><strong>{display(a.current.net_revenue, '元')}</strong></div><div><span>毛利率</span><strong>{display(a.current.gross_margin, '%')}</strong></div><div><span>对整体变化贡献</span><strong>{display(record.contribution)} <small>个百分点</small></strong></div></div>
      <h3>毛利额变化拆分</h3><p className="monitor-caption">按成交均价、单位成本和数量进行数学拆分；单据用于进一步核对业务原因。</p><div className="monitor-decomposition">{[['成交价及折让影响', g.priceEffect], ['单位成本影响', g.costEffect], ['数量影响', g.volumeEffect]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{display(value, '元')}</strong></div>)}<div><span>毛利额实际变化</span><strong>{g.current.gross_profit != null && g.previous.gross_profit != null ? display(g.current.gross_profit - g.previous.gross_profit, '元') : '—'}</strong></div></div>
      {g.priceEffect == null && <p className="monitor-caption">一侧无有效销量，不能拆成交价、成本与数量效应。</p>}
      <h3>销售确认与调整记录</h3><DataTable rows={a.rows} columns={[{ label: '订单 / 日期', render: r => <><b>{r.orderId}</b><small>{r.date}</small></> }, { label: '客户', render: r => customer(r.customerId).name }, { label: '记录类型', render: r => r.type }, { label: '数量', render: r => `${r.qty} 箱` }, { label: '净销售收入', render: r => display(r.net_revenue_cents / 100, '元') }, { label: '出库依据', render: r => r.shipmentId }]} /></>;
  } else if (record.producedAt) {
    content = <><div className="monitor-object-meta"><span>{productName(sku)}</span><span>{warehouseName(record.warehouseId)}</span><span>{record.abc} 类</span></div><dl className="monitor-definitions"><dt>生产日期</dt><dd>{record.producedAt.slice(0, 10)}</dd><dt>到期日期</dt><dd>{record.expiresAt.slice(0, 10)}</dd><dt>保质期已消耗</dt><dd>{record.lifeRatio == null ? '日期资料不足' : display(record.lifeRatio * 100, '%')}</dd><dt>现存数量</dt><dd>{display(record.balance)} 箱</dd><dt>入库库龄</dt><dd>{record.age} 天</dd><dt>预计销售截止后剩余</dt><dd>{display(record.projectedUnsold)} 箱 · 按现有需求测算</dd><dt>风险库存成本</dt><dd>{display(record.value, '元')} · 不等于损失</dd></dl></>;
  } else if (metric === 'turnover_days') {
    const d = record.detail;
    content = <><div className="monitor-object-meta"><span>{rangeLabel(f)}</span><span>{f.region}</span></div><div className="monitor-formula">日均库存成本 ÷ 期间销售成本 × 期间天数</div><dl className="monitor-definitions"><dt>日均库存成本</dt><dd>{display(d.averageStock, '元')}</dd><dt>期间销售成本</dt><dd>{display(d.cost, '元')}</dd><dt>期间天数</dt><dd>{d.days} 天</dd><dt>周转天数</dt><dd>{display(d.value)} 天</dd></dl></>;
  } else {
    const scoped = remote.data.inventory;
    content = <>{scoped.map(r => r.card
      ? <SupplyRiskCard key={r.id} card={r.card} onAsk={(q, next) => { onClose(); onAsk(q, next); }} />
      : <div key={r.id} className="monitor-object-meta"><span>{warehouseName(r.warehouseId)}</span><span>当前合格库存 {display(r.onHand)} 箱</span><span>监测范围内无缺口</span></div>)}</>;

  }
  return <Modal title={title} onClose={onClose}>{content}{!record.orderId && (metric !== 'shortage_skus' || !record.risk) && <button className="monitor-ask" onClick={() => ask(topic === 'finance' ? '这款商品的毛利变化原因是什么？' : metric === 'fulfillment' ? '这款商品哪些订单和客户受影响？' : metric === 'turnover_days' ? '这款商品的库存周转天数是多少？' : record.producedAt ? '这款商品风险金额是不是预计损失？' : '这款商品补货预计何时能覆盖订单？')}><MessageSquareText size={15} />带着这些明细继续问</button>}</Modal>;
}

export default function Dashboard({ state, onState, onAsk }) {
  const { filters, topic, metric, range, focus, methods: requestedMethods = {} } = state;
  const [preset, setPreset] = useState(() => matchingPreset(filters));
  const [draft, setDraft] = useState(filters);
  const [guide, setGuide] = useState(null);
  const [record, setRecord] = useState(null);
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const detailRef = useRef(null);
  const catalogResource=useResource('/api/data/catalog');
  const policy=catalogResource.data?.policy;
  const availableTopics=Object.entries(TOPICS).filter(([id])=>policy?.groups.includes(id));
  const availableRegions=policy?.regions || REGIONS;
  const allowed=!!policy&&policy.groups.includes(metricTopic(metric))&&availableRegions.includes(filters.region);
  const remote=useAnalytics('/api/analytics/dashboard',allowed?{filters,metric,range,methods:requestedMethods}:null);
  const view=remote.data?.view, trend=remote.data?.trend||[], allRows=remote.data?.rows||[];
  const methods=remote.data?.view?.methods||requestedMethods;
  const {productName,warehouseName}=lookups(remote.data?.catalog);
  const rows = useMemo(() => allRows.filter(r => (!focus || (r.orderId ? r.skus.includes(focus) : r.sku === focus)) && (!onlyAbnormal || r.late || r.pending > 0 || r.status && r.status !== '正常' || r.severity || r.halfLife || r.slowQty > 0)), [allRows, focus, onlyAbnormal]);
  useEffect(() => setDraft(filters), [filters]);
  useEffect(() => setPreset(matchingPreset(filters)), [filters.start, filters.end]);
  useEffect(() => { setOnlyAbnormal(false); }, [metric, filters, topic]);
  useEffect(()=>{const refresh=()=>{setRecord(null);catalogResource.reload();};window.addEventListener('workspace-policy-change',refresh);window.addEventListener('business-defaults-change',refresh);return()=>{window.removeEventListener('workspace-policy-change',refresh);window.removeEventListener('business-defaults-change',refresh);};},[catalogResource.reload]);
  useEffect(()=>{
    if(!policy||allowed)return;
    const nextTopic=policy.groups.includes(metricTopic(metric))?metricTopic(metric):availableTopics[0]?.[0];
    if(!nextTopic)return;
    onState({...state,filters:{...filters,region:availableRegions.includes(filters.region)?filters.region:availableRegions[0]},topic:topic==='overview'?'overview':nextTopic,metric:policy.groups.includes(metricTopic(metric))?metric:TOPICS[nextTopic].metrics[0],range:null,focus:null});
    setRecord(null);
  },[policy,allowed,metric,topic,filters,state,onState]);
  const update = patch => onState({ ...state, ...patch });
  const navigate = (next, selected) => update({ topic: next, metric: selected || (next === 'overview' ? TOPICS[availableTopics[0][0]].metrics[0] : next === 'finance' ? 'gross_margin' : TOPICS[next].metrics[0]), range: null, focus: null });
  const selectMetric = id => { update({ metric: id, range: null, focus: null }); };
  const ask = (question, sku) => onAsk(question, { kind: 'dashboard', metric, methods: applicableMethods([metric], methods), filters: range ? { ...filters, ...range } : filters, sku: sku || focus || undefined, snapshotDate: topic === 'inventory' && metric !== 'turnover_days' ? range?.end || filters.end : undefined });
  if(!view)return <div className="monitor-panel">{remote.error||catalogResource.error?<><p>{remote.error||catalogResource.error}</p><button onClick={()=>{catalogResource.reload();remote.reload();}}>重新读取</button></>:<p>正在读取经营数据…</p>}</div>;
  const cardMap = Object.fromEntries(view.cards.map(c => [c.id, c]));
  const anomalies = view.cards.filter(c => c.status !== 'normal').sort((a, b) => Number(b.status === 'bad') - Number(a.status === 'bad'));
  const columns = (() => {
    const name = { label: topic === 'fulfillment' ? '订单 / 客户' : '商品', render: r => <button className="monitor-row-link" onClick={() => setRecord(r)}>{r.orderId || r.name}<ArrowUpRight size={12} />{r.orderId && <small>{r.name}</small>}</button> };
    if (topic === 'finance') return [name, { label: metrics[metric].label, render: r => display(r.value, metrics[metric].unit) }, { label: '毛利率', render: r => display(r.margin, '%') }, { label: '毛利率变化贡献', render: r => `${display(r.contribution)} 个百分点` }, { label: '监测', render: r => <span className={`monitor-tag ${r.status === '正常' ? '' : r.status === '低毛利' ? 'bad' : 'warn'}`}>{r.status}</span> }].filter((c, i) => !(metric === 'gross_margin' && i === 2));
    if (topic === 'fulfillment') return [name, { label: '商品 / 待发明细', render: r => r.pendingProducts.length ? r.pendingProducts.map(l => `${productName(l.sku)}（待发 ${display(l.qty)} 箱）`).join('；') : r.skus.map(productName).join('；') }, { label: '承诺发货日', render: r => r.due }, { label: '履约周期', render: r => r.cycle == null ? '未完成' : `${display(r.cycle)} 天` }, { label: '整单待发', render: r => `${r.pending} 箱` }, { label: '履约结果', render: r => <span className={`monitor-tag ${r.late || r.pending ? 'bad' : ''}`}>{r.late ? '未达标 · ' : ''}{r.status}</span> }];
    if (metric === 'turnover_days') return [name, { label: '日均库存成本', render: r => display(r.detail.averageStock, '元') }, { label: '期间销售成本', render: r => display(r.detail.cost, '元') }, { label: '周转天数', render: r => `${display(r.value)} 天` }];
    if (metric === 'shortage_skus') return [name,
      { label: 'ABC / 仓库', render: r => <><span className={`abc abc-${r.abc}`}>{r.abc}</span> {warehouseName(r.warehouseId)}</> },
      { label: '当前合格库存', render: r => `${display(r.onHand)} 箱` },
      { label: '库存覆盖天数', render: r => r.coverage == null ? '暂无法估算' : `${display(r.coverage)} 天` },
      { label: '风险 / 对应缺口', render: r => <>{r.risk.label}<small>{display(r.risk.primaryGap.quantity)} 箱 · {r.risk.primaryGap.date}</small></> },
      { label: '受影响订单', render: r => `${new Set(r.affected.map(x => x.order.id)).size} 单` },
      { label: '紧急程度', render: r => <span className={`monitor-tag ${r.severity === 2 ? 'bad' : 'warn'}`}>{r.risk.level}</span> }];

    return [{ label: '批次 / 商品', render: r => <button className="monitor-row-link" onClick={() => setRecord(r)}>{r.id}<ArrowUpRight size={12} /><small>{r.name}</small></button> }, { label: 'ABC / 仓库', render: r => <><span className={`abc abc-${r.abc}`}>{r.abc}</span> {warehouseName(r.warehouseId)}</> }, { label: '生产 / 到期日期', render: r => <>{r.producedAt.slice(0, 10)}<small>{r.expiresAt.slice(0, 10)}</small></> }, { label: '效期进度', render: r => <span className={`monitor-tag ${r.expired ? 'bad' : 'warn'}`}>{display(r.lifeRatio * 100, '%')}{r.expired ? ' · 过期' : ''}</span> }, { label: '风险数量', render: r => `${display(r.quantity)} 箱` }, { label: '风险库存成本', render: r => display(r.value, '元') }];
  })();
  return <CatalogContext.Provider value={remote.data.catalog}><div className="monitor">
    <div className="monitor-heading"><div><span className="eyebrow">OPERATIONS MONITOR</span><h1>运营监控</h1><p>从指标异动，看到订单与商品。</p></div><div className="monitor-data-label"><small>演示数据 · {START} 至 {AS_OF} · {remote.data.catalog.products.length} 款商品 / {remote.data.catalog.warehouses.length} 仓</small></div></div>
    <div className="monitor-filterbar"><label>时间范围<select aria-label="时间范围" value={preset} onChange={e => { const p = e.target.value; setPreset(p); if (p !== 'custom') { const next = { ...filters, ...periodPreset(p) }; setDraft(next); update({ filters: next, range: null, focus: null }); } }}>{[['7', '近 7 天'], ['30', '近 30 天'], ['month', '本月'], ['lastmonth', '上月'], ['year', '今年'], ['lastyear', '去年'], ['all', '全部历史'], ['custom', '自定义']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {preset === 'custom' ? <form className="monitor-dates" onSubmit={e => { e.preventDefault(); if (validFilters(draft)) update({ filters: draft, range: null, focus: null }); }}><input aria-label="开始日期" type="date" min={START} max={AS_OF} value={draft.start} onChange={e => setDraft(d => ({ ...d, start: e.target.value }))} required /><span>至</span><input aria-label="结束日期" type="date" min={draft.start || START} max={AS_OF} value={draft.end} onChange={e => setDraft(d => ({ ...d, end: e.target.value }))} required /><button type="submit">应用</button></form> : <span className="monitor-date-label">{rangeLabel(filters)}</span>}
    {['overview', 'finance'].includes(topic) && availableTopics.some(([id]) => id === 'finance') && methodsForMetrics(TOPICS.finance.metrics,remote.data.catalog.defaults.values).map(m => <label key={m.id}>{m.label}<select aria-label={m.label} value={methods[m.id] || m.defaultOption} onChange={e => { update({ methods: { ...methods, [m.id]: e.target.value } }); setRecord(null); }}>{Object.entries(m.options).map(([id, o]) => <option key={id} value={id}>{o.label}{id === m.defaultOption ? ' · 默认' : ''}</option>)}</select></label>)}
      <label className="monitor-region">区域<select aria-label="区域" value={filters.region} onChange={e => update({ filters: { ...filters, region: e.target.value }, range: null, focus: null })}>{availableRegions.map(r => <option key={r}>{r}</option>)}</select></label>
    </div>
    <nav className="monitor-tabs" aria-label="监控主题"><button className={topic === 'overview' ? 'active' : ''} onClick={() => navigate('overview')}>总览</button>{availableTopics.map(([key, t]) => { const Icon = icons[key]; return <button key={key} className={topic === key ? 'active' : ''} onClick={() => navigate(key)}><Icon size={15} />{t.name}</button>; })}</nav>
    {topic === 'overview' ? <>
      <div className="monitor-topic-cards">{availableTopics.map(([key, t]) => { const Icon = icons[key]; const primary = cardMap[key === 'finance' ? 'gross_margin' : key === 'fulfillment' ? 'fulfillment' : 'shortage_skus']; const alerts = t.metrics.map(m => cardMap[m]).filter(c => c.status !== 'normal'); const status = alerts.some(c => c.status === 'bad') ? 'bad' : alerts.length ? 'warn' : 'normal'; return <button key={key} className={`monitor-topic-card ${status}`} onClick={() => navigate(key)}><div><span className="monitor-topic-icon"><Icon size={20} /></span><span className={`monitor-tag ${status}`}>{toneText[status]}</span></div><h2>{t.name}<ArrowUpRight size={17} /></h2><p>{t.description}</p><div className="monitor-topic-value"><span>{metrics[primary.id].label}</span><strong>{display(primary.value, metrics[primary.id].unit)}<small>{['元', '%'].includes(metrics[primary.id].unit) ? '' : metrics[primary.id].unit}</small></strong></div><div className="monitor-topic-foot"><span>{alerts.length ? `${alerts.length} 项指标需关注` : '当前未触发预警'}</span><span>查看主题 <ArrowRight size={13} /></span></div></button>; })}</div>
      <section className="monitor-panel monitor-priorities"><div className="monitor-section-heading"><div><h2>优先处理</h2><p>异常优先；预警随关联记录重算</p></div><span className="monitor-tag">{filters.region}</span></div>{anomalies.length ? anomalies.map(c => <button key={c.id} onClick={() => navigate(metricTopic(c.id), c.id)}><span className={`monitor-status-dot ${c.status}`} /><span><b>{metrics[c.id].label}</b><small>{TOPICS[metricTopic(c.id)].name} · {c.note || '指标已触发预警阈值'}</small></span><strong>{display(c.value, metrics[c.id].unit)} <small>{['元', '%'].includes(metrics[c.id].unit) ? '' : metrics[c.id].unit}</small></strong><span className={`monitor-tag ${c.status}`}>{toneText[c.status]}</span><ChevronRight size={17} /></button>) : <div className="monitor-empty">当前范围内没有触发预警的指标。</div>}</section>
    </> : <>
      <div className="monitor-topic-context"><span>{topic === 'inventory' ? `库存快照 ${filters.end} · 随所选结束日期回看` : `${rangeLabel(filters)} · 较前期`}</span><button onClick={() => setGuide(metric)}><CircleHelp size={13} />计算口径</button></div>
      <div className={`monitor-kpis cols-${TOPICS[topic].metrics.length}`}>{TOPICS[topic].metrics.map(id => { const c = cardMap[id], m = metrics[id]; return <button key={id} className={`monitor-kpi ${c.status} ${metric === id ? 'selected' : ''}`} aria-label={`查看${m.label}明细`} aria-pressed={metric === id} onClick={() => selectMetric(id)}><div><span>{m.label}</span>{c.status !== 'normal' && <span className={`monitor-tag ${c.status}`}>{toneText[c.status]}</span>}</div><strong>{display(c.value, m.unit)}<small>{['元', '%'].includes(m.unit) ? '' : m.unit}</small></strong><Difference card={c} /><footer>{c.note || (id === 'net_revenue' ? '已扣折扣与售后折让' : methodScope([id], applicableMethods([id], methods)))}<ArrowUpRight size={13} /></footer></button>; })}</div>
      <div className="monitor-analysis-grid"><section className="monitor-panel"><div className="monitor-section-heading"><div><h2>{metrics[metric].label}趋势</h2><p>{metric === 'turnover_days' ? '截至各日近 28 天 · 点击查看对应期间' : cardMap[metric].time === 'snapshot' || metric === 'overdue_orders' ? '各日时点值 · 点击查看当日明细' : '本期与前期对应区间 · 点击查看明细'}</p></div><span className="monitor-legend"><i />本期{['finance', 'fulfillment'].includes(topic) && metric !== 'overdue_orders' && <><i className="previous" />前期</>}</span></div><Trend data={trend} id={metric} title={`${metrics[metric].label}趋势`} onPoint={p => { update({ range: { start: p.start, end: p.end }, focus: null }); detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} /><div className="monitor-point-access"><label>查看区间<select aria-label="查看趋势区间明细" value={range?.end || ''} onChange={e => { const p = trend.find(p => p.end === e.target.value); update({ range: p ? { start: p.start, end: p.end } : null, focus: null }); }}><option value="">{cardMap[metric].time === 'snapshot' ? '所选期末库存快照' : '整个所选期间'}</option>{trend.filter(p => p.end).map(p => <option key={p.end} value={p.end}>{p.start === p.end ? p.end : `${p.start} 至 ${p.end}`}</option>)}</select></label></div></section>
      <section className="monitor-panel monitor-insights"><div className="monitor-section-heading"><div><h2>{topic === 'finance' ? '毛利异常优先' : topic === 'fulfillment' ? '履约变化贡献' : '供给缺口 · ABC'}</h2><p>{topic === 'finance' ? '商品毛利与整体变化贡献' : topic === 'fulfillment' ? '对整体履约率下降的百分点贡献' : `ABC 版本 ${view.inventory.abc.version} · ${filters.region}`}</p></div></div>
        {topic === 'finance' ? view.finance.groups.filter(g => g.status !== '正常').map(g => <button key={g.id} className="monitor-insight-row" onClick={() => { selectMetric('gross_margin'); setRecord({ ...g, value: g.current.gross_margin, margin: g.current.gross_margin }); }}><div><b>{g.name}</b><span className={`monitor-tag ${g.status === '低毛利' ? 'bad' : 'warn'}`}>{g.status}</span></div><strong>{display(g.current.gross_margin, '%')}<small>整体变化 {display(g.contribution)} 个百分点</small></strong></button>) : topic === 'fulfillment' ? view.fulfillment.attribution.map(g => <button key={g.id} className="monitor-insight-row" onClick={() => { update({ metric: 'fulfillment', range: null, focus: g.sku }); detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}><div><b>{productName(g.sku)}</b><strong className={g.points > 0 ? 'negative' : ''}>{g.points > 0 ? '−' : '+'}{display(Math.abs(g.points))}<small>个百分点</small></strong></div><p>{warehouseName(g.warehouseId)} · {g.current.length} 单未达标</p><div className="monitor-contribution"><i style={{ width: `${Math.min(100, Math.abs(g.points || 0) / Math.max(1, Math.abs(view.fulfillment.previous?.rate - view.fulfillment.current.rate)) * 100)}%` }} /></div></button>) : <><div className="monitor-abc-summary">{['A', 'B', 'C', '未分级'].map(abc => <span key={abc}><b>{abc}</b>{new Set(view.inventory.shortages.filter(r => r.abc === abc).map(r => r.sku)).size} 款</span>)}</div>{view.inventory.shortages.slice(0, 4).map(r => <button key={r.id} className="monitor-insight-row" onClick={() => { selectMetric('shortage_skus'); setRecord(r); }}><div><b><span className={`abc abc-${r.abc}`}>{r.abc}</span> {r.product.name}</b><ArrowUpRight size={14} /></div><p>{warehouseName(r.warehouseId)} · 库存覆盖 {display(r.coverage)} 天</p><span className={`monitor-tag ${r.severity === 2 ? 'bad' : 'warn'}`}>{r.risk.level} · {r.risk.label} · {r.risk.primaryGap.date}</span></button>)}</>}
        {(topic === 'finance' && !view.finance.groups.some(g => g.status !== '正常') || topic === 'fulfillment' && !view.fulfillment.attribution.length || topic === 'inventory' && !view.inventory.shortages.length) && <div className="monitor-empty">当前范围未触发这类异常。</div>}
        <button className="monitor-ask" onClick={() => ask(topic === 'finance' ? '毛利变化主要来自哪些商品？' : topic === 'fulfillment' ? '履约率变化主要由哪些商品造成？' : '哪些商品存在供给缺口？')}><MessageSquareText size={14} />追问原因与影响</button>
      </section></div>
      <section className="monitor-panel monitor-detail-table" ref={detailRef}><div className="monitor-section-heading"><div><h2>{metrics[metric].label}明细 {focus && <span className="monitor-tag">{productName(focus)}</span>}</h2><p>{range ? rangeLabel(range) : cardMap[metric].time === 'snapshot' ? `期末快照 ${filters.end}` : rangeLabel(filters)} · {filters.region}{methodScope([metric], applicableMethods([metric], methods)) && ' · ' + methodScope([metric], applicableMethods([metric], methods))}</p></div><div className="monitor-detail-actions">{(range || focus) && <button onClick={() => update({ range: null, focus: null })}>恢复全部明细</button>}{['finance', 'fulfillment'].includes(topic) && <label><input type="checkbox" checked={onlyAbnormal} onChange={e => setOnlyAbnormal(e.target.checked)} />仅异常记录</label>}<button onClick={() => ask(`${metrics[metric].label}的明细与变化原因是什么？`)}><MessageSquareText size={14} />问这组数据</button></div></div><DataTable rows={rows} columns={columns} label={`${metrics[metric].label}明细`} /></section>
    </>}
    {guide && <MetricGuide initial={guide} methods={methods} onClose={() => setGuide(null)} />}
    {record && <ObjectDetails record={record} metric={metric} view={view} range={range} onClose={() => setRecord(null)} onAsk={onAsk} />}
  </div></CatalogContext.Provider>;
}

export const initialDashboardState = { filters: DEFAULT_FILTERS, topic: 'overview', metric: 'fulfillment', range: null, focus: null, methods: {} };
