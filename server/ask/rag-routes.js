import {metrics} from '../../shared/metrics.js';
import {runNoticeText} from '../../shared/run-notices.js';
import {inputRisk} from '../agent/planner.js';
import {publicationText,screenReply} from '../agent/risk.ts';
import {answerRule,presentRule} from '../agent/rule-answer.js';
import {assertToolEnabled,toolConfig} from '../tools/index.js';
import {searchRuleKnowledge} from '../tools/rule-tool.js';
import {runtimeStore} from './runtime-store.js';
import {providerConfig} from './provider.js';
import {businessDefaults} from './default-settings.js';
import {metricGroup,POLICY_GROUPS,workspacePolicy} from './policy.js';
import {ruleReferences,verifyRuleResult} from './rule-knowledge.js';
import {ruleEmbedding} from './rule-embeddings.js';
import {configError,factoryRagConfig,scopedRagConfig} from './rag-library.js';
import {changeRag,checkRagHead,clientToken,editableConfig,ragState,rollbackAllowed,withPreviewIndex} from './rag-settings.js';

function page(store) {
  const state=ragState(store),policy=workspacePolicy(store),canRollback=rollbackAllowed(state,policy);
  const view=s=>({config:scopedRagConfig(s.config,policy),at:s.at});
  const active=view(state.current);
  return {version:clientToken(state,policy),active,previous:canRollback?view(state.previous):null,canRollback,
    isDefault:JSON.stringify(active.config)===JSON.stringify(scopedRagConfig(factoryRagConfig(),policy)),
    embedding:ruleEmbedding,groups:Object.fromEntries(Object.entries(POLICY_GROUPS).filter(([k])=>policy.groups.includes(k))),
    metrics:Object.fromEntries(Object.entries(metrics).filter(([id])=>policy.groups.includes(metricGroup(id))).map(([id,m])=>[id,m.label])),
    rules:ruleReferences(policy).rule};
}
function checkEnabled(store) {
  const allowed=store.get('settings','planner')?.allowedTools;
  for(const id of ['retrieve_rules','risk-check']) {
    assertToolEnabled(id,store);
    if(allowed&&!allowed.includes(id))throw configError('当前 Planner 未开放规则问答所需工具。',403);
  }
}
async function previewSide({store,policy,snapshot,config,model,defaults,question,fetchImpl,signal}) {
  const start=performance.now();
  let retrieved;
  try {
    return await withPreviewIndex(store,snapshot,config,async indexPath=>{
      signal.throwIfAborted();
      const args={question,topic:question},t=performance.now();
      const {ranks,result}=await searchRuleKnowledge(args,{store,policy,rag:{config,indexPath},defaults});
      const retrievalMs=Math.round(performance.now()-t);
      const sent=new Set(result.passages.map(p=>p.id));
      const candidates=ranks.hybrid.map((p,i)=>({id:p.id,doc:p.doc,section:p.section,topic:p.topic,text:p.text,revision:p.hash,
        start:p.start,end:p.end,keywordRank:p.keywordRank,vectorRank:p.vectorRank,fusedRank:i+1,
        bm25Score:p.bm25Score,cosineDistance:p.cosineDistance,rrfScore:p.rrfScore,catalogPriority:p.catalogPriority,
        selected:sent.has(p.id),cited:false}));
      retrieved={candidates,retrieval:result.retrieval,retrievalMs,
        counts:{keyword:ranks.keyword.length,vector:ranks.vector.length,union:candidates.length,selected:sent.size,cited:null}};
      const selection=await answerRule({...args,retrieved:result,config:model,defaults,fetchImpl,signal});
      const {evidence}=selection;
      verifyRuleResult(evidence,policy,defaults,config);
      const allowed=store.get('settings','planner')?.allowedTools;
      const mayCheckStock=policy.groups.includes('inventory')&&toolConfig('query_product_supply',store).enabled&&(!allowed||allowed.includes('query_product_supply'));
      const answer=presentRule({...selection,stockLookup:mayCheckStock?selection.stockLookup:undefined},result.passages,question).content;
      if(!screenReply(question,answer+'\n'+publicationText(evidence),inputRisk(question)).allowed)
        return {...retrieved,error:{code:'RISK_BLOCK',message:'回复未通过发布检查，请核对引用的原文。'}};
      const cited=new Set(evidence.sources.map(s=>s.id));
      for(const c of candidates)c.cited=cited.has(c.id);
      retrieved.counts.cited=candidates.filter(c=>c.cited).length;
      return {...retrieved,answer,evidence,totalMs:Math.round(performance.now()-start)};
    });
  }catch(error) {
    if(signal.aborted&&signal.reason?.name!=='TimeoutError')throw signal.reason;
    if(error.code==='RULE_TOO_LONG')return {error:{code:error.code,message:error.message}};
    const code=signal.reason?.name==='TimeoutError'?'TIMEOUT':runNoticeText[error.code]?error.code:'KNOWLEDGE_UNAVAILABLE';
    return {...retrieved,error:{code,message:runNoticeText[code]}};
  }
}
export function registerRagRoutes(app,{store=runtimeStore(),config:modelOverride,fetchImpl}={}) {
  const route=fn=>async(req,res)=>{
    try{res.json(await fn(req,res));}catch(e){res.status(e.status||500).json({error:e.status?e.message:(runNoticeText[e.code]||'知识配置操作失败，请检查索引和模型后重试。')});}
  };
  app.get('/api/admin/rag',route(()=>page(store)));
  for(const action of ['save','rollback','reset'])app.post('/api/admin/rag/'+action,route(async req=>{
    const value=req.body;
    if(!value||Object.keys(value).some(k=>!['expectedVersion',...(action==='save'?['draft']:[])].includes(k)))throw configError('配置请求格式不正确。');
    await changeRag(store,action,value);
    return page(store);
  }));
  app.post('/api/admin/rag/preview',route(async(req,res)=>{
    const {question,draft,expectedVersion}=req.body||{};
    if(typeof question!=='string'||!question.trim()||question.length>7900||Object.keys(req.body).some(k=>!['question','draft','expectedVersion'].includes(k)))throw configError('请输入 1–7900 字的预览问题。');
    const {state,policy}=checkRagHead(store,expectedVersion);
    checkEnabled(store);
    if(inputRisk(question).level==='high')throw configError('这条问题触发访问边界，请使用业务规则或指标口径问题试问。',403);
    const candidate=draft===undefined?state.current.config:editableConfig(state.current.config,draft,policy);
    const dirty=JSON.stringify(candidate)!==JSON.stringify(state.current.config);
    const prior=!dirty&&rollbackAllowed(state,policy)?state.previous:null;
    const left=prior||state.current;
    const controller=new AbortController();
    res.on('close',()=>{if(!res.writableFinished)controller.abort();});
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]);
    const model=modelOverride||providerConfig(process.env,store);
    const args={store,policy,question:question.trim(),model,defaults:businessDefaults(store),fetchImpl,signal};
    const before=previewSide({...args,snapshot:left,config:left.config});
    const identical=JSON.stringify(left.config)===JSON.stringify(candidate);
    const [a,b]=await Promise.all([before,identical?before:previewSide({...args,snapshot:state.current,config:candidate})]);
    checkRagHead(store,expectedVersion);checkEnabled(store);
    return {question:args.question,model:model.provider==='mock'?'离线规则模式':model.model,identical,
      left:{label:prior?'上次生效':'当前生效',...a},right:{label:dirty||!prior?'编辑草稿':'当前生效',...b}};
  }));
}
