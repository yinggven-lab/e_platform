import {useEffect,useState} from 'react';
import {Link,useLocation,useNavigate,useSearchParams} from 'react-router';
import {ArrowLeft,ChevronRight} from 'lucide-react';
import {api,useResource,useAction,dateText} from './api.js';
import {workspaceFetch} from '../hosted.js';
import {LoadError} from './Admin.jsx';
import {AdminActions} from './AdminLayout.jsx';
import {readEvents} from '../../shared/events.js';
import {scoreStatuses} from '../../shared/eval-case.js';
import {batchTitle,caseRecordId} from '../../shared/eval-records.js';
import {isRunnableSuite,suiteCase,suiteLabels} from '../../shared/eval-suite.js';
import BatchControls from './BatchControls.jsx';
import BatchComparison,{percent} from './BatchComparison.jsx';
import EvalWorkbench from './EvalWorkbench.jsx';
import VersionQualityPage from './VersionQualityPage.jsx';
import RecordDetail from './RecordDetail.jsx';
import {RecordStatus} from './RecordScores.jsx';
import './eval.css';
import './eval-results.css';
import AnswerCard from '../ask/AnswerCard.jsx';

const states={queued:'排队中',running:'运行中',done:'已完成',error:'批次出错',cancelled:'已停止'};
const live=status=>status==='queued'||status==='running';
const modes={single:'测一道题',batch:'批量测试',ab:'对比两个指令版本'};
const statusOf=r=>r.status||(r.unverified?'REVIEW':r.error?'ERROR':r.pass===true?'PASS':r.pass===false?'FAIL':'REVIEW');
const reportLink=id=>'/admin/evals/reports?job='+encodeURIComponent(id);

function useBatch(id){
  const [data,setData]=useState(null),[error,setError]=useState(null),[rev,setRev]=useState(0);
  useEffect(()=>{
    if(!id)return;
    const c=new AbortController();let timer;
    const load=async()=>{try{
      const {batch}=await api('/api/eval/batch/'+encodeURIComponent(id),undefined,c.signal);
      if(c.signal.aborted)return;
      setData(batch);setError(null);if(live(batch.status))timer=setTimeout(load,950);
    }catch(e){if(!c.signal.aborted)setError({id,message:e.message});}};
    load();return()=>{c.abort();clearTimeout(timer);};
  },[id,rev]);
  return {job:data?.id===id?data:null,error:error?.id===id?error.message:null,reload:()=>setRev(r=>r+1)};
}

function Report({id}){
  const {job,error,reload}=useBatch(id),action=useAction();
  const navigate=useNavigate();
  const [params,setParams]=useSearchParams();
  const filter=Object.hasOwn(scoreStatuses,params.get('outcome'))?params.get('outcome'):'';
  function selectOutcome(value){
    const next=new URLSearchParams(params);
    if(value)next.set('outcome',value);else next.delete('outcome');
    setParams(next);
  }
  if(error)return <LoadError error={error} reload={reload}/>;
  if(!job)return <p role="status" className="admin-empty">正在读取评测报告…</p>;
  const outcomes=[...job.caseResults.map(r=>({...r,side:'candidate'})),...(job.baselineResults||[]).map(r=>({...r,side:'baseline'}))];
  const sort={FAIL:0,REVIEW:1,ERROR:2,PASS:3};
  const rows=outcomes.filter(r=>!filter||statusOf(r)===filter).sort((a,b)=>sort[statusOf(a)]-sort[statusOf(b)]);
  const counts={PASS:job.passed,FAIL:job.failed,REVIEW:job.review,ERROR:job.errors};
  const compare='/admin/evals/reports?compare=1&before='+encodeURIComponent(job.rerunOf||job.id)+(job.rerunOf?'&after='+encodeURIComponent(id):'');
  return <div className="ev-report"><AdminActions label="报告操作" notice={action.notice}>
    {isRunnableSuite(job.suite)&&<button className="primary" onClick={()=>navigate('/admin/evals?mode=batch&suite='+job.suite+'&rerunOf='+job.id)}>运行</button>}
    <button onClick={()=>navigate(compare)}>对比</button>
    {live(job.status)&&<button disabled={action.busy} onClick={()=>action.run(async()=>{await api('/api/eval/batch/'+id+'/stop',{});reload();})}>停止</button>}
  </AdminActions><section className="admin-card"><div className="ev-line-title"><h2>{batchTitle(job)}</h2><span className="admin-tag">{states[job.status]}</span></div>
    <p className="ev-row-meta">{dateText(job.startedAt||job.createdAt)} · {job.completed}/{job.total} 道已有结果 · {job.versionLabel||job.promptId}
      {' · '+suiteLabels[job.suite]}</p>
    <div className="ev-report-counts">{Object.entries(counts).map(([key,value])=><div key={key}><small>{scoreStatuses[key]}</small><strong>{value}</strong></div>)}</div>
    <p>质量通过率 <strong>{percent(job.passRate)}</strong>（{job.passed} / {job.passed+job.failed} 道已判定）{job.baselineId?' · 以上统计候选版本':''}</p>
    {job.changeNote&&<p className="ev-row-meta">变更说明 · {job.changeNote}</p>}
    {live(job.status)&&<p role="status">{job.status==='queued'?'等待开始执行。':'正在测第 '+(job.currentIndex+1)+' 道题。'}</p>}
    {job.pendingAction&&<div className="ev-rubric-click"><b>请完成第 {job.pendingAction.turn} 轮的点击</b>
      <p>{job.pendingAction.instruction}</p><small>第 {job.pendingAction.parentTurn} 轮原回复</small><p>{job.pendingAction.body}</p>
      <AnswerCard answer={job.pendingAction.answer} disabled={action.busy}
        onAsk={(question,context)=>action.run(async()=>{
          await api('/api/eval/batch/'+id+'/action',{actionId:job.pendingAction.id,question,context});reload();
        })}/></div>}
    {job.failure&&<p role="alert" className="admin-error">{job.failure}</p>}
    <details className="ev-report-settings"><summary>本批测试条件</summary>
      {job.judgeMethod&&<p>{job.judgeMethod}</p>}
      <dl><div><dt>测试范围</dt><dd>{suiteLabels[job.suite]} · {job.fullSet?'当时该范围内的全部用例':'选定的用例'} · {job.total} 道</dd></div>
        <div><dt>执行模型</dt><dd>{job.model||(job.provider==='mock'?'规则模式':'未记录')}</dd></div>
        <div><dt>使用的指令</dt><dd>{job.promptId||'未记录'}{job.baselineId?' · 对照 '+job.baselineId:''}</dd></div>
        {job.params?.turnTimeoutMs!=null&&<div><dt>单轮执行时限</dt><dd>{Number((job.params.turnTimeoutMs/1000).toFixed(2))} 秒</dd></div>}
      </dl>
      <details><summary>核对版本编号和原始参数</summary><pre>{JSON.stringify({skillHash:job.skillHash,evaluatorHash:job.evaluatorHash,params:job.params,snapshot:job.snapshot},null,2)}</pre></details>
      {(job.prompt||job.baseline)&&<details><summary>当时使用的指令全文</summary><pre>{JSON.stringify({candidate:job.prompt,baseline:job.baseline},null,2)}</pre></details>}</details></section>
    {job.baselineId&&<section className="admin-card"><h2>两个版本的变化</h2>
      <p>对照版本 {job.baselineId}，候选版本 {job.promptId}。{['改善','退化','无变化','未完成'].map(k=>k+' '+(job.comparisons||[]).filter(c=>c.change===k).length+' 道').join(' · ')}。</p></section>}
    {outcomes.length>0&&<section className="admin-card"><div className="ev-line-title"><h2>逐题结果</h2>
      <select aria-label="筛选逐题结果" value={filter} onChange={e=>selectOutcome(e.target.value)}><option value="">全部结果</option>
        {Object.entries(scoreStatuses).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
      <div className="ev-report-results">{rows.map(r=>{
        const key=caseRecordId(job.id,r.side,r.id),query=new URLSearchParams({record:key,from:'report'});
        if(filter)query.set('outcome',filter);
        const change=job.comparisons?.find(pair=>pair.id===r.id)?.change;
        return <Link key={key} to={'/admin/evals/records?'+query}><RecordStatus status={statusOf(r)}/>
          <span><strong>{r.question||r.name||r.id}</strong><small>{[r.id,job.baselineId&&(r.side==='baseline'?'对照版本':'候选版本'),r.side==='candidate'&&change].filter(Boolean).join(' · ')}</small></span>
          <span className="ev-report-open">{r.rubricResult&&(r.score==null?'总分未出 · ':Number(r.score.toFixed(1))+' 分 · ')}查看 <ChevronRight size={14}/></span></Link>;})}
        {!rows.length&&<p className="admin-muted">没有符合条件的结果。</p>}</div></section>}
  </div>;
}

// The single-test form consumes the actual Agent stream; the same saved Run
// appears in the record list and the batch report.
async function streamTrial(body,onJob){
  const trace=[];
  try{
    const response=await workspaceFetch('/api/agent/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw new Error('HTTP '+response.status+' · '+((await response.json().catch(()=>null))?.error||'启动测试失败。'));
    let outcome,finalId,doneId;
    for await(const {event,data} of readEvents(response)){
      trace.push({event,data});
      if(event==='batch')onJob(data.id);
      if(event==='final')finalId=data.id;
      if(event==='done')doneId=data.id;
      if(event==='evaluation')outcome=data;
    }
    if(!outcome)throw new Error('连接中断。已启动的测试仍可在评测报告中查看。');
    if((outcome.runId||['PASS','FAIL'].includes(outcome.status))&&(!outcome.runId||outcome.runId!==finalId||finalId!==doneId))throw new Error('未收到评分对应的完整回复。');
    return outcome;
  }catch(error){error.events=trace;throw error;}
}

function NewTest(){
  const [params,setParams]=useSearchParams(),mode=Object.hasOwn(modes,params.get('mode'))?params.get('mode'):'single';
  const catalog=useResource('/api/eval'),prompts=useResource('/api/admin/prompts'),action=useAction();
  const [version,setVersion]=useState(''),[baseline,setBaseline]=useState(''),[requestError,setRequestError]=useState(null);
  const sourceId=params.get('rerunOf'),source=sourceId&&catalog.data?.batches.find(j=>j.id===sourceId);
  const suite=params.get('suite')||source?.suite||'regression';
  const heads=catalog.data?.cases||[],available=heads.map(head=>suiteCase(head,suite)).filter(Boolean);
  const chosen=params.get('case')||(mode==='single'?available[0]?.id:''),c=available.find(r=>r.id===chosen);
  const promptId=version||prompts.data?.release.active,id=params.get('job');
  const chooseJob=id=>{const next=new URLSearchParams(params);next.set('job',id);setParams(next);};
  async function run(){
    setRequestError(null);
    if(mode==='single'){
      try{await streamTrial({evalCaseId:c.id,revision:c.revision,suite,promptId,interactive:true},chooseJob);}
      catch(e){setRequestError({reason:e.message,events:e.events||[]});}
    }else{const result=await api('/api/ab-tests',{promptId,baselineId:baseline,suite,caseIds:chosen?[chosen]:undefined,interactive:true});chooseJob(result.id);}
    catalog.reload();
  }
  return <div className="ev-setup"><Link className="ev-back" to="/admin/evals"><ArrowLeft size={15}/>返回版本质量</Link>
    {!id&&<section className="admin-card"><div className="ev-line-title"><h2>运行评测</h2></div>
      <div className="ops-tabs" aria-label="用例版本范围">{['regression','draft'].map(key=><button key={key} disabled={action.busy} aria-pressed={suite===key}
        onClick={()=>{setRequestError(null);setParams({mode,suite:key});}}>{suiteLabels[key]}{catalog.data?'（'+heads.filter(h=>suiteCase(h,key)).length+'）':''}</button>)}</div>
      <div className="ops-tabs" aria-label="测试方式">{Object.entries(modes).map(([key,label])=><button key={key} disabled={action.busy} aria-pressed={mode===key}
        onClick={()=>{setRequestError(null);setParams({mode:key,suite});}}>{label}</button>)}</div>
      {catalog.error||prompts.error?<LoadError error={catalog.error||prompts.error} reload={()=>{catalog.reload();prompts.reload();}}/>:
        !catalog.data||!prompts.data?<p role="status">正在读取可用的评测用例…</p>:<>
        <div className="ops-filters"><label>测试指令版本<select value={promptId||''} onChange={e=>setVersion(e.target.value)}>
          {prompts.data.versions.filter(p=>p.runnable).map(p=><option value={p.id} key={p.id}>{p.id} · {p.note}</option>)}</select></label>
          {mode==='ab'&&<label>对照指令版本<select value={baseline} onChange={e=>setBaseline(e.target.value)}><option value="">选择对照版本</option>
            {prompts.data.versions.filter(p=>p.runnable).map(p=><option key={p.id} disabled={p.id===promptId}>{p.id}</option>)}</select></label>}
          {mode!=='batch'&&<label>测试用例<select value={chosen||''} disabled={action.busy} onChange={e=>{const next={mode,suite};if(e.target.value)next.case=e.target.value;setParams(next);}}>
            {mode==='ab'&&<option value="">该范围内全部用例</option>}{chosen&&!c&&<option disabled value={chosen}>{chosen} · 当前范围不可用</option>}{available.map(item=><option key={item.id} value={item.id}>{item.id} · {item.name}</option>)}</select></label>}</div>
        {mode==='batch'?(sourceId&&(!source||source.suite!==suite)?<p role="alert">原批次不可用于当前范围，请重新选择用例。</p>:<BatchControls key={suite+':'+(sourceId||'new')} source={source} cases={available} suite={suite}
          promptId={promptId} running={false} onStarted={id=>{chooseJob(id);catalog.reload();}}/>):<>
          {c&&<p className="ev-qa">{(c.turns||[c.question]).join(' → ')}</p>}
          <AdminActions label="评测操作" notice={action.notice}><button className="primary" disabled={action.busy||!promptId||chosen&&!c||mode==='ab'&&(!baseline||baseline===promptId)||!available.length}
            onClick={()=>action.run(run)}>{action.busy?'运行中…':'运行'}</button></AdminActions></>}
        </>}
    </section>}
    {requestError&&<section className="admin-card" role="alert"><h2>评测请求未完成</h2><p>{requestError.reason}</p>
      <details open><summary>查看本次请求的完整事件</summary>{requestError.events.length?<pre>{JSON.stringify(requestError.events,null,2)}</pre>:<p>未收到执行事件。</p>}</details></section>}
    {id&&<Report key={id} id={id}/>}</div>;
}

function Reports(){
  const [params,setParams]=useSearchParams(),id=params.get('job'),comparing=params.get('compare')==='1';
  const navigate=useNavigate();
  const catalog=useResource(id&&!comparing?null:'/api/admin/evals');
  if(comparing)return <><Link className="ev-back" to="/admin/evals/reports"><ArrowLeft size={15}/>返回评测报告</Link>
    {catalog.error?<LoadError error={catalog.error} reload={catalog.reload}/>:catalog.data&&<BatchComparison jobs={catalog.data.jobs}/>}</>;
  if(id)return <><Link className="ev-back" to="/admin/evals/reports?suite=all"><ArrowLeft size={15}/>返回全部报告</Link><Report key={id} id={id}/></>;
  const selected=params.get('suite')||'regression', jobs=(catalog.data?.jobs||[]).filter(j=>selected==='all'||j.suite===selected);
  return <div className="ev-batches"><AdminActions label="评测报告操作">
    <button className="primary" onClick={()=>navigate('/admin/evals?mode=batch&suite='+(isRunnableSuite(selected)?selected:'regression'))}>运行</button>
    <button onClick={()=>setParams({compare:'1'})}>对比</button><button onClick={catalog.reload}>刷新</button>
  </AdminActions><div className="ev-heading"><div><h2>评测报告</h2><p>查看每次评测的结果。</p></div></div>
    <label className="ev-report-filter">批次范围<select value={selected} onChange={event=>setParams({suite:event.target.value})}>
      {Object.entries({...suiteLabels,all:'全部报告'}).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    {catalog.error?<LoadError error={catalog.error} reload={catalog.reload}/>:!catalog.data?<p role="status">正在读取评测报告…</p>:
      jobs.length?<div className="ev-batch-list">{jobs.map(j=><Link key={j.id} to={reportLink(j.id)} className="ev-batch-row">
        <div><small>{suiteLabels[j.suite]} · {states[j.status]} · {dateText(j.createdAt||j.startedAt)}</small><h3>{batchTitle(j)}</h3>
          <span>{j.total} 道题 · {j.passed} 通过 · {j.failed} 未通过 · {j.review} 待复核 · {j.errors} 中断未判</span>
          <small>{j.versionLabel||j.promptId}{j.baselineId?' / '+j.baselineId:''}</small></div><b>查看 <ChevronRight size={14}/></b></Link>)}</div>:
      <p className="admin-empty">这个范围暂时没有报告。</p>}</div>;
}
export default function EvalPage({readOnly=false,records=false}){
  const [params]=useSearchParams(),{search,pathname}=useLocation();
  useEffect(()=>{document.getElementById('admin-content')?.scrollTo({top:0});},[pathname,search]);
  if(readOnly)return <Reports/>;
  if(params.has('record')){
    const id=params.get('record');
    const report=params.get('from')==='report'&&id.startsWith('case:')?id.split(':')[1]:null;
    const filters=new URLSearchParams([...params].filter(([key])=>['source','status','suite','q','page'].includes(key)));
    const batchBack=report&&reportLink(report)+(Object.hasOwn(scoreStatuses,params.get('outcome'))?'&outcome='+params.get('outcome'):'');
    return <RecordDetail key={id} id={id} back={batchBack||'/admin/evals/records'+(filters.size?'?'+filters:'')} backLabel={report?'返回本批报告':'返回问答记录'}/>;
  }
  if(['mode','case','job','rerunOf'].some(k=>params.has(k)))return <NewTest/>;
  return records ? <EvalWorkbench/> : <VersionQualityPage/>;
}
