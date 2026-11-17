import { useEffect, useState } from 'react';
import {workspaceFetch} from '../hosted.js';
export function useAnalytics(path, input) {
  const key=JSON.stringify(input),[result,setResult]=useState(null),[revision,setRevision]=useState(0);
  useEffect(()=>{const refresh=()=>{setResult(null);setRevision(n=>n+1);};window.addEventListener('business-defaults-change',refresh);return()=>window.removeEventListener('business-defaults-change',refresh);},[]);
  useEffect(()=>{
    if(input===null)return;
    const controller=new AbortController();
    workspaceFetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:key,signal:controller.signal})
      .then(async response=>{const value=await response.json();if(!response.ok)throw new Error(value.error||'数据读取失败');return value;})
      .then(data=>setResult({key,data})).catch(error=>{if(!controller.signal.aborted)setResult({key,error:error.message});});
    return ()=>controller.abort();
  },[path,key,revision]);
  const current=result?.key===key?result:null;
  return {...current,reload:()=>{setResult(null);setRevision(n=>n+1);}};
}
