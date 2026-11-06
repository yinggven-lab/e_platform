import { performance } from 'node:perf_hooks';
import { listTools, executeTool, setToolEnabled, ToolError } from './index.js';
import { workspacePolicy } from '../ask/policy.js';

export function registerToolRoutes(app, { store, database }) {
  const failure=e=>({error:e instanceof ToolError?e.message:'工具操作未完成，请重试。',code:e instanceof ToolError?e.code:'EXECUTION_FAILED',details:e instanceof ToolError?e.details:[]});
  const route = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(e instanceof ToolError ? e.status : 500).json(failure(e)); }
  };
  app.get('/api/tools', route(() => ({tools:listTools(store).map(tool=>{
    const saved=store.get('tool_examples',tool.id);
    const visible=saved&&tool.enabled&&saved.policyVersion===workspacePolicy(store).version&&saved.implementationRevision===tool.implementationRevision&&saved.toolVersion===tool.version;
    return {...tool,outputExample:visible?saved:null};
  })})));
  app.post('/api/tools/:id/config', route(req => setToolEnabled(req.params.id, req.body, store)));
  app.post('/api/tools/:id/test', async (req,res) => {
    const start=performance.now(), at=new Date().toISOString(), toolId=req.params.id;
    let input=null;
    try {
      if(!req.body||Object.keys(req.body).some(k=>k!=='input')||!Object.hasOwn(req.body,'input'))throw new ToolError('INVALID_INPUT','只接受 input；执行状态、输出和耗时由服务端生成。');
      input=req.body.input;
      const tool=listTools(store).find(t=>t.id===toolId), policy=workspacePolicy(store);
      const output=await executeTool(toolId,input,{store,database,policy});
      const elapsedMs=Math.round(performance.now()-start);
      const result={ok:true,toolId,input,output,elapsedMs,at,toolVersion:tool.version,implementationRevision:tool.implementationRevision,policyVersion:policy.version};
      if(workspacePolicy(store).version!==policy.version)throw new ToolError('ACCESS_DENIED','访问范围已变化，本次结果不发布。',403);
      store.db.exec('BEGIN IMMEDIATE');
      try{store.put('tool_examples',toolId,result);store.audit('运行工具测试',{toolId,ok:true,elapsedMs});store.db.exec('COMMIT');}
      catch(e){store.db.exec('ROLLBACK');throw e;}
      res.json(result);
    } catch(e) {
      const result={ok:false,toolId,input,output:null,elapsedMs:Math.round(performance.now()-start),at,...failure(e)};
      try{store.audit('运行工具测试',{toolId,ok:false,elapsedMs:result.elapsedMs,code:result.code});}catch{ /* The original execution error remains authoritative. */ }
      res.status(e instanceof ToolError?e.status:500).json(result);
    }
  });
}

