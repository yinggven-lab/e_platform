import {useEffect,useId,useRef,useState} from 'react';
import {Link,useNavigate} from 'react-router';
import {ChevronDown} from 'lucide-react';
import {dateText,useResource} from './api.js';
import {LoadError} from './Admin.jsx';
import {AdminActions} from './AdminLayout.jsx';
import {scoreStatuses} from '../../shared/eval-case.js';
import {caseRecordId} from '../../shared/eval-records.js';
import './version-quality.css';

const percent = value => value == null ? '—' : (value*100).toFixed(2)+'%';
const deltaText = value => value == null ? '—' : Math.abs(value)<0.0000001 ? '持平' :
  (value>0 ? '+' : '−')+(Math.abs(value)*100).toFixed(2)+' 个百分点';
const reportLink = id => '/admin/evals/reports?job='+encodeURIComponent(id);
const labels = {regress:'新增退化',fixed:'新通过',persistent:'持平未通过',pending:'中断 / 待复核',stable:'持平通过'};
const badges = {regress:'退',fixed:'过',persistent:'平'};

function ChangeBadge({change}) {
  return badges[change] ? <span className={'vq-badge vq-'+change} aria-label={labels[change]}>{badges[change]}</span> : null;
}
function AnswerVersion({answer,version,row}) {
  return <section className="vq-answer" aria-label={version.label+'回复'}>
    <div className="vq-answer-heading"><h4>{version.label} · {version.promptId}</h4><span className={'vq-status vq-status-'+answer.status}>{scoreStatuses[answer.status]}</span></div>
    <p className="vq-reason">{answer.reason || '未记录判定说明'}{answer.score != null && ' · '+answer.score+' 分'}</p>
    {answer.turns.map((turn,index)=><div className="vq-turn" key={index}>
      {(row.questions.length>1 || answer.turns.length>1)&&<h5>第 {turn.turn} 轮 · {row.questions[turn.turn-1] || '实际回复'}</h5>}
      <div className="vq-reply">{turn.reply || '未取得可展示的回复'}</div>
    </div>)}
    <Link className="vq-diagnosis" to={'/admin/evals/records?'+new URLSearchParams({record:caseRecordId(version.id,'candidate',row.caseId),from:'report'})}>查看详情</Link>
  </section>;
}
export function QualityCaseCard({row,previous,current}) {
  const [open,setOpen] = useState(false),id = useId(),cardRef = useRef(null);
  useEffect(()=>{if(open)cardRef.current?.scrollIntoView({block:'start'});},[open]);
  const toggle = ()=>setOpen(value=>!value);
  return <article ref={cardRef} className={'vq-case vq-case-'+row.change}>
    <div className="vq-case-heading"><div className="vq-case-title">
      <ChangeBadge change={row.change}/><div><h3><button type="button" className="vq-question" aria-expanded={open} aria-controls={id} onClick={toggle}>{row.question}</button></h3>
        <p>{row.category || '未分类'}{row.questions.length>1 && ' · '+row.questions.length+' 轮'} · {scoreStatuses[row.before.status]} → {scoreStatuses[row.after.status]} · {labels[row.change]}</p>
      </div></div><button type="button" className="vq-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>{open ? '收起' : '对比'}<ChevronDown size={15}/></button></div>
    {open&&<div className="vq-case-detail" id={id}>
      <div className="vq-answers">
        <AnswerVersion answer={row.before} version={{...previous,label:'上一版'}} row={row}/>
        <AnswerVersion answer={row.after} version={{...current,label:'当前版'}} row={row}/>
      </div>
    </div>}
  </article>;
}
function MetricValue({value}) {
  if (!value) return '—';
  return <><strong>{percent(value.rate)}</strong><small>{value.passed} / {value.decided} 已核对</small></>;
}
function QualityView({data,reload}) {
  const navigate=useNavigate();
  const {current,previous,comparison} = data;
  const initial = ['regress','fixed','persistent','pending','stable'].find(k=>comparison?.counts[k]) || 'regress';
  const [filter,setFilter] = useState(initial),[view,setView] = useState('metrics'),casesRef = useRef(null);
  const comparable = comparison?.comparable,pass = comparable ? comparison.pass.after.rate : current?.passRate;
  const metrics = previous ? (comparison?.[view] || []) : data[view];
  const rows = (comparison?.rows || []).filter(r=>filter === 'all' || r.change === filter);
  function selectChange(value) { setFilter(value); casesRef.current?.scrollIntoView({block:'start',behavior:'smooth'}); }
  return <div className="vq-page">
    <AdminActions label="版本质量操作">
      <button type="button" className="primary" onClick={()=>navigate('/admin/evals?mode=batch')}>运行</button>
      <button type="button" onClick={reload}>刷新</button>
      <button type="button" disabled title="当前没有可恢复的完整版本">回滚</button>
    </AdminActions>
    <div className="vq-heading"><div><h2>版本质量</h2><p>当前版本 {data.active.promptId}
      {current&&<> · {dateText(current.finishedAt)} · {current.total} 道题</>}
      {comparable&&<> · 对比上一版 {previous.promptId}</>}</p></div>
      {current&&<Link to={reportLink(current.id)}>查看报告</Link>}
    </div>
    <div className={'vq-state'+(comparison?.counts.regress ? ' vq-warning' : '')} role="status">
      {comparable ? `发现 ${comparison.counts.regress} 条新增退化，${comparison.counts.fixed} 条新通过。` : data.reason}
      {comparable&&<span>共同已判定题目通过率{deltaText(comparison.pass.delta) === '持平' ? '持平' : '变化 '+deltaText(comparison.pass.delta)}。</span>}
      {data.latestReport&&<Link to={reportLink(data.latestReport.id)}>查看最近报告</Link>}
    </div>
    <div className="vq-stats" aria-label="版本质量概况">
      <div className="vq-metric"><span>{comparable ? '共同题目通过率' : '正式回归通过率'}</span><strong>{percent(pass)}</strong>
        <small>{comparable ? percent(comparison.pass.before.rate)+' → '+percent(pass)+' · '+deltaText(comparison.pass.delta)
          : current ? `${current.passed} / ${current.passed+current.failed} 已判定 · 无上一版涨跌` : '等待当前版本正式回归'}</small></div>
      <div className="vq-metric"><span>路由准确率</span><strong>{percent(data.routeAccuracy.rate)}</strong>
        <small>{current?`${data.routeAccuracy.hit} 轮正确 / ${data.routeAccuracy.hit+data.routeAccuracy.miss} 轮可核对 · ${data.routeAccuracy.pending} 轮待确定`:'等待当前版本正式回归'}</small></div>
      {[['regress','此前通过 → 本版未通过'],['fixed','此前未通过 → 本版通过']].map(([key,hint])=><button type="button" className={'vq-metric vq-metric-'+key} key={key} disabled={!comparable} onClick={()=>selectChange(key)}>
        <span>{labels[key]} <ChangeBadge change={key}/></span><strong>{comparable ? comparison.counts[key] : '—'}</strong><small>{hint}</small></button>)}
    </div>
    {current&&<p className="vq-coverage">当前完整回归：{current.passed} 通过 / {current.failed} 未通过 / {current.review} 待复核 / {current.errors} 中断 · 已判定 {current.passed+current.failed}/{current.total} · 通过率 {percent(current.passRate)}
      {comparable&&<> · 两版共同已判定 {comparison.pass.paired}/{comparison.compared}</>}</p>}
    <section className="vq-section" aria-label="指标变化"><div className="vq-section-heading"><h3>指标变化</h3><div className="vq-switch">
      {[['metrics','核心指标'],['scenes','业务场景']].map(([key,label])=><button type="button" key={key} aria-pressed={view===key} onClick={()=>setView(key)}>{label}</button>)}</div></div>
      <div className="vq-table-wrap"><table><thead><tr><th>{view==='metrics' ? '指标' : '业务场景'}</th><th>上一版</th><th>当前版</th><th>变化</th><th>核对进度</th></tr></thead>
        <tbody>{metrics.map(metric=><tr key={metric.key}><th scope="row">{metric.key==='rules'?'检查通过率':metric.label}</th><td><MetricValue value={metric.before}/></td><td><MetricValue value={metric.after}/></td>
          <td className={metric.delta>0 ? 'vq-improved' : metric.delta<0 ? 'vq-declined' : ''}>{deltaText(metric.delta)}</td><td>{metric.paired}/{metric.total}{metric.pending>0&&<small>{metric.pending} {metric.unit||'题'}待确定</small>}</td></tr>)}</tbody></table></div>
      {!metrics.length&&<p className="vq-empty">暂无符合条件的正式回归指标。</p>}
    </section>
    <section className="vq-section" ref={casesRef} aria-label="相同用例的回归差异"><div className="vq-section-heading"><h3>相同用例的回归差异</h3></div>
      {comparable ? <><div className="vq-filters" aria-label="变化类型">{[...Object.entries(labels),['all','全部共同题目']].map(([key,label])=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label} {key==='all' ? comparison.compared : comparison.counts[key]}</button>)}</div>
        <div className="vq-case-list">{rows.map(row=><QualityCaseCard key={row.caseId} row={row} previous={previous} current={current}/>)}</div>
        {!rows.length&&<p className="vq-empty">没有{labels[filter] || '符合条件'}的共同题目。</p>}</>
        : <div className="vq-empty"><p>{data.reason}</p>{current&&<Link to={reportLink(current.id)}>查看当前基线的未通过、待复核与中断问题</Link>}</div>}
    </section>
    {current&&<details className="vq-explanation"><summary>统计说明</summary>
      <p>通过率只统计已判定的题目；待复核和中断未判不计入分母。当前 {current.total} 道题中，{current.passed} 通过、{current.failed} 未通过、{current.review} 待复核、{current.errors} 中断未判。</p>
      <p>版本变化只对比两版中用例内容和判定标准一致的题目。口径准确率与拒答正确率在全部样本核对后显示百分比。</p>
      <p>路由准确率按轮计算：实际进入的流程符合人工预期才算正确。未标注、未运行或没有分流记录的轮次不计入分母；比较两版时只使用双方都能核对的轮次。</p>
      {comparison&&<p>未计入对比：新增 {comparison.excluded.added} 题、移除 {comparison.excluded.removed} 题、内容变化 {comparison.excluded.revised} 题、标准不同 {comparison.excluded.criteria} 题、结果不完整 {comparison.excluded.evidence} 题。
        {comparison.differences.length>0&&'条件变化：'+comparison.differences.join('、')+'。'}</p>}
      {previous&&<p>本版变更：{data.changes.length ? data.changes.join('、') : '已记录的配置没有变化'}。 <Link to={reportLink(previous.id)}>查看上一版报告</Link></p>}
    </details>}
  </div>;
}
export default function VersionQualityPage() {
  const {data,error,reload} = useResource('/api/eval/version-quality');
  if (error) return <LoadError error={error} reload={reload}/>;
  if (!data) return <p className="admin-empty" role="status">正在读取正式回归并匹配上一版本…</p>;
  return <QualityView key={[data.current?.id,data.previous?.id,data.state].join(':')} data={data} reload={reload}/>;
}
