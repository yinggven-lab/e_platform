import {useEffect, useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {ThumbsDown, ThumbsUp, X} from 'lucide-react';
import {feedbackTagOptions, feedbackTags} from '../../shared/feedback-tags.js';
import {api} from '../admin/api.js';

function FeedbackDialog({initial, pending, error, onClose, onSave}) {
  const ref = useRef(null), titleId = useId();
  const [tags,setTags] = useState(()=>feedbackTags(initial));
  const [comment,setComment] = useState(initial?.comment || '');
  useEffect(()=>{
    const dialog = ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  function toggle(tag) {
    setTags(previous=>previous.includes(tag) ? previous.filter(value=>value!==tag) : [...previous,tag]);
  }
  return createPortal(<dialog ref={ref} className="reply-feedback-dialog" aria-labelledby={titleId}
    onCancel={event=>{event.preventDefault();onClose();}}
    onClick={event=>{if(event.target===ref.current)onClose();}}>
    <form onSubmit={event=>{event.preventDefault();onSave({tags,comment});}}>
      <header><h2 id={titleId}>这条回复哪里需要改进？</h2>
        <button type="button" className="reply-icon" onClick={onClose} aria-label="关闭反馈" title="关闭"><X size={17}/></button></header>
      <fieldset disabled={pending==='details'}><legend>问题标签 <small>可多选</small></legend>
        <div className="reply-feedback-tags">{feedbackTagOptions.map(tag=>
          <button type="button" key={tag} aria-pressed={tags.includes(tag)} onClick={()=>toggle(tag)}>{tag}</button>
        )}</div>
      </fieldset>
      <label>补充说明 <small>选填</small>
        <textarea rows={3} maxLength={1000} readOnly={pending==='details'} value={comment} onChange={e=>setComment(e.target.value)} placeholder="说说哪里不符合预期…"/>
      </label>
      {error && <p className="reply-action-error" role="alert">{error}</p>}
      <footer><button type="button" onClick={onClose}>关闭</button>
        <button className="reply-submit" disabled={!!pending} type="submit">提交反馈</button></footer>
    </form>
  </dialog>,document.body);
}

export default function Feedback({runId,requestId}) {
  const id=runId||requestId;
  const [saved,setSaved]=useState(null), [loading,setLoading]=useState(true);
  const [open,setOpen]=useState(false), [pending,setPending]=useState(null), [error,setError]=useState('');
  const sending=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    api('/api/feedback/'+encodeURIComponent(id),undefined,controller.signal)
      .then(item=>{if(!controller.signal.aborted)setSaved(item);})
      .catch(err=>{if(!controller.signal.aborted)setError(err.message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[id]);

  async function send(vote,details) {
    if(sending.current)return;
    sending.current=true;setPending(details?'details':vote);setError('');
    try {
      const item=await api('/api/feedback',{...(runId?{runId}:{requestId}),vote,expectedRevision:saved?.revision??0,...details});
      setSaved(item);
      if(details)setOpen(false);
    } catch(err){
      setError(err.message);
      try{setSaved(await api('/api/feedback/'+encodeURIComponent(id)));}catch{/* keep the last saved selection */}
    }
    finally{sending.current=false;setPending(null);}
  }
  const votedDown=saved?.vote==='down', votedUp=saved?.vote==='up';
  return <>
    <button type="button" className="reply-icon" aria-label={votedUp?'撤回点赞':'点赞'} title={votedUp?'撤回点赞':'点赞'} aria-pressed={votedUp} disabled={loading||!!pending}
      onClick={()=>void send(votedUp?'none':'up')}><ThumbsUp size={16}/></button>
    <button type="button" className="reply-icon" aria-label={votedDown?'撤回点踩':'点踩'} title={votedDown?'撤回点踩':'点踩'} aria-pressed={votedDown}
      aria-haspopup={votedDown?undefined:'dialog'} aria-expanded={open} disabled={loading||!!pending}
      onClick={()=>{if(votedDown){void send('none');return;}setOpen(true);void send('down');}}><ThumbsDown size={16}/></button>
    {open && <FeedbackDialog initial={saved} pending={pending} error={error} onClose={()=>setOpen(false)} onSave={details=>send('down',details)}/>}
    {error && !open && <span className="reply-action-error" role="alert">{error}</span>}
  </>;
}
