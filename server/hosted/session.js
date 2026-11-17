import {createHash,randomBytes} from 'node:crypto';

// Identity must be available before loading the warehouse or visitor archive.
export function workspaceIdentity(req,res){
  const host=req.headers.host,local=['127.0.0.1','localhost'].includes(new URL('http://'+host).hostname);
  res.setHeader('Cache-Control','private, no-store');
  if(req.headers.origin&&req.headers.origin!==(local?'http://':'https://')+host){
    res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'请求来源无效。'}));
    return null;
  }
  const cookie=local?'zy-workspace':'__Host-zy-workspace';
  let token=(req.headers.cookie||'').split(/;\s*/).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
  if(!/^[\w-]{43}$/.test(token||'')){
    token=randomBytes(32).toString('base64url');
    res.setHeader('Set-Cookie',`${cookie}=${token}; Path=/; Max-Age=7776000; HttpOnly; SameSite=Strict${local?'':'; Secure'}`);
  }
  return 'workspaces/'+createHash('sha256').update(token).digest('hex');
}
export function openWorkspaceSession(req,res){
  const prefix=workspaceIdentity(req,res);
  if(prefix)res.writeHead(204,{'X-Zhiying-Workspace':prefix.slice(-24)}).end();
}
