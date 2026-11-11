import { useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleX, FlaskConical, ListTree, LoaderCircle, Play } from 'lucide-react';
import { routingLabel } from '../../shared/ask-stages.js';
import { metrics } from '../../shared/metrics.js';
import { routeName } from '../agent/Trace.jsx';
import { api } from './api.js';

const examples=[
  ['单号查进度','查询订单 OUBWJ0000031176 的发货进度'],
  ['缺单号','查订单'],
  ['商品供给','查询商品供给'],
  ['缺口径','查毛利'],
  ['指标取数','上个月华东的销售额是多少？'],
  ['规则咨询','毛利率按什么口径算？'],
  ['复合问题','上月华东销售额是多少？含税销售额又是怎么计算的？'],
];
const stepTypes={workflow:'工作流',skill:'技能',tool:'工具'};
const dispositionNames={clarify:'需要补充信息',refuse:'拒绝处理',handoff:'需要人工处理',cancel:'结束查询',no_data:'没有可用数据'};

function scopeText(task) {
  const a=task?.arguments;
  if(!a)return '';
  const ids=a.metrics||(a.metric?[a.metric]:[]);
  return [...ids.map(id=>metrics[id]?.label),a.period||a.asOf,a.region,a.warehouse,a.product,a.category,
    ...(a.orderIds||[]),...(a.products||[])].filter(Boolean).join(' · ');
}

function PlanDetails({result,data}) {
  const {plan,validation,routing}=result;
  const capabilities=new Map([...data.skills,...data.tools].map(c=>[c.id,c.name]));
  const name=id=>id==='query'?'指标查询':capabilities.get(id)||id;
  const tasks=plan?[...new Set([...plan.order,...plan.tasks.map(t=>t.taskId)])].map(id=>plan.tasks.find(t=>t.taskId===id)).filter(Boolean):[];
  return <>
    <div className="pl-verdict">
      <small>本题去向</small><strong>{routingLabel(routing)}</strong>
      {routing.reason?<p>{routing.reason}</p>:result.fixedWorkflow&&<p>{routing.source==='direct'?'命中单号，无需调用模型。':'已匹配固定工作流，无需 Planner 拆解。'}</p>}
    </div>
    {validation.errors.length>0&&<ul className="pl-errors" aria-label="校验问题">{validation.errors.map((e,i)=><li key={i}>{e.message}</li>)}</ul>}
    {plan&&<>
      {tasks.length>0&&<><div className="pl-subhead"><h3>计划步骤</h3><span className="pl-quiet">{tasks.length} 项任务</span></div>
        <ol className="pl-task-list">{tasks.map((t,i)=>{
          const route=dispositionNames[t.disposition]||routeName(t.route);
          const scope=scopeText(result.proposal?.understanding.tasks.find(p=>p.taskId===t.taskId));
          return <li key={t.taskId}>
          <span className="pl-step-number">{String(i+1).padStart(2,'0')}</span>
          <div><strong>{tasks.length>1?t.request:route}</strong>
            <p>{scope||(tasks.length>1?route:t.request)}</p>
            {t.dependsOn.length>0&&<small>前置任务：{t.dependsOn.map(id=>{const index=tasks.findIndex(task=>task.taskId===id);return index<0?id:String(index+1).padStart(2,'0');}).join('、')}</small>}
            {t.steps.length>0&&<ul className="pl-step-tools">{t.steps.map(s=><li key={s.stepId}>{name(s.capabilityId)}<small>{stepTypes[s.type]}</small></li>)}</ul>}
            {t.response?.content&&<p className="pl-response">{t.response.content}</p>}
          </div>
        </li>;})}</ol></>}
      {!tasks.length&&plan.response?.content&&<p className="pl-response">{plan.response.content}</p>}
    </>}
    <div className="pl-result-meta">{result.draft?'未保存配置':'生效配置'} · Prompt {result.promptVersion} · {result.elapsedMs<1000?result.elapsedMs+' ms':(result.elapsedMs/1000).toFixed(1)+' 秒'}</div>
    <details className="pl-technical"><summary>查看计划详情</summary>
      {plan&&<dl>{[['规划说明',plan.reasoning],['调用技能',plan.selectedSkills.map(name).join('、')||'无'],['调用工具',plan.selectedTools.map(name).join('、')||'无'],['本次必需',result.required.map(name).join('、')]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      <details><summary>原始计划与校验结果（JSON）</summary><pre>{JSON.stringify(result,null,2)}</pre></details>
    </details>
  </>;
}

function PreviewResult({attempt,data}) {
  const result=attempt?.result, pending=attempt?.pending, error=attempt?.error;
  const valid=result?.validation.valid, status=!result?null:!result.plan?'未生成计划':valid?'校验通过':'校验未通过';
  return <section className="pl-result" aria-labelledby="pl-result-title">
    <div className="pl-output-heading"><h3 id="pl-result-title">预览结果</h3>
      {status&&<span role="status" className={'pl-state '+(valid?'ok':'bad')}>{valid?<CircleCheck size={13}/>:<CircleX size={13}/>} {status}</span>}</div>
    {result?<PlanDetails result={result} data={data}/>:error?<div role="alert" className="pl-failure"><strong>未能生成预览</strong><p>{error.message}</p>
      {!!error.details?.length&&<ul>{error.details.map((e,i)=><li key={i}>{e.message}</li>)}</ul>}</div>
      :<div className="pl-placeholder" role="status">
        <span className="pl-empty-icon">{pending?<LoaderCircle className="pl-spin"/>:<ListTree/>}</span>
        <strong>{pending?'正在生成计划…':'还没有预览结果'}</strong>
        <p>{pending?'正在判断去向并校验计划。':'试问后，这里会显示问题的去向和计划步骤。'}</p>
      </div>}
  </section>;
}

export default function PlannerPreview({ data, draft, dirty, question, setQuestion }) {
  const [attempt,setAttempt]=useState(null);
  const request=useRef(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  function edit(next){ if(next!==question){ request.current?.abort(); setAttempt(null); setQuestion(next); } }
  async function inspect(e) {
    e.preventDefault();
    if(!question.trim()||attempt?.pending)return;
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller; setAttempt({pending:true});
    try {
      const result=await api('/api/planner/preview',{question,configuration:dirty?draft:undefined,expectedVersion:data.configuration.version,expectedPromptVersion:data.prompt.version},controller.signal);
      if(!controller.signal.aborted)setAttempt({result});
    } catch(error){ if(!controller.signal.aborted)setAttempt({error}); }
  }
  return <section className="pl-preview-column pl-card pl-test" aria-labelledby="pl-test-title">
      <div className="pl-card-heading"><h2 id="pl-test-title"><FlaskConical/>试问预览</h2>
        <span className={'pl-state '+(dirty?'draft':'active')}><i/>{dirty?'使用未保存配置':'使用生效配置'}</span></div>
      <p className="pl-lead">用工作台的实际分流和规划逻辑试问，不执行查询。</p>
      <div className="io-pair pl-trial-pair"><form onSubmit={inspect}>
        <label htmlFor="pl-question">测试问题</label>
        <textarea id="pl-question" rows={3} maxLength={7900} placeholder="输入你想测试的业务问题…" value={question} onChange={e=>edit(e.target.value)}/>
        <div className="pl-examples" role="group" aria-label="示例问题"><span>试试</span>{examples.map(([title,value])=><button type="button" key={title} aria-pressed={question===value} onClick={()=>edit(value)}>{title}</button>)}</div>
        <button type="submit" className="primary pl-generate" disabled={!question.trim()||attempt?.pending}>{attempt?.pending?<LoaderCircle className="pl-spin" size={16}/>:<Play size={15}/>}
          {attempt?.pending?'正在预览…':'生成计划预览'}</button>
      </form><PreviewResult attempt={attempt} data={data}/></div>
    </section>;
}
