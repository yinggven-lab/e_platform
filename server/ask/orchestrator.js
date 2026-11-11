import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { AS_OF, DATA_START, DATA_VERSION, SEMANTIC_VERSION, QUERY_CONTRACT_VERSION } from './catalog.js';
import { validPlan } from './plan.js';
import { providerConfig, AskError } from './provider.js';
import { sourcesUnchanged } from './retrieval.js';
import { coverageIssue, scopeText } from './query.js';
import { analysisContext } from './intent.js';
import { presentBusinessQuery } from './query-comparison.js';
import { runtimeStore } from './runtime-store.js';
import { confirmedConditions } from './clarification.js';
import { DEFAULT_POLICY, authorizePlan, PolicyError } from './policy.js';
import { auditAnswer } from './validation.js';
import { executeTool, assertToolEnabled, toolSnapshot, ToolError } from '../tools/index.js';
import { guardedQuery } from '../tools/handlers.js';
import { businessDefaults } from './default-settings.js';
import {accessReply} from '../../shared/query-outcomes.js';

const event = (event, data) => ({ event, data });
const trace = (id, title, status, detail, ms) => event('trace', { id, title, status, detail, ms });
export async function* executeQuery({ question, plan, sessionId, signal, store = runtimeStore(), config = providerConfig(process.env, store), database, policy = DEFAULT_POLICY, currentPolicy, callRegisteredTool = executeTool, prompt = store.selectPrompt(sessionId), defaults = businessDefaults(store) }) {
  const start = performance.now(), requestId = randomUUID();
  const meta = { requestId, isDemo: true, asOf: AS_OF, dataStart: DATA_START, dataVersion: DATA_VERSION, semanticVersion: SEMANTIC_VERSION, queryContractVersion: QUERY_CONTRACT_VERSION, policyVersion: policy.version, tools: toolSnapshot(store), promptVersion: prompt.id, provider: config.provider === 'mock' ? '规则计算' : '模型解析', model: config.provider === 'mock' ? null : config.model };
  Object.assign(meta, { defaultsVersion: defaults.version, defaultsSnapshot: defaults });
  yield event('meta', meta);
  const done = () => event('done', { elapsedMs: Math.round(performance.now() - start) });
  async function* callTool(id, input, stage) {
    try { return await callRegisteredTool(id, input, { store, policy, database, signal }); }
    catch (e) {
      if (!(e instanceof ToolError)) throw e;
      yield trace(stage, id, 'blocked', { toolId: id, code: e.code, reason: e.message, checks: e.details });
      throw e;
    }
  }
  if(!validPlan(plan))throw new AskError('Executor 需要已校验的完整 QueryPlan。');
  const nextHistory=[question],nextContext={kind:'query',plan,history:nextHistory};
  let sources=[],t=performance.now();
  yield trace('plan', '已校验查询计划', 'succeeded', plan);
  yield trace('clarify', '条件与口径确认', 'succeeded', { confirmed: confirmedConditions(plan), needClarify: false });
  try { authorizePlan(plan, policy); } catch (e) {
    if (!(e instanceof PolicyError)) throw e;
    const chooseRegion = e.code === 'region-required';
    yield trace('guard', '工作区访问范围', 'blocked', { reason: e.message, queryExecuted: false, policyVersion: policy.version });
    yield event('answer', { ...meta, kind: chooseRegion ? 'clarification' : 'refused', content: chooseRegion?e.message:accessReply,...(!chooseRegion&&{actions:['access']}), choices: chooseRegion ? policy.regions.map(r=>({label:r,question:`改为${r}`})) : [], context: chooseRegion ? nextContext : null }); yield done(); return;
  }
  t = performance.now();
  const semantic = yield* callTool('retrieve_metrics', { question, metricIds: plan.metrics, methods: plan.methods }, 'retrieve');
  const definitions = semantic.definitions;
  sources = semantic.sources;
  yield trace('retrieve', '口径与依据检索', semantic.checks.every(c=>c.passed) ? 'succeeded' : 'blocked', { method: '先按指标定位必要文档，再用全文相关度补充规则和字典；计算采用共享指标定义。', hits: sources, checks: semantic.checks }, Math.round(performance.now()-t));
  if (semantic.checks.some(c=>!c.passed)) throw new AskError('所需指标依据不完整，本次未执行查询。请在数据与口径中核对文档。');
  yield trace('definition', '计算口径', 'succeeded', { input: { metrics: plan.metrics, methods: plan.methods }, output: definitions });
  const missing = coverageIssue(plan,question);
  if (missing) {
    yield trace('coverage', '数据覆盖检查', 'blocked', { requested: plan.time, available: [DATA_START, AS_OF], queryExecuted: false });
    yield event('answer', { ...meta, kind: 'no_data', content: missing, choices: [{ label: plan.domain === 'inventory' || plan.analysis ? '当前' : '上月', question: plan.domain === 'inventory' || plan.analysis ? '当前' : '上月' }], context: nextContext, sources, definitions }); yield done(); return;
  }
  const guardChecks = [{ label: '指标、对象和维度属于白名单', passed: true }, { label: '时间范围和成本口径已确定', passed: true }, { label: '不返回敏感明细，不允许数据写入', passed: true }, { label: '明细最多展示500行，合计使用完整范围', passed: true }];
  let answer, fingerprint;
  if (plan.analysis) {
    yield trace('guard', '关联分析校验', 'succeeded', { checks: guardChecks });
    const scope = analysisContext(plan); t = performance.now();
    yield trace('operations', 'analyze_operations', 'running', { input: { scope, selection: plan.analysis } });
    answer = yield* callTool('analyze_operations', { question, plan }, 'operations');
    // Persist the complete interpreted plan; display links still use dashboard context.
    answer.context = { ...answer.context, plan, history: nextHistory };
    yield trace('operations', 'analyze_operations', 'succeeded', { input: { scope, selection: plan.analysis }, output: { content: answer.content, rowCount: answer.rows.length, risks: answer.riskCards?.length || 0 }, source: '与看板共用的订单、出库、批次与入库计划', dataVersion: DATA_VERSION }, Math.round(performance.now() - t));
  } else {
    const compiled = guardedQuery(plan);
    yield trace('guard', 'SQL 与权限校验', 'succeeded', { checks: [...guardChecks, { label: '只读模板与表白名单通过；参数绑定，不执行模型 SQL', passed: true }], tables: compiled.tables });
    yield trace('query', 'query_database', 'running', { sql: compiled.sql, parameters: compiled.params, purpose: plan.metrics });
    t = performance.now();
    const result = yield* callTool('query_database', { plan }, 'query');
    fingerprint = result.fingerprint;
    signal?.throwIfAborted();
    yield trace('query', 'query_database', 'succeeded', { sql: result.sql, parameters: result.params, totalQuery: result.totalQuery, rows: result.rows.length, sourceRows: result.sourceRows, databaseReadOnly: true, fingerprint }, Math.round(performance.now() - t));
    answer = { ...presentBusinessQuery(result,plan,question), scope: scopeText(plan), fingerprint, context: nextContext };
  }
  const verification = auditAnswer(answer);
  yield trace('result', '结果核对', verification.passed ? 'succeeded' : 'blocked', { ...verification, rowCount: answer.rows.length, truncated: answer.truncated || false });
  if (!verification.passed) throw new ToolError('CHECK_FAILED','数据核对未通过，本次未发布结果。请在执行记录中查看不一致项。');
  const latestPolicy = currentPolicy ? currentPolicy() : policy;
  try { for (const id of ['retrieve_metrics', plan.analysis ? 'analyze_operations' : 'query_database']) assertToolEnabled(id, store); }
  catch (e) { yield trace('publish', '发布检查', 'blocked', { reason: e.message }); throw Object.assign(new AskError(e.message),{code:'BLOCKED'}); }
  if (latestPolicy.version !== policy.version) { yield trace('publish', '发布检查', 'blocked', { reason: '查询期间访问策略已变更，请重新查询。' }); throw Object.assign(new AskError('访问策略已更新，请重新查询。'),{code:'BLOCKED'}); }
  if (!sourcesUnchanged(sources)) { yield trace('publish','发布检查','blocked',{reason:'查询期间依据文档已变化，请重新查询。'}); throw Object.assign(new AskError('依据文档已更新，请重新查询。'),{code:'BLOCKED'}); }
  if (businessDefaults(store).version !== defaults.version) { yield trace('publish','发布检查','blocked',{reason:'默认取值已更新，请重新查询。'}); throw Object.assign(new AskError('默认取值已更新，请重新查询。'),{code:'BLOCKED'}); }
  authorizePlan(plan, latestPolicy);
  yield trace('publish', '数据依据检查', 'succeeded', { policyVersion: policy.version, semanticVersion: SEMANTIC_VERSION, checks: [{label:'只返回已核对事实',passed:true},{label:'访问策略仍有效',passed:true},{label:'引用文档内容未变化',passed:true}] });
  const { validation: _validation, ...published } = answer;
  yield event('answer', { ...meta, ...published, sources, verification, promptVersion: prompt.id }); yield done();
}
