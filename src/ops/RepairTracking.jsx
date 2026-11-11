import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useResource,dateText } from '../admin/api.js';
import { LoadError } from '../admin/Admin.jsx';
import FeedbackHandling from './FeedbackHandling.jsx';
import IssueEditor from './IssueEditor.jsx';

export default function RepairTracking(){
 const [params,setParams]=useSearchParams(),r=useResource('/api/admin/badcases?'+new URLSearchParams([...params].filter(([k])=>['start','end','version','open'].includes(k)))),[filter,setFilter]=useState('全部'),[source,setSource]=useState('全部');
 if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
 const selected=r.data?.items.find(i=>i.id===params.get('issue'));
 if(selected?.feedbackId){
   const back=new URLSearchParams(params);back.delete('issue');
   return <FeedbackHandling key={selected.id} issue={selected} back={'/ops?'+back} onReload={r.reload}/>;
 }
 const list=r.data?.items.filter(c=>(filter==='全部'||filter==='未结案'&&!c.parentId&&!['已解决','确认无问题','无问题','已撤回'].includes(c.status)||c.status===filter)&&(source==='全部'||c.source===source))||[];
 return <><div className="admin-section-title"><h2>修复跟踪</h2><button onClick={r.reload}>刷新</button></div>
 <p className="admin-muted">在这里处理已确认的反馈、执行异常和评测失败，记录实际改动并关联验证报告。</p>
 {params.get('issue')&&r.data&&<IssueEditor key={params.get('issue')} id={params.get('issue')} catalog={r.data} reloadList={r.reload}/>}
 {['start','end','version','open'].some(k=>params.get(k))&&<p className="admin-muted">当前筛选：{params.get('start')||'不限开始日期'} ～ {params.get('end')||'不限结束日期'} · {params.get('version')||'全部版本'}{params.get('open')==='true'&&' · 未结案'} <button onClick={()=>setParams({tab:'repairs',...(params.has('issue')?{issue:params.get('issue')}:{})})}>清除筛选</button></p>}
 <section className="admin-card"><div className="admin-section-title"><h2>修复条目</h2><div className="ops-tabs"><select aria-label="处理状态筛选" value={filter} onChange={e=>setFilter(e.target.value)}>{['全部','未结案',...(r.data?.statuses||[])].map(v=><option key={v}>{v}</option>)}</select><select aria-label="问题来源筛选" value={source} onChange={e=>setSource(e.target.value)}>{['全部','用户反馈','执行异常','探索评测','人工发现'].map(v=><option key={v}>{v}</option>)}</select></div></div>
 <table className="admin-table"><thead><tr><th>来源 / 时间</th><th>问题</th><th>分类 / 状态</th></tr></thead><tbody>{list.map(c=><tr key={c.id}><td>{c.source}<small>{dateText(c.createdAt)}</small></td><td><button className="text-button" onClick={()=>setParams(p=>{p.set('issue',c.id);return p;})}>{c.question||c.reason}</button><small>{c.reason}</small></td><td>{c.category||'待核实'}<small>{c.status}{c.parentId?' · 已归并':''}</small></td></tr>)}</tbody></table>{!list.length&&<p className="admin-muted">当前筛选没有问题。</p>}</section>
 </>;
}
