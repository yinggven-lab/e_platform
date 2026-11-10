import { useCallback, useEffect, useState } from 'react';
import {workspaceFetch} from '../hosted.js';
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
  return value;
}
export function useResource(path) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => {
    if(!path){setData(null);setError('');return;}
    const controller = new AbortController(); setError('');
    api(path, undefined, controller.signal).then(setData).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [path, revision]);
  const reload=useCallback(()=>setRevision(v=>v+1),[]);
  return { data, error, reload };
}
export function useAction() {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(null);
  const run = async action => { setBusy(true); setNotice(null); try { await action(); } catch (e) { setNotice({ error: true, text: e.message || '操作未完成，请重试。' }); } finally { setBusy(false); } };
  return { busy, notice, setNotice, run };
}
export const dateText = s => s ? new Date(s).toLocaleString('zh-CN') : '—';
