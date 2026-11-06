import { workspacePolicy } from '../ask/policy.js';
import { listSkills, skillRegistry } from '../skills/registry.js';
import { listTools } from '../tools/index.js';
import { providerConfig } from '../ask/provider.js';
import {generationSettings} from '../ask/model-settings.js';
import { redact } from './record.ts';
import { plannerConfiguration, validatePlannerConfiguration, savePlannerConfiguration, PlannerError } from './planner-config.js';
import { planRequest, validateConfiguredPlan } from './planning-service.js';
import { businessDefaults } from '../ask/default-settings.js';

export function registerPlannerRoutes(app,{store,registry=skillRegistry,config,fetchImpl}={}){
  const route=fn=>async(req,res)=>{
    try{res.json(await fn(req));}catch(e){res.status(e instanceof PlannerError?e.status:500).json({error:e instanceof PlannerError?e.message:e.name==='TimeoutError'?'Planner 预览超时。':'Planner 操作未完成。',details:e instanceof PlannerError?e.details:[]});}
  };
  app.get('/api/planner',route(()=>{
    const skills=listSkills({registry,store}),tools=listTools(store),prompt=store.selectPrompt(),model=config||providerConfig(process.env,store);
    return {configuration:plannerConfiguration(store,skills,tools),versions:store.list('planner_versions').slice(0,30),
      prompt:{version:prompt.id,...prompt.modules.planner},model:{provider:model.provider,model:model.model||null,...generationSettings.planner},
      skills:skills.map(({id,name,enabled,availability,requiredTools})=>({id,name,enabled,availability,requiredTools})),tools:tools.map(({id,name,enabled})=>({id,name,enabled}))};
  }));
  app.post('/api/planner',route(req=>savePlannerConfiguration(store,req.body,listSkills({registry,store}),listTools(store))));
  app.post('/api/planner/preview',route(async req=>{
    const b=req.body;
    if(!b||Object.keys(b).some(k=>!['question','configuration','expectedVersion','expectedPromptVersion'].includes(k))||typeof b.question!=='string'||!b.question.trim()||b.question.length>7900)throw new PlannerError('请提交 1 至 7900 字的测试问题。');
    const skills=listSkills({registry,store}),tools=listTools(store),active=plannerConfiguration(store,skills,tools),prompt=store.selectPrompt();
    if(b.expectedVersion!==active.version||b.expectedPromptVersion!==prompt.id)throw new PlannerError('Planner 或 Prompt 版本已变化，请重新加载后预览。',[],409);
    const settings=b.configuration?{...active,...validatePlannerConfiguration(b.configuration,skills,tools)}:active;
    const defaults=businessDefaults(store),policy=workspacePolicy(store);
    const started=performance.now(),question=redact(b.question.trim());
    const decision=await planRequest({input:{question},settings,defaults,policy,skills,tools,prompt,config:config||providerConfig(process.env,store),signal:AbortSignal.timeout(45000),fetchImpl});
    const liveSkills=listSkills({registry,store}),liveTools=listTools(store);
    const errors=validateConfiguredPlan(decision,settings,liveSkills,liveTools,{input:{question},defaults,policy});
    if(plannerConfiguration(store,liveSkills,liveTools).version!==active.version)errors.push({code:'CONFIG_CHANGED',capability:'planner',severity:'error',message:'预览期间 Planner 配置已变化，请重新预览。'});
    if(businessDefaults(store).version!==defaults.version)errors.push({code:'DEFAULTS_CHANGED',capability:'defaults',severity:'error',message:'默认取值已更新，请重新预览。'});
    if(decision.planningError)errors.push({code:'PLANNING_FAILED',capability:'planner',severity:'error',message:decision.planningError});
    return {question,defaultsVersion:defaults.version,defaultsSnapshot:defaults,plan:decision.plan,validation:{valid:errors.length===0&&decision.plan.route!=='handoff',errors},required:decision.required,inputRisk:decision.inputRisk,planningError:decision.planningError||null,elapsedMs:Math.round(performance.now()-started),plannerVersion:active.version,promptVersion:prompt.id,draft:!!b.configuration,executed:false};
  }));
}
