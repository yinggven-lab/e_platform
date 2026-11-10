import Ajv from 'ajv';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createTwoFilesPatch } from 'diff';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolDefinitions } from '../tools/definitions.js';
import { toolSnapshot } from '../tools/index.js';
import { runtimeStore } from '../ask/runtime-store.js';
import { skillToolGrants } from './tool-permissions.js';
import { skillBodyIssue } from '../../shared/prompt-templates.js';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
export const skillsDirectory = fileURLToPath(new URL('../../configs/skills/', import.meta.url));
const toolIds = toolDefinitions.map(t => t.id);
const idPattern = '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$';
const fields = {
  id: { type: 'string', pattern: idPattern, maxLength: 80 },
  name: { type: 'string', minLength: 1, maxLength: 80 },
  description: { type: 'string', minLength: 1, maxLength: 800 },
  enabled: { type: 'boolean' },
  model: { type: 'string', minLength: 1, maxLength: 200, pattern: '^\\S+$' },
  temperature: { type: 'number', minimum: 0, maximum: 2 },
  maxTokens: { type: 'integer', minimum: 128, maximum: 32768 },
  requiredTools: { type: 'array', maxItems: toolIds.length, uniqueItems: true, items: { enum: toolIds } },
  version: { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' },
};
const promptSchema = { type: 'string', minLength: 1, maxLength: 8000 };
const ajv = new Ajv({ strict: true, allErrors: true });
const metadataValid = ajv.compile({ type: 'object', additionalProperties: false, required: Object.keys(fields), properties: fields });
const { id: _id, version: _version, ...editableFields } = fields;
const updateValid = ajv.compile({ type: 'object', additionalProperties: false, required: ['expectedRevision', 'changeNote'], minProperties: 3, properties: {
  ...editableFields, systemPrompt: promptSchema, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  changeNote: { type: 'string', minLength: 1, maxLength: 300 },
} });
const promptValid = ajv.compile(promptSchema);
const revision = text => createHash('sha256').update(text).digest('hex');
const details = errors => (errors || []).map(e => ({ field: e.instancePath || '/', message: e.message }));

export class SkillError extends Error {
  constructor(code, message, status = 400, details = []) { super(message); this.code = code; this.status = status; this.details = details; }
}
function invalid(message, schemaErrors = [], status = 400) { throw new SkillError('INVALID_SKILL', message, status, details(schemaErrors)); }
function validate(metadata, systemPrompt, status = 400) {
  if (!metadataValid(metadata)) invalid('Skill 配置不符合要求，请检查字段、模型参数及工具名称。', metadataValid.errors, status);
  if(metadata.requiredTools.some(id=>!skillToolGrants[metadata.id]?.includes(id)))invalid('必需工具超出该 Skill 获准使用的工具范围。',[],status);
  if (metadata.name !== metadata.name.trim() || metadata.description !== metadata.description.trim() || !metadata.name.trim() || !metadata.description.trim()) invalid('名称和说明不能为空或带有首尾空白。', [], status);
  if (!promptValid(systemPrompt) || !systemPrompt.trim()) invalid('System prompt 必须为 1 至 8000 字符的正文。', promptValid.errors, status);
  const issue = skillBodyIssue(systemPrompt);
  if (issue) invalid(issue, [], status);
}
function encode(metadata, systemPrompt) { return '```json\n' + JSON.stringify(metadata, null, 2) + '\n```\n\n' + systemPrompt.trim() + '\n'; }
function parse(text, filename) {
  const parts = text.match(/^```json\r?\n([\s\S]*?)\r?\n```\r?\n([\s\S]*)$/);
  if (!parts) invalid(`${filename} 缺少文件开头的 JSON 配置块。`, [], 500);
  let metadata;
  try { metadata = JSON.parse(parts[1]); } catch { invalid(`${filename} 的 JSON 配置块无法解析。`, [], 500); }
  const systemPrompt = parts[2].trim();
  validate(metadata, systemPrompt, 500);
  if (filename !== metadata.id + '.md') invalid(`${filename} 的文件名与 Skill id 不一致。`, [], 500);
  return { metadata, systemPrompt };
}

// Each Markdown file is the sole source of both configuration and prompt text.
// No runtime database override, silent default, or second prompt copy is used.
export class SkillRegistry {
  constructor(directory = skillsDirectory, displayDirectory = relative(projectRoot,resolve(directory))) {
    this.directory = resolve(directory);this.displayDirectory=displayDirectory;
  }
  files() {
    try { return readdirSync(this.directory).filter(f => f.endsWith('.md')).sort(); }
    catch { throw new SkillError('REGISTRY_UNAVAILABLE', 'Skill 目录无法读取，请检查服务端文件。', 500); }
  }
  read(filename) {
    const path = join(this.directory, filename);
    let text;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) invalid(`${filename} 必须是目录内不超过 64 KB 的普通文件。`, [], 500);
      text = readFileSync(path, 'utf8');
    } catch (e) {
      if (e instanceof SkillError) throw e;
      throw new SkillError('REGISTRY_UNAVAILABLE', 'Skill 文件无法读取，请检查服务端文件。', 500);
    }
    const { metadata, systemPrompt } = parse(text, filename);
    return { ...metadata,allowedTools:[...(skillToolGrants[metadata.id]||[])], filePath: join(this.displayDirectory,filename).replaceAll('\\', '/'), systemPrompt, revision: revision(text) };
  }
  list() { return this.files().map(file => this.read(file)); }
  get(id) {
    if (typeof id !== 'string' || !new RegExp(idPattern).test(id) || id.length > 80 || !this.files().includes(id + '.md')) throw new SkillError('SKILL_NOT_FOUND', 'Skill 不存在。', 404);
    return this.read(id + '.md');
  }
  historyDirectory(id) { this.get(id); return join(this.directory, '.versions', id); }
  snapshot(id, rev) {
    const current = this.get(id);
    if (typeof rev !== 'string' || !/^[a-f0-9]{64}$/.test(rev)) throw new SkillError('VERSION_NOT_FOUND', '版本不存在。', 404);
    const path = join(this.historyDirectory(id), rev + '.json');
    if (!existsSync(path) && rev === current.revision) return { ...current, source: readFileSync(join(this.directory,id+'.md'),'utf8'), createdAt: null, changeNote: '当前文件，首次保存时建立快照', previousRevision: null, persisted: false };
    if (!existsSync(path)) throw new SkillError('VERSION_NOT_FOUND', '版本不存在。', 404);
    try {
      const stat=lstatSync(path);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024)throw new Error('invalid snapshot');
      const saved=JSON.parse(readFileSync(path,'utf8'));
      if(saved.id!==id||saved.revision!==rev||revision(saved.source)!==rev)throw new Error('invalid snapshot');
      const verified=parse(saved.source,id+'.md');
      if(saved.systemPrompt!==verified.systemPrompt||Object.keys(verified.metadata).some(key=>JSON.stringify(saved[key])!==JSON.stringify(verified.metadata[key])))
        throw new Error('snapshot content does not match its verified source');
      return {...saved,persisted:true};
    } catch { throw new SkillError('HISTORY_UNAVAILABLE','版本快照无法读取或校验失败。',500); }
  }
  versions(id) {
    const current=this.get(id), dir=this.historyDirectory(id);
    const revisions=existsSync(dir)?readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).map(f=>f.slice(0,-5)):[];
    if(!revisions.includes(current.revision))revisions.push(current.revision);
    return revisions.map(rev=>{
      const s=this.snapshot(id,rev);
      return {id:s.id,version:s.version,revision:s.revision,createdAt:s.createdAt,changeNote:s.changeNote,previousRevision:s.previousRevision,persisted:s.persisted,current:rev===current.revision};
    }).sort((a,b)=>Number(b.current)-Number(a.current)||(b.createdAt||'').localeCompare(a.createdAt||''));
  }
  versionDetail(id, rev) {
    const saved=this.snapshot(id,rev), previous=saved.previousRevision?this.snapshot(id,saved.previousRevision):null;
    return {...saved,diff:previous?createTwoFilesPatch('v'+previous.version,'v'+saved.version,previous.source,saved.source):'',comparedTo:previous?.revision||null};
  }
  update(id, input) {
    if (!updateValid(input)) invalid('请提交有效的 Skill 字段及当前文件版本。', updateValid.errors);
    if(!input.changeNote.trim())invalid('请填写本次变更说明。');
    const before = this.get(id);
    if (before.revision !== input.expectedRevision) throw new SkillError('CONFIG_CONFLICT', 'Skill 文件已被其他页面或编辑器修改，请重新加载后再保存。', 409);
    const metadata = Object.fromEntries(Object.keys(fields).map(key => [key, Object.hasOwn(input, key) ? input[key] : before[key]]));
    const systemPrompt = Object.hasOwn(input, 'systemPrompt') ? input.systemPrompt.trim() : before.systemPrompt;
    validate(metadata, systemPrompt);
    const parts = before.version.split('.').map(Number);
    if (parts[2] >= 999999) invalid('当前补丁版本已达上限，请在文件中设置新的主版本或次版本。');
    metadata.version = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
    const source=encode(metadata,systemPrompt), after={...metadata,filePath:before.filePath,systemPrompt,revision:revision(source)};
    const path = join(this.directory, id + '.md'), temporary = join(this.directory, '.' + id + '.' + randomUUID() + '.tmp');
    const lock=join(this.directory,'.'+id+'.lock'), dir=this.historyDirectory(id), created=[];
    let locked=false, committed=false;
    const archive=s=>{
      const target=join(dir,s.revision+'.json');
      if(existsSync(target)){this.snapshot(id,s.revision);return;}
      created.push(target);
      writeFileSync(target,JSON.stringify(s,null,2)+'\n',{flag:'wx'});
    };
    try {
      try {writeFileSync(lock,'saving',{flag:'wx'});locked=true;}
      catch(error){
        if(error.code==='EEXIST')throw new SkillError('CONFIG_CONFLICT','另一项 Skill 修改正在保存，请刷新后重试。',409);
        throw error;
      }
      if(this.get(id).revision!==before.revision)throw new SkillError('CONFIG_CONFLICT','Skill 文件已改变，请重新加载。',409);
      mkdirSync(dir,{recursive:true});
      const createdAt=new Date().toISOString();
      // Both immutable snapshots exist before the active file is atomically replaced.
      archive({...before,source:readFileSync(path,'utf8'),createdAt,changeNote:'首次保存前快照',previousRevision:null});
      archive({...after,source,createdAt,changeNote:input.changeNote.trim(),previousRevision:before.revision});
      writeFileSync(temporary,source,{flag:'wx'});
      if(this.get(id).revision!==before.revision)throw new SkillError('CONFIG_CONFLICT','Skill 文件已改变，请重新加载。',409);
      renameSync(temporary,path);committed=true;
    } catch(e) {
      if(e instanceof SkillError)throw e;
      throw new SkillError('SAVE_FAILED','版本快照或 Skill 文件未能保存，原文件已保留；请检查目录权限后重试。',500);
    } finally {
      for(const file of [temporary,...(!committed?created:[]),...(locked?[lock]:[])]){try{if(existsSync(file))unlinkSync(file);}catch{ /* Do not turn a completed atomic replacement into a failed save. */ }}
    }
    return {before,after};
  }
}

export const skillRegistry = new SkillRegistry();
export function skillAvailability(skill, store = runtimeStore()) {
  const available = toolSnapshot(store);
  const blockedBy = [];
  if (!skill.enabled) blockedBy.push({ code: 'SKILL_DISABLED', id: skill.id, message: 'Skill 已停用。' });
  for (const id of skill.requiredTools) if (!available.some(t => t.id === id && t.enabled)) blockedBy.push({ code: 'TOOL_UNAVAILABLE', id, message: `依赖工具 ${id} 未启用。` });
  return { loadable: blockedBy.length === 0, blockedBy };
}
export function listSkills({ registry = skillRegistry, store = runtimeStore() } = {}) {
  return registry.list().map(skill => ({ ...skill, availability: skillAvailability(skill, store) }));
}
export function loadSkill(id, { registry = skillRegistry, store = runtimeStore(), expectedRevision } = {}) {
  const skill = registry.get(id);
  if (expectedRevision && skill.revision !== expectedRevision) throw new SkillError('CONFIG_CONFLICT', 'Skill 文件已变化，请重新加载后再校验。', 409);
  const availability = skillAvailability(skill, store);
  if (!availability.loadable) throw new SkillError(availability.blockedBy[0].code, availability.blockedBy.map(b => b.message).join(' '), 409, availability.blockedBy);
  return {
    skill, modelSettings: { model: skill.model, temperature: skill.temperature, maxTokens: skill.maxTokens },
    systemMessage: { role: 'system', content: skill.systemPrompt },
    tools: skill.allowedTools.filter(id=>toolSnapshot(store).some(t=>t.id===id&&t.enabled)).map(id => { const t = toolDefinitions.find(t => t.id === id); return { id: t.id, name: t.name, description: t.description, inputSchema: t.inputSchema, outputSchema: t.outputSchema }; }),
  };
}
