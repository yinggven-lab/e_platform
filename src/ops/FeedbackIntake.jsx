import {useState} from 'react';
import {Link} from 'react-router';
import {feedbackTags} from '../../shared/feedback-tags.js';
import {api,dateText,useAction} from '../admin/api.js';
import {feedbackLink} from './links.js';
import {decisionLabel} from './AnnotationEvidence.jsx';

export const intakeStates={
  pending:{label:'待审核',help:'收到点踩，还没有决定是否送标。'},
  accepted:{label:'已送标',help:'审核已通过，已将这条反馈交给标注人员。'},
  declined:{label:'不送标',help:'审核决定只保留记录，不创建标注任务。'},
  withdrawn:{label:'已撤回点踩',help:'用户取消了点踩，记录保留，无需再审核。'},
};
export const intakeState=item=>item.vote==='down'?item.triageDecision:'withdrawn';
export function IntakeBadge({item}){
  const state=intakeState(item);
  return <span className={'admin-tag intake-status '+state}>{intakeStates[state].label}</span>;
}

export function IntakeActions({item,onSaved}){
  const action=useAction(),[reason,setReason]=useState(''),[writing,setWriting]=useState(false);
  const state=intakeState(item);
  if(state!=='pending'&&state!=='declined')return null;
  async function submit(decision){
    await action.run(async()=>{
      await api('/api/feedback/'+encodeURIComponent(item.id)+'/triage',{action:decision,reason:reason.trim(),expectedState:item.reviewToken});
      setReason('');setWriting(false);
      onSaved(decision==='accept'?'已送标。':'已记录审核决定：不送标。');
    });
  }
  return <div className="intake-actions">
    <button type="button" disabled={action.busy} onClick={()=>submit('accept')}>{state==='declined'?'改为送标':'送去标注'}</button>
    {state==='pending'&&<button type="button" disabled={action.busy} onClick={()=>submit('decline')}>不送标</button>}
    <button type="button" className="intake-note-toggle" aria-expanded={writing} onClick={()=>setWriting(!writing)}>{writing?'收起':reason?'查看审核说明':'填写审核说明'}</button>
    {writing&&<label className="intake-note">审核说明（选填）<textarea rows={2} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder="为什么送标或不送标？"/></label>}
    {action.notice&&<p role="alert">{action.notice.text}</p>}
  </div>;
}

export function FeedbackCard({item,runId,onSaved}){
  const [expanded,setExpanded]=useState(false);
  const vote=item.lastDislike||item,tags=feedbackTags(vote);
  const answer=item.answer||'当时没有保存回复正文。';
  const excerpt=answer.split('\n').slice(0,4).join('\n').slice(0,200);
  const label=decisionLabel(item.annotationStatus,item.annotationVerdict);
  return <article className="intake-card" aria-label={item.question}>
    <header><time dateTime={vote.at||item.createdAt}>{dateText(vote.at||item.createdAt)}</time><IntakeBadge item={item}/></header>
    <div className="io-pair intake-qa"><div><span>用户提问</span><h3>{item.question}</h3></div><div className="intake-answer"><span>当时的回复</span>
      <p>{expanded?answer:excerpt}{!expanded&&excerpt!==answer?'…':''}</p>
      {excerpt!==answer&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起原答':'展开原答'}</button>}
    </div></div>
    <p className="intake-reason"><strong>点踩原因</strong> {tags.join('、')}{tags.length&&vote.comment?' · ':''}{vote.comment||(!tags.length?'用户未填写':'')}</p>
    {(label||item.triageDecision==='accepted')&&<p className="intake-reason"><strong>人工标注</strong> {label||'尚无人工判定'}{item.reviewState==='recheck'&&' · 待复核'}</p>}
    <footer><IntakeActions item={item} onSaved={onSaved}/><Link to={feedbackLink(item.id,runId)}>反馈详情</Link></footer>
  </article>;
}
