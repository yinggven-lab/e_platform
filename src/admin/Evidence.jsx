import { dateText } from './api.js';
import { Steps } from '../agent/Trace.jsx';
export default function Evidence({record}) {
  if(!record)return null;
  const answer=record.answer||record.events?.filter(e=>e.event==='final').at(-1)?.data.presentation?.answer||record.events?.filter(e=>e.event==='answer').at(-1)?.data;
  const plan=record.plan||record.events?.filter(e=>e.event==='plan').at(-1)?.data||record.events?.filter(e=>e.event==='trace'&&e.data.id==='plan'&&e.data.status==='succeeded').at(-1)?.data.detail;
  const steps=[...new Map((record.events||[]).filter(e=>e.event==='step').map(e=>[e.data.stepId,e.data])).values()];
  const answers=record.events?.filter(e=>e.event==='answer').map(e=>e.data)||[];
  const history=record.turns?.length>1?record.turns.slice(0,-1):record.context?.history;
  return <div className="ops-evidence">
    <div className="admin-section-title"><h2>原始问答</h2><span>{dateText(record.createdAt)} · {record.promptVersion||answer?.promptVersion} · {record.model||answer?.model||'规则计算'}</span></div>
    <p className="ops-question">{record.turns?.at(-1)||record.question}</p>
    {history?.length>0&&<p className="admin-muted">前序问题：{history.join(' → ')}</p>}
    <p className="ops-answer">{answer?.content||record.content||record.error||'本次没有最终回答'}</p>
    {answer?.scope&&<p className="admin-muted">{answer.scope}</p>}
    {answers.length>1&&<details><summary>逐轮问答 · {answers.length} 轮</summary>{answers.map((a,i)=><div key={i}><p className="ops-question">{record.turns?.[i]||'第 '+(i+1)+' 轮'}</p><p className="ops-answer">{a.content}</p></div>)}</details>}
    {plan&&<details><summary>识别的任务与查询范围</summary><p>{(answer?.definitions||[]).map(d=>d.label).join('、')||plan.metrics?.join('、')}</p><pre>{JSON.stringify(plan.understanding||{时间:plan.time,筛选:plan.filters,统计口径:plan.methods},null,2)}</pre></details>}
    {!!answer?.definitions?.length&&<details><summary>当时使用的计算口径</summary>{answer.definitions.map(d=><div key={d.id}><h3>{d.label}</h3><p>{d.formula}</p><p>{d.definition}</p></div>)}</details>}
    <details><summary>执行步骤与详细依据</summary>{steps.length>0&&<Steps steps={steps}/>}{record.events?.filter(e=>e.event==='trace').map((e,i)=><details key={i}><summary>{e.data.title} · {e.data.status==='succeeded'?'完成':e.data.status==='blocked'?'已拦截':'执行中'} {e.data.ms!=null&&(' · '+e.data.ms+' ms')}</summary><pre>{JSON.stringify(e.data.detail,null,2)}</pre></details>)}</details>
    {record.snapshot&&<details><summary>数据、口径和模型版本记录</summary><pre>{JSON.stringify(record.snapshot,null,2)}</pre></details>}
    {record.sessionId&&<p className="admin-muted">会话标识：{record.sessionId}</p>}
  </div>;
}
