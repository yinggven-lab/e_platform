import { useState } from 'react';
import { CartesianGrid, ComposedChart, Line, Bar, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const number = value => value == null ? '暂无法估算' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value);
export default function SupplyRiskCard({ card: c, onAsk, disabled }) {
  const [date, setDate] = useState(c.risk.forecastGap?.date || c.timeline[0]?.date);
  const point = c.timeline.find(t => t.date === date);
  const order = c.risk.type === 'order';
  const facts = [
    ['当前合格库存', c.stock, '箱'],
    ...(order ? [['当日交付需求', c.gap.demand, '箱'], ['交付前可用供给', c.gap.supply, '箱', '已扣除更早交付占用']] : [['库存覆盖天数', c.coverage, '天']]),
    [order ? '订单缺口' : '首次预计缺口', c.gap.quantity, '箱'],
  ];
  return <section className={`supply-risk-card ${c.risk.severity === 2 ? 'urgent' : 'high'}`} aria-label={`${c.name} · ${c.warehouse}缺货风险`}>
    <header><div><strong>{c.name}</strong><span>{c.warehouse}</span></div><span className="supply-risk-level">{c.risk.level}</span></header>
    <div className="supply-risk-context"><span>{c.risk.label}</span><span>{c.risk.reason}</span></div>
    <div className={`supply-risk-facts cols-${facts.length}`}>{facts.map(([label, value, unit, note], i) => <div key={label} className={i === facts.length - 1 ? 'gap' : ''}><span>{label}</span><strong>{number(value)}<small>{value == null ? '' : unit}</small></strong>{note && <small className="supply-fact-note">{note}</small>}</div>)}</div>
    <div className="supply-risk-dates"><span>{order ? '缺口对应交付日' : '首次缺口日'} <b>{c.gap.date}</b></span>{c.affectedCount > 0 && <span>监测期影响 <b>{c.affectedCount} 笔订单</b></span>}{!order && <span>最晚补货启动日 <b>{c.risk.latestStart}</b></span>}</div>
    <details className="supply-risk-details"><summary>供需明细与计算依据</summary>
      {order ? <div className="supply-ledger"><span>{c.gap.date} 订单缺口 = max（0，当日待交需求 − 交付前分配给当日订单的可用供给）</span><strong>max（0，{number(c.gap.demand)} − {number(c.gap.supply)}）= {number(c.gap.quantity)} 箱</strong></div>
        : <div className="supply-ledger"><span>库存覆盖天数 = max（0，当前合格库存 − 逾期待交需求）÷ 近 28 天日均订单需求</span><strong>{c.coverage == null ? '近期需求记录不足，暂无法估算' : `max（0，${number(c.stock)} − ${number(c.backlog)}）÷ ${number(c.daily)} ≈ ${number(c.coverage)} 天`}</strong></div>}
      <div className="supply-risk-chart" role="img" aria-label={`${c.name}预计库存余额及确认入库；零线以下为缺口`}>
        <ResponsiveContainer width="100%" height={190} minWidth={0}><ComposedChart data={c.timeline} margin={{ top: 14, right: 16, left: 0, bottom: 4 }}>
          <CartesianGrid vertical={false} stroke="#eae6f1" strokeDasharray="3 3" /><XAxis dataKey="date" tickFormatter={v => v.slice(5)} tick={{ fontSize: 10 }} /><YAxis width={48} tick={{ fontSize: 10 }} /><Tooltip formatter={(v, name) => [number(v) + ' 箱', name]} /><ReferenceLine y={0} stroke="#c74f63" /><Bar dataKey="incoming" name="确认可用入库" fill="#d5c5ec" maxBarSize={20} /><Line dataKey="stock" name="预计库存余额" stroke="#8560b9" dot={false} strokeWidth={2} isAnimationActive={false} />
        </ComposedChart></ResponsiveContainer>
      </div>
      <p className="supply-risk-caption">监测至 {c.risk.monitorEnd} · 正常补货周期 {c.leadDays} 天 · 负余额表示需求缺口</p>
      {c.peakGap && <p className="supply-risk-caption">监测期最大预计缺口：{number(c.peakGap.quantity)} 箱（{c.peakGap.date}）</p>}
      <label className="supply-ledger-select">核对每日供需<select aria-label={`${c.name}供需日期`} value={date} onChange={e => setDate(e.target.value)}>{c.timeline.map(t => <option key={t.date}>{t.date}</option>)}</select></label>
      {point && <div className="supply-ledger"><span>期初余额 + 确认可用入库 − 当日需求 − 失效退出 = 期末余额</span><strong>{number(point.opening)} + {number(point.incoming)} − {number(point.demand)} − {number(point.excluded)} = {number(point.stock)} 箱</strong><small>当日累计未覆盖量：max（0，−（{number(point.stock)}））= {number(Math.max(0, -point.stock))} 箱</small></div>}
      {c.orders.length > 0 && <div className="ask-table-wrap"><table className="ask-table"><caption>受影响订单 · 缺口量不与预测缺口相加</caption><thead><tr><th>订单 / 客户</th><th>承诺发货日</th><th>订单缺口</th><th>预计供给覆盖日</th></tr></thead><tbody>{c.orders.map(o => <tr key={o.id}><td>{o.id}<small>{o.customer}</small></td><td>{o.due}</td><td>{number(o.gap)} 箱</td><td>{o.expectedAt || '需补充供给安排'}</td></tr>)}</tbody></table></div>}
      {c.incoming.length > 0 ? <div className="ask-table-wrap"><table className="ask-table"><caption>确认来货 · 可用日期不等于发货承诺</caption><thead><tr><th>补货单</th><th>预计可用日</th><th>数量</th></tr></thead><tbody>{c.incoming.map(r => <tr key={r.id}><td>{r.id}</td><td>{r.date}</td><td>{number(r.qty)} 箱</td></tr>)}</tbody></table></div> : <p className="supply-risk-caption">当前没有已确认的补货计划。</p>}
    </details>
    {onAsk && c.affectedCount>0 && <button className="supply-risk-followup" disabled={disabled} onClick={() => onAsk(order ? '补货预计何时能覆盖订单？' : '哪些订单和客户受影响？', c.selection)}>{order ? '追问订单补齐安排' : '查看确认订单影响'} ↗</button>}
  </section>;
}
