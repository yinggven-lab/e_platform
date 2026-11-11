import {useEffect,useId,useState} from 'react';
import {Link,useNavigate,useSearchParams} from 'react-router';
import {AdminActions} from '../admin/AdminLayout.jsx';
import {LoadError} from '../admin/Admin.jsx';
import {api,dateText,useAction,useResource} from '../admin/api.js';
import {humanDimensions as dimensions} from '../../shared/eval-records.js';
import {executionStages} from '../../shared/eval-diagnosis.js';
import {feedbackTags,feedbackTagOptions} from '../../shared/feedback-tags.js';
import {FeedbackCard,IntakeActions,IntakeBadge,intakeState,intakeStates} from './FeedbackIntake.jsx';
import AnnotationPublication from './AnnotationPublication.jsx';
import {feedbackLink} from './links.js';
import {annotationStatuses as statuses,annotationVerdicts as verdicts,AnnotationDecisionRecord,decisionLabel} from './AnnotationEvidence.jsx';
import {FeedbackHandlingRecord} from './FeedbackHandling.jsx';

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
  const retry=onRefresh&&feedback.vote==='down'&&value&&['not_started','failed','unavailable'].includes(value.status);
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

function OriginalQA({item}){
  return <div className="io-pair intake-qa"><div><h3>用户提问</h3><p>{item.question||'未保存问题。'}</p></div>
    <div><h3>当时的回复</h3><p>{item.answer||'未保存回复正文。'}</p></div></div>;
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
      <label>审核状态<select value={filters.intakeState} onChange={change('intakeState')}><option value="">全部状态</option>
        {Object.entries(intakeStates).map(([v,s])=><option key={v} value={v}>{s.label}</option>)}</select></label>
    </>}
  </div>;
}

function FeedbackDetail({feedback,runId,onSaved,onRefresh}) {
  const state=intakeState(feedback),history=feedback.triageHistory||[],last=history.at(-1)||feedback.triage;
  const empty=state==='accepted'?'已送标，等待人工判定。':state==='withdrawn'?'点踩已撤回，没有已保存的人工判定。':'尚未送标，没有人工判定。';
  const auditEntry=d=><><time dateTime={d.at}>{dateText(d.at)}</time> · <strong>{intakeStates[d.decision].label}</strong> · {d.reason||'未填写审核说明'}</>;
  return <>
    <div className="ops-detail-toolbar"><Link to={feedbackLink(null,runId)}>‹ 返回反馈记录</Link><button onClick={onRefresh}>刷新</button></div>
    <article className="admin-card ops-feedback-detail">
      <div className="admin-section-title"><h2>反馈详情</h2><IntakeBadge item={feedback}/></div>
      <small>点踩时间 · {dateText(feedback.lastDislike?.at||feedback.createdAt)}</small>
      <OriginalQA item={feedback}/>
      <DislikeReason feedback={feedback}/>
      {feedback.assessment&&<details className="ops-assessment-details"><summary>查看已记录的模型初评</summary><Assessment feedback={feedback}/></details>}
      <section className="intake-decision" aria-label="送标审核"><h3>送标审核</h3>
        <p>{state==='accepted'&&!last?'已有标注记录；当时未单独保存送标审核的时间和说明。':intakeStates[state].help}</p>
        {last&&<p>最近一次审核：{auditEntry(last)}</p>}
        <IntakeActions item={feedback} onSaved={onSaved}/>
        {history.length>1&&<details><summary>以往送标审核（{history.length-1} 条）</summary>
          <ol>{history.slice(0,-1).reverse().map((d,i)=><li key={i}>{auditEntry(d)}</li>)}</ol></details>}
      </section>
      <AnnotationDecisionRecord item={feedback.annotation} steps={feedback.steps} emptyText={empty}/>
      <FeedbackHandlingRecord feedback={feedback}/>
      {feedback.runId&&<p className="ops-links"><Link to={runLink(feedback.runId)}>查看原始运行</Link></p>}
    </article>
  </>;
}

function FeedbackRecords({runId}){
  const [params]=useSearchParams(), selectedId=params.get('feedbackId');
  const [filters,setFilters]=useState({start:'',end:'',problemType:'',intakeState:''});
  const [notice,setNotice]=useState(null);
  const {intakeState:state,...query}=filters;
  const list=useResource(selectedId?'/api/ratings/'+encodeURIComponent(selectedId):'/api/ratings?'+queryOf({...query,runId,vote:'down'}));
  const rows=list.data?.items||[],items=state?rows.filter(item=>intakeState(item)===state):rows;
  const feedback=selectedId&&list.data?.id===selectedId?list.data:null;
  usePendingRefresh(feedback?[feedback]:[],item=>item.assessment,list.reload);
  const onSaved=message=>{setNotice({forId:selectedId,message});list.reload();};
  const status=notice?.forId===selectedId&&<p role="status" className="admin-notice">{notice.message}</p>;
  if(selectedId){
    const outOfScope=feedback&&runId&&feedback.runId!==runId;
    if(!feedback||outOfScope||list.error)return <section className="admin-card">
      <Link to={feedbackLink(null,runId)}>‹ 返回反馈记录</Link>
      {list.error?<LoadError error={list.error} reload={list.reload}/>:<p>{outOfScope?'当前范围找不到这条反馈。':'正在读取反馈详情…'}</p>}
    </section>;
    return <>{status}<FeedbackDetail key={selectedId} feedback={feedback} runId={runId} onSaved={onSaved} onRefresh={list.reload}/></>;
  }
  return <section className="admin-card">
    <div className="admin-section-title"><h2>反馈记录</h2><button onClick={list.reload}>刷新</button></div>
    <p className="admin-muted">核对点踩时的原问答，决定这条反馈是否送去标注。</p>
    {runId&&<p className="ops-links"><Link to={runLink(runId)}>所选 Run</Link><Link to={feedbackLink()}>查看全部反馈</Link></p>}
    <Filters filters={filters} onChange={f=>{setFilters(f);setNotice(null);}}/>
    <details className="intake-state-guide"><summary>审核状态说明</summary><dl>{Object.entries(intakeStates).map(([key,s])=>
      <div key={key}><dt>{s.label}</dt><dd>{s.help}</dd></div>)}</dl></details>
    {status}
    {list.error?<LoadError error={list.error} reload={list.reload}/>:!list.data?<p role="status">正在读取点踩记录…</p>:!items.length?
      <p className="admin-muted">{state?'当前范围没有“'+intakeStates[state].label+'”的反馈。':'当前范围还没有用户点踩记录。'}</p>:<ul className="ops-feedback-list" aria-label="点踩记录">
        {items.map(item=><li key={item.id}><FeedbackCard item={item} runId={runId} onSaved={onSaved}/></li>)}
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
    {item.recheck&&<p className="ops-recheck"><strong>本次复核原因</strong> · {item.recheck.reason}</p>}
    {!inline&&<><OriginalQA item={item}/>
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

function RequestRecheck({item,onSaved}){
  const [reason,setReason]=useState(''),action=useAction();
  return <details className="annotation-recheck"><summary>申请复核</summary><form onSubmit={e=>{e.preventDefault();void action.run(async()=>{
    await api('/api/feedback/'+encodeURIComponent(item.feedbackId)+'/triage',{action:'reopen',reason:reason.trim(),expectedState:item.updatedAt});
    onSaved();
  });}}><label>复核原因<input required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
    <button type="submit" disabled={action.busy||!reason.trim()}>提交复核</button>{action.notice&&<p role="alert">{action.notice.text}</p>}
  </form></details>;
}

function AnnotationDetail({id,runId}){
  const mark=useResource('/api/annotations/'+encodeURIComponent(id));
  const [editing,setEditing]=useState(false),[notice,setNotice]=useState('');
  const item=mark.data;
  if(mark.error)return <LoadError error={mark.error} reload={mark.reload}/>;
  if(item?.id!==id)return <p role="status">正在读取标注…</p>;
  return <section className="admin-card">
    <div className="ops-step-heading"><Link to={queueLink(runId)}>‹ 返回标注队列</Link>
      {!editing&&!item.archived&&<button onClick={()=>{setNotice('');setEditing(true);}}>{item.recheck?'开始复核':item.status==='pending'?'开始标注':'编辑标注'}</button>}</div>
    {notice&&<p role="status">{notice}</p>}
    {editing&&!item.archived?<AnnotationEditor key={item.recheck?.at||item.updatedAt} item={item} onClose={()=>setEditing(false)}
      onSaved={()=>{setEditing(false);setNotice('标注已保存。');mark.reload();}} onRefresh={mark.reload}/>:<>
      <h2>标注详情</h2><OriginalQA item={item}/>
      {item.archived&&<p className="admin-muted">这项标注已移出待办，已保存的内容仍可查阅。</p>}
      {item.feedback&&<DislikeReason feedback={item.feedback}/>}
      <AnnotationDecisionRecord item={item} steps={item.steps}/>
      {item.feedbackId&&item.status!=='pending'&&!item.recheck&&<RequestRecheck item={item} onSaved={()=>{setNotice('已申请复核。');mark.reload();}}/>}
      {item.feedback&&<details className="ops-assessment-details"><summary>查看模型初评</summary><Assessment feedback={item.feedback} onRefresh={item.archived?undefined:mark.reload}/></details>}
      {!item.archived&&<AnnotationPublication key={item.updatedAt} item={item}/>}
      {item.feedbackId&&<p><Link to={feedbackLink(item.feedbackId)}>查看原始反馈</Link></p>}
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
        <div className="ops-record-title"><strong>{item.question}</strong><span className="admin-tag">{item.archived?'历史标注':item.recheck?'待复核':statuses[item.status]}</span></div>
        {decisionLabel(item.status,item.verdict)&&<p><strong>人工判定：</strong>{decisionLabel(item.status,item.verdict)}</p>}
        <p>{item.recheck?.reason || item.problemType || (item.feedback&&feedbackTags(item.feedback).join('、'))}</p>
        <small>{item.annotator?'标注人：'+item.annotator+' · '+dateText(item.updatedAt):'建档时间：'+dateText(item.createdAt)}</small>
        <div className="ops-links"><Link to={queueLink(runId,item.id)}>{item.archived?'查看历史标注':item.recheck?'查看复核任务':item.status==='pending'?'查看标注任务':'查看标注详情'}</Link>
          {item.feedbackId&&<Link to={feedbackLink(item.feedbackId)}>原始反馈</Link>}</div></article>)}</div>}

    </section>
  </>;
}

export default function Reviews({kind,runId}){
  const [params]=useSearchParams();
  return kind==='annotations'?<AnnotationQueue runId={runId} requestId={params.get('requestId')} annotationId={params.get('annotationId')}/>:<FeedbackRecords runId={runId}/>;
}
