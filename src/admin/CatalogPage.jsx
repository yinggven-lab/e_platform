import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Database, RefreshCw } from 'lucide-react';
import { useResource } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { LoadError } from './Admin.jsx';

const number = value => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value);
const cell = value => value == null ? '—' : typeof value === 'number' ? number(value) : /^\d{4}-\d{2}-\d{2}T/.test(value) ? value.replace('T', ' ').slice(0, 16) : String(value);
function CatalogDetail({ entry, region }) {
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ page: String(page), ...(region ? { region } : {}) });
  const resource = useResource(`/api/admin/catalog/${entry.id}?${query}`);
  if (resource.error) return <LoadError error={resource.error} reload={resource.reload}/>;
  if (!resource.data) return <section className="admin-card">正在读取{entry.name}…</section>;
  const data = resource.data;
  return <section className="admin-card catalog-detail"><div className="admin-section-title"><div><h2>{data.name}</h2><p className="admin-muted">{data.description}</p></div><span className="admin-tag">只读</span></div>
    <div className="catalog-summary"><div><span>{data.snapshot ? '当前快照记录' : '记录数'}</span><strong>{number(data.count)}</strong><small>{data.snapshot || data.scope}</small></div>{data.aggregates.map(a => <div key={a.key}><span>{a.label}</span><strong>{a.value == null ? '暂无' : number(a.value)}<small>{a.value == null ? '' : a.unit}</small></strong><small>{data.snapshot ? '当前快照合计' : '数据覆盖期间合计'}</small></div>)}</div>
    <dl className="tool-meta"><div><dt>统计粒度</dt><dd>{data.grain}</dd></div><div><dt>数据范围</dt><dd>{data.scope}{data.dates.start ? ` · ${data.dates.start.slice(0, 10)} 至 ${data.dates.end.slice(0, 10)}` : ''}{data.snapshot ? '（快照覆盖期间）' : ''}</dd></div><div><dt>来源</dt><dd>经营数据库 · <code>{data.source}</code></dd></div></dl>
    <h3>记录明细</h3><div className="catalog-table-wrap"><table className="admin-table"><thead><tr>{data.columns.map(c => <th key={c.key}>{c.label}{c.unit && `（${c.unit}）`}</th>)}</tr></thead><tbody>{data.rows.map((row, i) => <tr key={row.id || i}>{data.columns.map(c => <td key={c.key}>{cell(row[c.key])}</td>)}</tr>)}</tbody></table>{!data.rows.length && <p className="admin-empty">当前范围没有记录。</p>}</div>
    <p className="admin-muted">{data.page !== page ? '正在翻页…' : `第 ${data.page} / ${data.pages} 页 · 每页最多 ${data.pageSize} 条`}</p><AdminActions label="数据目录翻页"><button disabled={data.page !== page || page === 1} onClick={() => setPage(p => p - 1)}>上一页</button><button disabled={data.page !== page || page >= data.pages} onClick={() => setPage(p => p + 1)}>下一页</button></AdminActions>
  </section>;
}
export default function CatalogPage() {
  const [params, setParams] = useSearchParams(), region = params.get('region') || '';
  const [revision, setRevision] = useState(0);
  const resource = useResource('/api/admin/catalog' + (region ? '?region=' + encodeURIComponent(region) : ''));
  function select(id) { setParams({ type: id, ...(region ? { region } : {}) }); }
  if (resource.error) return <LoadError error={resource.error} reload={resource.reload}/>;
  if (!resource.data) return <p>正在读取业务数据目录…</p>;
  const data = resource.data, selected = data.entries.find(e => e.id === params.get('type')) || data.entries[0];
  return <>
    <div className="catalog-toolbar"><label>区域范围<select value={region} onChange={e => setParams({ type: selected.id, ...(e.target.value ? { region: e.target.value } : {}) })}><option value="">工作区开放区域</option>{data.regions.map(r => <option key={r}>{r}</option>)}</select></label><p>数据截至 {data.asOf} · 当前范围：{data.scope}<br/>商品字典为共用基础资料</p><button onClick={() => { resource.reload(); setRevision(v => v + 1); }}><RefreshCw size={13}/>刷新</button></div>
    <div className="catalog-health">{data.checks.map(c => <span className={c.passed ? '' : 'admin-error'} key={c.name}>{c.passed ? '✓' : '✕'} {c.name}</span>)}</div>
    <div className="catalog-layout"><aside className="admin-card catalog-types" aria-label="业务数据类型">{data.entries.map(e => <button key={e.id} aria-pressed={selected.id === e.id} onClick={() => select(e.id)}><Database size={16}/><span>{e.name}<small>{e.snapshot ? '最新快照' : e.dates.start ? '业务记录' : '基础资料'}</small></span><strong>{number(e.count)}</strong></button>)}</aside>
      <CatalogDetail key={`${selected.id}:${region}:${revision}`} entry={selected} region={region}/></div>
  </>;
}
