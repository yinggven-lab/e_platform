import { useState } from 'react';
import { Link } from 'react-router';
import { api, useAction, dateText } from './api.js';
import { AdminActions } from './AdminLayout.jsx';

export default function MetricDefaults({ metric, settings, reload }) {
  const [draft,setDraft]=useState({}),[saved,setSaved]=useState(null),action=useAction();
  const current=saved?.previousVersion===settings.version?saved.value:settings;
  const rows=(metric.defaults||[]).map(r=>r.key?{...r,value:current.values[r.key]}:r), editable=rows.filter(r=>r.key);
  const changes=Object.fromEntries(Object.entries(draft).filter(([key,value])=>value!==current.values[key]));
  const dirty=Object.keys(changes).length>0;
  const invalid=editable.some(r=>r.type==='days'&&(!Number.isInteger(draft[r.key]??r.value)||(draft[r.key]??r.value)<1||(draft[r.key]??r.value)>366));
  const save=()=>action.run(async()=>{
    const value=await api('/api/admin/semantic/defaults',{expectedVersion:current.version,changes});
    setSaved({previousVersion:settings.version,value});
    setDraft({});action.setNotice({text:'已保存。新查询使用新的默认取值。'});reload();
    window.dispatchEvent(new Event('business-defaults-change'));
  });
  return <section className="metric-defaults" aria-label="默认取值">
    <h3>默认取值</h3>
    <dl className="ops-definitions">{rows.map(row=><div key={row.key||row.label}>
      <dt>{row.label}</dt><dd>{row.type==='days'?<label className="default-days"><span>最近</span><input aria-label={row.group+'取值天数'} type="number" min="1" max="366" step="1" value={draft[row.key]??row.value} onChange={e=>setDraft({...draft,[row.key]:e.target.value===''?'':Number(e.target.value)})}/><span>天</span></label>:row.type==='cost'?<select aria-label="默认成本口径" value={draft[row.key]??row.value} onChange={e=>setDraft({...draft,[row.key]:e.target.value})}>{Object.entries(row.options).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>:row.ruleId?<Link to={'/admin/data-management/rules?'+new URLSearchParams({item:row.ruleId})}>{row.text}</Link>:row.text}</dd>
    </div>)}</dl>
    {editable.length>0&&<p className="admin-muted">共用设置：{[...new Set(editable.map(r=>r.group))].join('、')}</p>}
    {invalid&&<p className="admin-notice error" role="alert">取值期间须为 1 至 366 天。</p>}
    <small className="admin-muted">{current.updatedAt?'保存于 '+dateText(current.updatedAt):'初始设置'}</small>
    <AdminActions notice={action.notice}><button disabled={action.busy} onClick={()=>{setDraft({});action.setNotice(null);reload();}}>刷新</button>{editable.length>0&&<button className="primary" disabled={action.busy||!dirty||invalid} onClick={save}>保存</button>}</AdminActions>
  </section>;
}
