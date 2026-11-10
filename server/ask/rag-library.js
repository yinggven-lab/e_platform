import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {knowledgeRoot} from './knowledge-passages.js';
import {heading,ragLimits,ruleChunking,ruleRanking,sectionText,splitRuleBody} from '../../shared/rag-config.js';
import {metrics,rules} from '../../shared/metrics.js';
import {metricGroup,POLICY_GROUPS} from './policy.js';

export const fingerprint=value=>createHash('sha256').update(value).digest('hex');
export const configError=(message,status=400)=>Object.assign(new Error(message),{status});
const lists=['groups','metrics','rules','aliases','scopeNotes'];
const visible=(s,policy)=>s.groups.every(g=>policy.groups.includes(g));
const fullScope=policy=>Object.keys(POLICY_GROUPS).every(g=>policy.groups.includes(g));
const sectionName=s=>heading(s.markdown);

export function factoryRagConfig() {
  const manifest=JSON.parse(readFileSync(new URL('sections.json',knowledgeRoot),'utf8'));
  const documents=Object.entries(manifest).filter(([,v])=>v.use==='business').map(([id,meta])=>{
    const [header,...blocks]=readFileSync(new URL(id,knowledgeRoot),'utf8').split(/(?=^## )/m);
    const entries=new Map(meta.sections.map(s=>[s.section,s]));
    if(entries.size!==blocks.length)throw new Error('默认 RAG 章节清单与文档不一致。');
    const sections=blocks.map(markdown=>{
      const s=entries.get(heading(markdown));
      if(!s)throw new Error('未登记的默认 RAG 章节。');
      return {markdown,groups:s.groups??meta.groups,metrics:s.metrics??[],rules:s.rules??[],aliases:s.aliases??[],scopeNotes:s.scopeNotes??[]};
    });
    return {id,header,sections};
  });
  return {documents,chunking:{...ruleChunking},ranking:{...ruleRanking}};
}

export function scopedRagConfig(config,policy) {
  if(fullScope(policy))return config;
  return {...config,documents:config.documents.flatMap(d=>{
    const sections=d.sections.filter(s=>visible(s,policy));
    return sections.length?[{...d,sections}]:[];
  })};
}

export function canRestoreRagConfig(from,to,policy) {
  if(fullScope(policy))return true;
  function hidden(config) {
    const entries=config.documents.flatMap(d=>{
      const sections=d.sections.filter(s=>!visible(s,policy));
      return sections.length?[[d.id,{header:d.header,sections}]]:[];
    });
    return new Map(entries);
  }
  return isDeepStrictEqual(hidden(from),hidden(to));
}

export function librarySections(config,policy) {
  return config.documents.flatMap(d=>{
    const hash=fingerprint(d.header+d.sections.map(s=>s.markdown).join('')).slice(0,12);
    return d.sections.flatMap((s,i)=>{
      if(!visible(s,policy))return [];
      const section=sectionName(s);
      return [{doc:d.id,docTitle:heading(d.header),section,index:i+1,hash,excerpt:s.markdown.trim(),
        entry:{...s,doc:d.id,section},body:sectionText(s.markdown)}];
    });
  });
}

// A partial workspace can edit its visible sections without receiving or
// replacing any hidden section from the same document.
export function mergeScopedConfig(base,edit,policy) {
  if(fullScope(policy))return edit;
  const pending=new Map(edit.documents.map(d=>[d.id,d])),documents=[];
  for(const doc of base.documents) {
    const change=pending.get(doc.id);
    pending.delete(doc.id);
    const hidden=doc.sections.filter(s=>!visible(s,policy));
    if(!hidden.length){if(change)documents.push(change);continue;}
    if(!change){documents.push({...doc,sections:hidden});continue;}
    if(hidden.length===doc.sections.length||doc.header!==change.header||
       change.sections.some(s=>hidden.some(h=>sectionName(s)===sectionName(h)))) {
      throw configError('这份文档含当前范围以外的内容，请保留原文档名称，或使用其他章节名称。',403);
    }
    const replacements=new Map(change.sections.map(s=>[sectionName(s),s]));
    const sections=doc.sections.flatMap(s=>{
      if(!visible(s,policy))return [s];
      const key=sectionName(s),updated=replacements.get(key);
      replacements.delete(key);
      return updated?[updated]:[];
    });
    documents.push({...change,sections:[...sections,...replacements.values()]});
  }
  return {...edit,documents:[...documents,...pending.values()]};
}

const exactKeys=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const integer=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
export function validateRagConfig(config,policy) {
  if(!exactKeys(config,['documents','chunking','ranking'])||!Array.isArray(config.documents)||config.documents.length>100 ||
    Buffer.byteLength(JSON.stringify(config))>700000)throw configError('知识库格式不正确或超过 700 KB。');
  const c=config.chunking,r=config.ranking,l=ragLimits;
  if(!exactKeys(c,['size','overlap'])||!integer(c.size,l.sizeMin,l.sizeMax)||!integer(c.overlap,0,c.size-1))throw configError('窗口须为 32–512 字，重叠长度须小于窗口。');
  if(!exactKeys(r,['channelK','baseK','topK','rrfConstant'])||!integer(r.channelK,1,l.channelMax)||!integer(r.baseK,1,l.baseMax)||
    !integer(r.topK,r.baseK,Math.min(r.baseK+1,r.channelK))||!integer(r.rrfConstant,1,l.rrfMax))throw configError('每路召回须覆盖回答上限；上限可等于默认段数，或比它多一段。');
  const ids=new Set(['dict_tables.md','rule_sensitive.md']), knownRules=new Map();
  for(const doc of factoryRagConfig().documents)for(const s of doc.sections)for(const id of s.rules) knownRules.set(id,s.groups);
  let count=0;
  for(const d of config.documents) {
    if(!exactKeys(d,['id','header','sections']) || typeof d.id!=='string'||!/^[-\p{L}\p{N}_ .]{1,96}\.md$/u.test(d.id)||d.id.includes('..')||
       ids.has(d.id.toLowerCase())||typeof d.header!=='string'||!/^# [^\r\n#]+(?:\r?\n|$)/u.test(d.header)||!heading(d.header)||heading(d.header).length>100||
       /^## /m.test(d.header)||d.header.length>2000||!Array.isArray(d.sections)||!d.sections.length)throw configError('每份文档需要唯一标识、标题和至少一个章节。');
    ids.add(d.id.toLowerCase());
    const names=new Set();
    for(const s of d.sections) {
      if(!exactKeys(s,['markdown',...lists])||typeof s.markdown!=='string'||s.markdown.length>24000||
          !/^## [^\r\n#@]+\r?\n/u.test(s.markdown)||/^## /m.test(s.markdown.slice(s.markdown.indexOf('\n')+1))||
          lists.some(k=>!Array.isArray(s[k])||s[k].length>64||s[k].some(v=>typeof v!=='string'||!v.trim()||v.length>256)||new Set(s[k]).size!==s[k].length)) {
        throw configError('章节需要标题、正文和有效的标签；新增二级标题请使用“新增章节”。');
      }
      const name=sectionName(s),body=sectionText(s.markdown);
      if(!name||name.length>100||names.has(name)||!body)throw configError('同一文档内章节名须唯一，正文不能为空。');
      names.add(name);
      if(!s.groups.length||s.groups.some(g=>!Object.hasOwn(POLICY_GROUPS,g)||!policy.groups.includes(g)))throw configError('章节权限不在当前可管理的范围内。',403);
      if(s.metrics.some(id=>!Object.hasOwn(metrics,id)||!s.groups.includes(metricGroup(id)))||
        s.rules.some(id=>!Object.hasOwn(rules,id)||!knownRules.has(id)||!knownRules.get(id).every(g=>s.groups.includes(g))))throw configError('关联指标或规则与章节的权限组不匹配。');
      if(s.scopeNotes.some(note=>!body.includes(note)))throw configError('“'+name+'”的边界说明必须能在正文中找到。');
      count+=splitRuleBody(body,c.size,c.overlap).length;
      if(count>1500)throw configError('切片超过 1500 段，请减小重叠或增加窗口。');
    }
  }
  return config;
}
