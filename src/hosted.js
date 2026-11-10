export const hostedWorkspace = import.meta.env?.VITE_HOSTED_WORKSPACE === '1';
export const workspaceLabel = workspace => workspace==='coze'?'Coze 查询':hostedWorkspace?'独立演示工作区':'本机工作区';
// A display receipt may follow a query just as the user clicks a candidate.
// Send writes in order across this browser's tabs; the server independently
// checks the durable revision before returning a successful response.
export function workspaceFetch(url,options={}){
  if(!hostedWorkspace||!options.method||options.method==='GET'||!navigator.locks)return fetch(url,options);
  return navigator.locks.request('zhiying-workspace-write',options.signal?{signal:options.signal}:{},()=>fetch(url,options));
}
