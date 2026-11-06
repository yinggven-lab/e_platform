import {writeFileSync} from 'node:fs';
import {RuntimeStore,runtimeStore} from '../server/ask/runtime-store.js';
import {providerConfig} from '../server/ask/provider.js';
import {executeRun} from '../server/agent/runner.js';
import {defaultModules} from '../server/prompts/defaults.js';
import {validDraft} from '../server/agent/plan-schema.js';

// Development observations only. No product acceptance threshold or hidden reruns.
const live=runtimeStore(),config=providerConfig(process.env,live),old=live.prompt(live.release().active),store=new RuntimeStore(':memory:');
if(config.provider!=='openai-compatible')throw new Error('需要已配置的真实模型。');
const modules=defaultModules();for(const k of ['writing','skill'])modules[k]=old.modules[k];
store.savePrompt({modules,note:'统一回复真实模型探索'});
for(const key of ['business_defaults','workspace_policy','planner']){const value=live.get('settings',key);if(value)store.put('settings',key,value);}live.close();
const questions=process.argv.length>3?process.argv.slice(3):[
 '淡奶油还有多少库存，毛利怎么样',
 '上月华东销售额，同时本月华南毛利率',
 '查询订单HRXC999999999999，再查这笔订单商品的库存；另外查询上月华东销售额',
 '淡奶油毛利为什么下降',
];
const report={label:'真实模型工程探索，非正式产品验收',at:new Date().toISOString(),model:config.model,runs:[]};
try{
 for(const question of questions){
  const calls=[],protocolErrors=[];
  const run=await executeRun({question,conversationId:'phase3-exploration'},{store,config,signal:AbortSignal.timeout(150000),fetchImpl:async(url,init)=>{
   const input=JSON.parse(JSON.parse(init.body).messages[1].content);calls.push(input.schema?'planner':Array.isArray(input.prior)?'skill':input.facts?'answer':'skill');
   const res=await fetch(url,init);
   if(input.schema&&res.ok){const body=await res.clone().json();let value;try{value=JSON.parse(body.choices?.[0]?.message?.content);}catch{value=body.choices?.[0]?.message?.content;}if(!validDraft(value))protocolErrors.push({errors:structuredClone(validDraft.errors),value});}
   return res;
  }});
  report.runs.push({question,calls,protocolErrors,id:run.id,status:run.status,error:run.error,reply:run.finalReply,plan:run.plan,tasks:run.tasks,presentation:run.presentation,steps:run.steps.map(({name,taskId,status,input,error})=>({name,taskId,status,input,error}))});
  writeFileSync(process.argv[2]||'evidence/unified-response-live.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify({question,status:run.status,calls,tasks:run.tasks?.map(t=>({id:t.taskId,status:t.status,content:t.content})),error:run.error}));
 }
}finally{store.close();}
