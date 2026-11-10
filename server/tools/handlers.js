import { resolveSemantics } from '../ask/retrieval.js';
import { emptyPlan } from '../ask/catalog.js';
import { clarifyPlan } from '../ask/plan.js';
import { authorizePlan, metricGroup, PolicyError } from '../ask/policy.js';
import { compileQuery, queryDatabase, coverageIssue } from '../ask/query.js';
import { readQueryComparison } from '../ask/query-comparison.js';
import { openWarehouse, warehouseDigest, warehouseIdentity } from '../data/database.js';
import { analysisAnswer } from '../analytics/answer.js';
import { analysisContext } from '../ask/intent.js';
import { auditAnswer } from '../ask/validation.js';
import { ToolError } from './errors.js';
import { resolveMethods } from '../../shared/calculation-methods.js';
import { businessDefaults } from '../ask/default-settings.js';

function queryMethods(metrics,methods,store){
  try{return resolveMethods(metrics,methods,businessDefaults(store).values);}
  catch(e){throw new ToolError('INVALID_INPUT',e.message);}
}
function readyPlan(plan, policy) {
  const missing = clarifyPlan(plan);
  if (missing) throw new ToolError('INVALID_INPUT', missing.content);
  authorizePlan(plan, policy);
  const coverage = coverageIssue(plan);
  if (coverage) throw new ToolError('DATA_COVERAGE', coverage);
}
export function guardedQuery(plan) {
  const query = compileQuery(plan);
  if (!query.tables.every(t => ['fact_sales', 'dim_product', 'fact_finance', 'inventory_lots', 'inbound_plans', 'dim_warehouse'].includes(t)) || !/\bLIMIT 501$/.test(query.sql) || !/^(SELECT|WITH)\b/.test(query.sql) || /;/.test(query.sql)) throw new ToolError('INVALID_INPUT', '查询未通过只读模板检查。');
  return query;
}
import { agentToolHandlers } from './agent-tools.js';
import { businessToolHandlers } from './business-tools.js';
import {retrieveRules} from './rule-tool.js';
export const handlers = {
  retrieve_rules:retrieveRules,
  ...agentToolHandlers,
  ...businessToolHandlers,
  retrieve_metrics({ question, metricIds, methods }, { policy, store }) {
    if (metricIds.some(id => !policy.groups.includes(metricGroup(id)))) throw new PolicyError('所需指标不在当前工作区开放范围内。');
    const selected=queryMethods(metricIds,methods,store);
    const result = resolveSemantics(question, { ...emptyPlan(), metrics: metricIds, methods: selected }, { defaults: businessDefaults(store).values });
    if (result.checks.some(c => !c.passed)) throw new ToolError('CHECK_FAILED', '所需指标依据不完整，请核对知识文档。', 422, result.checks.filter(c => !c.passed));
    return result;
  },
  query_database({ plan }, { policy, database, store }) {
    plan={...plan,methods:queryMethods(plan.metrics,plan.methods,store)};
    const db = openWarehouse(database);
    try {
      const read=query=>{
        readyPlan(query,policy);
        guardedQuery(query);
        const result=queryDatabase(db,query);
        if(result.validation.some(c=>!c.passed))throw new ToolError('CHECK_FAILED','数据核对未通过，本次不返回结果。',422,result.validation.filter(c=>!c.passed));
        return result;
      };
      const result=read(plan);
      const previous=readQueryComparison(plan,result,read);
      // A direct lookup does not publish an unasked comparison. Retain only
      // which metrics have a real baseline for a follow-up and the SQL that checked it.
      const comparison=plan.intent==='query'?{comparableMetrics:plan.metrics.filter(id=>Number.isFinite(previous.previousTotals[id])),queryEvidence:previous.queryEvidence}:previous;
      return { ...result,...comparison,warehouse:warehouseIdentity(db),fingerprint: warehouseDigest(db) };
    } finally { db.close(); }
  },
  analyze_operations({ question, plan }, { policy, store, database }) {
    plan={...plan,methods:queryMethods(plan.metrics,plan.methods,store)};
    readyPlan(plan, policy);
    const result = analysisAnswer(question, analysisContext(plan), {...plan.analysis,metrics:plan.metrics,dimensions:plan.dimensions}, database);
    const verification = auditAnswer(result);
    if (!verification.passed) throw new ToolError('CHECK_FAILED', '关联分析核对未通过，本次不返回结果。', 422, verification.checks.filter(c => !c.passed));
    return result;
  },
};
