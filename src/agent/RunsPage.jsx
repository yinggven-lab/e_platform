import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AdminActions } from '../admin/AdminLayout.jsx';
import { api, dateText, useResource } from '../admin/api.js';
import { streamRun } from './client.js';
import {workspaceLabel} from '../hosted.js';
import {requestLabels} from '../../shared/query-outcomes.js';
import { PlanView, Steps, RiskBadge, statusLabel } from './Trace.jsx';
import './agent.css';
function History(){
  const [page,setPage]=useState(1),{data,error}=useResource('/api/runs?page='+page+'&limit=15');
  return <><h1>运行记录</h1><p className="runs-caption">选择一次对话，查看它用了什么数据、得出了什么结论。</p>{error&&<p role="alert">{error}</p>}
    <div className="runs-list">{data?.runs.map(r=><Link to={'/runs/'+r.id} key={r.id}><span><b>{r.question}</b><small>{dateText(r.createdAt)} · {workspaceLabel(r.workspace)} · {r.source}</small></span><em>{statusLabel(r.status)}</em></Link>)}</div>{data&&!data.total&&<p>还没有运行记录。</p>}
    <p className="admin-muted">第 {page} 页 · 共 {data?.total??'…'} 条</p><AdminActions label="运行记录翻页"><button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button><button disabled={!data||page*data.limit>=data.total} onClick={()=>setPage(page+1)}>下一页</button></AdminActions></>;
}
function InlineActions({children,label,notice}){
  return <div aria-label={label}>{notice&&<p role={notice.error?'alert':'status'} className={notice.error?'agent-danger':undefined}>{notice.text}</p>}<div className="runs-actions">{children}</div></div>;
}
export function RunDetail({id,embedded=false,onOpenRun}){
  const {data:r,error,reload}=useResource('/api/runs/'+encodeURIComponent(id)),[note,setNote]=useState(''),[message,setMessage]=useState(null),[explanation,setExplanation]=useState(''),[busy,setBusy]=useState(''),navigate=useNavigate();
  useEffect(()=>{if(r?.status!=='RUNNING')return;const t=setInterval(reload,1500);return()=>clearInterval(t);},[r?.status,reload]);
  async function act(kind){
    setBusy(kind);setMessage(null);
    try{
      if(kind==='retry'){const data=await streamRun('/api/run/retry',{runId:id},(event,d)=>{if(event==='step')setMessage({text:d.name+' · '+statusLabel(d.status)});});openRun(data.id);}
      else if(kind==='explain'||kind==='risk'){const d=await api('/api/explain',{runId:id,kind});setExplanation(d.explanation+'\n依据步骤：'+d.evidence.join('、'));}
      else{await api('/api/runs/'+id+'/'+kind,kind==='annotate'?{note}:{});setMessage({text:kind==='annotate'?'标注已保存。':'已在本机标记人工接管。'});setNote('');reload();}
    }catch(e){setMessage({error:true,text:e.message});}finally{setBusy('');}
  }
  if(error)return <p role="alert" className="agent-danger">{error}</p>;
  if(!r)return <p>正在读取运行记录…</p>;
  const pending=r.status==='RUNNING'||!!busy;
  const Actions=embedded?InlineActions:AdminActions;
  function openRun(runId){if(onOpenRun)onOpenRun(runId);else navigate('/runs/'+runId);}
  return <><h1>{r.question}</h1><p className="runs-caption">查看本次运行的计划、证据与处理记录 · {dateText(r.createdAt)}</p>
    <div className="runs-meta"><strong>{statusLabel(r.status)}</strong><RiskBadge risk={r.riskResult}/><span>{r.durationMs} ms</span><span>{r.model||r.provider}</span></div>
    <section><h2>最终回复</h2><p className="runs-reply">{r.finalReply||'仍在执行，完成发布检查后显示。'}</p>{r.error&&<p className="agent-danger">{r.error}</p>}
      {!embedded&&r.finalReply&&r.status!=='RUNNING'&&<div className="ops-links"><Link to={'/ops?tab=feedback&runId='+encodeURIComponent(id)}>查看这条回复的用户反馈</Link><Link to={'/ops?tab=annotations&runId='+encodeURIComponent(id)}>标注这条回复</Link></div>}</section>
    <section><h2>计划与风险</h2><PlanView plan={r.plan} errors={r.validationErrors}/><p>{r.riskResult?.reason}</p>
      <div className="runs-actions"><button onClick={()=>act('explain')} disabled={pending}>解释本次运行</button><button onClick={()=>act('risk')} disabled={pending}>解释风险判断</button></div>{explanation&&<p className="runs-reply">{explanation}</p>}</section>
    <section><h2>执行 Trace <small> {r.steps.length} 步</small></h2><Steps detail steps={r.steps}/><details><summary>运行标识与能力版本</summary><pre>{JSON.stringify({id:r.id,source:r.source,conversationId:r.conversationId,provider:r.provider,model:r.model,promptVersion:r.promptVersion,plannerVersion:r.plannerVersion,defaultsVersion:r.defaultsVersion,defaultsSnapshot:r.defaultsSnapshot,skillVersions:r.skillVersions,toolVersions:r.toolVersions},null,2)}</pre></details></section>
    <section><h2>运行处理记录</h2>
      {r.supportRequest&&<p className="run-note"><small>{dateText(r.supportRequest.at)}</small>{requestLabels[r.supportRequest.kind]} · {r.handoff?'已人工接手':'等待人工处理'}</p>}
      {r.annotations.map(n=><p key={n.id} className="run-note"><small>{dateText(n.at)}</small>{n.note}</p>)}
      <label className="run-annotate">处理备注<textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={2000} placeholder="记录问题、证据或复核结果"/></label>
      <Actions label="运行处理" notice={message}>{r.workspace!=='coze'&&<button disabled={pending||!!r.retriedBy||!!r.retryOf} onClick={()=>act('retry')}>{busy==='retry'?'重试中…':'重试'}</button>}<button disabled={pending||!!r.handoff} onClick={()=>act('handoff')}>标记人工接管</button>{r.retriedBy&&<button onClick={()=>openRun(r.retriedBy)}>查看重试记录</button>}{r.retryOf&&<button onClick={()=>openRun(r.retryOf)}>查看原运行</button>}<button className="primary" disabled={pending||!note.trim()} onClick={()=>act('annotate')}>保存</button></Actions></section></>;
}
export default function RunsPage(){
  const {id} = useParams();
  return <article className="runs-content"><Link to="/ops">← 运营中心</Link>{id?<RunDetail key={id} id={id}/>:<History/>}</article>;
}
