import { createHash } from 'node:crypto';
import { promptModules, placeholders, skillPromptContext } from '../../shared/prompt-templates.js';
import {isRunnableSuite,reportSuite} from '../../shared/eval-suite.js';
import { providerConfig, publicConfig, validateModelConfig, AskError } from './provider.js';
import { makePlan, plannerInput } from '../agent/planner.js';
import { routerInput } from '../agent/fixed-workflows.js';
import { runnablePrompt } from './runtime-store.js';
import {activeRag} from './rag-settings.js';
import { validateConfiguredPlan } from '../agent/planning-service.js';
import { plannerCatalog,plannerConfiguration } from '../agent/planner-config.js';
import { listSkills } from '../skills/registry.js';
import { listTools } from '../tools/index.js';
import { DEFAULT_POLICY,workspacePolicy } from './policy.js';
import { businessDefaults } from './default-settings.js';
import { evaluationLabel,finishBatch,passedCaseResult,priorSubmission,startEvaluation,stopEvaluation } from './evaluation.js';
import {acceptRubricClick} from './business-actions.js';
import {calibrateReply} from './score-calibration.js';
import {batchView,compareBatches} from './batch-report.js';
import {batchSummaries,caseResultKey} from './eval-history.js';
import {evaluationRecord,evaluationRecords} from './eval-records.js';
import { activeCases,caseLibrary,saveCase,manageCase,confirmCase,publishAnnotationCase } from './case-library.js';
import {capabilityCatalog,caseInput} from './eval-fields.js';
import {products,warehouses,metrics,dimensions} from './catalog.js';
import {caseCategories,difficulties,evalDimensions,riskLevels} from '../../shared/eval-case.js';
import {digest,environment} from './ops-context.js';
import { registerOpsRoutes } from './ops-routes.js';
import { registerPipelineRoutes } from './pipeline-routes.js';
import { registerToolRoutes } from '../tools/routes.js';
import { registerSkillRoutes } from '../skills/routes.js';
import { registerPlannerRoutes } from '../agent/planner-routes.js';
import { runMonitor } from '../ops/monitor.js';
import { annotationVerdict } from '../ops/feedback-progress.js';
import { caseDislikeId,registerReviewRoutes,requireReviewAccess } from '../ops/reviews.js';
import {annotationCaseSource} from '../ops/case-replay.js';
import { registerImprovementRoutes } from '../ops/improvements.js';

export function registerAdminRoutes(app, { store, config, database, fetchImpl, skillRegistry, recoverLocalJobs=true } = {}) {
  const connectionHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  // Interrupted jobs must not remain permanently "running" after a server restart.
  if(recoverLocalJobs)for(const {body} of store.db.prepare("SELECT body FROM records WHERE kind='evals' AND json_extract(body,'$.status') IN ('queued','running')").all()){
    const job=JSON.parse(body);
    if(job.ownerPid){try{process.kill(job.ownerPid,0);continue;}catch(e){if(e.code!=='ESRCH')continue;}}
    finishBatch(store,job,'error','服务重启，原批次已中断。');
  }
  const currentConfig = () => config || providerConfig(process.env, store);
  const candidateConfig=()=>config||store.get('settings','model_draft')||currentConfig();
  const route = fn => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { res.status(e.status||400).json({ error: e instanceof AskError || e instanceof Error && !/SQL|sqlite|column|constraint/i.test(e.message) ? e.message : '操作未完成，请重试。',
      ...(e.code&&!String(e.code).startsWith('ERR_')?{code:e.code}:{}),...(e.invalidIds?{invalidIds:e.invalidIds}:{}),...(e.batchId?{batchId:e.batchId}:{}) }); }
  };
  registerOpsRoutes(app,{store,currentConfig:candidateConfig,activeConfig:currentConfig,route,database,fetchImpl,skillRegistry});
  registerPipelineRoutes(app,store,route);
  registerToolRoutes(app,{store,database});
  registerSkillRoutes(app,{store,registry:skillRegistry});
  registerPlannerRoutes(app,{store,registry:skillRegistry,config,fetchImpl});
  app.get('/api/ops/monitor', route(req => runMonitor(store,req.query)));
  registerReviewRoutes(app,{store,activeConfig:currentConfig,fetchImpl});
  app.get('/api/annotations/:id/case-source',route(req=>{
    const mark=requireReviewAccess(store,store.get('annotations',req.params.id));
    if(mark.recheck||!annotationVerdict(mark))throw new Error('请先采纳并填写明确的人工判定，再拟定评测用例。');
    return annotationCaseSource(store,mark);
  }));
  registerImprovementRoutes(app,{store,registry:skillRegistry});
  app.get('/api/admin/model', route(() => ({...publicConfig(candidateConfig()),active:publicConfig(currentConfig()),draftPending:Boolean(store.get('settings','model_draft'))})));
  app.post('/api/admin/model', route(req => {
    const value = validateModelConfig(req.body, candidateConfig()); store.put('settings', 'model_draft', value);
    store.audit('保存模型连接草稿', { provider: value.provider, model: value.model, baseURL: value.baseURL });
    return publicConfig(value);
  }));
  app.post('/api/admin/model/discard',route(()=>{store.db.prepare("DELETE FROM records WHERE kind='settings' AND id='model_draft'").run();store.audit('放弃模型连接草稿',{});return {ok:true};}));
  app.post('/api/admin/model/test', route(async req => {
    const selected = validateModelConfig(req.body, candidateConfig());
    if (selected.provider === 'mock') throw new AskError('规则计算模式不进行模型连接测试。');
    const skills=listSkills({store}),tools=listTools(store),settings=plannerConfiguration(store,skills,tools),defaults=businessDefaults(store),policy=workspacePolicy(store),input={question:'上月华东销售额'};
    // This is a provider connection test: it must actually contact the proposed model.
    const decision=await makePlan({input,...plannerCatalog(settings,skills,tools),defaults,policy,ragConfig:activeRag(store).config,config:selected,prompt:store.selectPrompt(),signal:AbortSignal.timeout(60000),fetchImpl});
    if(decision.planningError)throw new AskError(decision.planningError);
    const errors=validateConfiguredPlan(decision,settings,skills,tools,{input,defaults,policy});
    const plan=decision.plan.understanding.tasks[0]?.calls.find(c=>c.input.plan)?.input.plan;
    if (errors.length || decision.plan.disposition!=='execute' || !plan || plan.issue || decision.plan.understanding.confidence < 0.6 || !plan.metrics.includes('sales_amount') || plan.filters.region !== '华东' || plan.time.start !== '2026-09-01' || plan.time.end !== '2026-09-30') throw new AskError('接口已响应，但示例意图没有通过校验，请核对模型的 JSON 输出能力与 Prompt。');
    store.put('settings','model_test',{digest:connectionHash(selected)});
    return { ok: true, model: selected.model, plan, message: '模型连接及结构化识别通过；尚未运行完整评测。' };
  }));
  app.post('/api/admin/model/activate',route(req=>{
    const draft=store.get('settings','model_draft');
    if(req.body.confirm!==true||!draft)throw new Error('请先保存连接草稿，再确认启用。');
    if(draft.provider!=='mock'&&store.get('settings','model_test')?.digest!==connectionHash(draft))throw new Error('请先测试这份已保存的模型连接。');
    store.put('settings','model',draft);
    store.db.prepare("DELETE FROM records WHERE kind='settings' AND id IN ('model_draft','model_test')").run();
    store.audit('启用模型连接',{provider:draft.provider,model:draft.model,baseURL:draft.baseURL});
    return {ok:true};
  }));
  app.get('/api/admin/prompts', route(() => {
    const skills=listSkills({registry:skillRegistry,store}),tools=listTools(store);
    const configuration=plannerConfiguration(store,skills,tools);
    const catalog=plannerCatalog(configuration,skills,tools);
    const planner=plannerInput({input:{question:''},...catalog,defaults:businessDefaults(store),policy:workspacePolicy(store),ragConfig:activeRag(store).config});
    return {versions:store.prompts().filter(p=>p.modules).map(p=>({...p,runnable:runnablePrompt(p)})),release:store.release(),modules:promptModules,placeholders,
      preview:{router:routerInput({question:''},workspacePolicy(store)),planner,plannerVersion:configuration.version,
        skills:catalog.skills.filter(s=>s.enabled&&s.availability.loadable).map(s=>({id:s.id,name:s.name,revision:s.revision,version:s.version,...skillPromptContext(s)}))},
      audit:store.list('audit').slice(0,40)};
  }));
  app.post('/api/admin/prompts', route(req => {
    if(typeof req.body.expectedActive!=='string')throw new Error('缺少当前 Prompt 版本，请重新加载。');
    return store.savePrompt(req.body,req.body.expectedActive);
  }));
  const visibleEvaluation = job => Boolean(job && (job.snapshot?.policy?.version ?? DEFAULT_POLICY.version)===workspacePolicy(store).version);
  function readEvaluation(id) {
    const job=store.get('evals',id);
    if(!visibleEvaluation(job)) throw Object.assign(new Error('未找到当前工作区的评测批次。'),{status:404,code:'BATCH_NOT_FOUND'});
    return job;
  }
  function evaluationList(req) {
    const {caseId,revision}=req.query,cases=activeCases(store);
    if((caseId||revision)&&(!caseId||!revision))throw new Error('请选择回归用例及其版本。');
    const active=cases.some(c=>c.id===caseId&&c.revision===revision);
    const fingerprint=active&&environment(currentConfig(),store,database,skillRegistry).fingerprint;
    const jobs=batchSummaries(store).filter(j=>{
      if(!caseId)return true;
      if(!active||!j.caseIds.includes(caseId)||j.promptId!==store.release()?.active||j.status!=='done')return false;
      const job=readEvaluation(j.id);
      return job.snapshot?.fingerprint===fingerprint&&passedCaseResult(job,caseId,revision);
    });
    return {jobs,cases,label:evaluationLabel};
  }
  app.get('/api/admin/evals',route(evaluationList));
  app.get('/api/eval/records',route(req=>evaluationRecords(store,req.query,{config:currentConfig(),database,skillRegistry})));
  app.get('/api/eval/records/:id',route(req=>evaluationRecord(store,req.params.id)));
  app.post('/api/eval/records/:id/calibration',route(req=>calibrateReply(store,req.params.id,req.body,
    {config:candidateConfig(),database,skillRegistry,fetchImpl})));
  app.get('/api/eval',route(req=>{
    const filters={category:caseCategories,difficulty:difficulties,riskLevel:riskLevels,evalDimension:evalDimensions,enabled:['true','false']};
    for(const [key,allowed] of Object.entries(filters))if(req.query[key]!==undefined&&!allowed.includes(req.query[key]))throw new Error('筛选值无效：'+key);
    const latestResults=new Map(),batches=batchSummaries(store,latestResults);
    const withOrigin=version=>{
      if(!version)return null;
      const mark=version.sourceAnnotation&&store.get('annotations',version.sourceAnnotation);
      const verdict=version.sourceVerdict || (mark?.updatedAt===version.sourceAnnotationUpdatedAt?mark?.verdict:null);
      return {...version,originFeedbackId:caseDislikeId(store,version),badCase:Boolean(mark&&!version.copiedFrom&&verdict==='defect')};
    };
    const cases=caseLibrary(store).map(h=>{
      const draft=withOrigin(h.draft),active=withOrigin(h.active);
      const latest=Object.fromEntries([['regression',active],['draft',draft]].flatMap(([suite,version])=>{
        const result=version&&!version.needsReview&&latestResults.get(caseResultKey(suite,h.id,version.revision));
        return result?[[suite,result]]:[];
      }));
      return {...(draft||active),...h,draft,active,latest};
    }).filter(c=>
      Object.keys(filters).every(key=>req.query[key]===undefined||String(c[key])===req.query[key]));
    return {cases,batches,...capabilityCatalog(store,skillRegistry),metrics:Object.entries(metrics).map(([id,m])=>({id,label:m.label})),dimensions,products,warehouses};
  }));
  app.get('/api/eval/source/:id',route(req=>{
    const r=requireReviewAccess(store,store.get('agent_runs',req.params.id));
    if(r.status==='RUNNING')throw new Error('运行尚未结束。');
    return {...annotationCaseSource(store,{runId:r.id,question:r.question,policyVersion:r.policyVersion,workspace:r.workspace}),sourceRunId:r.id};
  }));
  app.post('/api/annotations/:id/publish',route(req=>publishAnnotationCase(store,req.params.id,caseInput(req.body),skillRegistry,database)));
  app.post('/api/eval/cases',route(req=>{
    const b=caseInput(req.body);
    if(b.id)throw new Error('修改用例请使用 PATCH。');
    return saveCase(store,b,skillRegistry,database);
  }));
  app.patch('/api/eval/cases/:id',route(req=>{
    const b=caseInput(req.body);
    if(b.id&&b.id!==req.params.id)throw new Error('用例编号不一致。');
    if(Object.hasOwn(b,'enabled')&&Object.keys(b).every(k=>['enabled','expectedRevision'].includes(k)))
      return manageCase(store,req.params.id,'enabled',b.enabled,b.expectedRevision);
    return saveCase(store,{...b,id:req.params.id},skillRegistry,database);
  }));
  app.delete('/api/eval/cases/:id',route(req=>manageCase(store,req.params.id,'delete',undefined,req.body?.expectedRevision)));
  app.post('/api/eval/cases/:id/copy',route(req=>manageCase(store,req.params.id,'copy',undefined,req.body?.expectedRevision)));
  app.post('/api/eval/cases/:id/confirm',route(req=>{
    if(req.body.confirm!==true||caseLibrary(store).find(h=>h.id===req.params.id)?.draft?.revision!==req.body.revision)throw new Error('请确认当前草稿的输入和预期。');
    return confirmCase(store,req.body.revision);
  }));
  app.get('/api/eval/batch/compare',route(req=>{
    if(!req.query.before||!req.query.after||req.query.before===req.query.after)throw new Error('请选择两个不同的评测批次。');
    return compareBatches(readEvaluation(req.query.before),readEvaluation(req.query.after));
  }));
  app.get('/api/eval/batch/:id',route(req=>({batch:batchView(readEvaluation(req.params.id))})));
  app.post('/api/eval/batch/:id/stop',route(req=>stopEvaluation(store,readEvaluation(req.params.id).id)));
  app.post('/api/eval/batch/:id/action',route(req=>acceptRubricClick(store,readEvaluation(req.params.id).id,req.body)));
  app.post('/api/eval/batch/run',route(req=>{
    const b=req.body||{};
    if(typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['suite','promptId','caseIds','name','versionLabel','changeNote','rerunOf','requestId','interactive'].includes(k))||b.interactive!==undefined&&typeof b.interactive!=='boolean')
      throw Object.assign(new Error('批次仅接受运行配置，成绩及结果由本次执行生成。'),{code:'INVALID_BATCH_INPUT'});
    const input={};
    for(const [key,limit] of Object.entries({name:160,versionLabel:100,changeNote:2000,rerunOf:100,requestId:120,promptId:100})){
      if(b[key]===undefined)continue;
      if(typeof b[key]!=='string'||b[key].length>limit||key!=='changeNote'&&!b[key].trim())throw new Error(key+' 格式或长度无效。');
      input[key]=b[key].trim();
    }
    if(b.interactive)input.interactive=true;
    if(b.suite!==undefined && !isRunnableSuite(b.suite))throw new Error('请选择正式回归或草稿试跑。');
    const parent=input.rerunOf?readEvaluation(input.rerunOf):null;
    const previousSuite=parent&&reportSuite(parent);
    if(parent && (!isRunnableSuite(previousSuite) || b.suite!==undefined&&b.suite!==previousSuite))
      throw new Error('原批次与本次测试范围不一致，请分别选择正式用例或草稿创建新批次。');
    input.suite=b.suite??previousSuite??'regression';
    const hash=digest({...input,caseIds:b.caseIds});
    const previous=priorSubmission(store,workspacePolicy(store).version,input.requestId,hash);
    if(previous)return {batchId:previous};
    const caseIds=b.caseIds!==undefined?b.caseIds:parent?(parent.cases||parent.results).map(c=>c.id):undefined;
    const job=startEvaluation({...input,promptId:input.promptId||store.release().active,caseIds,submissionHash:hash,
      store,config:candidateConfig(),database,fetchImpl,skillRegistry});
    return {batchId:job.id};
  }));

  // Paired evaluations pin both prompts and the same confirmed cases, model
  // configuration and data. Starting a comparison does not activate a prompt.
  const visibleComparison = job => Boolean(job?.baselineId && visibleEvaluation(job));
  function comparison(id) {
    const job = store.get('evals',id);
    if (!visibleComparison(job)) throw Object.assign(new Error('未找到当前工作区的 Prompt 对比。'),{status:404});
    return job;
  }
  app.get('/api/ab-tests',route(()=>({items:batchSummaries(store).filter(j=>j.baselineId).map(j=>({...j,candidatePassed:j.passed}))})));
  app.post('/api/ab-tests', route(req => {
    if (!req.body?.baselineId || !req.body?.promptId || req.body.baselineId===req.body.promptId) throw new Error('请选择两个不同的 Prompt 版本。');
    const {promptId,baselineId,suite,caseIds,interactive=false}=req.body;
    if(typeof interactive!=='boolean')throw new Error('点击模式参数无效。');
    return {id:startEvaluation({store,config:candidateConfig(),promptId,baselineId,suite,caseIds,database,fetchImpl,skillRegistry,interactive}).id};
  }));
  app.get('/api/ab-tests/:id', route(req => comparison(req.params.id)));
  app.post('/api/ab-tests/:id/stop', route(req => stopEvaluation(store,comparison(req.params.id).id)));
}
