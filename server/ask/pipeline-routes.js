import { ASK_STAGES } from '../../shared/ask-stages.js';
import { POLICY_GROUPS, POLICY_REGIONS, workspacePolicy, validatePolicy } from './policy.js';
import { resolveSemantics } from './retrieval.js';
import { metrics, emptyPlan, QUERY_CONTRACT_VERSION } from './catalog.js';
import { executeTool } from '../tools/index.js';
import { businessDefaults } from './default-settings.js';

export function registerPipelineRoutes(app, store, route) {
  app.get('/api/admin/pipeline', route(() => {
    const recent = store.list('requests').filter(r=>(r.events||[]).some(e=>e.event==='meta'&&e.data.queryContractVersion===QUERY_CONTRACT_VERSION)).slice(0,100);
    const stages = ASK_STAGES.map(stage => {
      const events = recent.flatMap(r => (r.events || []).filter(e => e.event === 'trace' && (e.data.id === stage.id || stage.id === 'query' && e.data.id === 'operations') && e.data.status !== 'running').map(e=>e.data));
      return { ...stage, completed: events.filter(e=>e.status==='succeeded').length, blocked: events.filter(e=>e.status==='blocked').length };
    });
    return { defaults:businessDefaults(store), stages, sampleSize: recent.length, policy: workspacePolicy(store), groups: POLICY_GROUPS, regions: POLICY_REGIONS, metrics: Object.entries(metrics).map(([id,m])=>({id,label:m.label})) };
  }));
  app.post('/api/admin/policy', route(req => {
    if(req.body?.expectedVersion !== workspacePolicy(store).version) throw new Error('访问策略已变化，请重新加载后再保存。');
    const value = validatePolicy(req.body.policy);
    const before = workspacePolicy(store);
    store.put('settings','workspace_policy',value); store.audit('更新工作区访问策略',{before,after:value});
    return value;
  }));
  app.post('/api/admin/retrieval/test', route(req => {
    const { question, metricIds } = req.body || {};
    if (typeof question !== 'string' || !question.trim() || question.length>1000 || !Array.isArray(metricIds) || !metricIds.length || metricIds.length>7 || metricIds.some(id=>!metrics[id])) throw new Error('填写问题并选择 1 至 7 个要核对的指标。');
    return executeTool('retrieve_metrics',{question,metricIds,methods:req.body.methods??{}},{store});
  }));
  app.get('/api/admin/retrieval/coverage',route(()=>{
    const items=Object.entries(metrics).map(([id,m])=>{
      const r=resolveSemantics(m.label,{...emptyPlan(),metrics:[id]});
      return {id,label:m.label,passed:r.checks.every(c=>c.passed),checks:r.checks,documents:[...new Set(r.sources.map(s=>s.doc))]};
    });
    return {items,passed:items.filter(i=>i.passed).length,total:items.length,note:'检查指标是否有定义、关联文档与原文指纹；不代表自然语言检索准确率。'};
  }));
}
