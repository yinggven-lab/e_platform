export const CONVERSATION_KEY = "zhiying.conversations.v1";
export function newConversation(workspace = 'local') {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    workspace,
    title: "新对话",
    customTitle: false,
    createdAt: now,
    updatedAt: now,
    messages: [],
    draft: "",
    busy: false,
  };
}
export function initialConversations(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(CONVERSATION_KEY));
    if (
      saved?.sessions?.length &&
      saved.sessions.every(
        (s) =>
          typeof s.id === "string" &&
          typeof s.title === "string" &&
          Array.isArray(s.messages) &&
          s.messages.every(
            (m) =>
              typeof m.id === "string" &&
              ["user", "assistant"].includes(m.role) &&
              typeof m.content === "string",
          ),
      )
    ) {
      return {
        activeId: saved.sessions.some((s) => s.id === saved.activeId)
          ? saved.activeId
          : saved.sessions[0].id,
        lastActive: saved.lastActive || {},
        sessions: saved.sessions.map((s) => ({
          id:s.id, workspace:s.workspace==='coze'?'coze':'local', title:s.title, customTitle:s.customTitle,
          createdAt:s.createdAt, updatedAt:s.updatedAt, draft:s.draft||'',
          busy: false,
          messages: [
            ...s.messages.map((m) =>
              m.streaming ? { ...m, streaming: false, kind: "incomplete" } : m,
            ),
            ...(s.busy
              ? [
                  {
                    id: crypto.randomUUID(),
                    role: "assistant",
                    kind: "incomplete",
                    content: "上次生成因页面关闭而中断，请重新发送问题。",
                    createdAt: new Date().toISOString(),
                  },
                ]
              : []),
          ],
        })),
      };
    }
  } catch {
    /* A malformed saved document is not used as conversation state. */
  }
  const session = newConversation();
  return { activeId: session.id, lastActive:{local:session.id}, sessions: [session] };
}
export function selectConversation(state,id){
  const session=state.sessions.find(s=>s.id===id);
  return session?{...state,activeId:id,lastActive:{...state.lastActive,[session.workspace]:id}}:state;
}
export function addConversation(state,workspace){
  const session=newConversation(workspace);
  return selectConversation({...state,sessions:[session,...state.sessions]},session.id);
}
export function switchWorkspace(state,workspace){
  const current=selectConversation(state,state.activeId);
  const sessions=current.sessions.filter(s=>s.workspace===workspace);
  const target=sessions.find(s=>s.id===current.lastActive?.[workspace])||sessions[0];
  return target?selectConversation(current,target.id):addConversation(current,workspace);
}
export function updateConversation(state, id, update) {
  return {
    ...state,
    sessions: state.sessions.map((s) => (s.id === id ? update(s) : s)),
  };
}
export function renameConversation(state, id, title) {
  const name = title.trim();
  if (!name) return state;
  return updateConversation(state, id, (session) => ({
    ...session,
    title: name,
    customTitle: true,
  }));
}
export function removeConversation(state, id) {
  const old=state.sessions.find(s=>s.id===id);
  if (!old) return state;
  const sessions = state.sessions.filter((session) => session.id !== id);
  const next={...state,sessions};
  if(state.activeId!==id)return next;
  const target=sessions.filter(s=>s.workspace===old.workspace).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
  return target?selectConversation(next,target.id):addConversation(next,old.workspace);
}

