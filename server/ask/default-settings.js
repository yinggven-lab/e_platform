import Ajv from 'ajv';
import { randomUUID } from 'node:crypto';
import { DEFAULTS_CONTRACT, INITIAL_DEFAULTS, defaultFields, defaultRows, defaultRules } from '../../shared/business-defaults.js';
import { methodsForMetrics } from '../../shared/calculation-methods.js';

const properties = Object.fromEntries(Object.entries(defaultFields).map(([key, f]) => [key, f.type === 'days' ? { type: 'integer', minimum: 1, maximum: 366 } : { enum: Object.keys(f.options) }]));
const valid = new Ajv({ strict: true }).compile({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
export function businessDefaults(store) {
  const saved = store.get('settings', 'business_defaults');
  if (saved && (saved.contractVersion !== DEFAULTS_CONTRACT || !valid(saved.values))) throw new Error('默认取值配置无效，请核对数据管理中的设置。');
  return saved || { version: 'initial', contractVersion: DEFAULTS_CONTRACT, values: { ...INITIAL_DEFAULTS }, updatedAt: null };
}
export function saveBusinessDefaults(store, input) {
  if (!input || Object.keys(input).some(k => !['expectedVersion', 'changes'].includes(k)) || typeof input.expectedVersion !== 'string' || !input.changes || typeof input.changes !== 'object' || Array.isArray(input.changes) || !Object.keys(input.changes).length) throw Object.assign(new Error('请提交默认取值和当前版本。'), { status: 400 });
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const before = businessDefaults(store);
    if (before.version !== input.expectedVersion) throw Object.assign(new Error('默认取值已被其他页面修改，请刷新后再保存。'), { status: 409 });
    const values = { ...before.values, ...input.changes };
    if (!valid(values)) throw Object.assign(new Error('取值期间须为 1 至 366 天，成本口径须为已支持的选项。'), { status: 400 });
    const after = { version: randomUUID(), contractVersion: DEFAULTS_CONTRACT, values, updatedAt: new Date().toISOString() };
    store.put('business_default_versions', before.version, before);
    store.put('business_default_versions', after.version, after);
    store.put('settings', 'business_defaults', after);
    store.audit('保存默认取值', { before, after });
    store.db.exec('COMMIT');
    return after;
  } catch (e) { store.db.exec('ROLLBACK'); throw e; }
}
export function configuredMetrics(metrics, settings) {
  return Object.values(metrics).map(m => ({ ...m, defaults: defaultRows(m, settings.values), calculationMethods: methodsForMetrics([m.id], settings.values) }));
}
export function configuredRules(rules) { return { ...rules, ...Object.fromEntries(defaultRules().map(r => [r.id, r])) }; }
