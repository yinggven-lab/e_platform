import express from 'express';
import {createHash,randomBytes} from 'node:crypto';
import {createApp} from '../app.js';
import {loadHostedWorkspace} from './workspace.js';
import {activeEvaluation,runHostedEvaluation,sendEvaluationCommand} from './evaluation-worker.js';

const safeReads=new Set(['/api/analytics/dashboard','/api/analytics/detail','/api/admin/rag/preview','/api/planner/preview']);
const config=Object.freeze({provider:'mock',model:'',baseURL:'',key:''});
const changes=db=>db.prepare('SELECT total_changes() n').get().n;
const fail=(res,error)=>{
  if(!error.status)console.error('Workspace request failed:',error.name,error.code||'');
  const message=error.status?error.message:'工作区暂时无法读写，请刷新后重试。';
  if(res.headersSent){res.end('event: notice\ndata: {"code":"SERVICE_FAILED"}\n\n');return;}
  res.removeHeader('Content-Length');res.removeHeader('Content-Type');res.status(error.status||503).json({error:message});
};

export function createHostedApp({database,seed,storage,keepAlive}){
  const app=express(),writers=new Map();
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    const local=['127.0.0.1','localhost'].includes(req.hostname),origin=req.get('origin');
    res.set('Cache-Control','private, no-store');
    if(origin&&origin!==(local?'http://':'https://')+req.get('host'))return res.status(403).json({error:'请求来源无效。'});
    const cookie=local?'zy-workspace':'__Host-zy-workspace';
    let token=(req.get('cookie')||'').split(/;\s*/).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
    if(!/^[\w-]{43}$/.test(token||'')){
      token=randomBytes(32).toString('base64url');
      res.cookie(cookie,token,{httpOnly:true,secure:!local,sameSite:'strict',path:'/',maxAge:90*86400_000});
    }
    res.locals.prefix='workspaces/'+createHash('sha256').update(token).digest('hex');
    next();
  });
  app.post('/api/workspace',(_req,res)=>res.set('X-Zhiying-Workspace',res.locals.prefix.slice(-24)).sendStatus(204));
  app.use(['/api/agent/run','/api/eval/batch/:id/action','/api/eval/batch/:id/stop','/api/ab-tests/:id/stop'],express.json({limit:'32kb'}));
  app.use(async(req,res)=>{
    const prefix=res.locals.prefix,path=prefix+'/state.zip',write=req.method!=='GET'&&!safeReads.has(req.path);
    let unlock,space,job,responseEnded=false,workerEnded=true;
    function cleanup(){if(space&&responseEnded&&workerEnded){space.close();space=null;}}
    try{
      // Serialize actions from the same warm instance (e.g. receipt + feedback).
      // Blob compare-and-swap protects against writers on different instances.
      if(write){
        const prior=writers.get(prefix)||Promise.resolve();
        let done;const current=new Promise(r=>{done=r;});
        writers.set(prefix,current);await prior;
        unlock=()=>{done();if(writers.get(prefix)===current)writers.delete(prefix);};
      }
      const loaded=await loadHostedWorkspace(storage,path,seed);
      space=loaded.space;
      const {store,skillRegistry}=space;
      let etag=loaded.etag,version=changes(store.db);
      const save=async()=>{
        const n=changes(store.db);
        if(n!==version){const bytes=space.snapshot();etag=await storage.write(path,bytes,etag);version=n;}
      };
      const owner=activeEvaluation(store);
      if(!owner&&changes(store.db)!==version)await save();
      if(owner&&write){
        const match=/^\/api\/(?:eval\/batch|ab-tests)\/([^/]+)\/(action|stop)$/.exec(req.path);
        if(!match||owner.id!==match[1])throw Object.assign(new Error('评测正在运行。可查看实时报告或停止本批后再提交修改。'),{status:409});
        const result=await sendEvaluationCommand(storage,prefix,owner.id,match[2],req.body);
        res.status(result.status).json(result.result);responseEnded=true;cleanup();unlock?.();return;
      }
      store.onEvaluation=handle=>{
        workerEnded=false;
        job=runHostedEvaluation({store,handle,save,storage,prefix});
        void job.ready.then(()=>unlock?.(),()=>{});
        keepAlive(job.finished.catch(error=>console.error('Workspace evaluation:',error.name)).finally(()=>{workerEnded=true;cleanup();}));
      };
      const product=createApp({hosted:true,askOptions:{store,skillRegistry,database,config,recoverLocalJobs:false,
        coze:{token:'',workflowId:''},fetchImpl:()=>{throw new Error('外部模型未连接。');}}});
      const end=res.end.bind(res),writeChunk=res.write.bind(res),flush=res.flushHeaders.bind(res);
      // For normal business chat, publish the final answer only after its run,
      // continuation and feedback target are durable. Interactive eval streams
      // still emit the job id immediately so a real UI click can resume them.
      const buffer=write&&!req.body?.evalCaseId, chunks=[];
      if(buffer){
        const chat=req.path==='/api/agent/run'&&['workbench','dashboard'].includes(req.body?.source)||/^\/api\/conversations\/[^/]+\/runs\/[^/]+\/retry$/.test(req.path);
        res.flushHeaders=()=>{};
        res.write=(chunk,encoding,cb)=>{
          // Only provisional, public chat progress may precede the durable save.
          // The final timeline, answer and done frame stay together in the buffer.
          if(chat&&typeof chunk==='string'&&/^(?:event: (?:run|orchestration)\n|: waiting\n)/.test(chunk))return writeChunk(chunk,encoding,cb);
          if(chunk)chunks.push(Buffer.from(chunk,typeof encoding==='string'?encoding:undefined));if(typeof cb==='function')cb();return true;
        };
      }
      res.end=(...args)=>{
        if(responseEnded)return res;
        responseEnded=true;
        res.end=end;res.write=writeChunk;res.flushHeaders=flush;
        (async()=>{
          if(job)await job.ready;
          else if(write)await save();
          for(const chunk of chunks)writeChunk(chunk);
          end(...args);
        })().catch(error=>fail(res,error)).finally(()=>{unlock?.();cleanup();});
        return res;
      };
      product(req,res);
    }catch(error){responseEnded=true;cleanup();unlock?.();fail(res,error);}
  });
  return app;
}
