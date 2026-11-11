import { randomUUID } from 'node:crypto';
import { runtimeStore } from '../ask/runtime-store.js';
import { workspacePolicy } from '../ask/policy.js';
import { executeRun, RUNS } from './runner.js';
import { PLANNING_CONTRACT_VERSION } from '../../shared/planning-contracts.ts';
import { safeDashboardContext } from '../analytics/answer.js';
import {beginTurn,endTurn,forgetConversation,localContinuation} from './conversation-state.js';
import {executeCozeRun} from './coze-run.js';
import {startEvaluation} from '../ask/evaluation.js';
import {providerConfig} from '../ask/provider.js';
import {startDelivery,finishDelivery,interruptUnfinishedDelivery,receipt} from '../ops/outcomes.js';
import {chatOrchestration} from './chat-orchestration.js';
import {activeRag} from '../ask/rag-settings.js';
import {librarySections} from '../ask/rag-library.js';

const problem=(status,message)=>Object.assign(new Error(message),{status});
const key=s=>typeof s==='string'&&s.length>0&&s.length<=100;
const integer=(v,def,max)=>{if(v===undefined)return def;const n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>max)throw problem(400,'分页参数超出范围。');return n;};
export function registerAgentRoutes(app,options={}){
  const store=options.store||runtimeStore(),opts={...options,store};
  // A previous process cannot finish its pending runs after restart.
  if(options.recoverLocalJobs!==false)for(const {body} of store.db.prepare("SELECT body FROM records WHERE kind=? AND json_extract(body,'$.status')='RUNNING'").all(RUNS)){
    const r=JSON.parse(body);if(r.ownerPid){try{process.kill(r.ownerPid,0);continue;}catch(e){if(e.code!=='ESRCH')continue;}}
    r.status='ERROR';r.errorCode='SERVICE_RESTART';r.error='服务重启，原运行已中断。';r.finalReply='';r.noticeCodes=['DISCONNECTED'];
    r.riskResult={allowed:false,level:r.plan?.risk.level||'unknown',reason:'中断前未发布结果。'};for(const s of r.steps)if(s.status==='RUNNING'){s.status='ERROR';s.error=r.error;}
    store.put(RUNS,r.id,r);
  }
  if(options.recoverLocalJobs!==false)for(const row of store.list('answer_delivery')){
    if(row.finishedAt)continue;
    const run=store.get(RUNS,row.id);
    if(run?.status==='RUNNING')continue;
    interruptUnfinishedDelivery(store,row.id,'restarted');
  }
  const handle=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){if(!res.headersSent)res.status(e.status||500).json({error:e.status?e.message:'运行服务暂时无法完成请求。'});else res.end();}};
  const get=id=>{const r=key(id)&&store.get(RUNS,id);if(!r)throw problem(404,'未找到这条运行记录。');if(r.policyVersion!==workspacePolicy(store).version)throw problem(403,'工作区访问策略已变化，不能查看旧范围的执行明细。');return r;};
  const ended=r=>{if(r.status==='RUNNING')throw problem(409,'请等待这次运行结束。');return r;};
  const chatRun=req=>{
    const r=get(req.params.id);
    if(r.conversationId!==req.params.conversationId||!['workbench','dashboard'].includes(r.source))throw problem(404,'这段对话中没有这条记录。');
    return r;
  };
  const orchestration=run=>{
    let sections;
    return chatOrchestration(run,p=>{
      sections??=librarySections(activeRag(store).config,workspacePolicy(store));
      return sections.find(s=>s.doc===p.doc&&s.hash===p.hash&&s.section===p.section)?.docTitle;
    });
  };
  const stream=async(req,res,input,parent,chatRetry=false)=>{
    const state=!parent||chatRetry?beginTurn(store,input.conversationId,input.workspace,workspacePolicy(store).version):null;
    let delivery,stopReason;
    const measured=!!state&&['workbench','dashboard'].includes(input.source);
    const c=new AbortController();
    const interrupt=reason=>{
      stopReason||=reason;
      if(delivery && reason==='disconnected')receipt(store,delivery.id,delivery.token,'disconnected');
      if(reason==='timeout')c.abort(new DOMException('查询超时','TimeoutError'));else c.abort();
    };
    const timer=setTimeout(()=>interrupt('timeout'),options.agentTimeoutMs||180000);
    res.on('close',()=>{if(!res.writableFinished)interrupt('disconnected');});res.set({'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});res.flushHeaders();
    const heartbeat=setInterval(()=>{if(!res.destroyed)res.write(': waiting\n\n');},12000);
    const write=(event,data)=>{if(!res.destroyed)res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');};
    const terminal=[];
    let lastProgress,finishedProgress;
    function onOrchestration(run){
      if(run.status==='RUNNING'&&!run.steps.length)return;
      const view=orchestration(run);
      if(run.status!=='RUNNING'){finishedProgress=view;return;}
      const frame=JSON.stringify(view);
      if(lastProgress!==frame){lastProgress=frame;write('orchestration',view);}
    }
    const onEvent=(event,data)=>{
      if(parent&&event==='run')store.db.prepare("UPDATE records SET body=json_set(body,'$.retriedBy',?) WHERE kind=? AND id=?").run(data.id,RUNS,parent.id);
      if(measured&&event==='run'){
        delivery=startDelivery(store,data.id,state);
        data={...data,deliveryToken:delivery.token};
      }
      if(state&&input.source!=='api'){
        if(!['run','notice','final','done'].includes(event))return;
        if(event==='final')data={id:data.id,finalReply:data.finalReply,presentation:{answer:data.presentation?.answer,cards:data.presentation?.cards}};
        if(event==='done')data={id:data.id,orchestration:finishedProgress};
      }
      if(event==='final'||event==='done')terminal.push([event,data]);else write(event,data);
    };
    let released=false;
    try{
      const runState=parent?{...state,refs:parent.request?.taskRefs||[],selection:null}:state;
      const runOptions={...opts,signal:c.signal,observeSql:true,onOrchestration:measured?onOrchestration:undefined,conversationState:runState};
      let run,update={};
      if(input.workspace==='coze'){
        ({run,update}=await executeCozeRun(input,runOptions,onEvent));
        update.lastCloudRun=run.id;
      }else {
        run=await executeRun(input,runOptions,onEvent);
        if(state)update=localContinuation(state,run);
      }
      finishDelivery(store,delivery,run,state,stopReason);
      if(state){released=endTurn(store,state,update);if(!released)return;}
      for(const [event,data] of terminal){
        write(event,data);
      }
    }finally{
      if(delivery)interruptUnfinishedDelivery(store,delivery.id,stopReason||'serverError');
      if(state&&!released)endTurn(store,state);
      clearTimeout(timer);clearInterval(heartbeat);res.end();
    }
  };
  app.post('/api/runs/:id/delivery',handle((req,res)=>{
    const {token,event}=req.body||{};
    if(!key(token)||!receipt(store,req.params.id,token,event))throw problem(400,'无法确认这次回答的交付记录。');
    res.sendStatus(204);
  }));
  app.post('/api/agent/run',handle(async(req,res)=>{
    const b=req.body||{};
    if(Object.hasOwn(b,'evalCaseId')){
      if(Object.keys(b).some(k=>!['evalCaseId','revision','suite','promptId','interactive'].includes(k))||![b.evalCaseId,b.revision].every(key)||b.promptId!=null&&!key(b.promptId)||b.interactive!==undefined&&typeof b.interactive!=='boolean')
        throw problem(400,'请指定一个用例及其版本。');
      const pending=[];
      const send=(event,data)=>{if(!res.destroyed)res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');};
      let job;
      try{
        job=startEvaluation({...opts,config:opts.config||providerConfig(process.env,store),promptId:b.promptId||store.release().active,
          caseIds:[b.evalCaseId],trialRevision:b.revision,suite:b.suite,interactive:b.interactive===true,onEvent:entry=>{
            if(res.headersSent)send(entry.event,entry.data);else pending.push(entry);
          }});
      }catch(e){throw problem(e.status||400,e.message);}
      res.set({'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});res.flushHeaders();
      send('batch',{id:job.id});for(const entry of pending)send(entry.event,entry.data);
      const heartbeat=setInterval(()=>{if(!res.destroyed)res.write(': waiting\n\n');},12000);
      try{
        const report=await job.promise;
        send('evaluation',{jobId:report.id,status:report.results[0]?.status||'ERROR',reason:report.results[0]?.reason||report.failure||'执行未完成。',runId:report.results[0]?.runId??null});
      }finally{clearInterval(heartbeat);res.end();}
      return;
    }
    if(Object.keys(b).some(k=>!['question','conversationId','source','context','workspace'].includes(k))||b.workspace!==undefined&&!['local','coze'].includes(b.workspace)||typeof b.question!=='string'||!b.question.trim()||b.question.length>7900||b.conversationId!=null&&!key(b.conversationId)||b.source!=null&&!['workbench','api','dashboard'].includes(b.source)||b.context!=null&&(typeof b.context!=='object'||Array.isArray(b.context)||!['agent','dashboard'].includes(b.context.kind)))throw problem(400,'问题、会话或上下文参数无效。');
    if(b.workspace==='coze'&&(!key(b.conversationId)||b.source==='dashboard'||b.context!==undefined))throw problem(400,'Coze 查询需要独立会话，不能使用本机查询条件。');
    if(b.context?.kind==='agent'&&(!key(b.context.runId)||b.context.taskId!=null&&!key(b.context.taskId)||b.context.followUp!==undefined&&(!key(b.context.taskId)||!key(b.context.followUp))||
      b.context.supplyField!==undefined&&(!key(b.context.taskId)||b.context.followUp!==undefined||!key(b.context.supplyField))||Object.keys(b.context).some(k=>!['kind','runId','taskId','followUp','supplyField'].includes(k))))throw problem(400,'任务上下文只能引用已发布的运行、任务或追问。');
    if(b.context?.kind==='dashboard'&&(Object.keys(b.context).some(k=>!['kind','metric','filters','methods','sku','warehouseId','snapshotDate'].includes(k))||!safeDashboardContext(b.context)))throw problem(400,'看板范围无效或包含未开放的条件。');
    await stream(req,res,{workspace:b.workspace||'local',question:b.question.trim(),source:b.source||'api',conversationId:b.conversationId||randomUUID(),context:b.context});
  }));
  app.delete('/api/conversations/:id',handle((req,res)=>{
    if(!key(req.params.id))throw problem(400,'对话编号无效。');
    forgetConversation(store,req.params.id);res.sendStatus(204);
  }));
  app.get('/api/runs',handle((req,res)=>{
    const limit=integer(req.query.limit,20,100),page=integer(req.query.page,1,100000),policy=workspacePolicy(store).version;
    const where=" FROM records WHERE kind=? AND json_extract(body,'$.policyVersion')=? AND json_extract(body,'$.archivedAt') IS NULL";
    const {total}=store.db.prepare('SELECT count(*) total'+where).get(RUNS,policy);
    const fields=['question','source','workspace','conversationId','createdAt','status','durationMs','model'].map(k=>"json_extract(body,'$."+k+"') AS "+k).join(',');
    const runs=store.db.prepare('SELECT id,'+fields+where+' ORDER BY rowid DESC LIMIT ? OFFSET ?').all(RUNS,policy,limit,(page-1)*limit);
    res.json({runs,page,limit,total});
  }));
  app.get('/api/runs/:id',handle((req,res)=>res.json(get(req.params.id))));
  app.get('/api/conversations/:conversationId/runs/:id/orchestration',handle((req,res)=>{
    res.set('Cache-Control','private, no-store').json(orchestration(chatRun(req)));
  }));
  const supportState=r=>r.supportRequest?{kind:r.supportRequest.kind,status:r.handoff?.at?'accepted':'pending'}:null;
  app.get('/api/conversations/:conversationId/runs/:id/actions',handle((req,res)=>{
    const r=chatRun(req);
    res.set('Cache-Control','private, no-store').json({request:supportState(r),retried:!!r.retriedBy});
  }));
  app.post('/api/conversations/:conversationId/runs/:id/support',handle((req,res)=>{
    const r=ended(chatRun(req)),kind=req.body?.kind;
    if(!['handoff','access'].includes(kind)||!r.presentation?.answer?.actions?.includes(kind))throw problem(400,'这条回复没有对应的申请入口。');
    const request=JSON.stringify({kind,at:new Date().toISOString()});
    store.db.prepare("UPDATE records SET body=json_set(body,'$.supportRequest',json(?)) WHERE kind=? AND id=? AND json_extract(body,'$.supportRequest') IS NULL").run(request,RUNS,r.id);
    res.json(supportState(get(r.id)));
  }));
  app.post('/api/conversations/:conversationId/runs/:id/retry',handle(async(req,res)=>{
    const r=ended(chatRun(req));
    if(r.workspace!=='local'||!r.presentation?.answer?.actions?.includes('retry'))throw problem(400,'这条回复没有可重试的查询。');
    if(r.retriedBy)throw problem(409,'这次查询已经发起重试。');
    await stream(req,res,{...r.request,question:r.question,conversationId:r.conversationId,workspace:r.workspace,source:r.source,retryOf:r.id},r,true);
  }));
  app.post('/api/run/retry',handle(async(req,res)=>{
    const r=ended(get(req.body?.runId));if(r.retryOf||r.retriedBy)throw problem(409,'本次运行已经重试过一次。');
    if(r.workspace==='coze')throw problem(409,'请回到 Coze 查询工作区继续对话或重新提问。');
    if(r.planningContractVersion!==PLANNING_CONTRACT_VERSION)throw problem(409,'这条历史运行使用已移除的规划契约，请发起新查询。');
    await stream(req,res,{...r.request,question:r.request?.question||r.question,conversationId:r.conversationId,source:r.source,retryOf:r.id},r);
  }));
  app.post('/api/runs/:id/handoff',handle((req,res)=>{
    const r=ended(get(req.params.id));
    store.db.prepare("UPDATE records SET body=json_set(body,'$.handoff',json_object('at',?,'previousStatus',json_extract(body,'$.status')),'$.status','HANDOFF') WHERE kind=? AND id=? AND json_extract(body,'$.handoff') IS NULL").run(new Date().toISOString(),RUNS,r.id);
    res.json(get(r.id));
  }));
  app.post('/api/runs/:id/annotate',handle((req,res)=>{
    const r=ended(get(req.params.id)),note=req.body?.note;if(typeof note!=='string'||!note.trim()||note.length>2000)throw problem(400,'标注需为 1 至 2000 字。');
    r.annotations.push({id:randomUUID(),at:new Date().toISOString(),note:note.trim()});store.put(RUNS,r.id,r);res.json(r);
  }));
  app.post('/api/explain',handle((req,res)=>{
    const r=get(req.body?.runId),risk=req.body?.kind==='risk';
    const explanation=risk?[r.plan?.risk.reason,r.riskResult?.reason]:[r.plan?.reasoning,...r.validationErrors.map(e=>e.message),'实际执行工具：'+(r.steps.filter(s=>s.type==='tool').map(s=>s.name+' '+s.status).join('、')||'无'),r.error,r.riskResult?.reason];
    res.json({runId:r.id,explanation:explanation.filter(Boolean).join('\n'),evidence:r.steps.filter(s=>risk?s.name==='risk-check':['router','planner','validator','skill','tool'].includes(s.type)).map(s=>s.stepId)});
  }));
}
