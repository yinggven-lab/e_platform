import { useEffect, useRef, useState } from "react";
import { streamRun, applyAgentEvent, hasBusinessReply } from './agent/client.js';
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

export default function useConversations(publicDemo) {
  const [state, setState] = useState(() => {
    try {
      const saved = initialConversations(window.localStorage);
      return publicDemo ? switchWorkspace(saved,'local') : saved;
    } catch {
      return initialConversations(null);
    }
  });
  const [saveError, setSaveError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notices,setNotices]=useState([]);
  const notice=notices[0];
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotices(queue=>queue.slice(1)),3000);
    return ()=>clearTimeout(timer);
  },[notice]);
  const requests = useRef(new Map());
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    try {
      localStorage.setItem(CONVERSATION_KEY, JSON.stringify(state));
      setSaveError("");
    } catch {
      setSaveError("浏览器存储不可用或已满，本次新消息尚未保存。");
    }
  }, [state]);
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
    if(requests.current.has(id))endDelivery(id,'cancelled');
    requests.current.get(id)?.abort();
    try{
      if(!publicDemo){
        const response=await fetch('/api/conversations/'+encodeURIComponent(id),{method:'DELETE'});
        if(!response.ok)throw new Error();
      }
      setState((s) => removeConversation(s, id));setActionError('');
    }catch{setActionError('未能删除这段对话，请重试。');}
  }
  function choose(kind) {
    if (active.busy) return;
    send(({ 'demo-order': '查询订单', 'product-supply': '查询商品供给', analysis: '有什么值得关注的经营问题' })[kind], { context: null });
  }
  async function send(text, options = {}, session = latest.current.sessions.find(
      (s) => s.id === latest.current.activeId,
    )) {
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
      if(context===undefined)patch(session.id,s=>s.draft?s:{...s,draft:content});
    };
    const controller = new AbortController();
    requests.current.set(session.id, controller);
    const turnId = crypto.randomUUID(),
      createdAt = new Date().toISOString();
    patch(session.id, (s) => ({
      ...s,
      title: !s.customTitle && s.title === "新对话" ? content.slice(0, 24) : s.title,
      updatedAt: createdAt,
      draft: "",
      busy: true,
      messages: [
        ...s.messages,
        { id: turnId, role: "user", content, createdAt },
      ],
    }));
    try {
      await streamRun('/api/agent/run',{question:content,workspace:session.workspace,source:context?.kind==='dashboard'?'dashboard':'workbench',conversationId:session.id,
        ...(publicDemo&&session.continuation?{continuation:session.continuation}:{}),...(session.workspace==='local'&&context!==undefined?{context}:{})},
        (event,data)=>{
          if(event==='run')trackDelivery(data.id,data.deliveryToken,session.id);
          else if(event==='done'&&publicDemo)patch(session.id,s=>({...s,continuation:data.continuation}));
          else if(event==='notice')notify(data.code);
          else if(event==='final'){
            if(hasBusinessReply(data))patch(session.id,s=>applyAgentEvent(s,turnId,event,data,createdAt));
            else {forgetDelivery(data.id);restoreDraft();}
          }
        },controller.signal);
    } catch (error) {
      if(!controller.signal.aborted){
        endDelivery(session.id,'disconnected');
        if(!seen.size)notify(error.code);
        restoreDraft();
      }
    } finally {
      if (requests.current.get(session.id) === controller) {
        requests.current.delete(session.id);
        patch(session.id,s=>({...s,busy:false}));
      }
    }
  }
  return {
    state,
    active,
    notice,
    saveError: actionError||saveError,
    create, startExample,
    rename: (id, title) => setState((s) => renameConversation(s, id, title)),
    remove,
    choose,
    send,
    select: (id) => setState((s) => selectConversation(s,id)),
    switchWorkspace: () => setState(s=>switchWorkspace(s,s.sessions.find(x=>x.id===s.activeId).workspace==='local'?'coze':'local')),
    draft: (text) => patch(active.id, (s) => ({ ...s, draft: text })),
  };
}
