export const hostedWorkspace = import.meta.env?.VITE_HOSTED_WORKSPACE === '1';
export const workspaceLabel = workspace => workspace==='coze'?'Coze 查询':hostedWorkspace?'独立演示工作区':'本机工作区';
let connection;
export function connectWorkspace(){
  if(!hostedWorkspace)return Promise.resolve(null);
  return connection??=fetch('/api/workspace',{method:'POST',signal:AbortSignal.timeout(15000)})
    .then(response=>{
      const id=response.headers.get('X-Zhiying-Workspace');
      if(!response.ok||!/^[a-f\d]{24}$/.test(id||''))throw new Error();
      return id;
    }).catch(()=>{
      connection=null;
      throw new Error('工作区连接未完成，已输入的内容会保留。请重试。');
    });
}
// A display receipt may follow a query just as the user clicks a candidate.
// Send writes in order across this browser's tabs; the server independently
// checks the durable revision before returning a successful response.
export async function workspaceFetch(url,options={}){
  options.signal?.throwIfAborted();
  if(hostedWorkspace)await connectWorkspace();
  options.signal?.throwIfAborted();
  if(!hostedWorkspace||!options.method||options.method==='GET'||!navigator.locks)return fetch(url,options);
  return navigator.locks.request('zhiying-workspace-write',options.signal?{signal:options.signal}:{},()=>fetch(url,options));
}
