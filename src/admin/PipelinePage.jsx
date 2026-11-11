import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, useResource, useAction } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { Notice, LoadError } from './Admin.jsx';
import { methodsForMetrics, applicableMethods } from '../../shared/calculation-methods.js';
import { promptLocations } from './prompt-locations.js';

const stagePrompts={router:'router',planner:'planner',compose:'answer'};

function AccessPolicy({ data, onSaved }) {
  const [policy,setPolicy]=useState(data.policy), action=useAction();
  useEffect(()=>setPolicy(data.policy),[data.policy]);
  const toggle=(key,value)=>setPolicy(p=>({...p,[key]:p[key].includes(value)?p[key].filter(v=>v!==value):[...p[key],value]}));
  return <section className="admin-card"><div className="admin-section-title"><h2>工作区访问策略</h2><span>服务端生效</span></div>
    <p className="admin-muted">限制当前工作区的订单、商品供给、问数与看板查询。后台管理仍面向本机操作者；已有对话记录不会被追溯删除。</p>
    <fieldset className="pipeline-options"><legend>开放区域</legend><label><input type="checkbox" checked={policy.regions===null} onChange={e=>setPolicy(p=>({...p,regions:e.target.checked?null:[...data.regions]}))}/>全部区域</label>
      {policy.regions!==null&&data.regions.map(r=><label key={r}><input type="checkbox" checked={policy.regions.includes(r)} onChange={()=>toggle('regions',r)}/>{r}</label>)}
    </fieldset>
    <fieldset className="pipeline-options"><legend>开放指标组</legend>{Object.entries(data.groups).map(([id,label])=><label key={id}><input type="checkbox" checked={policy.groups.includes(id)} onChange={()=>toggle('groups',id)}/>{label}</label>)}</fieldset>
    <p className="admin-muted">成本逐笔明细、个人隐私、任意 SQL 和写入操作始终禁止。限制区域后，未指定区域的问数会先让用户选择，不会暗中缩小范围。</p>
    <AdminActions label="访问策略操作" notice={action.notice}><button className="primary" disabled={action.busy||!policy.groups.length||policy.regions?.length===0} onClick={()=>action.run(async()=>{await api('/api/admin/policy',{policy:{regions:policy.regions,groups:policy.groups},expectedVersion:data.policy.version});window.dispatchEvent(new Event('workspace-policy-change'));onSaved();action.setNotice({text:'访问策略已保存；执行中的查询会在发布前重新核对。'});})}>保存</button></AdminActions>
  </section>;
}
function RetrievalCheck({ metrics, defaults }) {
  const action=useAction(),[question,setQuestion]=useState(''),[ids,setIds]=useState([]),[methods,setMethods]=useState({}),[result,setResult]=useState(null),[coverage,setCoverage]=useState(null);
  const change=fn=>{fn();setResult(null);};
  return <section className="admin-card"><div className="admin-section-title"><h2>检索核对</h2><button disabled={action.busy} onClick={()=>action.run(async()=>setCoverage(await api('/api/admin/retrieval/coverage')))}>检查文档</button></div>
    <p className="admin-muted">先确定指标，再核对取回的依据。必要指标文档优先，全文检索补充相关规则；评分只表示文本相关度。</p><Notice value={action.notice}/>
    {coverage&&<details open><summary>文档覆盖 {coverage.passed} / {coverage.total}</summary><p>{coverage.note}</p><ul>{coverage.items.map(i=><li key={i.id}>{i.passed?'✓':'未通过'} {i.label}{!i.passed&&'：'+i.checks.filter(c=>!c.passed).map(c=>c.label).join('；')}</li>)}</ul></details>}
    <div className="io-pair retrieval-check-pair"><div><label>本次问题<input value={question} onChange={e=>change(()=>setQuestion(e.target.value))} placeholder="输入需要核对依据的问题"/></label>
    <fieldset className="pipeline-options"><legend>已识别指标（最多 7 个）</legend>{metrics.map(m=><label key={m.id}><input type="checkbox" checked={ids.includes(m.id)} disabled={!ids.includes(m.id)&&ids.length>=7} onChange={()=>change(()=>setIds(v=>v.includes(m.id)?v.filter(x=>x!==m.id):[...v,m.id]))}/>{m.label}</label>)}</fieldset>
    {methodsForMetrics(ids, defaults.values).map(m=><label key={m.id}>{m.label}<select value={methods[m.id]||m.defaultOption} onChange={e=>change(()=>setMethods(v=>({...v,[m.id]:e.target.value})))}>{Object.entries(m.options).map(([id,o])=><option key={id} value={id}>{o.label}{id===m.defaultOption?'（默认）':''}</option>)}</select></label>)}
    <button disabled={action.busy||!question.trim()||!ids.length} onClick={()=>action.run(async()=>setResult(await api('/api/admin/retrieval/test',{question,metricIds:ids,methods:applicableMethods(ids,methods,defaults.values)})))}>检索</button>
    </div><div><h3>检索结果</h3>{result?<div className="pipeline-retrieval"><ul>{result.checks.map(c=><li key={c.label}>{c.passed?'✓':'未通过'} {c.label}</li>)}</ul>{result.sources.map(s=><details key={s.doc+':'+s.index}><summary>{s.section} · {s.match}</summary><p className="admin-muted">{s.doc} · 内容指纹 {s.hash} · 文本相关度 {s.score.toFixed(3)}</p><pre>{s.excerpt}</pre></details>)}</div>:<p className="io-placeholder">输入问题并选择指标后，点击「检索」查看依据。</p>}</div></div>
  </section>;
}
export default function PipelinePage() {
  const resource=useResource('/api/admin/pipeline');
  if(resource.error)return <LoadError error={resource.error} reload={resource.reload}/>;
  if(!resource.data)return <p>正在读取执行流程…</p>;
  const data=resource.data;
  return <><header className="admin-heading"><div><h1>流程与审核</h1><p>查看请求从分流到回复的 {data.stages.length} 个步骤，以及各步的审核结果。</p></div></header>
    <section className="admin-card"><div className="admin-section-title"><h2>核心流程</h2><span>当前流程最近 {data.sampleSize} 条请求</span></div>
      <ol className="pipeline-stages">{data.stages.map((s,i)=><li key={s.id}><span className="pipeline-number">{i+1}</span><div><strong>{s.name}</strong><span className="admin-tag">{s.mode}</span><p>{s.description}</p><small>完成 {s.completed} · 停止 {s.blocked}</small>{stagePrompts[s.id]&&<Link to={promptLocations[stagePrompts[s.id]]}>编辑该步骤指令 →</Link>}</div></li>)}</ol>
      <p className="admin-muted">“完成”表示执行过对应检查，不是答案正确率。业务深层原因只有在记录提供直接证据时才可回答。</p>
    </section><AccessPolicy data={data} onSaved={resource.reload}/><RetrievalCheck metrics={data.metrics} defaults={data.defaults}/>
  </>;
}
