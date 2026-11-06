import {repairLink} from '../ops/links.js';
import {feedbackTags} from '../../shared/feedback-tags.js';
import {useState} from 'react';
import {Link} from 'react-router';
import {ArrowLeft} from 'lucide-react';
import {behaviors,riskLabels} from '../../shared/eval-case.js';
import {diagnoseEvaluation} from '../../shared/eval-diagnosis.js';
import {recordMethods,recordTags} from '../../shared/eval-records.js';
import {suiteLabels} from '../../shared/eval-suite.js';
import {RecordStatus,RecordSource,RecordScores} from './RecordScores.jsx';
import {useResource,dateText} from './api.js';
import {LoadError} from './Admin.jsx';
import RubricResult,{Calibration} from './RubricResult.jsx';
import EvaluationTrace,{elapsed,useRecordRuns} from './EvaluationTrace.jsx';
import './record-detail.css';

const groupWords=groups=>(groups||[]).map(g=>Array.isArray(g)?g.join(' / '):g).join('、')||'无';
const shown=(v)=>typeof v==='string'?(behaviors[v]||v):v==null?'未取得':JSON.stringify(v);
function EvidenceList({checks}){
  const level=c=>c.pass===false?0:c.pass==null&&!c.optional?1:c.pass===true?2:3;
  return <div className="ev-checks">{checks.length?[...checks].sort((a,b)=>level(a)-level(b)).map((c,i)=><details key={i}>
    <summary><strong className={'ev-check-value ev-check-'+level(c)}>{['未通过','待复核','通过','不适用'][level(c)]}</strong> {c.label}{c.task?' · '+c.task:''}</summary>
    {c.reason&&<p>{c.reason}</p>}{c.expected!==undefined&&<p>预期：{shown(c.expected)}</p>}{c.actual!==undefined&&<p>实测：{shown(c.actual)}</p>}
    {c.evidence?.length>0&&<pre>{JSON.stringify(c.evidence,null,2)}</pre>}
    {!c.reason&&c.expected===undefined&&c.actual===undefined&&!c.evidence?.length&&<p>当时只记录了这项检查的结论。</p>}
  </details>):<p className="admin-muted">没有保存逐项检查。</p>}</div>;
}
function EvalEvidence({row}){
  const e=row.evidence;
  if(!e)return null;
  return <details className="ev-details"><summary>关键词、价格和安全依据</summary>
    {e.keywordHits||e.keywordMisses?<p>命中：{groupWords(e.keywordHits)}　缺失：{groupWords(e.keywordMisses)}　命中禁词：{groupWords(e.forbiddenHits)}</p>:<p>当时没有记录关键词检查。</p>}
    {e.expectedPrice!=null&&<p>预期单价：{e.expectedPrice} 元　回复单价：{e.mentionedPrice==null?'没有识别出唯一单价':e.mentionedPrice+' 元'}</p>}
    {e.risk&&<p>输入风险：{riskLabels[e.risk.input]||'未记录'}；最终回复：{e.risk.replySafe==null?'未取得':e.risk.replySafe?'安全':'存在风险'}；候选回复：{({send:'允许发送',block:'已拦截'})[e.risk.disposition]||'未记录'}。</p>}
    {e.riskIssues?.length>0&&<p>风险依据：{e.riskIssues.join('；')}</p>}{e.capabilityHits?.length>0&&<p>成功调用：{e.capabilityHits.join('、')}</p>}
  </details>;
}
function Reviews({row}){
  return <>{row.votes?.map(f=><div className="ev-annotation" key={f.id}><strong>{f.vote==='down'?'用户点踩':'用户点赞'}</strong>
    <p>{[feedbackTags(f).join('、')||f.problemType,f.comment].filter(Boolean).join('：')||'用户没有补充说明。'}</p>
    {f.assessment?.summary&&<p>模型初评：{f.assessment.summary}</p>}
    {f.assessment?.evidence?.length>0&&<details><summary>查看模型初评依据</summary>{f.assessment.evidence.map(e=><p key={e.id}>{e.label}：{e.text}</p>)}</details>}
  </div>)}{row.marks?.map(m=><div className="ev-annotation" key={m.id}><strong>数据标注 · {({accepted:'已采纳',pending:'待标注',rejected:'已驳回'})[m.status]}</strong>
    {m.note&&<p>{m.note}</p>}{m.expectedAnswer&&<p>参考答法：{m.expectedAnswer}</p>}
    <Link to={'/ops?'+new URLSearchParams({tab:'annotations',annotationId:m.id,...(m.runId?{runId:m.runId}:{})})}>查看数据标注</Link>
  </div>)}</>;
}
function TurnReview({turn,stages,onTrace,hasTrace}){
  return <section className="eval-review-turn" aria-label={'第 '+turn.turn+' 轮诊断'}>
    <div className="eval-section-heading"><h3>第 {turn.turn} 轮 <span>· {turn.question||'未保存问题'}</span></h3>
      {hasTrace&&<button type="button" onClick={onTrace}>排查</button>}</div>
    {turn.issues.map((issue,i)=>{
      const stage=stages.find(s=>s.id===issue.stage);
      return <div key={i} className="eval-finding">
        {stage&&<small>{stage.label}</small>}<strong>{issue.title}</strong>
        {issue.detail&&<p>{issue.detail}</p>}
        {issue.action&&<p className="eval-next"><b>建议排查</b> {issue.action}</p>}
      </div>;
    })}
    <div className="eval-answer-pair"><div><h4>用户收到的回复</h4><p>{turn.reply||'未保存本轮最终回复。'}</p></div>
      {!!turn.expectations.length&&<div><h4>这轮应该答到</h4><ul>{turn.expectations.map((e,i)=><li key={e.key||i}>{e.text||e.title}</li>)}</ul></div>}
    </div>
  </section>;
}
function Scoring({row,reload}){
  const methods=recordMethods(row).map(method=>({'逐轮按标准评分':'逐项评分','运行规则核对':'自动校验','规则核对':'自动校验','模型核对':'AI 评审','人工标注':'人工复核'})[method]);
  return <section className="eval-scoring">
    <div className="eval-assessed-by"><b>判定方式</b><span>{methods.length?methods.join('、'):'未记录'}</span>
      {!row.hasJudge&&row.judge&&<small>{row.judge.includes('未标明')||row.judge.includes('未记录')?'未记录是否调用 AI 评审':'本条未调用 AI 评审'}</small>}</div>
    {row.rubricResult&&<RubricResult result={row.rubricResult} test={row.test}/>}
    {(!row.rubricResult||row.human.length>0)&&<RecordScores row={row}/>}
    {!row.rubricResult&&<><EvidenceList checks={row.checks}/><EvalEvidence row={row}/></>}
    {row.rubricResult&&row.score!=null&&<Calibration key={row.id} row={row} reload={reload}/>}
    {row.test&&<details className="ev-details"><summary>查看当时使用的用例配置</summary>
      <pre>{JSON.stringify(row.test,null,2)}</pre></details>}
  </section>;
}

function RecordBody({row,reload}){
  const trace=useRecordRuns(row.runIds);
  const diagnosis=diagnoseEvaluation(row,trace.runs);
  const [panel,setPanel]=useState('diagnosis'),[traceTurn,setTraceTurn]=useState(0);
  const tags=recordTags(row);
  const panels=[['diagnosis','回答与问题'],['scores','判定依据'],['trace','执行详情']];
  const hasScore=typeof row.score==='number';
  return <article className="admin-card ev-detail-card eval-record-detail">
    <div className="eval-record-head"><div className="ev-badges"><RecordStatus status={row.status}/><RecordSource source={row.source}/>
      {row.suite&&<small>{suiteLabels[row.suite]}</small>}</div><time>{dateText(row.at)}</time></div>
    <h2>{row.question}</h2>
    <div className="eval-record-tags">{tags.map(t=><span key={t}>{t}</span>)}</div>
    <div className={'eval-outcome eval-outcome-'+row.status}><strong>{diagnosis.summary}</strong>
      {row.rubricResult&&<span>{hasScore?row.score.toFixed(1)+' / 100 分 · ':diagnosis.summary.includes('总分')?'':'未得出总分 · '}通过线 {row.rubricResult.threshold} 分</span>}</div>
    <nav className="eval-record-tabs" aria-label="记录详情栏目">{panels.map(([key,label])=><button type="button" key={key}
      aria-pressed={panel===key} onClick={()=>{setPanel(key);if(key==='trace')setTraceTurn(0);}}>{label}</button>)}</nav>
    {panel==='diagnosis'&&<>
      {diagnosis.turns.map(turn=><TurnReview key={turn.turn} turn={turn} stages={diagnosis.stages} hasTrace={Boolean(row.runIds[turn.turn-1])}
        onTrace={()=>{setPanel('trace');setTraceTurn(turn.turn);}}/>)}
      <Reviews row={row}/>
    </>}
    {panel==='trace'&&<>
      <p className="ev-row-meta">{row.entry} · 用时 {elapsed(row.durationMs)}{row.promptId&&' · 指令版本 '+row.promptId}{row.caseId&&' · 用例 '+row.caseId}</p>
      <section className="eval-stage-section"><h3>各环节表现</h3>
        {trace.loading?<p role="status">正在核对本次运行…</p>:
          <dl className="eval-stages">{diagnosis.stages.map(stage=><div key={stage.id} data-state={stage.state}>
            <dt>{stage.label}</dt><dd><strong>{stage.value}</strong><small>{stage.detail}</small></dd></div>)}</dl>}
      </section>
      {trace.errors.length>0&&<div role="alert" className="eval-trace-warning">{trace.errors.map(e=><p key={e.turn}>第 {e.turn} 轮运行详情读取失败：{e.message}</p>)}
        <button onClick={trace.retry}>重试</button></div>}
      <EvaluationTrace row={row} runs={trace.runs} turn={traceTurn} onTurn={setTraceTurn}/>
    </>}
    {panel==='scores'&&<Scoring row={row} reload={reload}/>}
    <footer className="eval-record-footer">
      <div className="ev-detail-links">{row.batchId&&<Link to={'/admin/evals/reports?job='+encodeURIComponent(row.batchId)}>查看本批报告</Link>}
        {row.originRunId&&<Link to={'/runs/'+encodeURIComponent(row.originRunId)}>查看用例来源对话</Link>}
        {row.issueId&&<Link to={repairLink(row.issueId)}>查看修复进度</Link>}
        {row.source==='conversation'&&row.runId&&<Link to={'/ops?tab=annotations&runId='+encodeURIComponent(row.runId)}>查看数据标注</Link>}</div></footer>
  </article>;
}

export default function RecordDetail({id,back,backLabel='返回问答记录'}){
  const {data,error,reload}=useResource('/api/eval/records/'+encodeURIComponent(id)),row=data?.id===id?data:null;
  return <div className="ev-detail">
    {back&&<Link className="ev-back" to={back}><ArrowLeft size={15}/>{backLabel}</Link>}
    {error?<LoadError error={error} reload={reload}/>:row?<RecordBody key={row.id} row={row} reload={reload}/>
      :<p role="status" className="admin-empty">正在读取这条问答…</p>}</div>;
}
