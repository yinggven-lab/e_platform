import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import {formatValue} from './answer-display.js';

export default function RowResults({ answer }) {
  const { rows = [], columns = [], totals = {} } = answer;
  if (!rows.length || !columns.length) return null;
  const numeric = columns.filter(c => c.type === 'number');
  const group = columns.filter(c => c.type === 'text');
  const metric = numeric.find(c => c.unit === '%') || numeric[0];
  return <>
    {!answer.hideTotals && <div className="ask-metrics">{numeric.map(c =>
      <div key={c.key}><span>{group.length ? '范围合计 · ' : ''}{c.label}</span><strong>{formatValue(totals[c.key])}<small>{totals[c.key] == null ? '' : c.unit}</small></strong></div>
    )}</div>}
    {!!group.length && <>
      {!answer.hideChart && metric && rows.length > 1 && rows.length <= 24 && <div className="ask-chart" role="img" aria-label={`${metric.label}按${group.map(c => c.label).join('、')}分布，详见下方明细表`}>
        <ResponsiveContainer width="100%" height={205} minWidth={0}>
          <BarChart data={rows.map(r => ({...r, groupLabel:group.map(c => r[c.key]).join(' / ')}))} margin={{top:12,right:12,left:0,bottom:8}}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
            <XAxis dataKey="groupLabel" tick={{fontSize:11}} tickLine={false} axisLine={false} />
            <YAxis unit={metric.unit === '%' ? '%' : ''} width={62} tick={{fontSize:11}} tickLine={false} axisLine={false} />
            <Tooltip formatter={v => [formatValue(v) + ' ' + metric.unit, metric.label]} />
            <Bar dataKey={metric.key} fill="var(--purple)" radius={[4,4,0,0]} maxBarSize={46} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
        <small>{metric.label}（{metric.unit}）</small>
      </div>}
      <div className="ask-table-wrap"><table className="ask-table"><caption>{answer.detailTitle || '查询明细'}</caption>
        <thead><tr>{columns.map(c => <th key={c.key} className={c.type}>{c.label}{c.unit && `（${c.unit}）`}</th>)}</tr></thead>
        <tbody>{rows.map((row,i) => <tr key={i}>{columns.map(c => <td key={c.key} className={c.type}>{c.type === 'number' ? formatValue(row[c.key]) : row[c.key]}</td>)}</tr>)}</tbody>
      </table></div>
    </>}
    {answer.truncated && <p className="ask-warning">明细显示前 500 条；合计使用全部匹配记录。</p>}
  </>;
}
