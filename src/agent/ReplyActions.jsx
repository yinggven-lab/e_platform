import {useState} from 'react';
import {api,useResource} from '../admin/api.js';
import {actionLabels} from '../../shared/query-outcomes.js';

export default function ReplyActions({sessionId,runId,actions,busy,onRetry}){
  const path='/api/conversations/'+encodeURIComponent(sessionId)+'/runs/'+encodeURIComponent(runId);
  const {data,reload}=useResource(path+'/actions');
  const [pending,setPending]=useState(''),[receipt,setReceipt]=useState(null),[error,setError]=useState('');
  const request=data?.request?.status==='accepted'?data.request:receipt||data?.request;
  async function act(kind){
    setPending(kind);setError('');
    try{
      if(kind==='retry')await onRetry(runId);
      else setReceipt(await api(path+'/support',{kind}));
      reload();
    }catch(e){setError(e.message);}
    finally{setPending('');}
  }
  return <div className="ask-choices" aria-label="查询处理">
    {actions.map(kind=>{
      if(kind==='retry'&&data?.retried)return <span key={kind} role="status">已发起重试</span>;
      if(request?.kind===kind)return <span key={kind} role="status">{request.status==='accepted'?'已由人工接手':kind==='access'?'权限申请已提交，等待管理员审核。':'已提交人工核实，等待接手。'}</span>;
      return <button type="button" key={kind} disabled={busy||!!pending} onClick={()=>act(kind)}>{pending===kind?'正在提交…':actionLabels[kind]}</button>;
    })}
    {error&&<span role="alert">{error}</span>}
  </div>;
}
