import {useEffect, useState} from 'react';
import {ArrowRight, ArrowUpRight, BookOpen, ChevronDown, Download, Sparkles} from 'lucide-react';
import {scope,liveTasks,recordTasks,afterword} from './tasks.js';
import records from './records.json';
import promptChange from './prompt-change.json';
import './demo.css';

const seq=i=>String(i+1).padStart(2,'0');
const stepLabels={planner:'理解问题与安排任务','plan-validator':'校验计划','risk-check':'风险检查',query_product_supply:'查询商品供给'};
const date=iso=>iso.slice(0,10);
function Trace({run,title}) {
  return <section className="dg-record"><h4>{title}</h4><p>{run.reply}</p>
    <ol className="dg-steps">{run.steps.map(step=><li key={step.name}><span>{stepLabels[step.name]||step.name}</span><code>{step.name}</code><span>{step.durationMs} ms</span></li>)}</ol>
    <p><b>业务 SQL：</b>{run.sql.ok} 次成功，{run.sql.failed} 次失败。</p><small>运行号 {run.id}</small></section>;
}
function Record({id}){
  const {clarification,gate,baseline,caseReplay}=records;
  switch(id) {
    case 'trace': return <><div className="dg-pair"><Trace title="第一轮 · 等待确认" run={clarification.first}/><Trace title="第二轮 · 确认后续查" run={clarification.confirmed}/></div>
      <p>候选：{clarification.choice}。库存快照查询绑定的是商品、仓库和日期：<code>{clarification.parameters.join(' / ')}</code>。耗时来自这一次采集。</p></>;
    case 'gate': return <><p>同一问题：{liveTasks.find(t=>t.id==='order').question}。以下开关只在采集用的隔离工作区操作。</p><div className="dg-pair">{gate.changes.map(c=>
      <section className="dg-record" key={c.version}><h4>{c.enabled?'恢复订单工具':'关停订单工具'}</h4><p>{c.reply}</p><p><code>{gate.tool}</code> 调用 {c.calls} 次。{c.reason.length>0?'校验原因：'+c.reason.join('、')+'。':'新版本已允许调用。'}</p><small>配置版本 {c.version}<br/>运行号 {c.run}</small></section>)}</div></>;
    case 'prompt': return <><div className="dg-pair">{[promptChange.before,promptChange.after].map(p=><section className="dg-record" key={p.id}><h4>{p.id} · {p.date}</h4><p>{p.note}</p></section>)}</div>
      <p><b>{promptChange.after.id} 在 {promptChange.module} 新增的原文</b></p><blockquote>{promptChange.addition}</blockquote><p>这里展示两份历史版本的差异；访客可以对照阅读，无需切换运行中的版本。</p></>;
    case 'evaluation': {const c=baseline.counts;return <><div className="dg-counts">{[['已通过',c.PASS],['未通过',c.FAIL],['执行错误',c.ERROR],['待评分',c.REVIEW]].map(([label,n])=><div key={label}><b>{n}</b><span>{label}</span></div>)}</div>
      <p>全样本：{c.PASS}/{baseline.total}（{(100*c.PASS/baseline.total).toFixed(2)}%）。只看已判定的通过与失败：{c.PASS}/{c.PASS+c.FAIL}（{(100*c.PASS/(c.PASS+c.FAIL)).toFixed(2)}%）。执行错误单列。</p>
      <p>{date(baseline.date)} · Prompt {baseline.prompt} · 模型 {baseline.model} · {records.dataVersion}</p><small>批次 {baseline.batch}<br/>用例集 {baseline.caseSet} · 评分器 {baseline.evaluator}</small></>;}
    case 'replay': return <><p><b>{caseReplay.caseId} · {caseReplay.question}</b><br/>同一用例版本：<code>{caseReplay.revision}</code></p>
      <div className="dg-pair">{[caseReplay.original,caseReplay.replay].map((r,i)=><section className="dg-record" key={r.batch}><h4>{i?'隔离复跑':'历史原判'} · {r.status}</h4><p>{r.answer}</p><p>未通过：{r.failedChecks.join('、')}。</p><small>{date(r.finishedAt)} · {r.prompt} · {r.model||'固定演示规划'}<br/>任务号 {r.batch}</small></section>)}</div>
      <p>原批次中，供给工具给出了在途量，评分器没有从该工具读到预期指标。复跑使用同一题和同一用例版本，以独立任务号保存；不覆盖原判，也不据此认定已修复。</p></>;
    default:return null;
  }
}
function Task({task,index,onStart}){
  const [expanded,setExpanded]=useState(false),live=Boolean(task.question), panelId='result-'+task.id;
  return <article className="dg-task" id={task.id}>
    <span className="dg-number">{seq(index)}</span><div className="dg-task-body">
      <span className="dg-label">{task.design}</span><h3>{task.title}</h3>
      {live && <p className="dg-question"><b>{task.id==='dashboard'?'看板问题':'试问'}</b>{task.question}</p>}
      <ol className="dg-instructions">{task.steps.map(step=><li key={step}>{step}</li>)}</ol>
      <p className="dg-why"><b>设计看点</b>{task.why}</p>
      <div className="dg-task-actions">
        {live && <button className="dg-action" onClick={()=>onStart(task.id)}>{task.action}<ArrowUpRight size={15}/></button>}
        <button className={live?'dg-disclose':'dg-disclose dg-record-action'} aria-expanded={expanded} aria-controls={panelId} onClick={()=>setExpanded(!expanded)}>
          {expanded?'收起':live?'核对结果':task.action}<ChevronDown size={15} className={expanded?'dg-rotated':''}/></button>
      </div>
      {expanded && <div className="dg-result" id={panelId}><strong>{live?'已核对的结果':'已采集的运行记录'}</strong><p>{task.expect}</p>{!live&&<Record id={task.id}/>}</div>}
    </div>
  </article>;
}
export default function DemoGuide({hash,onHome,onStart}){
  useEffect(()=>{
    const previous=document.title;
    document.title='知营 · 产品演示任务';
    return ()=>{document.title=previous;};
  },[]);
  useEffect(()=>{
    const target=document.getElementById(hash.slice(1));
    if(target)target.scrollIntoView({block:'start'});
  },[hash]);
  return <div className="dg-page">
    <header className="dg-bar"><div className="dg-bar-inner"><button onClick={onHome} className="dg-brand"><span><Sparkles size={20}/></span>知营</button><span className="dg-bar-title">企业运营工作台</span><button className="dg-workbench" onClick={onHome}>进入工作台 <ArrowUpRight size={15}/></button></div></header>
    <main className="dg-wrap">
      <section className="dg-cover">
        <div className="dg-kicker"><BookOpen size={15}/> 产品演示手册</div>
        <h1>一笔库存，为什么要先问清？</h1>
        <p>业务员说「蛋奶油」，商品目录里却是「淡奶油」。从这个字开始，看知营何时追问、怎样查数，以及一条回答出错后，运营人员如何找到原因。</p>
        <div className="dg-cover-actions"><button className="dg-primary" onClick={()=>onStart('stock')}>从低置信度澄清开始 <ArrowRight size={17}/></button><a href="#live">浏览全部任务 ↓</a></div>
      </section>
      <section className="dg-scope"><div><h2>本次演示与后续运行</h2><b>本次 Demo 范围</b></div><div><p>{scope}</p><p className="dg-sample">数据截至 2026-10-28 · 31,586 笔虚构订单 · 60 款商品 · 8 个仓库</p></div></section>
      <section className="dg-section" id="live"><div className="dg-section-head"><span>01—{seq(liveTasks.length-1)} / 现场操作</span><h2>本次演示任务</h2><p>{liveTasks.length+recordTasks.length} 项任务。时间有限时，先看 01 商品澄清、03 订单续查、04 规则边界。每项都可以单独开始。</p><a href="#records">直接看后台设计 ↓</a></div>
        {liveTasks.map((t,i)=><Task key={t.id} task={t} index={i} onStart={onStart}/>)}</section>
      <section className="dg-section" id="records"><div className="dg-section-head"><span>{seq(liveTasks.length)}—{seq(liveTasks.length+recordTasks.length-1)} / 只读记录</span><h2>回答背后的五个决定</h2><p>展开查看历史版本、工具调用和逐题结果。这里展示已保存的记录，点击不会触发配置变更或批量评测。</p></div>
        {recordTasks.map((t,i)=><Task key={t.id} task={t} index={liveTasks.length+i}/>)}</section>
      <footer className="dg-footer"><h2>后续运行</h2><p>{afterword}</p><a href="/demo-tasks.md" download="知营演示任务.md"><Download size={16}/> 下载文字任务单</a></footer>
    </main>
  </div>;
}
