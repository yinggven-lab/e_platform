import {useEffect,useState} from 'react';
import {Link} from 'react-router';
import {api} from './api.js';
import {executionStepName} from '../../shared/eval-diagnosis.js';
import {skillEvidenceIssues} from '../../shared/skill-evidence-issues.js';
import {statusLabel} from '../agent/Trace.jsx';

export const elapsed = value => value==null ? '未记录' : value<1000 ? value+' 毫秒' : (value/1000).toFixed(1)+' 秒';
const emptyRuns=[];
export function useRecordRuns(ids=emptyRuns){
  const [records,setRecords]=useState(null),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!ids.length)return;
    const controller=new AbortController();
    async function load(){
      const results=await Promise.allSettled(ids.map(id=>api('/api/runs/'+encodeURIComponent(id),undefined,controller.signal)));
      if(controller.signal.aborted)return;
      setRecords({ids,attempt,runs:results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]),
        errors:results.flatMap((r,index)=>r.status==='rejected'?[{turn:index+1,message:r.reason.message}]:[])});
    }
    void load();
    return ()=>controller.abort();
  },[ids,attempt]);
  const current=records?.ids===ids && records.attempt===attempt ? records : null;
  return {runs:current?.runs||emptyRuns,errors:current?.errors||[],loading:ids.length>0 && !current,retry:()=>setAttempt(i=>i+1)};
}

function Payload({title,value}){
  return <div><h4>{title}</h4>
    {value?.withheld ? <p>候选回复内容受保护，运行记录只保留摘要。</p>
      :value==null ? <p>这一步没有保存{title}。</p>
      :<pre tabIndex={0} aria-label={title+'内容'}>{typeof value==='string'?value:JSON.stringify(value,null,2)}</pre>}</div>;
}

// Large tool outputs are mounted only while a step is open.
function Step({step,index}){
  const [open,setOpen]=useState(false);
  const failed=step.status==='ERROR'||step.status==='BLOCKED';
  return <details className={'eval-step'+(failed?' eval-step-error':'')} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><span className="eval-step-index">{index+1}</span><strong>{executionStepName(step)}</strong>
      <span className="eval-step-state">{statusLabel(step.status)||'未记录状态'}</span><small>{elapsed(step.durationMs)}</small></summary>
    {open&&<div className="eval-step-body"><small>{step.name}{step.taskId?' · '+step.taskId:''}</small>
      {step.error&&<p className="admin-error">{step.error} {Object.hasOwn(skillEvidenceIssues,step.evidenceIssue)&&skillEvidenceIssues[step.evidenceIssue][0]}</p>}
      <div className="eval-io"><Payload title="输入" value={step.input}/><Payload title="输出" value={step.output}/></div></div>}
  </details>;
}

function Archive({events}){
  const saved=new Map();
  for(const event of events.filter(e=>e.event==='trace'||e.event==='step')){
    const key=event.data?.stepId||event.data?.id;
    saved.set(key?[event.turn,event.event,key].join(':'):saved.size,event);
  }
  const steps=[...saved.values()];
  const states={running:'执行中',succeeded:'完成',failed:'出错',blocked:'已拦截',skipped:'已跳过'};
  if(!steps.length)return <p className="admin-muted">这条记录没有保存执行步骤。</p>;
  return <div>{steps.map((event,index)=>{
    const s=event.data||{};
    return <details key={index} className="eval-step"><summary>第 {event.turn||1} 轮 · {s.title||executionStepName(s)} · {states[s.status]||statusLabel(s.status)||'已记录'}</summary>
      <div className="eval-io"><Payload title="输入" value={s.input}/><Payload title="输出" value={s.output}/></div>
      {s.detail&&<Payload title="记录详情" value={s.detail}/>}</details>;
  })}</div>;
}

export default function EvaluationTrace({row,runs,turn,onTurn}){
  const entries=(row.runIds||[]).map((id,i)=>({turn:i+1,run:runs.find(r=>r.id===id)}));
  const shown=entries.filter(e=>turn===0||turn===e.turn);
  const [raw,setRaw]=useState(false);
  return <section className="eval-trace"><div className="eval-section-heading"><h3>执行过程</h3>
    {entries.length>1&&<label>查看轮次<select value={turn} onChange={e=>onTurn(Number(e.target.value))}>
      <option value={0}>全部轮次</option>{entries.map(e=><option key={e.turn} value={e.turn}>第 {e.turn} 轮</option>)}</select></label>}</div>
    {shown.map(entry=>{const run=entry.run;
      if(!run)return <div key={entry.turn}><p className="admin-muted">第 {entry.turn} 轮尚未取得完整运行，以下为评测时保存的事件。</p>
        <Archive events={(row.events||[]).filter(e=>e.turn===entry.turn||entries.length===1&&!e.turn)}/></div>;
      return <div className="eval-trace-turn" key={run.id}><div className="eval-section-heading"><h4>第 {entry.turn} 轮 · {run.question}</h4>
        <Link to={'/runs/'+encodeURIComponent(run.id)}>打开运行记录</Link></div>
        {run.plan?.reasoning&&<details className="eval-plan-note"><summary>查看规划摘要</summary><p>{run.plan.reasoning}</p></details>}
        {(run.steps||[]).length?run.steps.map((step,i)=><Step key={step.stepId||i} step={step} index={i}/>):<p>本轮没有保存步骤。</p>}
      </div>;
    })}
    {!entries.length&&<Archive events={row.events||[]}/>}
    {!!row.events?.length&&<details className="ev-details" onToggle={e=>setRaw(e.currentTarget.open)}><summary>原始事件（{row.events.length}）</summary>
      {raw&&<pre>{JSON.stringify(row.events,null,2)}</pre>}</details>}
  </section>;
}
