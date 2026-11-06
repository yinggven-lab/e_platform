import {useEffect,useId,useState} from 'react';
import {Link,useLocation,useNavigate,useSearchParams} from 'react-router';
import {AdminActions} from '../admin/AdminLayout.jsx';
import {LoadError} from '../admin/Admin.jsx';
import {api,dateText,useAction,useResource} from '../admin/api.js';
import {humanDimensions as dimensions} from '../../shared/eval-records.js';
import {executionStages} from '../../shared/eval-diagnosis.js';
import {feedbackTags,feedbackTagOptions,feedbackReviewStates} from '../../shared/feedback-tags.js';
import {FeedbackCard,IntakeActions} from './FeedbackIntake.jsx';
import AnnotationPublication from './AnnotationPublication.jsx';
import {feedbackLink} from './links.js';
import {FeedbackRegression,FeedbackRepair} from './FeedbackHandling.jsx';

const statuses={pending:'待标注',accepted:'已完成',rejected:'不采用样本'};
const verdicts={defect:'确认存在问题',meets_expectation:'原答符合预期'};
const assessmentOutcomes={suspected_issue:'疑似问题',insufficient_evidence:'证据不足',no_clear_issue:'未见明确问题'};
const assessmentStates={not_started:'尚未初评',pending:'评估中',completed:'已完成',unavailable:'暂不可用',failed:'评估失败'};
const queryOf=values=>new URLSearchParams(Object.entries(values).filter(([,v])=>v)).toString();
const runLink=id=>'/runs/'+encodeURIComponent(id);
const queueLink=(runId,annotationId)=>'/ops?'+queryOf({tab:'annotations',runId,annotationId});

function DislikeReason({feedback}){
  const entry=feedback.lastDislike||feedback,tags=feedbackTags(entry),comment=entry.comment;
  return <div className="ops-user-feedback"><strong>用户反馈</strong>
    <p>{tags.map(tag=><span key={tag} className="admin-tag">{tag}</span>)} {comment||(!tags.length?'用户点了踩，未补充说明。':'')}</p>
    {feedback.vote!=='down'&&<small>用户已撤回点踩。</small>}
  </div>;
}

function Assessment({feedback,onRefresh}){
  const action=useAction(),value=feedback?.assessment;
  if(!feedback)return null;
  const retry=feedback.vote==='down'&&value&&['not_started','failed','unavailable'].includes(value.status);
  return <section className="ops-assessment" aria-label="模型初评"><div className="ops-record-title"><strong>模型初评</strong>
    <small>{value?.status==='completed'?(assessmentOutcomes[value.outcome]||'已完成'):(assessmentStates[value?.status]||'暂无评估')}</small></div>
    {value?.summary&&<p>{value.summary}</p>}
    {value?.reason&&<p>{value.reason}</p>}
    {value?.status==='pending'&&<p className="admin-muted">正在评估这条问答。</p>}
    {value?.evidence?.length>0&&<details><summary>查看初评依据（{value.evidence.length}）</summary><ul>{value.evidence.map(e=><li key={e.id}><strong>{e.label}</strong> {e.text}</li>)}</ul></details>}
    {value?.model&&<small>{value.model}{value.finishedAt?' · '+dateText(value.finishedAt):''}</small>}
    {retry&&<button type="button" disabled={action.busy} onClick={()=>action.run(async()=>{await api('/api/feedback/'+encodeURIComponent(feedback.id)+'/assess',{});onRefresh();})}>{value.status==='not_started'?'开始初评':'重新评估'}</button>}
    {action.notice&&<p role="alert">{action.notice.text}</p>}
  </section>;
}

function AnnotationResult({item,compact=false}){
  const hasScores=Object.values(item.dimensions||{}).some(v=>v!=null);
  const detail=<>
    {item.expectedAnswer&&<p className="ops-saved-text">参考答法：{item.expectedAnswer}</p>}
    {hasScores&&<p className="ops-scores">{Object.entries(dimensions).map(([k,v])=><span key={k}>{v} {item.dimensions[k]??'—'}</span>)}</p>}
  </>;
  return <>
    <p><strong>{item.verdict==='insufficient_evidence'?'证据不足，待补充':verdicts[item.verdict] && item.status==='accepted' ? verdicts[item.verdict] : statuses[item.status]}</strong>
      {item.status!=='pending'&&item.problemType && ' · '+item.problemType}</p>
    {item.status==='accepted'&&!verdicts[item.verdict]&&<p>尚未填写人工判定。</p>}
    {item.note&&<p className="ops-saved-text">{item.note}</p>}
    {item.status!=='pending' && <small>{[item.annotator,item.updatedAt&&dateText(item.updatedAt)].filter(Boolean).join(' · ')}</small>}
    {compact?(item.expectedAnswer||hasScores)&&<details><summary>查看标注明细</summary>{detail}</details>:detail}
  </>;
}

function StepEvidence({step}){
  const [open,setOpen]=useState(false);
  return <details className="ops-step-proof" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>核对这一步的记录：{step.label}</summary>
    {open&&<>{step.error&&<p>{step.error}</p>}{[['输入',step.input],['输出',step.output]].filter(([,v])=>v!=null).map(([k,v])=>
      <div key={k}><strong>{k}</strong><pre>{typeof v==='string'?v:JSON.stringify(v,null,2)}</pre></div>)}
      {step.input==null&&step.output==null&&!step.error&&<p>本步没有保存输入输出。</p>}</>}
  </details>;
}

function ProblemDiagnosis({item}){
  const defect=item.status==='accepted'&&item.verdict==='defect',d=item.diagnosis;
  const step=item.steps?.find(s=>s.id===d?.stepId);
  if(!defect)return <><p><strong>{item.verdict==='insufficient_evidence'?'证据不足，待补充':item.status==='accepted'?(verdicts[item.verdict]||'待补标注结论'):statuses[item.status]}</strong></p>
    {item.note?<p>{item.note}</p>:item.status==='pending'&&<p>尚未核实出错环节，可对照原回复和执行记录开始标注。</p>}</>;
  return <dl className="ops-diagnosis">
    <dt>用户遇到的问题</dt><dd><strong>{item.problemType||'已确认回复有问题，未细分表现。'}</strong></dd>
    <dt>出错位置</dt><dd><strong>{executionStages[d?.stage]||'尚未定位'}</strong>{step&&' · '+step.label}
      {item.note&&<p>{item.note}</p>}{step&&<StepEvidence step={step}/>}</dd>
    <dt>建议怎么改</dt><dd>{d?.action||'暂未记录建议。'}</dd>
  </dl>;
}

function usePendingRefresh(items,getAssessment,reload){
  const waiting=items.some(item=>getAssessment(item)?.status==='pending');
  useEffect(()=>{
    if(!waiting)return;
    const timer=setInterval(reload,5000);
    return ()=>clearInterval(timer);
  },[waiting,reload]);
}

function Filters({filters,onChange,annotation}){
  const change=key=>event=>onChange({...filters,[key]:event.target.value});
  return <div className="ops-review-fields">
    <label>开始日期<input type="date" value={filters.start} max={filters.end||undefined} onChange={change('start')}/></label>
    <label>结束日期<input type="date" value={filters.end} min={filters.start||undefined} onChange={change('end')}/></label>
    {annotation&&<label>标注状态<select aria-label="筛选标注状态" value={filters.status} onChange={change('status')}>
      <option value="">全部状态</option>{Object.entries(statuses).map(([key,label])=><option value={key} key={key}>{label}</option>)}
    </select></label>}
    {annotation?<label>问题类型<input value={filters.problemType} onChange={change('problemType')} placeholder="输入标注的问题类型"/></label>:<>
      <label>反馈类型<select value={filters.problemType} onChange={change('problemType')}><option value="">全部类型</option>
        {feedbackTagOptions.map(tag=><option key={tag}>{tag}</option>)}<option value="untagged">未选标签</option></select></label>
      <label>标注状态<select value={filters.reviewState} onChange={change('reviewState')}><option value="">全部状态</option>
        {Object.entries(feedbackReviewStates).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    </>}
  </div>;
}

function FeedbackDetail({feedback,runId,refresh,notice}){
  const [editing,setEditing]=useState(null);
  const back=useLocation().state?.repairReturn;
  const mark=useResource(feedback.reviewState!=='unsubmitted'&&feedback.annotationId?'/api/annotations/'+encodeURIComponent(feedback.annotationId):null);
  const item=mark.data?.feedbackId===feedback.id ? mark.data : null;
  return <>
    <div className="ops-detail-toolbar"><Link to={back || feedbackLink(null,runId)}>‹ {back?'返回修复跟踪':'返回反馈记录'}</Link>
      <button disabled={!!editing} onClick={()=>refresh()}>刷新详情</button></div>
    {notice&&<p role="status" className="admin-notice">{notice}</p>}
    <article className="admin-card ops-feedback-detail">
      <header><small>反馈详情 · {dateText(feedback.lastDislike?.at||feedback.createdAt)}</small>
        <h2>{feedback.question||'未保存问题'}</h2></header>
      <IntakeActions item={feedback} onSaved={refresh}/>
      {feedback.reviewState!=='unsubmitted'&&<section className="ops-detail-step" aria-label="问题定位">
        <div className="ops-step-heading"><h3>问题定位</h3></div>
        {mark.error?<LoadError error={mark.error} reload={mark.reload}/>:
          feedback.annotationId&&!mark.data?<p role="status">正在读取标注…</p>:
          !item?<p>这条反馈没有可核对的关联标注。</p>:
          <ProblemDiagnosis item={item}/>}
      </section>}
      <div className={'ops-handling-steps'+(editing?' is-editing':'')}>
      <FeedbackRepair feedback={feedback} editing={editing==='repair'} canEdit={!editing} onEdit={()=>setEditing('repair')}
        onCancel={()=>setEditing(null)} onSaved={()=>refresh('修复记录已更新。')}/>
      <FeedbackRegression feedback={feedback} refresh={refresh}/>
      </div>
      <details className="ops-assessment-details" open={feedback.reviewState!=='completed'||undefined}><summary>原回复与用户反馈</summary>
        <p className="ops-original-reply">{feedback.answer||'未保存回复正文。'}</p><DislikeReason feedback={feedback}/></details>
      {item?.steps?.length>0&&<details className="ops-assessment-details"><summary>当时的执行过程（{item.steps.length} 步）</summary>
        {item.steps.map(s=><StepEvidence key={s.id} step={s}/>)}</details>}
      <details className="ops-assessment-details"><summary>查看模型初评</summary><Assessment feedback={feedback} onRefresh={()=>refresh()}/></details>
      <div className="ops-links">
        {feedback.runId&&<Link to={runLink(feedback.runId)}>查看原始运行</Link>}
      </div>
    </article>
  </>;
}

function FeedbackRecords({runId}){
  const [params]=useSearchParams(), selectedId=params.get('feedbackId');
  const [filters,setFilters]=useState({start:'',end:'',problemType:'',reviewState:''});
  const [version,setVersion]=useState(0),[notice,setNotice]=useState(null);
  const list=useResource('/api/ratings?'+queryOf({...(selectedId?{}:filters),runId,vote:'down'}));
  const items=list.data?.items||[];
  usePendingRefresh(items,item=>item.assessment,list.reload);
  if(selectedId){
    const selected=items.find(item=>item.id===selectedId);
    const refresh=(text='')=>{setNotice({id:selectedId,text});setVersion(v=>v+1);list.reload();};
    if(!selected||list.error)return <section className="admin-card">
      <Link to={feedbackLink(null,runId)}>‹ 返回反馈记录</Link>
      {list.error?<LoadError error={list.error} reload={list.reload}/>:<p>{list.data?'当前范围找不到这条反馈。':'正在读取反馈详情…'}</p>}
    </section>;
    return <FeedbackDetail key={selectedId+':'+version} feedback={selected} runId={runId} refresh={refresh} notice={notice?.id===selectedId?notice.text:''}/>;
  }
  return <section className="admin-card">
    <div className="admin-section-title"><h2>反馈记录</h2><button onClick={list.reload}>刷新</button></div>
    {runId&&<p className="ops-links"><Link to={runLink(runId)}>所选 Run</Link><Link to={feedbackLink()}>查看全部反馈</Link></p>}
    <Filters filters={filters} onChange={setFilters}/>
    {list.error?<LoadError error={list.error} reload={list.reload}/>:!list.data?<p role="status">正在读取点踩记录…</p>:!items.length?
      <p className="admin-muted">当前范围还没有用户点踩记录。</p>:<ul className="ops-feedback-list" aria-label="点踩记录">
        {items.map(item=><li key={item.id}><FeedbackCard item={item} runId={runId} onSaved={list.reload}/></li>)}
      </ul>}
  </section>;
}

function AnnotationEditor({item,onSaved,onClose,onRefresh,inline=false}){
  const formId=useId(),action=useAction();
  const [values,setValues]=useState(item.dimensions||{}),[status,setStatus]=useState(item.verdict==='insufficient_evidence'?'insufficient':item.status);
  const [verdict,setVerdict]=useState(verdicts[item.verdict]?item.verdict:'');
  const [who,setWho]=useState(item.annotator||''),[type,setType]=useState(item.problemType||item.feedback?.reason||'');
  const [note,setNote]=useState(item.note||''),[expected,setExpected]=useState(item.expectedAnswer||'');
  const [stage,setStage]=useState(item.diagnosis?.stage||'unknown'),[stepId,setStepId]=useState(item.diagnosis?.stepId||'');
  const [actionText,setActionText]=useState(item.diagnosis?.action||'');
  const [revision]=useState(item.recheck?.at||item.updatedAt);
  const scored=status==='accepted';
  async function save(event){
    event.preventDefault();
    const scores=Object.fromEntries(Object.entries(values).filter(([,v])=>v!==''&&v!=null).map(([key,v])=>[key,Number(v)]));
    await action.run(async()=>{
      const updated=await api('/api/annotations/'+encodeURIComponent(item.id),{status:status==='insufficient'?'pending':status,verdict:scored?verdict:status==='insufficient'?'insufficient_evidence':null,annotator:who.trim(),problemType:type.trim(),
        diagnosis:scored&&verdict==='defect'?{stage,stepId,action:actionText.trim()}:null,
        dimensions:scores,note:note.trim(),expectedAnswer:expected.trim(),expectedUpdatedAt:revision},undefined,'PATCH');
      onSaved(updated);
    });
  }
  return <form id={formId} onSubmit={save} className="admin-card ops-review-editor"><h2>标注这条问答</h2>
    {!inline&&<><strong>{item.question}</strong><p className="ops-excerpt">{item.answer||'未保存回复正文。'}</p>
      {item.feedback&&<><DislikeReason feedback={item.feedback}/><Assessment feedback={item.feedback} onRefresh={onRefresh}/></>}</>}
    <div className="ops-review-fields">
      <label>标注人<input required maxLength={80} value={who} onChange={e=>setWho(e.target.value)}/></label>
      <label>标注状态<select value={status} onChange={e=>setStatus(e.target.value)}>{Object.entries({...statuses,insufficient:'证据不足，待补充'}).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
      {scored&&<label>回答质量判定<select required value={verdict} onChange={e=>setVerdict(e.target.value)}><option value="">请选择人工结论</option>{Object.entries(verdicts).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
      <label>用户遇到的问题<input value={type} maxLength={80} onChange={e=>setType(e.target.value)} placeholder="例如：已经给了商品名，仍没有查到结果"/></label>
      {scored&&verdict==='defect'&&<><label>出错环节<select value={stage} onChange={e=>setStage(e.target.value)}>
        <option value="unknown">尚未定位</option>{Object.entries(executionStages).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label>对应执行步骤<select value={stepId} onChange={e=>setStepId(e.target.value)}><option value="">未指定步骤</option>
          {item.steps?.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label></>}
    </div>
    <div className="ops-dimensions">{Object.entries(dimensions).map(([key,label])=><label key={key}>{label}
      <select aria-label={label} required={scored} value={values[key]??''} onChange={e=>setValues({...values,[key]:e.target.value})}>
        <option value="">未标注</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} 分</option>)}
      </select></label>)}</div>
    <label>标注依据<textarea required={status!=='pending'} maxLength={2000} value={note} onChange={e=>setNote(e.target.value)} placeholder="指出原回复中的具体问题，或说明驳回理由。" rows={3}/></label>
    {scored&&verdict==='defect'&&<label>建议怎么改<textarea value={actionText} maxLength={1000} onChange={e=>setActionText(e.target.value)} rows={2} placeholder="写清要调整的行为；原因不明时写下一步要核对什么。"/></label>}
    <label>参考答法<textarea required={scored} maxLength={4000} value={expected} onChange={e=>setExpected(e.target.value)} placeholder="这道题应该怎样回答？" rows={3}/></label>
    <AdminActions label="数据标注操作" notice={action.notice}><button className="primary" form={formId} type="submit" disabled={action.busy}>保存标注</button>
      <button type="button" disabled={action.busy} onClick={onClose}>取消</button></AdminActions>
  </form>;
}

function AnnotationDetail({id,runId}){
  const mark=useResource('/api/annotations/'+encodeURIComponent(id));
  const [editing,setEditing]=useState(false),[notice,setNotice]=useState('');
  const item=mark.data;
  if(mark.error)return <LoadError error={mark.error} reload={mark.reload}/>;
  if(item?.id!==id)return <p role="status">正在读取标注…</p>;
  return <section className="admin-card">
    <div className="ops-step-heading"><Link to={queueLink(runId)}>‹ 返回标注队列</Link>
      {!editing&&<button onClick={()=>{setNotice('');setEditing(true);}}>{item.recheck?'开始复核':item.status==='pending'?'开始标注':'编辑标注'}</button>}</div>
    {item.recheck&&<p className="ops-recheck"><strong>待复核</strong> · {item.recheck.reason}</p>}
    {notice&&<p role="status">{notice}</p>}
    {editing?<AnnotationEditor key={item.recheck?.at||item.updatedAt} item={item} onClose={()=>setEditing(false)}
      onSaved={()=>{setEditing(false);setNotice('标注已保存。');mark.reload();}} onRefresh={mark.reload}/>:<>
      <h2>{item.question}</h2><p className="ops-original-reply">{item.answer}</p>
      {item.feedback&&<DislikeReason feedback={item.feedback}/>}
      <ProblemDiagnosis item={item}/>
      {item.status!=='pending'&&<details className="ops-assessment-details"><summary>标注明细 · {item.annotator}</summary>
        <AnnotationResult item={item}/></details>}
      {item.feedback&&<details className="ops-assessment-details"><summary>查看模型初评</summary><Assessment feedback={item.feedback} onRefresh={mark.reload}/></details>}
      {!!item.steps?.length&&<details className="ops-assessment-details"><summary>当时的执行记录</summary>{item.steps.map(step=><StepEvidence key={step.id} step={step}/>)}</details>}
      {!!item.history?.length&&<details className="ops-assessment-details"><summary>以往标注（{item.history.length}）</summary>{item.history.map((entry,i)=>
        <div key={i}><strong>{verdicts[entry.verdict]||statuses[entry.status]} · {entry.annotator}</strong>
          <p>{entry.note}</p><small>{dateText(entry.updatedAt)} · 送回复核原因：{entry.recheck?.reason}</small></div>)}</details>}
      <AnnotationPublication key={item.updatedAt} item={item}/>
      {item.feedbackId&&<p><Link to={feedbackLink(item.feedbackId)}>查看原始反馈和修复记录</Link></p>}
    </>}
  </section>;
}

async function exportAnnotations(query){
  const response=await fetch('/api/annotations/export?'+query);
  if(!response.ok)throw new Error('导出失败，请刷新后重试。');
  const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');
  a.href=url;a.download='数据标注.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
}

function AnnotationQueue({runId,requestId,annotationId}){
  const [filters,setFilters]=useState({start:'',end:'',status:runId||requestId||annotationId?'':'pending',problemType:''});
  const action=useAction(),navigate=useNavigate(),query=queryOf({...filters,runId,requestId}),list=useResource(!annotationId?'/api/annotations?'+query:null);
  const items=list.data?.items||[];
  usePendingRefresh(items,item=>item.feedback?.assessment,list.reload);
  const scoped=Boolean(runId||requestId);
  const intake=useResource(scoped&&!annotationId?'/api/ratings?'+queryOf({runId,requestId,vote:'down'}):null);
  if(annotationId)return <AnnotationDetail key={annotationId} id={annotationId} runId={runId}/>;
  return <>
    <section className="admin-card"><div className="admin-section-title"><h2>数据标注</h2>
      <div className="ops-links"><button onClick={list.reload}>刷新</button><button disabled={action.busy} onClick={()=>action.run(()=>exportAnnotations(query))}>导出当前标注 CSV</button></div></div>
      {scoped&&<div className="ops-links">{runId&&<Link to={runLink(runId)}>查看原始运行</Link>}<Link to={queueLink()}>全部标注</Link>
        {list.data&&!items.length&&intake.data&&(intake.data.items.some(f=>f.vote==='down'&&f.reviewState==='unsubmitted')
          ? <Link to={feedbackLink(intake.data.items.find(f=>f.vote==='down'&&f.reviewState==='unsubmitted')?.id,runId)}>去反馈记录初审</Link>
          : <button disabled={action.busy} onClick={()=>action.run(async()=>{
              const created=await api('/api/annotations',{runId,requestId});navigate(queueLink(runId,created.id));
            })}>标注本次运行</button>)}</div>}
      <Filters filters={filters} onChange={setFilters} annotation/>
      {action.notice&&<p role="alert">{action.notice.text}</p>}
    </section>
    <section className="admin-card"><h2>标注队列</h2>
      {list.error?<LoadError error={list.error} reload={list.reload}/>:!list.data?<p role="status">正在读取队列…</p>:!items.length?
        <p className="admin-muted">当前范围没有标注任务。</p>:<div className="ops-records">{items.map(item=><article key={item.id}>
        <div className="ops-record-title"><strong>{item.question}</strong><span className="admin-tag">{item.recheck?'待复核':statuses[item.status]}</span></div>
        <p>{item.recheck?.reason || item.problemType || (item.feedback&&feedbackTags(item.feedback).join('、'))}</p>
        <small>{item.annotator||'待标注'} · {dateText(item.recheck?.at||item.updatedAt)}</small>
        <div className="ops-links"><Link to={queueLink(runId,item.id)}>{item.recheck?'查看复核任务':item.status==='pending'?'查看标注任务':'查看标注详情'}</Link>
          {item.feedbackId&&<Link to={feedbackLink(item.feedbackId)}>原始反馈</Link>}</div></article>)}</div>}

    </section>
  </>;
}

export default function Reviews({kind,runId}){
  const [params]=useSearchParams();
  return kind==='annotations'?<AnnotationQueue runId={runId} requestId={params.get('requestId')} annotationId={params.get('annotationId')}/>:<FeedbackRecords runId={runId}/>;
}
