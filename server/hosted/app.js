import express from 'express';
import {RuntimeStore} from '../ask/runtime-store.js';
import {registerAskConfig} from '../ask/routes.js';
import {registerDataRoutes} from '../data/routes.js';
import {registerAgentRoutes} from '../agent/routes.js';
import {restoreContinuation, sealContinuation} from './continuation.js';

export function createHostedApp({database,key}) {
  const app=express();
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    const origin=req.get('origin');
    if(origin && origin!=='https://'+req.get('host') && !(origin==='http://'+req.get('host') && req.hostname==='127.0.0.1'))
      return res.status(403).json({error:'来源无效。'});
    next();
  });
  app.use(express.json({limit:'3mb'}));
  const readOnly=express.Router();
  const defaults=new RuntimeStore(':memory:');
  registerAskConfig(readOnly,{store:defaults});
  registerDataRoutes(readOnly,{store:defaults,database});
  app.get(['/api/ask/config','/api/data/catalog','/api/demo/orders'],readOnly);
  app.post(['/api/analytics/dashboard','/api/analytics/detail'],readOnly);

  app.post('/api/agent/run',(req,res,next)=>{
    const body=req.body;
    if(!body || !['workbench','dashboard'].includes(body.source) || (body.workspace && body.workspace!=='local') ||
      typeof body.conversationId!=='string' || !body.conversationId.length || body.conversationId.length>100)
      return res.status(400).json({error:'请选择有效的演示会话。'});
    const store=new RuntimeStore(':memory:');
    const token=body.continuation;
    delete body.continuation;
    restoreContinuation(key,store,body.conversationId,token);
    const router=express.Router();
    registerAgentRoutes(router,{store,database,continuation:(active,id)=>sealContinuation(key,active,id)});
    // Release the in-memory store after the route's own synchronous cleanup,
    // including when the browser disconnects while a model request is pending.
    const end=res.end.bind(res);
    res.end=(...args)=>{try{return end(...args);}finally{queueMicrotask(()=>store.close());}};
    router(req,res,next);
  });
  app.use((req,res)=>res.status(404).json({error:'演示工作区没有此接口。'}));
  app.use((error,req,res,next)=>{
    if(res.headersSent)return next(error);
    console.error('Demo request failed',error.name);
    res.status(error.status||500).json({error:'演示查询暂时无法完成。'});
  });
  return app;
}
