// Only current streams can send a receipt. Reopening saved messages never
// replays telemetry or treats an old answer as a newly delivered one.
import {SESSION_IDLE_MS} from '../../shared/session-window.js';
import {workspaceFetch} from '../hosted.js';
import {invalidateResources} from '../admin/api.js';
const pending=new Map();
export const awaitsDisplay=id=>pending.has(id);
export const forgetDelivery=id=>pending.delete(id);
export function trackDelivery(runId,token,conversationId){
  const now=Date.now();
  for(const [id,sample] of pending)if(now-sample.at>=SESSION_IDLE_MS)pending.delete(id);
  if(token)pending.set(runId,{token,conversationId,at:now});
}
async function send(runId,sample,event){
  try{
    const response=await workspaceFetch('/api/runs/'+encodeURIComponent(runId)+'/delivery',{
      method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({token:sample.token,event}),
    });
    if(response.ok)invalidateResources();
    return response.ok;
  }catch{return false;}
}
export async function acknowledgeDisplay(runId){
  const sample=pending.get(runId);
  if(!sample||sample.sending)return;
  sample.sending=true;
  if(await send(runId,sample,'displayed') || await send(runId,sample,'displayed'))pending.delete(runId);
  else sample.sending=false;
}
export function endDelivery(conversationId,event){
  for(const [id,sample] of pending){
    if(sample.conversationId!==conversationId||sample.sending)continue;
    pending.delete(id);void send(id,sample,event);
  }
}
