import {useState} from 'react';
import {Link} from 'react-router';
import {caseRecordId, recordStatuses} from '../../shared/eval-records.js';
import {executionStepName} from '../../shared/eval-diagnosis.js';
import {api,dateText,useAction,useResource} from '../admin/api.js';
import {LoadError} from '../admin/Admin.jsx';
import {Diff} from './Improvements.jsx';
import IssueEditor from './IssueEditor.jsx';
import {ProblemDiagnosis} from './AnnotationEvidence.jsx';
import {feedbackLink,repairLink} from './links.js';

function RelatedChanges({issueId}) {
  const changes = useResource('/api/improvements');
  if(changes.error)return <LoadError error={changes.error} reload={changes.reload}/>;
  if(!changes.data)return <p role="status">正在读取关联改进…</p>;
  const linked=changes.data.drafts.filter(d => d.samples?.some(s => s.issueId===issueId || s.issueIds?.includes(issueId)));
  return linked.map(d => <details key={d.id} className="ops-change">
    <summary>{d.status==='rolled_back'?'已回滚':d.status==='applied'?'已应用':'待确认草案'} · {d.skillId || (d.target==='answer'?'回复指令':'规划指令')}{d.appliedVersion && ' · '+d.appliedVersion}</summary>
    <Diff draft={d}/>
  </details>);
}

function RepairNote({issue}) {
  return <>
    <p><strong>{issue.status==='已解决'&&!issue.repairEvidence?'历史记录标为已解决，未附正式回归报告':issue.status}</strong>{issue.fixType && ' · '+issue.fixType}{issue.fixVersion && ' · '+issue.fixVersion}</p>
    {issue.fixNote && <p className="ops-saved-text">{issue.fixNote}</p>}
    {!issue.fixNote && (!issue.review || issue.status!=='已解决') && <p>尚未记录实际改动。</p>}
    {issue.review && <p className="ops-saved-text">处理说明　{issue.review}</p>}
    {issue.reviewedAt && <small>{dateText(issue.reviewedAt)}</small>}
    {issue.repairEvidence?.reportId && <p><Link to={'/admin/evals/reports?job='+encodeURIComponent(issue.repairEvidence.reportId)}>查看结案时的验证报告</Link></p>}
  </>;
}

function FeedbackRepair({feedback,editing,onEdit,onCancel,onSaved}) {
  // The repair queue already applies the workspace and human-review rules.
  const catalog=useResource(feedback.caseId?'/api/admin/badcases'+(editing?'':'?feedbackId='+encodeURIComponent(feedback.id)):null);
  const issues=catalog.data?.items || [];
  const issue=issues.find(i=>i.id===feedback.caseId && (!i.feedbackId || i.feedbackId===feedback.id));
  const parent=issue?.parentId && issues.find(i=>i.id===issue.parentId);
  return <section className="ops-detail-step" aria-label="修复记录">
    <div className="ops-step-heading"><h3>实际修复</h3>
      {issue && onEdit && !editing && <button type="button" onClick={onEdit}>编辑修复记录</button>}</div>
    {catalog.error ? <LoadError error={catalog.error} reload={catalog.reload}/> :
      feedback.caseId && !catalog.data ? <p role="status">正在读取修复记录…</p> :
      !issue && feedback.lifecycle?.archivedRepair ? <><small>历史修复记录</small><RepairNote issue={feedback.lifecycle.archivedRepair}/></> :
      !issue && feedback.lifecycle?.issueStatus==='已解决' ? <p>历史工单已标记为已解决。</p> :
      !issue ? <p>{feedback.vote!=='down'?'点踩已撤回，当前不在修复队列。':
        feedback.annotationVerdict==='meets_expectation'?'原答符合预期，无需修复。':
        feedback.annotationStatus==='pending'?'尚未确认问题，未进入修复队列。':'当前没有关联的待修复工单。'}</p> :
      editing ? <IssueEditor key={issue.id} id={issue.id} annotationId={feedback.annotationId} catalog={catalog.data} reloadList={onSaved} onClose={onCancel}/> :
      <>
        <RepairNote issue={issue}/>
        {issue.parentId && <div className="ops-parent-note"><strong>已归并至主问题{parent?.question && ' · '+parent.question}</strong>
          {parent && <><RepairNote issue={parent}/><Link to={repairLink(parent.id)}>查看主问题</Link></>}</div>}
      </>}
    {feedback.lifecycle?.improvement && <RelatedChanges issueId={feedback.caseId}/>}
  </section>;
}

function OutcomeReason({id}){
  const record=useResource('/api/eval/records/'+encodeURIComponent(id)),row=record.data;
  if(record.error)return <LoadError error={record.error} reload={record.reload}/>;
  if(row?.id!==id)return <p role="status">正在读取这次结果的依据…</p>;
  const missed=row.checks?.filter(c=>c.pass===false&&c.label?.startsWith('必需能力 · ')).map(c=>executionStepName({name:c.expected}));
  const reason=row.error||row.checks?.find(c=>c.method==='model'&&c.pass!==true&&c.reason)?.reason||row.reason;
  return <div className="ops-verification-note">
    {row.reply&&<p>这次回复：{row.reply.length>160?row.reply.slice(0,160)+'…':row.reply}</p>}
    {missed?.length>0?<p>没有完成：{missed.join('、')}。</p>:reason&&<p>{reason}</p>}
  </div>;
}

function CaseOutcome({test,label,result}){
  const record=caseRecordId(result.id,'candidate',test.id);
  return <><p className="ops-case-outcome"><strong>{label}：{recordStatuses[result.status]}</strong>
    {result.batchStatus!=='done'&&<small>批次尚未完整结束</small>}
    <Link to={'/admin/evals/records?record='+encodeURIComponent(record)}>查看这次结果</Link>
    <small>{dateText(result.at)}</small></p>
    {result.status!=='PASS'&&<OutcomeReason id={record}/>}</>;
}

function CaseVerification({test,relation}){
  return <div className="ops-related-case">
    <p>{relation||(test.rewritten?'由原反馈改写的用例':'原问题用例')} · <Link to={'/admin/evals/cases?case='+encodeURIComponent(test.id)+(test.activeRevision?'':'&suite=draft')}>{test.id}　{test.name}</Link></p>
    {test.stale&&<p>标注已变更，需重新核对用例。</p>}
    {!test.enabled&&<p>该用例已停用。</p>}
    {test.formal?<CaseOutcome test={test} label="正式回归" result={test.formal}/>:<p><strong>当前版本尚无正式回归结果。</strong></p>}
    {test.draftRevision&&(test.trial?<CaseOutcome test={test} label="草稿试跑" result={test.trial}/>:<p>当前草稿尚未试跑。</p>)}
  </div>;
}

function CasePicker({feedback,refresh,onClose}){
  const cases=useResource('/api/eval'),action=useAction(),old=feedback.lifecycle.relatedCase?.id??null;
  const [id,setId]=useState(old||'');
  if(cases.error)return <LoadError error={cases.error} reload={cases.reload}/>;
  if(!cases.data)return <p role="status">正在读取评测集…</p>;
  const eligible=cases.data.cases.filter(c=>c.enabled&&c.id!==feedback.lifecycle.case?.id&&!(c.active||c.draft)?.needsReview&&(c.active||c.draft)?.workspace!=='coze');
  return <form className="ops-link-case" onSubmit={e=>{e.preventDefault();void action.run(async()=>{
    await api('/api/admin/badcases/'+encodeURIComponent(feedback.caseId)+'/related-case',{caseId:id||null,expectedCaseId:old},undefined,'PATCH');
    refresh(id?'已关联已有用例。':'已取消关联。');onClose();
  });}}>
    <label>同类用例<select value={id} onChange={e=>setId(e.target.value)}><option value="">不关联</option>
      {eligible.map(c=><option key={c.id} value={c.id}>{c.id} · {(c.active||c.draft).name}</option>)}</select></label>
    <button type="submit" disabled={action.busy||(id||null)===old}>保存关联</button>
    <button type="button" onClick={onClose}>取消</button>
    {action.notice&&<p role="alert">{action.notice.text}</p>}
  </form>;
}

function FeedbackRegression({feedback,refresh}){
  const [picking,setPicking]=useState(false);
  const {case:test,relatedCase,parentCase}=feedback.lifecycle;
  const canLink=refresh&&feedback.annotationVerdict==='defect'&&feedback.workspace!=='coze';
  return <section className="ops-detail-step" aria-label="回归结果">
    <div className="ops-step-heading"><h3>回归验证</h3>
      {canLink&&!picking&&<button onClick={()=>setPicking(true)}>{relatedCase?'更换同类用例':'关联已有用例'}</button>}</div>
    {test?<CaseVerification test={test}/>:<p><strong>原问题尚未回归。</strong>{!relatedCase&&!parentCase&&' 尚未关联用例。'}</p>}
    {relatedCase&&<CaseVerification test={relatedCase} relation="同类用例"/>}
    {parentCase&&<CaseVerification test={parentCase} relation="主问题关联的用例"/>}
    {picking&&<CasePicker feedback={feedback} refresh={refresh} onClose={()=>setPicking(false)}/>}
  </section>;
}

export function FeedbackHandlingRecord({feedback}){
  const progress=feedback.lifecycle;
  if(!progress||!(feedback.annotationVerdict==='defect'||progress.archivedRepair||progress.case||progress.relatedCase||progress.parentCase))return null;
  return <div className="ops-handling-steps"><FeedbackRepair feedback={feedback}/><FeedbackRegression feedback={feedback}/></div>;
}

export default function FeedbackHandling({issue,back,onReload}) {
  const [editing,setEditing]=useState(false),[notice,setNotice]=useState('');
  const source=useResource('/api/ratings?'+new URLSearchParams({vote:'down',...(issue.runId?{runId:issue.runId}:issue.requestId?{requestId:issue.requestId}:{})}));
  const feedback=source.data?.items.find(f=>f.id===issue.feedbackId);
  const mark=useResource(feedback?.annotationId?'/api/annotations/'+encodeURIComponent(feedback.annotationId):null);
  const refresh=message=>{setNotice(message);setEditing(false);source.reload();onReload();};
  return <><div className="ops-detail-toolbar"><Link to={back}>‹ 返回修复跟踪</Link>
    <button disabled={editing} onClick={()=>{source.reload();mark.reload();onReload();}}>刷新详情</button></div>
    {source.error?<LoadError error={source.error} reload={source.reload}/>:!feedback?<p>{source.data?'当前范围找不到这条反馈。':'正在读取修复详情…'}</p>:
    <article className="admin-card ops-feedback-detail"><header><small>修复详情</small><h2>{feedback.question}</h2></header>
      {notice&&<p role="status" className="admin-notice">{notice}</p>}
      {feedback.annotationId&&<section className="ops-detail-step" aria-label="问题定位"><h3>问题定位</h3>
        {mark.error?<LoadError error={mark.error} reload={mark.reload}/>:mark.data?.id===feedback.annotationId?<ProblemDiagnosis item={mark.data}/>:<p>正在读取标注…</p>}</section>}
      <div className={'ops-handling-steps'+(editing?' is-editing':'')}>
        <FeedbackRepair feedback={feedback} editing={editing} onEdit={()=>setEditing(true)} onCancel={()=>setEditing(false)} onSaved={()=>refresh('修复记录已更新。')}/>
        <FeedbackRegression feedback={feedback} refresh={refresh}/></div>
      <div className="ops-links"><Link to={feedbackLink(feedback.id)}>查看原始反馈</Link>
        {feedback.annotationId&&<Link to={'/ops?'+new URLSearchParams({tab:'annotations',annotationId:feedback.annotationId})}>查看来源标注</Link>}</div>
    </article>}
  </>;
}
