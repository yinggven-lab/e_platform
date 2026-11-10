import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAgentEvent } from './agent/client.js';
import { newConversation, renameConversation, removeConversation, updateConversation, initialConversations, addConversation, selectConversation, switchWorkspace } from './conversations.js';

function fixture() {
  const older = { ...newConversation(), title: '订单查询', updatedAt: '2026-10-28T08:00:00Z', draft: '订单号', resume: { event_id: 'event-1' } };
  const newer = { ...newConversation(), title: '库存查询', updatedAt: '2026-10-29T08:00:00Z' };
  return { activeId: older.id, sessions: [older, newer] };
}

test('rename keeps the transcript and draft; browser restore discards private continuation fields', () => {
  const state = fixture();
  const renamed = renameConversation(state, state.activeId, '  客户 A 订单  ');
  assert.equal(renamed.sessions[0].title, '客户 A 订单');
  assert.equal(renamed.sessions[0].customTitle, true);
  assert.equal(Object.hasOwn(initialConversations({getItem:()=>JSON.stringify(renamed)}).sessions[0],'resume'),false);
  assert.equal(renamed.sessions[0].draft, '订单号');
  assert.equal(renamed.sessions[0].messages, state.sessions[0].messages);
  assert.equal(renamed.sessions[0].updatedAt, state.sessions[0].updatedAt);
  assert.equal(initialConversations({ getItem: () => JSON.stringify(renamed) }).sessions[0].title, '客户 A 订单');
  assert.equal(renameConversation(renamed, state.activeId, '   '), renamed);
});

test('deleting an inactive conversation preserves current state', () => {
  const state = fixture();
  const removed = removeConversation(state, state.sessions[1].id);
  assert.equal(removed.activeId, state.activeId);
  assert.deepEqual(removed.sessions, [state.sessions[0]]);
  assert.equal(removeConversation(state, 'missing'), state);
});

test('deleting the active conversation selects the most recent remaining conversation', () => {
  const state = fixture();
  const oldest = { ...newConversation(), updatedAt: '2026-10-27T08:00:00Z' };
  state.sessions.unshift(oldest);
  const removed = removeConversation(state, state.activeId);
  assert.equal(removed.activeId, state.sessions[2].id);
  assert.deepEqual(removed.sessions, [oldest, state.sessions[2]]);
});

test('deleting the last conversation creates an isolated blank conversation', () => {
  const old = { ...newConversation(), draft: 'draft', resume: { event_id: 'event-1' }, busy: true };
  const removed = removeConversation({ activeId: old.id, sessions: [old] }, old.id);
  assert.equal(removed.sessions.length, 1);
  assert.equal(removed.activeId, removed.sessions[0].id);
  assert.notEqual(removed.activeId, old.id);
  assert.equal(removed.sessions[0].draft, '');
  assert.equal(Object.hasOwn(removed.sessions[0],'analysisContext'),false);
  assert.equal(removed.sessions[0].busy, false);
  assert.deepEqual(removed.sessions[0].messages, []);
});

test('late stream events cannot restore a deleted conversation', () => {
  const state = fixture();
  const removed = removeConversation(state, state.activeId);
  const late = updateConversation(removed, state.activeId, (session) => applyAgentEvent(session, 'turn', 'run', { id: 'late' }, '2026-10-30T08:00:00Z'));
  assert.deepEqual(late, removed);
});

test('chat keeps the complete business reply and follow-up reference without execution internals', () => {
  const at='2026-11-02T08:00:00Z';
  let session=newConversation();
  const diagnosticEvents=[
    ['plan',{reasoning:'内部规划',tasks:[{taskId:'t1'}]}],
    ['step',{stepId:'s1',name:'planner',status:'RUNNING'}],
    ['task',{taskId:'t1',status:'SUCCESS'}],
    ['progress',{message:'planner · RUNNING'}],
    ['risk',{allowed:true}],
    ['error',{message:'缺少必要工具：query_database'}],
    ['notice',{code:'SQL_QUERY_FAILED'}],
  ];
  for(const [event,data]of diagnosticEvents)assert.equal(applyAgentEvent(session,'turn',event,data,at),session);
  assert.equal(session.messages.length,0);
  session=applyAgentEvent(session,'turn','run',{id:'r1'},at);
  for(const [event,data]of diagnosticEvents)assert.equal(applyAgentEvent(session,'turn',event,data,at),session);
  const content='库存快照与毛利期间分别保留。'.repeat(100);
  const context={kind:'agent',runId:'r1',taskId:'t2'};
  const answer={kind:'response',content,details:[],suggestions:[{label:'按月查看毛利率',question:'按月查看',context}]};
  assert.equal(applyAgentEvent(session,'turn','final',{id:'failed',finalReply:'',presentation:{}},at),session);
  session=applyAgentEvent(session,'turn','final',{id:'r1',finalReply:content,presentation:{answer,context},status:'PARTIAL',route:'composite',validationErrors:[{message:'内部状态'}]},at);
  session=applyAgentEvent(session,'turn','done',{id:'r1',durationMs:123},at);
  const message=session.messages[0];
  assert.equal(message.content,content);
  assert.deepEqual(message.answer,answer);
  assert.equal(Object.hasOwn(session,'analysisContext'),false);
  assert.equal(message.runId,'r1');
  assert.equal(message.streaming,false);
  for(const field of ['steps','tasks','plan','risk','issues','status','route','error','durationMs'])assert.equal(Object.hasOwn(message,field),false);
  const restored=initialConversations({getItem:()=>JSON.stringify({activeId:session.id,sessions:[session]})});
  assert.deepEqual(restored.sessions[0].messages[0].answer.suggestions[0].context,context);
  assert.equal(restored.sessions[0].messages[0].content,content);
});

test('workspace switching and reload restore each selected conversation, including a blank draft; deleting the last stays in the selected workspace',()=>{
  let s=fixture();const original=s.activeId;
  s=switchWorkspace(s,'coze');const cloud=s.activeId;
  s=updateConversation(s,cloud,c=>({...c,draft:'待补的订单号'}));
  s=addConversation(s,newConversation('coze'));const other=s.activeId;
  s=selectConversation(s,cloud);s=switchWorkspace(s,'local');assert.equal(s.activeId,original);
  s=initialConversations({getItem:()=>JSON.stringify(s)});
  s=switchWorkspace(s,'coze');assert.equal(s.activeId,cloud);assert.equal(s.sessions.find(c=>c.id===cloud).draft,'待补的订单号');
  s=removeConversation(removeConversation(s,other),cloud);
  assert.equal(s.sessions.find(c=>c.id===s.activeId).workspace,'coze');
  assert.equal(switchWorkspace(s,'local').activeId,original);
});
