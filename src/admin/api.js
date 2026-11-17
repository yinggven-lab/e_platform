import { useCallback, useEffect, useRef, useState } from 'react';
import {workspaceFetch} from '../hosted.js';
import {createResourceCache} from '../resource-cache.js';
const resources=createResourceCache(path=>api(path,undefined,AbortSignal.timeout(30000)));
export const readResource=(path,options)=>resources.read(path,options);
export const invalidateResources=()=>resources.clear();
export async function api(path, body, signal, method = 'POST') {
  let response;
  try {
    response = await workspaceFetch(path, { ...(body !== undefined ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('暂时无法连接工作区，请稍后重试。');
  }
  const value = await response.json().catch(()=>{throw new Error('服务响应未能读取，请刷新后重试。');});
  if (!response.ok) { const error = new Error(value?.error || '操作未完成，请重试。'); error.status = response.status; error.code = value?.code; error.details = value?.details; error.payload = value; throw error; }
  if(body!==undefined&&method!=='GET'&&!path.startsWith('/api/analytics/')&&!path.endsWith('/preview'))resources.clear();
  return value;
}
export function useResource(path) {
  const [result,setResult]=useState(()=>({path,data:resources.peek(path),error:''}));
  const [revision,setRevision]=useState(0),refresh=useRef(false);
  useEffect(() => {
    if(!path){setResult({path,data:null,error:''});return;}
    let active=true;
    const force=refresh.current;refresh.current=false;
    setResult(previous=>({path,data:resources.peek(path)??(previous.path===path?previous.data:null),error:''}));
    readResource(path,{force}).then(data=>{if(active)setResult({path,data,error:''});})
      .catch(e=>{if(active)setResult(previous=>({...previous,error:e.message}));});
    return ()=>{active=false;};
  }, [path, revision]);
  const reload=useCallback(()=>{refresh.current=true;setRevision(v=>v+1);},[]);
  return {data:result.path===path?result.data:resources.peek(path),error:result.path===path?result.error:'',reload};
}
export function useAction() {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(null);
  const run = async action => { setBusy(true); setNotice(null); try { await action(); } catch (e) { setNotice({ error: true, text: e.message || '操作未完成，请重试。' }); } finally { setBusy(false); } };
  return { busy, notice, setNotice, run };
}
export const dateText = s => s ? new Date(s).toLocaleString('zh-CN') : '—';
