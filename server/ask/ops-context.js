import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import { DATA_VERSION, SEMANTIC_VERSION, QUERY_CONTRACT_VERSION } from './catalog.js';
import { warehouseFingerprint } from './fixed-value-baseline.js';
import { workspacePolicy } from './policy.js';
import { toolSnapshot } from '../tools/index.js';
import { businessDefaults } from './default-settings.js';
import {activeRag} from './rag-settings.js';
import { skillRegistry } from '../skills/registry.js';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);
const files = folder => readdirSync(new URL(folder, import.meta.url)).filter(f => /\.(js|ts|md)$/.test(f) && !/\.test\.(js|ts)$/.test(f)).sort().map(f => [folder + f, readFileSync(new URL(folder + f, import.meta.url), 'utf8')]);
export function environment(config, store, database, registry=skillRegistry) {
  // Fingerprinting identifies the input file; schema validation belongs to the
  // query Tool so a corrupt warehouse is recorded at the failing execution step.
  const warehouseHash = warehouseFingerprint(database);
  const dataHash=warehouseHash.slice(0,12);
  const model = { provider: config.provider, model: config.model || '', baseURL: config.baseURL || '' };
  const skills=registry.list().map(({id,version,revision,model,temperature,maxTokens})=>({id,version,revision,model,temperature,maxTokens})).sort((a,b)=>a.id.localeCompare(b.id));
  const evaluationRules=['./evaluation.js','./eval-score.js','./batch-report.js','./provider.js','./model-settings.js','../../shared/eval-case.js',
    '../../shared/answer-body.js','../../shared/answer-provenance.js','../agent/risk.ts','../agent/planner.js','../agent/run-incident.js','../ops/case-replay.js','../ops/reference-check.js',
    './business-score.js','./business-judge.js','./business-audit.js','./business-actions.js','./fixed-value-baseline.js','./fixed-value-checks.js','../../data/eval/business-rubric.json'].map(file=>[file,readFileSync(new URL(file,import.meta.url),'utf8')]);
  const values = { model, warehouseHash, defaults: businessDefaults(store), policy: workspacePolicy(store), tools: toolSnapshot(store), dataVersion: DATA_VERSION, semanticVersion: SEMANTIC_VERSION, queryContractVersion: QUERY_CONTRACT_VERSION,planningContractVersion: PLANNING_CONTRACT_VERSION,
    plannerVersion:store.get('settings','planner')?.version||'initial',skills,evaluationRulesHash:digest(evaluationRules),
    knowledgeHash: digest([...files('../../data/knowledge/'), ['sections.json',readFileSync(new URL('../../data/knowledge/sections.json',import.meta.url),'utf8')],['rag',activeRag(store).config]]), engineHash: digest([...files('./'), ...files('../../shared/'), ...files('../../contracts/'), ...files('../analytics/'), ...files('../data/'), ...files('../tools/'), ...files('../agent/'), ...files('../skills/'), ...files('../prompts/')]), dataHash };
  return { ...values, fingerprint: digest(values) };
}
export const requestKind = r => r.error ? r.cancelled ? 'cancelled' : 'error' : r.answer?.kind || 'error';
export const resultLabels = { result: '查询完成', analysis: '分析完成', clarification: '正常澄清', refused: '主动拒答', no_data: '无可用数据', error: '执行异常', cancelled: '用户中断' };
