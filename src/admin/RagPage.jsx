import {useEffect,useMemo,useRef,useState} from 'react';
import {AdminActions} from './AdminLayout.jsx';
import {api,useResource} from './api.js';
import RagLibraryEditor from './RagLibraryEditor.jsx';
import RagComparison from './RagComparison.jsx';
import {ragInventory} from './rag-inventory.js';
import './rag.css';

export default function RagPage({onDirtyChange}) {
  const {data,error,reload}=useResource('/api/admin/rag');
  if(error)return <div className="admin-empty" role="alert">{error} <button onClick={reload}>重新载入</button></div>;
  if(!data)return <p className="admin-muted">正在读取生效知识库…</p>;
  return <Workspace key={data.version} initial={data} onDirtyChange={onDirtyChange} reload={reload}/>;
}
function Workspace({initial,onDirtyChange,reload}) {
  const [state,setState]=useState(initial),[draft,setDraft]=useState(initial.active.config);
  const [question,setQuestion]=useState(''),[result,setResult]=useState(null),[running,setRunning]=useState(false);
  const [saving,setSaving]=useState(false),[notice,setNotice]=useState(null),[conflict,setConflict]=useState(false),[epoch,setEpoch]=useState(0);
  const [toast,setToast]=useState(''),toastTimer=useRef(null);
  const pending=useRef(null),live=state.active.config;
  const dirty=useMemo(()=>JSON.stringify(draft)!==JSON.stringify(live),[draft,live]);
  const prior=!dirty&&state.previous,other=prior?prior.config:draft;
  const liveInventory=useMemo(()=>ragInventory(live),[live]);
  const otherInventory=useMemo(()=>other===live?liveInventory:ragInventory(other),[other,live,liveInventory]);
  // The API returns before/after. Keep the live version in the same column as the draft becomes live.
  const current={kind:'current',label:'当前版本',description:'工作台正在使用',config:live,inventory:liveInventory,output:prior?result?.right:result?.left};
  const comparison={kind:'comparison',label:'对比版本',description:dirty?'未保存的草稿':prior?'上次生效':'暂无历史，与当前相同',
    config:other,inventory:otherInventory,output:prior?result?.left:result?.right};
  useEffect(()=>{onDirtyChange(dirty);return ()=>onDirtyChange(false);},[dirty,onDirtyChange]);
  useEffect(()=>()=>{pending.current?.abort();clearTimeout(toastTimer.current);},[]);
  function notify(message) {
    clearTimeout(toastTimer.current);setToast(message);
    toastTimer.current=setTimeout(()=>setToast(''),3000);
  }
  function clearPreview() {pending.current?.abort();pending.current=null;setRunning(false);setResult(null);}
  function edit(value) {clearPreview();setNotice(null);setDraft(value);}
  function failed(error) {setNotice({error:true,text:error.message});if(error.status===409)setConflict(true);}
  async function preview() {
    if(pending.current||saving||!question.trim())return;
    const task=new AbortController();pending.current=task;setResult(null);setRunning(true);setNotice(null);
    try{
      const value=await api('/api/admin/rag/preview',{expectedVersion:state.version,question,...(dirty?{draft}:{})},task.signal);
      if(pending.current===task){
        setResult(value);
        const errors=[value.left,value.right].filter(side=>side.error&&!['RISK_BLOCK','RULE_TOO_LONG'].includes(side.error.code));
        if(errors.length)notify(errors.length===2&&errors[0].error.code===errors[1].error.code?errors[0].error.message:
          errors.map(s=>s.label+' · '+s.error.message).join(' '));
      }
    }catch(error){if(!task.signal.aborted){if(!error.status||error.status>=500)notify(error.message);else failed(error);}}
    finally{if(pending.current===task){pending.current=null;setRunning(false);}}
  }
  async function apply(action) {
    if(saving)return;
    clearPreview();setSaving(true);setNotice(null);
    try {
      const next=await api('/api/admin/rag/'+action,{expectedVersion:state.version,...(action==='save'?{draft}:{})});
      setState(next);setDraft(next.active.config);setEpoch(i=>i+1);
      if(action==='save'&&result&&!result.left.error&&!result.right.error&&
        JSON.stringify(next.previous?.config)===JSON.stringify(live)&&JSON.stringify(next.active.config)===JSON.stringify(draft))setResult(result);
      setNotice({text:{save:'已保存，新问题使用本次配置。',rollback:'已回退，新问题使用上一次配置。',reset:'已恢复当前权限范围内的默认知识与检索策略。'}[action]});
    }catch(error){failed(error);}finally{setSaving(false);}
  }
  function discard() {edit(live);setEpoch(i=>i+1);}
  return <div className="rag-page">
    {toast&&<div className="query-toast" role="alert">{toast}</div>}
    {conflict&&<div role="alert" className="admin-notice error">生效配置已变更。<button onClick={reload}>放弃本页草稿并重新载入</button></div>}
    <fieldset className="prompt-edit-fields" disabled={saving}>
      <RagLibraryEditor key={epoch} config={draft} inventory={dirty?otherInventory:liveInventory} meta={state} dirty={dirty} onChange={edit}/>
      <RagComparison current={current} comparison={comparison} question={question}
        setQuestion={value=>{clearPreview();setNotice(null);setQuestion(value);}} result={result} running={running} disabled={saving||conflict} onRun={preview}/>
    </fieldset>
    <AdminActions label="RAG 配置操作" notice={notice}>
      <button className="primary" disabled={saving||conflict||!dirty} onClick={()=>apply('save')}>{saving?'正在应用…':'保存并生效'}</button>
      <button disabled={saving||conflict||!state.canRollback} onClick={()=>apply('rollback')}>一键回退</button>
      <button disabled={saving||conflict||state.isDefault&&!dirty} onClick={()=>apply('reset')}>恢复默认</button>
      {dirty&&<button disabled={saving} onClick={discard}>放弃草稿</button>}
    </AdminActions>
  </div>;
}
