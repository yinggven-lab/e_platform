import { useState } from 'react';
import { Link } from 'react-router';
import { sourceName } from '../ask/answer-display.js';
import {routingStepName} from '../../shared/ask-stages.js';
import { StepInputOutput } from './StepPayload.jsx';
const labels={RUNNING:'执行中',OK:'完成',SUCCESS:'成功',NO_DATA:'无数据',PARTIAL:'部分完成',NEEDS_INPUT:'待补充',ERROR:'错误',BLOCKED:'未执行',DEGRADED:'未完成',HANDOFF:'已标记人工接管'};
export const statusLabel=s=>labels[s]||s;
const names={ask:'指标查询工作流','demo-order':'订单事实查询','product-supply':'商品供给查询','rule-consultation':'规则与指标口径问答',skills:'经营分析',safety:'风险回应',off_topic:'非业务问题',handoff:'人工处理',cancel:'查询已结束',composite:'组合查询'};
export const routeName=s=>names[s]||s||'规划中';
export const planName=plan=>plan?.validationErrors?.length?'计划校验失败':plan?.disposition==='clarify'?(plan.understanding.tasks.length>1?'待选择任务':'待补充条件'):plan?.disposition==='no_data'?'无可用数据':routeName(plan?.route);
export function PlanView({plan,errors=[]}){
  if(!plan)return null;
  return <div className="agent-plan"><strong>{planName(plan)}</strong><p>{plan.reasoning}</p>
    <dl><dt>Skill</dt><dd>{plan.selectedSkills.join('、')||(['ask','product-supply','demo-order','rule-consultation','cancel'].includes(plan.route)?'固定工作流':'未选择可执行 Skill')}</dd><dt>工具</dt><dd>{plan.selectedTools.join('、')||'无'}</dd>
    <dt>必需能力</dt><dd>{plan.mandatoryCapabilities.join('、')||'无'}</dd><dt>输入风险</dt><dd>{plan.risk.level==='high'?'高风险':'常规'} · {plan.risk.reason}</dd></dl>
    {plan.tasks?.length>1&&<ol>{plan.tasks.map(t=><li key={t.taskId}><strong>{t.taskId} · {t.request}</strong><p>{t.dependsOn.length?'等待 '+t.dependsOn.join('、'):'独立任务'}</p>{t.draft.bindings.map(b=><p key={b.field}>结果引用：{b.taskId} / {b.path} → {b.field}</p>)}</li>)}</ol>}
    {errors.map(i=><p className="agent-danger" key={i.code+i.capability}>{i.message}</p>)}</div>;
}
function RetrievalTrace({output, selection}) {
  const {passages,retrieval}=output;
  const chosen=Array.isArray(selection?.sources)?new Set(selection.sources.map(s=>s.id)):null;
  return <details className="rule-trace"><summary>查看检索与引用 · {passages.length} 段</summary>
    <p>关键词和向量各取最多 {retrieval.channelK} 段。{retrieval.expansionReference && '补充片段关联 '+retrieval.expansionReference+'。'}
      {chosen && '本任务选用了 '+passages.filter(p=>chosen.has(p.id)).length+' 段文档原文。'}</p>
    <table><thead><tr><th scope="col">返回章节</th><th scope="col">关键词名次</th><th scope="col">向量名次</th><th scope="col">证据选择</th></tr></thead>
      <tbody>{passages.map(p=><tr key={p.id}><td>{sourceName(p.doc)} · {p.section}</td>
        <td>{p.keywordRank??'未入围'}</td><td>{p.vectorRank??'未入围'}</td><td>{chosen?(chosen.has(p.id)?'已选用':'未选用'):'未记录'}</td></tr>)}</tbody></table>
  </details>;
}
function StepDetails({step}) {
  const [open,setOpen]=useState(false);
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>查看输入与输出</summary>
    {open&&<>{step.type&&<small>步骤类型：{step.type}</small>}<StepInputOutput step={step}/></>}
  </details>;
}
export function Steps({steps=[],detail=false}){
  return <ol className="agent-steps">{steps.map(s=><li key={s.stepId} className={['ERROR','BLOCKED'].includes(s.status)?'agent-danger':''}>
    <div><b>{s.taskId?s.taskId+' / ':''}{s.stepId}</b><span>{s.type==='router'?routingStepName(s):s.name}</span><small>{statusLabel(s.status)} · {s.durationMs} ms</small></div>
    {s.error&&<p>{s.error}</p>}
    {detail&&s.name==='retrieve_rules'&&s.output?.retrieval&&<RetrievalTrace output={s.output}
      selection={steps.find(next=>next.taskId===s.taskId&&next.name==='select-rule-evidence'&&next.status==='OK')?.output}/>}
    {detail&&<StepDetails step={s}/>}
  </li>)}</ol>;
}
export function RiskBadge({risk}){
  if(!risk)return null;
  return <span className={'agent-risk '+(!risk.allowed||risk.level==='high'?'attention':'')}>{risk.level==='high'?'已识别高风险 · ':''}{risk.allowed?'发布检查通过':'已阻止发布'}</span>;
}
export function ChatTrace({m}){
  return <div className="agent-trace">{m.scope&&<p className="agent-scope">{m.scope}</p>}
    {m.evidence?.length>0&&<details><summary>结论依据 · {m.evidence.length} 条</summary><ul>{m.evidence.map(f=><li key={f.id}><b>{f.id}</b> {f.text}</li>)}</ul></details>}
    {m.issues?.length>0&&<p className="agent-danger">{m.issues.map(x=>x.message).join('；')}</p>}
    <div className="agent-trace-bar"><RiskBadge risk={m.risk}/>{m.status&&<span>{statusLabel(m.status)}</span>}{m.runId&&<Link to={'/runs/'+m.runId}>运行详情 ↗</Link>}</div>
    <details><summary>查看计划和步骤 · {m.steps.length} 步</summary><PlanView plan={m.plan} errors={m.issues}/><Steps steps={m.steps}/></details>
  </div>;
}
