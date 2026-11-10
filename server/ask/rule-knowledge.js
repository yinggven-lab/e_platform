import Ajv from 'ajv';
import {operationContracts} from '../../contracts/business-operations.js';
import {defaultFields} from '../../shared/business-defaults.js';
import {readFileSync} from 'node:fs';
import {knowledgeRoot, readKnowledgeSections, rankPassages, words} from './knowledge-passages.js';
import {embeddingFingerprint, nearestRuleChunks} from './rule-vector-index.js';
import {metrics, rules, SEMANTIC_VERSION} from '../../shared/metrics.js';
import {DEFAULT_POLICY, PolicyError} from './policy.js';
import {factoryRagConfig,librarySections,scopedRagConfig} from './rag-library.js';
import {ruleChunking,ruleRanking,sectionText,splitRuleBody} from '../../shared/rag-config.js';
export {ruleChunking,ruleRanking,splitRuleBody};

function knowledgeEntries() {
  const manifest = JSON.parse(readFileSync(new URL('sections.json',knowledgeRoot),'utf8'));
  return Object.entries(manifest).flatMap(([doc, metadata]) => metadata.sections.map(section => ({
    ...section, doc, use:metadata.use, groups:section.groups ?? metadata.groups,
  })));
}
const sectionKey = item => item.doc+'#'+item.section;
const refsOf = (entry,kind) => (kind==='metric' ? entry.metrics : entry.rules) ?? [];
const objectOf = (kind,id) => (kind==='metric' ? metrics : rules)[id];

export function ruleReferences(policy = DEFAULT_POLICY, config=factoryRagConfig()) {
  const allowed = scopedRagConfig(config,policy).documents.flatMap(d=>d.sections);
  const refs = {};
  for (const kind of ['metric','rule']) {
    const ids = [...new Set(allowed.flatMap(entry => refsOf(entry,kind)))];
    refs[kind] = Object.fromEntries(ids.map(id => [id,objectOf(kind,id).label]));
  }
  return refs;
}

export function knowledgeInventory() {
  const sections = readKnowledgeSections().filter(s => s.index>0);
  const listed = new Map(knowledgeEntries().map(entry => [sectionKey(entry),entry]));
  if (sections.length!==listed.size || sections.some(s=>!listed.has(sectionKey(s)))) throw new Error('知识清单与文档章节不一致。');
  return sections.map(s => {
    const entry=listed.get(sectionKey(s));
    return {locator:sectionKey(s),revision:s.hash,use:entry.use,groups:entry.groups,
      metrics:entry.metrics||[],rules:entry.rules||[]};
  });
}

const stop = new Set(words('请问 怎么 如何 是否 哪些 什么 这个 那个 能不能 可以 需要 多少 为什么 请 麻烦 的 了 吗 呢 还 能 给 和 与 是 不 用 把 有 在 时 按 就 会 或 谁 想 知道 规则 口径 如果 计算 一下'));
const significant = term => !stop.has(term) && !/^\d+$/u.test(term);
function phrases(entry) {
  return [...new Set([entry.section,...entry.section.split(/[与及、]/u),...(entry.aliases||[]),...(entry.metrics||[]).flatMap(id=>[metrics[id].label,...(metrics[id].aliases||[])])])];
}

// A retrieval window can start inside a long sentence. The publishable unit is
// the complete original sentence, including a dependent exception that follows it.
export function ruleStatements(hit) {
  const body=sectionText(hit.excerpt);
  const units=[];
  for(const match of body.matchAll(/[^。！？\r\n]+[。！？]*/gu)){
    const text=match[0].trim();
    if(!text)continue;
    const end=match.index+match[0].length;
    if(units.length && /^(?:但|除非|否则|上述|此时|其中|还须|同级)/u.test(text))units.at(-1).end=end;
    else units.push({start:match.index,end});
  }
  return units.filter(unit=>unit.start<hit.end&&unit.end>hit.start).map(unit=>body.slice(unit.start,unit.end).trim());
}

export function ruleChunks(policy = DEFAULT_POLICY, reference, chunking = ruleChunking, config=factoryRagConfig()) {
  const sections=librarySections(config,policy).filter(s=>!reference||refsOf(s.entry,reference.kind).includes(reference.id));
  if(reference&&!sections.length)throw new PolicyError('当前工作区未开放所选口径。');
  return sections.flatMap(section=>{
    const {entry,body}=section;
    const labels = [...new Set([...(entry.metrics||[]).map(id=>metrics[id].label),
      ...(entry.rules||[]).map(id=>rules[id].label), ...(entry.aliases||[])])];
    return splitRuleBody(body,chunking.size,chunking.overlap).map(slice=>{
      const embeddingText = [section.docTitle, section.section, labels.join('、'), slice.text].filter(Boolean).join('\n');
      return {id:sectionKey(section)+'@'+slice.start+'-'+slice.end, section, entry, slice, body,
        embeddingText, fingerprint:embeddingFingerprint(embeddingText)};
    });
  });
}

// Without an explicit reference, two distinct retrieved sections must identify the
// same catalogue entry before adding another section about it.
export function selectRulePassages(ranked, reference, ranking=ruleRanking) {
  const passages = ranked.slice(0,ranking.baseK);
  const next = ranking.topK>ranking.baseK && ranked[ranking.baseK];
  let expansionReference = null;
  if (next && !passages.some(hit=>sectionKey(hit)===sectionKey(next))) {
    const requested = reference && reference.kind+':'+reference.id;
    expansionReference = next.catalogRefs.find(ref=>ref===requested ||
      new Set(passages.filter(hit=>hit.catalogRefs.includes(ref)).map(sectionKey)).size>=2) ?? null;
    if (expansionReference) passages.push(next);
  }
  return {passages,expansionReference};
}

function matchedAliasCount(aliases, query) {
  const matches = (aliases||[]).filter(alias => query.includes(alias.toLowerCase()));
  // A short alias contained in a longer match supplies no second piece of evidence.
  return matches.filter(alias => !matches.some(other => other !== alias && other.includes(alias))).length;
}

export async function rankRuleCandidates(question, {
  reference, policy=DEFAULT_POLICY, topic=question, keywordsOnly=false, config=factoryRagConfig(), chunking=config.chunking, indexPath,
} = {}) {
  const chunks = ruleChunks(policy, reference, chunking,config),ranking=config.ranking;
  const query = question.includes(topic) ? question : question+'\n'+topic;
  const searchable = query.toLowerCase();
  const terms = words(searchable).filter(significant);
  const scores=rankPassages(chunks,terms,c=>phrases(c.entry).join(' ')+' '+c.slice.text);
  const hits = chunks.map(({id,section,entry,slice,body},i) => {
    const phraseHits=phrases(entry).filter(p=>p.length>=2 && searchable.includes(p.toLowerCase()));
    return {id,doc:section.doc,section:section.section,index:section.index,hash:section.hash,excerpt:section.excerpt,
      text:slice.text,scopeNotes:entry.scopeNotes||[],start:slice.start,end:slice.end,bodyOffset:section.excerpt.indexOf(body,section.excerpt.indexOf('\n')+1),
      exact:!!reference,catalogRefs:[...(entry.metrics||[]).map(id=>'metric:'+id),...(entry.rules||[]).map(id=>'rule:'+id)],
      phraseHits,matchedAliases:matchedAliasCount(entry.aliases,searchable),catalogPriority:false,
      bm25Score:scores.get(i)||0,keywordRank:null,vectorRank:null,cosineDistance:null,rrfScore:0};
  });
  const keyword = hits.filter(h => h.exact || h.phraseHits.length || h.bm25Score>0)
    .sort((a,b)=>b.phraseHits.length-a.phraseHits.length||b.bm25Score-a.bm25Score||a.id.localeCompare(b.id))
    .slice(0,ranking.channelK);
  keyword.forEach((hit, i) => { hit.keywordRank = i+1; });
  if (keywordsOnly) return {keyword};
  const byId = new Map(hits.map(hit => [hit.id, hit]));
  const neighbors = await nearestRuleChunks(query, chunks, ranking.channelK, indexPath);
  const vector = neighbors.map(({id, distance}, i) => {
    const hit = byId.get(id);
    hit.vectorRank = i+1;
    hit.cosineDistance = distance;
    return hit;
  });
  const hybrid = [...new Set([...keyword, ...vector])];
  const reciprocal = rank => rank ? 1/(ranking.rrfConstant+rank) : 0;
  for (const hit of hybrid) hit.rrfScore = reciprocal(hit.keywordRank) + reciprocal(hit.vectorRank);
  // Preserve one unambiguous catalogue match when independent business aliases agree.
  const lead = keyword[0];
  if (lead && lead.matchedAliases >= 2 && hits.every(h => h === lead || h.matchedAliases < lead.matchedAliases)) {
    lead.catalogPriority = true;
  }
  hybrid.sort((a,b) => Number(b.catalogPriority)-Number(a.catalogPriority) || b.rrfScore-a.rrfScore ||
    (a.keywordRank??Infinity)-(b.keywordRank??Infinity) || a.id.localeCompare(b.id));
  return {keyword, vector, hybrid};
}

export function costSettingSource(defaults) {
  return {id:'workspace_setting:salesCost',kind:'workspace_setting',locator:'salesCost',revision:defaults.version,
    excerpt:'当前工作区毛利计算的默认成本口径为'+defaultFields.salesCost.options[defaults.values.salesCost]+'。'};
}

const validResult=new Ajv({strict:true}).compile(operationContracts.explain_rule.result);
export function verifyRuleResult(result,policy,defaults,chunking=ruleChunking,config=factoryRagConfig()) {
  const invalid=()=>{throw Object.assign(new Error('规则回答的引用与本次有效依据不符。'),{code:'INVALID_RESULT'});};
  if(!validResult(result))invalid();
  const sources=new Map(result.sources.map(source=>[source.id,source]));
  const used=new Set(result.claims.flatMap(claim=>claim.sourceIds));
  if(sources.size!==result.sources.length || used.size!==sources.size || [...used].some(id=>!sources.has(id)))invalid();
  for(const claim of result.claims)
    if(!claim.sourceIds.every(id=>sources.get(id).excerpt.includes(claim.statement)))invalid();
  const documents=result.sources.filter(source=>source.kind==='document');
  const live=new Map(librarySections(config,policy).map(section=>[sectionKey(section),section]));
  if(documents.some(source=>!live.has(source.locator)))invalid();
  for(const source of result.sources){
    if(source.kind==='document'){
      const section=live.get(source.locator);
      if(!section||source.revision!==section.hash||source.excerpt!==section.excerpt)invalid();
      const body=sectionText(section.excerpt);
      const slice=splitRuleBody(body,chunking.size,chunking.overlap).find(slice=>source.id===source.locator+'@'+slice.start+'-'+slice.end);
      if(!slice)invalid();
      const statements=ruleStatements({...section,...slice});
      if(result.claims.some(claim=>claim.sourceIds.includes(source.id)&&!statements.includes(claim.statement)))invalid();
    }else{
      const current=source.kind==='workspace_setting' && policy.groups.includes('finance') ? costSettingSource(defaults) :
        ['metric','rule'].includes(source.kind) ? catalogSource({kind:source.kind,id:source.locator},policy,config) : null;
      if(!current||Object.keys(current).some(key=>current[key]!==source[key]))invalid();
    }
  }
}

export function catalogSource(reference,policy,config=factoryRagConfig()) {
  if (!reference) return null;
  if (!Object.hasOwn(ruleReferences(policy,config)[reference.kind]||{},reference.id)) throw new PolicyError('无权读取这条口径。');
  const item=objectOf(reference.kind,reference.id);
  const excerpt=reference.kind==='rule' ? item.text : [item.formula,item.definition].filter(Boolean).join('\n');
  if(reference.kind==='rule'){
    const linked=librarySections(config,policy).filter(s=>s.entry.rules.includes(reference.id));
    if(!linked.some(s=>s.body.includes(excerpt))){
      const builtins=librarySections(factoryRagConfig(),policy).filter(s=>s.entry.rules.includes(reference.id));
      if(linked.length!==builtins.length||!builtins.every(base=>linked.some(s=>sectionKey(s)===sectionKey(base)&&s.body===base.body)))return null;
    }
  }
  return {id:reference.kind+':'+reference.id,kind:reference.kind,locator:reference.id,revision:item.version||SEMANTIC_VERSION,excerpt};
}
