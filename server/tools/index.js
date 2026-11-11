import Ajv from 'ajv';
import { createHash, randomUUID } from 'node:crypto';
import { toolDefinitions } from './definitions.js';
import { toolErrors, ToolError } from './errors.js';
import { handlers } from './handlers.js';
import { runtimeStore } from '../ask/runtime-store.js';
import { workspacePolicy, PolicyError } from '../ask/policy.js';

export { ToolError };
const ajv = new Ajv({ strict: true, allErrors: true });
const registry = new Map(toolDefinitions.map(definition => [definition.id, {
  definition, input: ajv.compile(definition.inputSchema), output: ajv.compile(definition.outputSchema), execute: handlers[definition.id],
  revision: createHash('sha256').update(JSON.stringify([definition.inputSchema,definition.outputSchema])+handlers[definition.id].toString()).digest('hex').slice(0,16),
}]));
const schemaErrors = errors => (errors || []).map(e => ({ field: e.instancePath || '/', message: e.message, keyword: e.keyword }));
function registered(id) {
  const tool = registry.get(id);
  if (!tool) throw new ToolError('TOOL_NOT_FOUND', '工具不存在。', 404);
  return tool;
}
export function toolConfig(id, store = runtimeStore()) {
  registered(id);
  return store.get('tool_config', id) || { id, enabled: true, version: 'initial', updatedAt: null };
}
export function toolSnapshot(store = runtimeStore()) {
  return toolDefinitions.map(({ id }) => toolConfig(id, store));
}
export function listTools(store = runtimeStore()) {
  return toolDefinitions.map(definition => ({ ...definition, ...toolConfig(definition.id, store), implementationRevision: registered(definition.id).revision, errors: toolErrors }));
}
export function setToolEnabled(id, value, store = runtimeStore()) {
  registered(id);
  if (!value || typeof value.enabled !== 'boolean' || typeof value.expectedVersion !== 'string' || Object.keys(value).some(k => !['enabled', 'expectedVersion'].includes(k))) throw new ToolError('INVALID_INPUT', '请提交有效的启停状态和配置版本。');
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const before = toolConfig(id, store);
    if (before.version !== value.expectedVersion) throw new ToolError('CONFIG_CONFLICT', '配置已被其他页面更新，请刷新后重试。', 409);
    const after = { id, enabled: value.enabled, version: randomUUID(), updatedAt: new Date().toISOString() };
    store.put('tool_config', id, after); store.audit('更新工具状态', { before, after });
    store.db.exec('COMMIT'); return after;
  } catch (e) { store.db.exec('ROLLBACK'); throw e; }
}
export function assertToolEnabled(id, store = runtimeStore()) {
  const tool = registered(id);
  if (!toolConfig(id, store).enabled) throw new ToolError('TOOL_DISABLED', `“${tool.definition.name}”已停用，请在工具目录恢复启用后重试。`, 409);
}
export function validateToolInput(id, input) {
  const tool = registered(id);
  return tool.input(input) ? [] : schemaErrors(tool.input.errors);
}
export async function executeTool(id, input, { store = runtimeStore(), policy = workspacePolicy(store), database, signal, rag } = {}) {
  const tool = registered(id);
  assertToolEnabled(id, store);
  if (!tool.input(input)) throw new ToolError('INVALID_INPUT', '输入不符合工具要求，请按 schema 修正。', 400, schemaErrors(tool.input.errors));
  try {
    signal?.throwIfAborted();
    const output = await tool.execute(input, { policy, database, store, rag, signal });
    signal?.throwIfAborted();
    assertToolEnabled(id, store);
    if (!tool.output(output)) throw new ToolError('INVALID_OUTPUT', '工具结果不符合输出 schema，本次未返回数据。', 500, schemaErrors(tool.output.errors));
    return output;
  } catch (e) {
    if (e instanceof ToolError || e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
    if (e instanceof PolicyError) throw new ToolError('ACCESS_DENIED', e.message, 403);
    if(id==='retrieve_rules')throw new ToolError('KNOWLEDGE_UNAVAILABLE','规则资料读取失败，请稍后重试。',500);
    if(typeof e.code==='string'&&e.code.startsWith('ERR_SQLITE'))throw new ToolError('SQL_QUERY_FAILED','经营库查询执行失败。',500);
    throw new ToolError('EXECUTION_FAILED', '工具数据读取或计算失败，请核对数据源后重试。', 500);
  }
}
