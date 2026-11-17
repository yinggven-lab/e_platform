import { useEffect, useRef, useState } from "react";
import { streamRun, applyAgentEvent, hasBusinessReply } from './agent/client.js';
import {createTracePlayback} from './agent/orchestration-playback.js';
import {trackDelivery,endDelivery,forgetDelivery} from './agent/delivery.js';
import {runNoticeText} from '../shared/run-notices.js';
import {
  initialConversations, newConversation,
  addConversation, selectConversation, switchWorkspace,
  updateConversation,
  renameConversation,
  removeConversation,

  CONVERSATION_KEY,
} from "./conversations.js";

import {hostedWorkspace,workspaceFetch} from './hosted.js';
import {invalidateResources} from './admin/api.js';
export default function useConversations(workspaceId,initialDraft='') {
  const storageKey=hostedWorkspace?(workspaceId?CONVERSATION_KEY+'.'+workspaceId:null):CONVERSATION_KEY;
  const [state,setState]=useState(()=>initialConversations(null));
  const [loadedKey,setLoadedKey]=useState(null);
  const ready=Boolean(storageKey&&loadedKey===storageKey);
  const [saveError, setSaveError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notices,setNotices]=useState([]);
  // Live steps belong to the sidebar, not to the messages saved in local storage.
  const [streams,setStreams]=useState({});
  const notice=notices[0];
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotices(queue=>queue.slice(1)),3000);
    return ()=>clearTimeout(timer);
  },[notice]);
  const requests = useRef(new Map());
  const initialized=useRef(null);
  const latest = useRef(state);
  latest.current = state;
  useEffect(()=>{
    if(initialDraft)setState(s=>updateConversation(s,s.activeId,current=>({...current,draft:current.draft||initialDraft})));
  },[initialDraft]);
  useEffect(()=>{
    if(!storageKey||initialized.current===storageKey)return;
    const hadIdentity=initialized.current!==null;
    initialized.current=storageKey;
    let saved;
    try{saved=initialConversations(window.localStorage,storageKey);}
    catch{saved=initialConversations(null);}
    if(hostedWorkspace)saved=switchWorkspace(saved,'local');
    // A visitor may type while the identity request is in flight. Keep that
    // draft without reading or writing any other visitor's conversation key.
    setState(pending=>{
      const active=pending.sessions.find(s=>s.id===pending.activeId);
      return !hadIdentity&&active?.draft?addConversation(saved,active):saved;
    });
    setLoadedKey(storageKey);
  },[storageKey]);
  useEffect(() => {
    if(!ready)return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
      setSaveError("");
    } catch {
      setSaveError("浏览器存储不可用或已满，本次新消息尚未保存。");
    }
  }, [state,storageKey,ready]);
  useEffect(
    () => () => {
      requests.current.forEach((c) => c.abort());
      requests.current.clear();
    },
    [],
  );
  const patch = (id, update) =>
    setState((s) => updateConversation(s, id, update));
  const active = state.sessions.find((s) => s.id === state.activeId);
  function create() {
    const session=newConversation(active.workspace);
    setState(s=>addConversation(s,session));
  }
  function startExample(question, context=null) {
    const session=newConversation('local');
    setState(s=>addConversation(s,session));
    return send(question,{context},session);
  }
  async function remove(id) {
    if(!ready)return;
    if(requests.current.has(id))endDelivery(id,'cancelled');
    requests.current.get(id)?.abort();
    try{
      const response=await workspaceFetch('/api/conversations/'+encodeURIComponent(id),{method:'DELETE'});
      if(!response.ok)throw new Error();
      invalidateResources();
      setState((s) => removeConversation(s, id));setActionError('');
      setStreams(s=>{const next={...s};delete next[id];return next;});
    }catch{setActionError('未能删除这段对话，请重试。');}
  }
  function choose(kind) {
    if (active.busy) return;
    send(({ 'demo-order': '查询订单', 'product-supply': '查询商品供给', analysis: '有什么值得关注的经营问题' })[kind], { context: null });
  }
  function retry(runId){
    const session=latest.current.sessions.find(s=>s.id===latest.current.activeId);
    const question=session.messages.find(m=>m.role==='user'&&m.runId===runId);
    if(!question)throw new Error('当前对话里找不到原问题。');
    return send(question.content,{retryOf:runId},session);
  }
  async function send(text, options = {}, session = latest.current.sessions.find(
      (s) => s.id === latest.current.activeId,
    )) {
    if(!ready)return;
    const content = text.trim();
    if (!content || content.length > 7900 || requests.current.has(session.id))
      return;

    const context=options.context;
    const seen=new Set();
    const notify=code=>{
      const key=Object.hasOwn(runNoticeText,code)?code:'SERVICE_FAILED';
      if(seen.has(key))return;
      seen.add(key);
      const item={id:crypto.randomUUID(),text:runNoticeText[key]};
      setNotices(queue=>[...queue,item]);
    };
    const restoreDraft=()=>{
      if(context===undefined&&!options.retryOf)patch(session.id,s=>s.draft?s:{...s,draft:content});
    };
    const controller = new AbortController();
    requests.current.set(session.id, controller);
    const turnId = crypto.randomUUID(),
      createdAt = new Date().toISOString();
    const progress=update=>{const receivedAt=Date.now();setStreams(s=>({...s,[session.id]:{turnId,receivedAt,...update}}));};
    let playback;
    function showTrace(view){
      if(view.mode!=='rules'){progress({view});return;}
      playback??=createTracePlayback((frame,playing)=>progress({view:frame,playing}),controller.signal);
      playback.update(view);
    }
    progress({});
    patch(session.id, (s) => ({
      ...s,
      title: !s.customTitle && s.title === "新对话" ? content.slice(0, 24) : s.title,
      updatedAt: createdAt,
      draft: options.retryOf?s.draft:"",
      busy: true,
      messages: [
        ...s.messages,
        { id: turnId, role: "user", content, createdAt },
      ],
    }));
    try {
      const path=options.retryOf?'/api/conversations/'+encodeURIComponent(session.id)+'/runs/'+encodeURIComponent(options.retryOf)+'/retry':'/api/agent/run';
      const end=await streamRun(path,options.retryOf?{}:{question:content,workspace:session.workspace,source:context?.kind==='dashboard'?'dashboard':'workbench',conversationId:session.id,
        ...(session.workspace==='local'&&context!==undefined?{context}:{})},
        (event,data)=>{
          if(event==='run'){
            trackDelivery(data.id,data.deliveryToken,session.id);
            // A failed run can have no assistant reply. Anchor it to the question.
            patch(session.id,s=>({...s,messages:s.messages.map(m=>m.id===turnId?{...m,runId:data.id}:m)}));
          }
          else if(event==='orchestration')showTrace(data);
          else if(event==='done'&&data.orchestration)showTrace(data.orchestration);
          else if(event==='notice')notify(data.code);
          else if(event==='final'){
            if(hasBusinessReply(data))patch(session.id,s=>applyAgentEvent(s,turnId,event,data,createdAt));
            else {forgetDelivery(data.id);restoreDraft();}
          }
        },controller.signal);
      if(end?.orchestration?.mode==='rules')await playback.finished;
    } catch (error) {
      if(!controller.signal.aborted){
        endDelivery(session.id,'disconnected');
        const code=Object.hasOwn(runNoticeText,error.code)?error.code:'CONNECTION_FAILED';
        const interruptedAt=Date.now();
        setStreams(s=>({...s,[session.id]:{...s[session.id],turnId,interruptedAt,interruption:runNoticeText[code]}}));
        patch(session.id,s=>({...s,messages:s.messages.map(m=>m.id===turnId?{...m,connectionNotice:code}:m)}));
        if(!seen.size)notify(error.code);
        restoreDraft();
        if(options.retryOf)patch(session.id,s=>({...s,messages:s.messages.filter(m=>m.id!==turnId||m.runId)}));
      }
    } finally {
      playback?.stop();
      if (requests.current.get(session.id) === controller) {
        requests.current.delete(session.id);
        patch(session.id,s=>({...s,busy:false}));
      }
    }
  }
  return {
    ready,
    state,
    active,
    activeStream:streams[active.id],
    notice,
    saveError: actionError||saveError,
    create, startExample,
    rename: (id, title) => setState((s) => renameConversation(s, id, title)),
    remove,
    choose,
    retry,
    send,
    select: (id) => setState((s) => selectConversation(s,id)),
    switchWorkspace: () => setState(s=>switchWorkspace(s,s.sessions.find(x=>x.id===s.activeId).workspace==='local'?'coze':'local')),
    draft: (text) => patch(active.id, (s) => ({ ...s, draft: text })),
  };
}
