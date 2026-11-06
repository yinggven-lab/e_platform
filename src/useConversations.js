import { useEffect, useRef, useState } from "react";
import { streamRun, applyAgentEvent } from './agent/client.js';
import {trackDelivery,endDelivery} from './agent/delivery.js';
import {
  initialConversations,
  addConversation, selectConversation, switchWorkspace,
  updateConversation,
  renameConversation,
  removeConversation,

  CONVERSATION_KEY,
} from "./conversations.js";

export default function useConversations() {
  const [state, setState] = useState(() => {
    try {
      return initialConversations(window.localStorage);
    } catch {
      return initialConversations(null);
    }
  });
  const [saveError, setSaveError] = useState("");
  const [actionError, setActionError] = useState("");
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
    setState(s=>addConversation(s,active.workspace));
  }
  async function remove(id) {
    if(requests.current.has(id))endDelivery(id,'cancelled');
    requests.current.get(id)?.abort();
    try{
      const response=await fetch('/api/conversations/'+encodeURIComponent(id),{method:'DELETE'});
      if(!response.ok)throw new Error();
      setState((s) => removeConversation(s, id));setActionError('');
    }catch{setActionError('未能删除这段对话，请重试。');}
  }
  function choose(kind) {
    if (active.busy) return;
    send(({ 'demo-order': '查询订单', 'product-supply': '查询商品供给', analysis: '有什么值得关注的经营问题' })[kind], { context: null });
  }
  async function send(text, options = {}) {
    const session = latest.current.sessions.find(
      (s) => s.id === latest.current.activeId,
    );
    const content = text.trim();
    if (!content || content.length > 7900 || requests.current.has(session.id))
      return;

    const context=options.context;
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
      await streamRun('/api/agent/run',{question:content,workspace:session.workspace,source:context?.kind==='dashboard'?'dashboard':'workbench',conversationId:session.id,...(session.workspace==='local'&&context!==undefined?{context}:{})},
        (event,data)=>{
          if(event==='run')trackDelivery(data.id,data.deliveryToken,session.id);
          patch(session.id,s=>applyAgentEvent(s,turnId,event,data,createdAt));
        },controller.signal);
    } catch (error) {
      if(!controller.signal.aborted)endDelivery(session.id,'disconnected');
      if (!controller.signal.aborted)
        patch(session.id, (s) => ({
          ...s,
          messages: [
            ...s.messages.map((m) =>
              m.id.startsWith(`${turnId}-`) && m.streaming
                ? { ...m, streaming: false, kind: "incomplete" }
                : m,
            ),
            {
              id: `${turnId}-error`,
              role: "assistant",
              kind: "error",
              content: error.message || "查询暂时未完成，请稍后再试。",
              createdAt,
            },
          ],
        }));
    } finally {
      if (requests.current.get(session.id) === controller) {
        requests.current.delete(session.id);
        patch(session.id, (s) => ({
          ...s,
          busy: false,
          messages: s.messages.map((m) =>
            m.id.startsWith(`${turnId}-`) ? { ...m, streaming: false } : m,
          ),
        }));
      }
    }
  }
  return {
    state,
    active,
    saveError: actionError||saveError,
    create,
    rename: (id, title) => setState((s) => renameConversation(s, id, title)),
    remove,
    choose,
    send,
    select: (id) => setState((s) => selectConversation(s,id)),
    switchWorkspace: () => setState(s=>switchWorkspace(s,s.sessions.find(x=>x.id===s.activeId).workspace==='local'?'coze':'local')),
    draft: (text) => patch(active.id, (s) => ({ ...s, draft: text })),
  };
}
