import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateModules } from '../../shared/prompt-templates.js';
import { defaultModules } from '../prompts/defaults.js';
import { PLANNING_CONTRACT_VERSION } from '../../shared/planning-contracts.ts';
import { QUERY_CONTRACT_VERSION } from './catalog.js';
import { saveFeedbackVote } from '../ops/reviews.js';

import { runtimePath } from '../data/paths.js';
export { runtimePath };
// An active release belongs to its planning contract. An older running process
// must never start receiving prompts from a newer, incompatible deployment.
export const ROUTING_CONTRACT_VERSION='router-v2';
export const promptReleaseKey='prompt-release:'+PLANNING_CONTRACT_VERSION+':'+ROUTING_CONTRACT_VERSION;
export function runnablePrompt(prompt){
  return Boolean(prompt?.modules?.router && prompt.contractVersion===QUERY_CONTRACT_VERSION &&
    prompt.planningContractVersion===PLANNING_CONTRACT_VERSION && prompt.routingContractVersion===ROUTING_CONTRACT_VERSION);
}
const now = () => new Date().toISOString();
const decode = row => row ? JSON.parse(row.body) : null;
export function validatePrompt(value) {
  if(value.planningContractVersion&&value.planningContractVersion!==PLANNING_CONTRACT_VERSION)throw new Error('此 Prompt 属于已移除的规划契约。');
  if(value.routingContractVersion&&value.routingContractVersion!==ROUTING_CONTRACT_VERSION)throw new Error('此 Prompt 的路由契约已变更。');
  validateModules(value.modules);
  if(typeof value.note!=='string'||!value.note.trim()||value.note.length>300)throw new Error('请填写不超过 300 字的变更说明。');
  return {modules:structuredClone(value.modules),note:value.note.trim(),author:typeof value.author==='string'?value.author.slice(0,80):'本机操作者',createdAt:now(),contractVersion:QUERY_CONTRACT_VERSION,planningContractVersion:PLANNING_CONTRACT_VERSION,routingContractVersion:ROUTING_CONTRACT_VERSION};
}
export class RuntimeStore {
  constructor(path = runtimePath) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS prompt_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);`);
    if (!this.db.prepare('SELECT id FROM prompt_versions LIMIT 1').get()) {
      this.savePrompt({modules:defaultModules(),note:'初始化统一 Prompt 模板',author:'本机初始化'});
    }
  }
  close() { this.db.close(); }
  get(kind, id) { return decode(this.db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind, String(id))); }
  list(kind) { return this.db.prepare('SELECT body FROM records WHERE kind=? ORDER BY rowid DESC').all(kind).map(decode); }
  put(kind, id, body) { this.db.prepare('INSERT INTO records VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body').run(kind, String(id), JSON.stringify(body)); return body; }
  audit(action, detail) { const id = randomUUID(); this.put('audit', id, { id, at: now(), actor: '本机操作者', action, detail }); }
  prompts() { return this.db.prepare('SELECT id,body FROM prompt_versions ORDER BY id DESC').all().map(r => ({ ...JSON.parse(r.body), id: `p${r.id}` })); }
  prompt(id) { return this.prompts().find(p => p.id === id) || null; }
  savePrompt(value, expectedActive) {
    const body = validatePrompt(value);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const before=this.release();
      if(expectedActive!==undefined&&(before?.active??null)!==expectedActive)throw new Error('Prompt 已被其他操作更新，请重新加载后保存。');
      const retired=this.db.prepare(`SELECT 1 FROM prompt_versions WHERE json_extract(body,'$.planningContractVersion') IS NOT ?
        AND json_extract(body,'$.modules.planner.systemPrompt')=? AND json_extract(body,'$.modules.planner.userPrompt')=? LIMIT 1`);
      if(retired.get(PLANNING_CONTRACT_VERSION,body.modules.planner.systemPrompt,body.modules.planner.userPrompt))throw new Error('此 Planner Prompt 属于已移除的规划契约，不能重新启用。');
      const result=this.db.prepare('INSERT INTO prompt_versions(body) VALUES (?)').run(JSON.stringify(body));
      const id='p'+result.lastInsertRowid;
      this.put('settings',promptReleaseKey,{active:id,previous:before?.active||null});
      this.audit('保存并启用 Prompt',{id,note:body.note,previous:before?.active||null});
      this.db.exec('COMMIT');
      return {...body,id};
    } catch(e) { this.db.exec('ROLLBACK'); throw e; }
  }
  release() { return this.get('settings',promptReleaseKey); }
  selectPrompt(_sessionId = '', pinned) {
    const p=this.prompt(pinned||this.release()?.active);
    if(!runnablePrompt(p)){
      if(p?.contractVersion===QUERY_CONTRACT_VERSION && p.planningContractVersion===PLANNING_CONTRACT_VERSION)
        throw new Error('此 Prompt 未使用当前业务路由契约，请选择支持订单、商品供给和指标分流的版本。');
      throw new Error('Prompt 配置不符合当前查询契约或规划契约，请启用匹配的版本。');
    }
    validateModules(p.modules);
    return p;
  }
  recordRequest(record) {
    this.put('requests', record.id, { ...record, createdAt: record.createdAt || now() });
    if (record.error && !record.cancelled) this.put('cases', record.id, { id: record.id, requestId: record.id, question:record.question, source: '执行异常', reason: record.error, status: '待处理', category:'服务异常', review: '', history:[], createdAt: now() });
  }
  feedback(value) {
    return saveFeedbackVote(this,value);
  }
}
let sharedStore;
export function runtimeStore() { return sharedStore ||= new RuntimeStore(); }
