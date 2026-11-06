import {useState} from 'react';
import {Link} from 'react-router';
import {feedbackReviewStates,feedbackTags} from '../../shared/feedback-tags.js';
import {api,dateText,useAction} from '../admin/api.js';
import {feedbackLink} from './links.js';

function IntakeStatus({item}){
  if(item.vote!=='down')return '已撤回点踩';
  if(item.triageDecision==='declined')return '不采纳';
  if(item.reviewState==='unsubmitted')return '待初审';
  return feedbackReviewStates[item.reviewState];
}

export function IntakeActions({item,onSaved}){
  const action=useAction();
  const [reopening,setReopening]=useState(false),[reason,setReason]=useState('');
  async function submit(decision){
    await action.run(async()=>{
      await api('/api/feedback/'+encodeURIComponent(item.id)+'/triage',{action:decision,reason,expectedState:item.reviewToken});
      setReopening(false);
      setReason('');
      onSaved();
    });
  }
  return <div className="intake-actions">
    {item.vote==='down'&&item.reviewState==='unsubmitted'&&<>
      <button type="button" disabled={action.busy} onClick={()=>submit('accept')}>采纳并送标</button>
      {item.triageDecision!=='declined'&&<button type="button" disabled={action.busy} onClick={()=>submit('decline')}>不采纳</button>}
    </>}
    {item.annotationId&&item.reviewState!=='unsubmitted'&&
      <Link to={'/ops?'+new URLSearchParams({tab:'annotations',annotationId:item.annotationId})}>
        {item.reviewState==='completed'?'查看标注结论':'查看标注任务'}
      </Link>}
    {item.reviewState==='completed'&&!reopening&&<button type="button" onClick={()=>setReopening(true)}>重新送标</button>}
    {reopening&&<form onSubmit={e=>{e.preventDefault();void submit('reopen');}}>
      <label>复核原因<input autoFocus required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <button type="submit" disabled={!reason.trim()||action.busy}>送回复核</button>
      <button type="button" disabled={action.busy} onClick={()=>setReopening(false)}>取消</button>
    </form>}
    {action.notice&&<p role="alert">{action.notice.text}</p>}
  </div>;
}

export function FeedbackCard({item,runId,onSaved}){
  const [expanded,setExpanded]=useState(false);
  const vote=item.lastDislike||item,tags=feedbackTags(vote);
  const answer=item.answer||'当时没有保存回复正文。';
  const excerpt=answer.split('\n').slice(0,4).join('\n').slice(0,200);
  return <article className="intake-card" aria-label={item.question}>
    <header><time dateTime={vote.at||item.createdAt}>{dateText(vote.at||item.createdAt)}</time><span className="admin-tag"><IntakeStatus item={item}/></span></header>
    <h3><Link to={feedbackLink(item.id,runId)}>{item.question}</Link></h3>
    <div className="intake-answer"><span>当时的回复</span>
      <p>{expanded?answer:excerpt}{!expanded&&excerpt!==answer?'…':''}</p>
      {excerpt!==answer&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起原答':'展开原答'}</button>}
    </div>
    <p className="intake-reason"><strong>点踩原因</strong> {tags.join('、')}{tags.length&&vote.comment?' · ':''}{vote.comment||(!tags.length?'用户未填写':'')}</p>
    <footer><IntakeActions item={item} onSaved={onSaved}/><Link to={feedbackLink(item.id,runId)}>处理详情</Link></footer>
  </article>;
}
