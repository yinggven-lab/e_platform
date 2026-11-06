import { useState } from 'react';
import { Link,Navigate,useSearchParams } from 'react-router';
import { api,useResource,useAction,dateText } from '../admin/api.js';
import { AdminActions } from '../admin/AdminLayout.jsx';
import { LoadError } from '../admin/Admin.jsx';
import Evidence from '../admin/Evidence.jsx';
import {feedbackLink,repairLink} from './links.js';

function ExecutedSkill({report,id,revision,f,patch}){
 const detail=useResource('/api/eval/batch/'+encodeURIComponent(report));
 if(detail.error)return <LoadError error={detail.error} reload={detail.reload}/>;
 if(!detail.data||detail.data.batch.id!==report)return <p>正在读取用例执行的 Skill…</p>;
 const found=detail.data.batch.caseResults.find(v=>v.id===id&&v.revision===revision&&v.pass);
 const choices=[...new Map((found?.skillUses||[]).map(s=>[s.id+':'+s.revision,s])).entries()];
 if(!choices.length)return <p>该用例未执行 Skill。</p>;
 const value=f.fixSkillId+':'+f.fixVersion;
 return <label>用例实际执行的 Skill<select value={choices.some(([key])=>key===value)?value:''} onChange={event=>{
   const item=choices.find(([key])=>key===event.target.value)?.[1];
   patch({fixSkillId:item?.id||'',fixVersion:item?.revision||''});
 }}><option value="">选择 Skill 及版本</option>{choices.map(([key,s])=><option key={key} value={key}>{s.name||s.id} · {s.version} · {s.revision.slice(0,12)}</option>)}</select></label>;
}
function VerifiedReport({f,patch,caseEntry}){
 const id=caseEntry.id,revision=caseEntry.active.revision;
 const reports=useResource('/api/admin/evals?'+new URLSearchParams({caseId:id,revision}));
 if(reports.error)return <LoadError error={reports.error} reload={reports.reload}/>;
 const jobs=reports.data?.jobs||[];
 const selected=jobs.find(j=>j.id===f.verificationId);
 return <><label>通过当前用例版本的报告<select value={selected?.id||''} onChange={event=>patch({verificationId:event.target.value,fixSkillId:'',fixVersion:''})}>
   <option value="">选择验证报告</option>{jobs.map(j=><option key={j.id} value={j.id}>{j.promptId} · {dateText(j.startedAt)}</option>)}
 </select></label>
 {!jobs.length&&reports.data&&<p>还没有通过这份用例的报告。 <Link to={'/admin/evals?case='+encodeURIComponent(id)}>去运行回归 →</Link></p>}
 {selected&&f.fixType==='Skill'&&<ExecutedSkill report={selected.id} id={id} revision={revision} f={f} patch={patch}/>}
 {selected&&f.fixType==='Prompt'&&<label>回归使用的 Prompt 版本<select value={f.fixVersion===selected.promptId?f.fixVersion:''} onChange={e=>patch({fixVersion:e.target.value})}>
   <option value="">未关联</option><option value={selected.promptId}>{selected.promptId}</option></select></label>}
 </>;
}
export function IssueEditor({id,annotationId,catalog,reloadList,onClose}){
 const r=useResource('/api/admin/badcases/'+encodeURIComponent(id));
 if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
 if(!r.data)return <p>正在读取问题证据…</p>;
 return <RepairForm id={id} issue={r.data} annotationId={annotationId} catalog={catalog} reload={r.reload} reloadList={reloadList} onClose={onClose}/>;
}
function RepairForm({id,issue:i,annotationId,catalog,reload,reloadList,onClose}){
 const cases=useResource('/api/eval'),a=useAction(),[child,setChild]=useState('');
 const [f,setF]=useState(()=>({status:catalog.statuses.includes(i.status)?i.status:'待处理',category:i.category||'待核实',
   review:i.review||'',fixType:i.fixType||'',fixSkillId:i.fixSkillId||'',fixVersion:i.fixVersion||'',
   fixNote:i.fixNote||'',regressionCaseId:i.regressionCaseId||'',verificationId:i.verificationId||''}));
 const patch=fields=>setF(p=>({...p,...fields})),change=(k,v)=>patch({[k]:v});
 const feedbackIssue=i.source==='用户反馈'||Boolean(i.feedbackId);
 const eligible=(cases.data?.cases||[]).filter(c=>c.enabled&&c.active&&!c.active.needsReview&&(!feedbackIssue||(i.feedbackId&&c.active.sourceIssue===id&&c.active.sourceFeedback===i.feedbackId)));
 const selectedCase=eligible.find(c=>c.id===f.regressionCaseId);
 const fromReply=feedbackIssue || !i.evaluationId && Boolean(i.requestId||i.runId);
 const caseTarget=fromReply?'/ops?'+new URLSearchParams({tab:'annotations',...(annotationId?{annotationId}:i.requestId?{requestId:i.requestId}:{runId:i.runId})})
   :'/admin/evals/cases?issue='+encodeURIComponent(id);
 return <section className="admin-card"><h2>修复记录</h2><p>{i.reason}</p>{i.comment&&<blockquote>{i.comment}</blockquote>}
 {i.parentId&&<p>已关联至 <Link to={repairLink(i.parentId)}>主问题 →</Link></p>}
 {i.feedbackId&&!onClose&&<p><Link to={feedbackLink(i.feedbackId)}>查看反馈处理详情 →</Link></p>}
 {i.runId&&<p className="ops-links"><Link to={'/runs/'+encodeURIComponent(i.runId)}>查看样本 Run</Link><Link to={'/ops?tab=annotations&runId='+encodeURIComponent(i.runId)}>查看数据标注</Link></p>}
 <Evidence record={i.request||i.evaluation}/>
 {i.evaluationId&&<Link to={'/admin/evals/reports?job='+i.evaluationId}>查看对应评测报告 →</Link>}
 <div className="admin-field-pair"><label>处理状态<select value={f.status} onChange={e=>change('status',e.target.value)}>{catalog.statuses.map(s=><option key={s}>{s}</option>)}</select></label><label>核对后的问题类型<select value={f.category} onChange={e=>change('category',e.target.value)}>{catalog.categories.map(s=><option key={s}>{s}</option>)}</select></label></div>
 <label>修复说明 / 验证依据<textarea rows={3} value={f.review} onChange={e=>change('review',e.target.value)} placeholder="记录已确认的证据；尚不能确认的原因保留为待核实"/></label>
 <label>修复类型<select value={f.fixType} onChange={e=>patch({fixType:e.target.value,fixVersion:'',fixSkillId:''})}><option value="">尚未确定</option>{['Prompt','Skill','数据','计算规则','服务配置'].map(s=><option key={s}>{s}</option>)}</select></label>
 <label>实际修复内容<textarea rows={2} value={f.fixNote} onChange={e=>change('fixNote',e.target.value)}/></label>
 {cases.error?<LoadError error={cases.error} reload={cases.reload}/>:<div className="admin-field-pair"><label>回归案例<select value={selectedCase?.id||''} onChange={e=>patch({regressionCaseId:e.target.value,verificationId:'',fixSkillId:'',fixVersion:''})}><option value="">尚未关联</option>{eligible.map(v=><option key={v.id} value={v.id}>{v.id} · {v.active.question}</option>)}</select></label>
 {selectedCase&&<VerifiedReport key={selectedCase.id+selectedCase.active.revision} caseEntry={selectedCase} f={f} patch={patch}/>}</div>}
 <p className="admin-muted">关闭问题前需用当前已确认的用例通过回归。Prompt 或 Skill 修复还需核对本次实际执行的版本。</p>
 <AdminActions label="修复跟踪操作" notice={a.notice}>
   <button className="primary" disabled={a.busy||!f.review.trim()} onClick={()=>a.run(async()=>{
     await api('/api/admin/badcases/'+encodeURIComponent(id),f);
     reload();reloadList();a.setNotice({text:'修复记录已保存。'});onClose?.();
   })}>保存修复记录</button>
   {onClose&&<button type="button" disabled={a.busy} onClick={onClose}>取消编辑</button>}
   <Link to={caseTarget}>{fromReply?'查看来源标注':'创建回归案例'} →</Link>
 </AdminActions>
 <details><summary>关联同类问题</summary><div className="admin-actions"><select aria-label="关联问题" value={child} onChange={e=>setChild(e.target.value)}><option value="">选择另一条问题</option>{catalog.items.filter(c=>c.id!==id&&!c.parentId&&!c.linkedIds?.length).map(c=><option key={c.id} value={c.id}>{c.question||c.reason}</option>)}</select><button disabled={a.busy||!child||i.parentId} onClick={()=>a.run(async()=>{await api('/api/admin/badcases/'+id+'/link',{childId:child});setChild('');reload();reloadList();})}>归并</button></div>{i.linked?.map(c=><p key={c.id}><Link to={repairLink(c.id)}>{c.question||c.reason} →</Link></p>)}</details>
 <details><summary>处理历史 · {i.history?.length||0} 条</summary>{i.history?.map((h,n)=><div key={n}><h3>{dateText(h.at)} · {h.action}</h3><pre>{typeof h.detail==='string'?h.detail:JSON.stringify(h.detail,null,2)}</pre></div>)}</details>
 </section>;
}
export default function RepairTracking(){
 const [params,setParams]=useSearchParams(),r=useResource('/api/admin/badcases?'+new URLSearchParams([...params].filter(([k])=>['start','end','version','open'].includes(k)))),[filter,setFilter]=useState('全部'),[source,setSource]=useState('全部');
 if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
 const selected=r.data?.items.find(i=>i.id===params.get('issue'));
 if(selected?.feedbackId){
   const back=new URLSearchParams(params);back.delete('issue');
   return <Navigate replace to={feedbackLink(selected.feedbackId)} state={{repairReturn:'/ops?'+back}}/>;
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
