import { readEvents } from '../../shared/events.js';
import {runNoticeText} from '../../shared/run-notices.js';
import {workspaceFetch} from '../hosted.js';
import {invalidateResources} from '../admin/api.js';
const streamError=code=>Object.assign(new Error(runNoticeText[code]),{code});
export async function streamRun(path,body,onEvent,signal,fetchImpl=workspaceFetch){
  let final,response;
  try{response=await fetchImpl(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});}
  catch(e){if(signal?.aborted)throw e;throw streamError('CONNECTION_FAILED');}
  if(!response.ok)throw streamError(response.status===409?'SESSION_CONFLICT':'SERVICE_FAILED');
  try{
    for await(const {event,data} of readEvents(response)){
      if(event==='final')final=data;
      else if(event==='done'){
        if(!final)break;
        invalidateResources();onEvent?.('final',final);onEvent?.('done',data);return data;
      }else onEvent?.(event,data);
    }
  }catch(e){
    if(signal?.aborted)throw e;
    throw streamError(e instanceof SyntaxError?'JSON_PARSE_FAILED':'DISCONNECTED');
  }
  throw streamError('DISCONNECTED');
}
export const hasBusinessReply=data=>!!(data.finalReply?.trim()||data.presentation?.answer?.content||data.presentation?.cards?.length);
export function applyAgentEvent(s,turn,event,data,at){
  if(event!=='final'||!hasBusinessReply(data))return s;
  const p=data.presentation||{};
  const message={id:turn+'-agent',runId:data.id,createdAt:at,role:'assistant',source:'agent',
    content:data.finalReply||'',answer:p.answer,cards:p.cards,streaming:false};
  return {...s,messages:[...s.messages,message]};
}
