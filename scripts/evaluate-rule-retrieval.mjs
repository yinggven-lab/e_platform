import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {retrieveKnowledge} from '../server/ask/retrieval.js';
import {DEFAULT_POLICY} from '../server/ask/policy.js';
import {knowledgeInventory, rankRuleCandidates, ruleRanking} from '../server/ask/rule-knowledge.js';
import {ruleEmbedding} from '../server/ask/rule-embeddings.js';

const casesText = readFileSync(new URL('../data/eval/drafts/rule-retrieval-cases.jsonl', import.meta.url), 'utf8').replaceAll('\r\n','\n').trim();
const cases = casesText.split('\n').map(line => JSON.parse(line));
const families=new Map();
const ids=new Set();
for(const c of cases){
  if(ids.has(c.id)||!c.family||!c.supported||!c.notEstablished||!['development','holdout'].includes(c.split))
    throw new Error('案例缺少标注或编号重复：'+c.id);
  if(families.has(c.family)&&families.get(c.family)!==c.split)throw new Error('同一问法族横跨两组：'+c.family);
  ids.add(c.id);families.set(c.family,c.split);
}
const method = process.argv[2] || 'baseline';
const split = process.argv[3] || 'development';
if(method==='inventory'){
  console.log(JSON.stringify(knowledgeInventory(),null,2));
  process.exit(0);
}
if (!['baseline','rules','compare'].includes(method) || !['development','holdout','all'].includes(split)) {
  throw new Error('用法：node scripts/evaluate-rule-retrieval.mjs baseline|rules|compare development|holdout|all');
}
const selected = cases.filter(c => split === 'all' || c.split === split);
const caseSetSha256 = createHash('sha256').update(casesText).digest('hex');
const locator = h => h.doc+'#'+h.section;
const missingFrom = (required,hits) => required.filter(key => !hits.includes(key));

function summarize(rows) {
  const answerable = rows.filter(r => r.required.length);
  const required = answerable.reduce((n,r) => n+r.required.length,0);
  const missing = answerable.reduce((n,r) => n+r.missing.length,0);
  return {questions:rows.length,withEvidence:answerable.length,requiredSections:required,retrievedSections:required-missing,
    allRequiredFound:answerable.filter(r => !r.missing.length).length,withoutEvidence:rows.length-answerable.length};
}

// Compare the same original questions, with no reference ID or topic supplied by the planner.
const rows = [];
if (method === 'compare') {
  const channels = ['keyword','vector','hybrid'];
  const cutoffs = [...new Set([1,3,ruleRanking.topK,5])].sort((a,b)=>a-b);
  for (const c of selected) {
    const ranks = await rankRuleCandidates(c.question);
    const candidates = ranks.hybrid.map((h,i) => ({
      locator:locator(h), start:h.start, end:h.end, revision:h.hash, keywordRank:h.keywordRank, vectorRank:h.vectorRank, hybridRank:i+1,
      bm25Score:h.bm25Score, cosineDistance:h.cosineDistance, rrfScore:h.rrfScore, catalogPriority:h.catalogPriority,
    }));
    rows.push({id:c.id,split:c.split,question:c.question,required:c.required,candidates});
  }
  const bySplit = Object.fromEntries([...new Set(rows.map(r=>r.split))].map(name => {
    const subset = rows.filter(r=>r.split===name);
    const stats = {};
    for (const channel of channels) {
      stats[channel] = {};
      for (const k of cutoffs) {
        const position = channel+'Rank';
        stats[channel][k] = summarize(subset.map(r=>{
          const found = r.candidates.filter(h=>h[position]!==null && h[position]<=k).map(h=>h.locator);
          return {required:r.required,missing:missingFrom(r.required,found)};
        }));
      }
    }
    return [name,stats];
  }));
  console.log(JSON.stringify({method,caseSetSha256,embedding:ruleEmbedding,ranking:ruleRanking,bySplit,rows},null,2));
} else {
  for (const c of selected) {
    const hits = method === 'baseline' ? retrieveKnowledge(c.question,{metrics:[]}) :
      (await rankRuleCandidates(c.question,{policy:DEFAULT_POLICY,keywordsOnly:true})).keyword;
    const top = hits.slice(0,3).map(h=>({locator:locator(h),revision:h.hash}));
    rows.push({...c,hits:top,missing:missingFrom(c.required,top.map(h=>h.locator))});
  }
  const bySplit = Object.fromEntries([...new Set(rows.map(r=>r.split))].map(name=>[name,summarize(rows.filter(r=>r.split===name))]));
  console.log(JSON.stringify({method,topK:3,caseSetSha256,bySplit,rows},null,2));
}
