import { readEvents } from '../../shared/events.js';
export async function streamRun(path,body,onEvent,signal,fetchImpl=fetch){
  let complete=null,receivedFinal=false,response;
  try{response=await fetchImpl(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});}
  catch(e){if(signal?.aborted)throw e;throw new Error('运行服务连接失败，请稍后再试。');}
  if(!response.ok){const e=await response.json().catch(()=>({}));throw new Error(e.error||'无法连接运行服务。');}
  for await(const {event,data} of readEvents(response)){
    if(event==='final')receivedFinal=true;
    onEvent?.(event,data);
    if(event==='done')complete=data;
  }
  if(!complete||!receivedFinal)throw new Error('连接已中断，暂未收到完整回答，请重新发送问题。');
  return complete;
}
export function applyAgentEvent(s,turn,event,data,at){
  // Execution detail belongs to the server run record, not chat persistence.
  if(!['run','final','done'].includes(event))return s;
  const id=turn+'-agent',old=s.messages.find(m=>m.id===id);
  let m=old||{id,createdAt:at,role:'assistant',source:'agent',content:'',streaming:true};
  let next={...s};
  if(event==='run')m={...m,runId:data.id};
  else if(event==='final'){
    const p=data.presentation||{};
    m={...m,content:data.finalReply,answer:p.answer,cards:p.cards};
  }else if(event==='done')m={...m,streaming:false};
  else return s;
  next.messages=old?s.messages.map(x=>x.id===id?m:x):[...s.messages,m];return next;
}
