import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useResource } from './api.js';
import { LoadError } from './Admin.jsx';
import MetricDefaults from './MetricDefaults.jsx';
import { AdminActions } from './AdminLayout.jsx';
export default function SemanticPage({ section }){
 const r=useResource('/api/admin/semantic'),[q,setQ]=useState(''),[params,setParams]=useSearchParams();
 const selected=params.get('item'),label={metrics:'指标口径',rules:'业务规则',knowledge:'知识文档'}[section];
 if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
 if(!r.data)return <p>正在读取{label}…</p>;
 const all=section==='metrics'?r.data.metrics:section==='rules'?Object.values(r.data.rules):r.data.documents;
 const list=all.filter(v=>JSON.stringify(v).toLowerCase().includes(q.toLowerCase())),item=list.find(v=>(v.id||v.name)===selected);
 return <>
 {section!=='metrics'&&<AdminActions><button onClick={r.reload}>刷新</button></AdminActions>}
 {section==='knowledge'&&<p className="admin-muted">这里展示随项目提供的底稿。规则问答使用的生效内容、切片与试问可在 <Link to="/admin/config/rag">RAG 配置</Link> 中查看和修改。</p>}
 <label>查找{label}<input value={q} onChange={e=>setQ(e.target.value)} placeholder="名称、标识、公式或关键词"/></label>
 <div className="admin-prompt-layout"><aside className="admin-card admin-versions" aria-label={label+'列表'}>{list.map(v=><button aria-pressed={selected===(v.id||v.name)} key={v.id||v.name} onClick={()=>setParams({item:v.id||v.name})}><strong>{v.label||v.title||v.name}</strong><span>{v.id||v.name}</span></button>)}{!list.length&&<p className="admin-muted">没有匹配的{label}。</p>}</aside><section className="admin-card">
 {item?<><h2>{item.label||item.title}</h2>{section==='metrics'?<><MetricDefaults key={item.id} metric={item} settings={r.data.defaults} reload={r.reload}/><p className="ops-formula">{item.formula}</p><p>{item.businessDefinition}</p><dl className="ops-definitions">{[['标识',item.id],['单位',item.unit],['统计粒度',item.grain],['时间含义',item.timeMode],['可用维度',item.dimensions?.join('、')],['数据来源',item.source],['更新情况',item.refresh],['口径版本',item.version]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>{item.values?.map(v=><p key={v.label}><b>{v.label}：</b>{v.text}</p>)}{item.calculationMethods?.map(m=><div key={m.id}><h3>{m.label}</h3>{Object.entries(m.options).map(([id,o])=><p key={id}><b>{o.label}{id===m.defaultOption?'（默认）':''}：</b>{o.definition}</p>)}</div>)}{item.notes?.map(v=><p key={v}>{v}</p>)}{item.ruleIds?.map(id=><Link className="ops-inline" key={id} to={'/admin/data-management/rules?'+new URLSearchParams({item:id})}>规则：{r.data.rules[id]?.label||id} →</Link>)}{item.document&&<Link className="ops-inline" to={'/admin/data-management/knowledge?'+new URLSearchParams({item:item.document})}>查看关联文档 →</Link>}</>:section==='rules'?<p>{item.text}</p>:<pre>{item.content}</pre>}</>:<p className="admin-muted">选择一项查看完整依据。</p>}</section></div></>;
}
