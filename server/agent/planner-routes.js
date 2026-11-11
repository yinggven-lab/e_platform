import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {operationCatalog} from './operation-catalog.js';
import {plannerCatalog} from './planner-config.js';
import { workspacePolicy } from '../ask/policy.js';
import { listSkills, skillRegistry } from '../skills/registry.js';
import { listTools } from '../tools/index.js';
import { providerConfig } from '../ask/provider.js';
import {generationSettings} from '../ask/model-settings.js';
import {validateModules} from '../../shared/prompt-templates.js';
import { redact } from './record.ts';
import { plannerConfiguration, validatePlannerConfiguration, savePlannerConfiguration, PlannerError } from './planner-config.js';
import { routeRequest, validateConfiguredPlan } from './planning-service.js';
import { businessDefaults } from '../ask/default-settings.js';
import {activeRag} from '../ask/rag-settings.js';
import {onQuestionDate} from '../ask/question-period.js';

export function registerPlannerRoutes(app,{store,registry=skillRegistry,config,fetchImpl}={}){
  const route=fn=>async(req,res)=>{
    try{res.json(await fn(req));}catch(e){res.status(e instanceof PlannerError?e.status:500).json({error:e instanceof PlannerError?e.message:e.name==='TimeoutError'?'Planner 预览超时。':'Planner 操作未完成。',details:e instanceof PlannerError?e.details:[]});}
  };
  app.get('/api/planner',route(()=>{
    const skills=listSkills({registry,store}),tools=listTools(store),prompt=store.selectPrompt(),model=config||providerConfig(process.env,store);
    const configuration=plannerConfiguration(store,skills,tools),allowed=plannerCatalog(configuration,skills,tools);
    return {configuration,planningContractVersion:PLANNING_CONTRACT_VERSION,operations:operationCatalog(allowed.skills,allowed.tools,workspacePolicy(store),activeRag(store).config).operations.map(({id,description})=>({id,description})),versions:store.list('planner_versions').slice(0,30),
      prompt:{version:prompt.id,...prompt.modules.planner},model:{provider:model.provider,model:model.model||null,...generationSettings.planner},
      routerPrompt:{version:prompt.id,...prompt.modules.router},
      skills:skills.map(({id,name,enabled,availability,requiredTools})=>({id,name,enabled,availability,requiredTools})),tools:tools.map(({id,name,enabled})=>({id,name,enabled}))};
  }));
  app.post('/api/planner',route(req=>savePlannerConfiguration(store,req.body,listSkills({registry,store}),listTools(store))));
  app.post('/api/planner/preview',route(req=>onQuestionDate(new Date(),async()=>{
    const b=req.body;
    if(!b||Object.keys(b).some(k=>!['question','configuration','expectedVersion','expectedPromptVersion','routeOnly','modules'].includes(k))||typeof b.question!=='string'||!b.question.trim()||b.question.length>7900)throw new PlannerError('请提交 1 至 7900 字的测试问题。');
    if(b.routeOnly!==undefined&&typeof b.routeOnly!=='boolean'||b.modules!==undefined&&!b.routeOnly)throw new PlannerError('Prompt 草稿仅用于路由预览。');
    const skills=listSkills({registry,store}),tools=listTools(store),active=plannerConfiguration(store,skills,tools),prompt=store.selectPrompt();
    if(b.expectedVersion!==active.version||b.expectedPromptVersion!==prompt.id)throw new PlannerError('Planner 或 Prompt 版本已变化，请重新加载后预览。',[],409);
    const settings=b.configuration?{...active,...validatePlannerConfiguration(b.configuration,skills,tools)}:active;
    const defaults=businessDefaults(store),policy=workspacePolicy(store);
    const started=performance.now(),question=redact(b.question.trim());
    let previewPrompt=prompt;
    if(b.modules!==undefined){
      try{previewPrompt={...prompt,modules:validateModules(b.modules)};}catch(error){throw new PlannerError(error.message);}
    }
    const signal=AbortSignal.timeout(60000);
    let path;
    try{
      path=await routeRequest({input:{question},settings,defaults,policy,ragConfig:activeRag(store).config,skills,tools,prompt:previewPrompt,config:config||providerConfig(process.env,store),fetchImpl},signal);
    }catch(error){
      if(signal.aborted)throw signal.reason;
      throw new PlannerError('Router 预览未完成：'+error.message,[],502);
    }
    const previewInfo={question,routing:path.routing,fixedWorkflow:path.fixedWorkflow,promptVersion:prompt.id,plannerVersion:active.version,draft:!!(b.modules||b.configuration),executed:false};
    if(b.routeOnly){
      if(store.release()?.active!==prompt.id||plannerConfiguration(store,listSkills({registry,store}),listTools(store)).version!==active.version)
        throw new PlannerError('预览期间配置已变化，请重新加载。',[],409);
      return {...previewInfo,elapsedMs:Math.round(performance.now()-started)};
    }
    const decision=await path.decide(signal);
    const liveSkills=listSkills({registry,store}),liveTools=listTools(store);
    const errors=validateConfiguredPlan(decision,settings,liveSkills,liveTools,{input:{question},defaults,policy});
    if(plannerConfiguration(store,liveSkills,liveTools).version!==active.version)errors.push({code:'CONFIG_CHANGED',capability:'planner',severity:'error',message:'预览期间 Planner 配置已变化，请重新预览。'});
    if(businessDefaults(store).version!==defaults.version)errors.push({code:'DEFAULTS_CHANGED',capability:'defaults',severity:'error',message:'默认取值已更新，请重新预览。'});
    if(store.release().active!==prompt.id)errors.push({code:'PROMPT_CHANGED',capability:'planner',severity:'error',message:'预览期间 Prompt 已更新，请重新预览。'});
    return {...previewInfo,planningContractVersion:PLANNING_CONTRACT_VERSION,proposal:decision.proposal||null,defaultsVersion:defaults.version,defaultsSnapshot:defaults,plan:decision.plan,validation:{valid:errors.length===0&&decision.plan?.route!=='handoff',errors},required:decision.required||[],inputRisk:decision.inputRisk,planningError:decision.planningError||null,elapsedMs:Math.round(performance.now()-started)};
  })));
}
