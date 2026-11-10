import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ruleEvidenceOptions, answerRule} from '../server/agent/rule-answer.js';
import {businessDefaults} from '../server/ask/default-settings.js';
import {DEFAULT_POLICY} from '../server/ask/policy.js';
import {providerConfig, publicConfig} from '../server/ask/provider.js';
import {ruleEmbedding} from '../server/ask/rule-embeddings.js';
import {knowledgeInventory, rankRuleCandidates, ruleChunking, ruleChunks, ruleRanking, selectRulePassages, verifyRuleResult} from '../server/ask/rule-knowledge.js';
import {prepareRuleIndex} from '../server/ask/rule-vector-index.js';
import {runtimeStore} from '../server/ask/runtime-store.js';

const path = file => new URL('../'+file,import.meta.url);
const read = file => JSON.parse(readFileSync(path(file),'utf8'));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reportFile = phase => 'evidence/rule-tuning-'+phase+'.json';
const phase = process.argv[2];
if (!['select','answers','confirm','repeat','context'].includes(phase)) throw new Error('使用 select、answers、confirm、repeat 调参题ID 或 context。除 select 外均调用真实回答模型。');

// Preassigned by family and type before looking at the held-back questions or rankings.
const calibration = ['R21','R22','R23','R24','R28'];
const confirmation = ['R25','R26','R27','R29','R30'];
const layouts = [{size:400,overlap:60},{size:160,overlap:0},{size:160,overlap:24},{size:100,overlap:0},{size:100,overlap:15}];
const cutoffs = [1,2,3,4,5];
const baseline = {...layouts[0],topK:3};
const strategy = 'Keep every tuning question fully covered by the baseline. Maximize fully covered questions, then covered anchors, then minimize K, indexed chunks and exposed source characters.';
const original = read('evidence/rule-retrieval-hybrid-dev.json');
const caseText = readFileSync(path('data/eval/drafts/rule-retrieval-cases.jsonl'),'utf8').replaceAll('\r\n','\n').trim();
const caseSetSha256 = createHash('sha256').update(caseText).digest('hex');
if (caseSetSha256!==original.caseSetSha256) throw new Error('探索题与 4.3 冻结版本不同。');
const all = caseText.split('\n').map(line=>JSON.parse(line));
const anchors = read('data/eval/drafts/rule-evidence-anchors.json');
const group = c => ['development','supplement'].includes(c.split)?c.split:calibration.includes(c.id)?'calibration':confirmation.includes(c.id)?'confirmation':null;
const tuneCases = all.filter(c=>['development','calibration'].includes(group(c)));
const checkCases = all.filter(c=>group(c)==='confirmation');
const supplement = phase==='context' ? read('data/eval/drafts/rule-context-probes.json').map(c=>{
  if (all.some(other=>other.id===c.id||other.family===c.family)) throw new Error('补充题与原问法族重叠 '+c.id);
  anchors[c.id]=c.anchors;
  return {...c,split:'supplement',required:Object.keys(c.anchors)};
}) : [];
if (new Set(all.map(c=>c.id)).size!==all.length || all.some(c=>!group(c) || all.some(d=>d.family===c.family&&group(c)!==group(d))) ||
    [calibration,confirmation].some(ids=>new Set(all.filter(c=>ids.includes(c.id)).map(c=>c.type)).size!==5)) {
  throw new Error('问法族或留出分组与记录不符。');
}
const layoutKey = c => c.size+'/'+c.overlap;
const locator = h => h.doc+'#'+h.section;
const configKey = c => layoutKey(c)+'@'+c.topK;
const round = n=>Math.round(n*100)/100;
const p95 = values => values.length ? round([...values].sort((a,b)=>a-b)[Math.ceil(values.length*0.95)-1]) : null;
const corpus = ruleChunks(DEFAULT_POLICY,undefined,baseline);
const corpusSha256 = hash([knowledgeInventory(),corpus.map(c=>[c.id,c.fingerprint])]);
const protocol = {caseSetSha256,corpusSha256,model:ruleEmbedding,channelK:ruleRanking.channelK,rrfConstant:ruleRanking.rrfConstant,
  baseline,layouts,cutoffs,calibration,confirmation,strategy,tuningAnchorsSha256:hash(tuneCases.map(c=>[c.id,anchors[c.id]]))};

function validateAnchors(cases) {
  const bodies=new Map(corpus.map(c=>[locator(c.section),c.body]));
  for(const c of cases) {
    const labels=anchors[c.id];
    if (!labels || hash(Object.keys(labels).sort())!==hash([...c.required].sort()) ||
        Object.entries(labels).some(([key,quotes])=>!quotes.length || quotes.some(q=>!q || !bodies.get(key)?.includes(q)))) {
      throw new Error('必要原句与冻结的章节不符 '+c.id);
    }
  }
}

async function rankLayout(cases, layout, dir) {
  const chunking={size:layout.size,overlap:layout.overlap};
  const chunks=ruleChunks(DEFAULT_POLICY,undefined,chunking);
  const indexPath=join(dir,layout.size+'-'+layout.overlap+'.sqlite');
  await prepareRuleIndex(chunks,indexPath);
  const options={chunking,indexPath};
  await rankRuleCandidates('规则口径',options); // Warm up before measuring on the same CPU.
  const ranks=new Map(), timings=[];
  for (const c of cases) {
    const started=performance.now();
    const {hybrid}=await rankRuleCandidates(c.question,options);
    timings.push(performance.now()-started);
    ranks.set(c.id,hybrid);
    if (c.split==='development' && layoutKey(layout)===layoutKey(baseline)) {
      const frozen=original.rows.find(r=>r.id===c.id).candidates;
      if (hash(hybrid.map(h=>[locator(h),h.start,h.end,h.hash,h.keywordRank,h.vectorRank]))!==
          hash(frozen.map(h=>[h.locator,h.start,h.end,h.revision,h.keywordRank,h.vectorRank]))) throw new Error('4.3 基线排序改变 '+c.id);
    }
  }
  return {chunks:chunks.length,ranks,retrievalP95Ms:p95(timings)};
}

function missingEvidence(id, units) {
  return Object.entries(anchors[id]).flatMap(([key,quotes])=>quotes.filter(quote=>
    !units.some(u=>u.sources.some(s=>s.locator===key) && u.statement.includes(quote))));
}
function inspect(c, hits) {
  const units=ruleEvidenceOptions({passages:hits,authorities:[]});
  return {id:c.id,split:group(c),required:c.required.length,anchors:Object.values(anchors[c.id]).flat().length,
    missingSections:c.required.filter(key=>!hits.some(h=>locator(h)===key)),missingAnchors:missingEvidence(c.id,units),
    contextChars:units.reduce((sum,u)=>sum+u.statement.length,0),passages:hits.map(h=>h.id)};
}
function summarize(rows) {
  const positive=rows.filter(r=>r.required);
  const sum=fn=>positive.reduce((s,r)=>s+fn(r),0);
  return {questions:rows.length,withEvidence:positive.length,withoutEvidence:rows.length-positive.length,
    allSections:positive.filter(r=>!r.missingSections.length).length,allAnchors:positive.filter(r=>!r.missingAnchors.length).length,
    foundAnchors:sum(r=>r.anchors-r.missingAnchors.length),totalAnchors:sum(r=>r.anchors),
    meanContextChars:round(rows.reduce((s,r)=>s+r.contextChars,0)/rows.length)};
}
const byGroup = (rows,fn) => Object.fromEntries([...new Set(rows.map(r=>r.split))].map(g=>[g,fn(rows.filter(r=>r.split===g))]));
function save(report) {
  writeFileSync(path(reportFile(phase)),JSON.stringify(report,null,2)+'\n');
  console.log(reportFile(phase),JSON.stringify({baseline,selected:report.selected,summary:report.summary}));
}

async function select(dir) {
  const experiments=[];
  for (const layout of layouts) {
    const data=await rankLayout(tuneCases,layout,dir);
    for (const topK of cutoffs) {
      const rows=tuneCases.map(c=>inspect(c,data.ranks.get(c.id).slice(0,topK)));
      experiments.push({config:{...layout,topK},chunks:data.chunks,retrievalP95Ms:data.retrievalP95Ms,
        scores:summarize(rows),groups:byGroup(rows,summarize),rows});
    }
  }
  const before=experiments.find(e=>configKey(e.config)===configKey(baseline));
  const protectedIds=new Set(before.rows.filter(r=>r.required&&!r.missingAnchors.length).map(r=>r.id));
  const eligible=experiments.filter(e=>!e.rows.some(r=>protectedIds.has(r.id)&&r.missingAnchors.length));
  eligible.sort((a,b)=>b.scores.allAnchors-a.scores.allAnchors || b.scores.foundAnchors-a.scores.foundAnchors ||
    a.config.topK-b.config.topK || a.chunks-b.chunks || a.scores.meanContextChars-b.scores.meanContextChars);
  const winner=eligible[0];
  const grid=experiments.map(({rows,...e})=>({...e,lostBaselineCases:rows.filter(r=>protectedIds.has(r.id)&&r.missingAnchors.length).map(r=>r.id)}));
  const selected=winner.config;
  save({protocol,selected,selectionId:hash([protocol,selected]),summary:{before:before.groups,after:winner.groups},grid,
    cases:tuneCases.map((c,i)=>({id:c.id,question:c.question,before:before.rows[i],after:winner.rows[i]}))});
}

async function replayAnswer(c, passages, config, defaults, chunking) {
  const usage={requests:0,promptTokens:0,completionTokens:0};
  const started=performance.now();
  try {
    const result=await answerRule({question:c.question,topic:c.question,retrieved:{passages,authorities:[]},config,
      signal:AbortSignal.timeout(45000),fetchImpl:async(url,init)=>{
        const response=await fetch(url,init);
        usage.requests++;
        if(response.ok) {
          const payload=await response.clone().json();
          usage.promptTokens+=payload.usage?.prompt_tokens||0;
          usage.completionTokens+=payload.usage?.completion_tokens||0;
        }
        return response;
      }});
    verifyRuleResult(result,DEFAULT_POLICY,defaults,chunking);
    const units=result.claims.map(claim=>({statement:claim.statement,sources:result.sources.filter(s=>claim.sourceIds.includes(s.id))}));
    return {claims:units.map(u=>({text:u.statement,citations:u.sources.map(s=>s.id)})),uncovered:result.uncovered,
      missingAnchors:missingEvidence(c.id,units),verifiedClaims:result.claims.length,durationMs:round(performance.now()-started),usage};
  } catch (error) {
    return {error:error.code||error.name,durationMs:round(performance.now()-started),usage};
  }
}
function answerStats(rows, side) {
  const valid=rows.filter(r=>!r[side].error), positive=valid.filter(r=>r.required), absent=valid.filter(r=>!r.required);
  const calls=valid.filter(r=>side==='before'||!r.reusedAnswer);
  return {questions:rows.length,technicalErrors:rows.length-valid.length,withEvidence:positive.length,
    answersWithAllAnchors:positive.filter(r=>!r[side].missingAnchors.length).length,
    verifiedClaims:valid.reduce((s,r)=>s+r[side].verifiedClaims,0),withoutEvidence:absent.length,
    absenceWithGap:absent.filter(r=>r[side].uncovered.length).length,absenceWithNoClaims:absent.filter(r=>!r[side].claims.length).length,
    measuredCalls:calls.length,answerP95Ms:p95(calls.map(r=>r[side].durationMs))};
}
async function compare(dir, cases) {
  const lock=read(reportFile('select'));
  const {selected,selectionId}=lock;
  if (hash([protocol,selected])!==selectionId) throw new Error('选型、语料或调参标注已变化，请重新建立对照。');
  if (phase==='context' && (layoutKey(selected)!==layoutKey(ruleChunking) ||
      selected.topK!==ruleRanking.topK || baseline.topK!==ruleRanking.baseK)) {
    throw new Error('工作台切片或上下文上限与锁定对照不符。');
  }
  const store=runtimeStore(), config=providerConfig(process.env,store), defaults=businessDefaults(store);
  if(!publicConfig(config).realModel) throw new Error('需要已配置的真实回答模型。');
  const baseData=await rankLayout(cases,baseline,dir);
  const data=layoutKey(baseline)===layoutKey(selected)?baseData:await rankLayout(cases,selected,dir);
  if (phase==='repeat') {
    const c=cases[0],trials=[];
    for (let i=0;i<4;i++) {
      const trial={};
      for (const side of i%2?['after','before']:['before','after']) {
        const chosen=side==='before'?baseline:selected;
        const hits=(side==='before'?baseData:data).ranks.get(c.id).slice(0,chosen.topK);
        trial[side]=await replayAnswer(c,hits,config,defaults,chosen);
      }
      trials.push(trial);
    }
    save({selectionId,selected,baseline,caseSetSha256,corpusSha256,answerModel:config.model,id:c.id,question:c.question,trials,
      summary:Object.fromEntries(['before','after'].map(side=>[side,{trials:trials.length,
        withGap:trials.filter(t=>t[side].uncovered?.length).length,errors:trials.filter(t=>t[side].error).length}]))});
    return;
  }
  const rows=[];
  for (let i=0;i<cases.length;i+=2) {
    const batch=await Promise.all(cases.slice(i,i+2).map(async c=>{
      const oldHits=baseData.ranks.get(c.id).slice(0,baseline.topK),ranked=data.ranks.get(c.id);
      const {passages:newHits,expansionReference}=phase==='context' ? selectRulePassages(ranked) : {passages:ranked.slice(0,selected.topK)};
      const reusedAnswer=hash(oldHits.map(h=>h.id))===hash(newHits.map(h=>h.id));
      const before=await replayAnswer(c,oldHits,config,defaults,baseline);
      const after=reusedAnswer && !before.error ? before : await replayAnswer(c,newHits,config,defaults,selected);
      return {id:c.id,question:c.question,split:group(c),required:c.required.length,expansionReference,reusedAnswer:reusedAnswer&&!before.error,
        retrieval:{before:inspect(c,oldHits),after:inspect(c,newHits)},before,after};
    }));
    rows.push(...batch);
  }
  const summary=byGroup(rows,subset=>Object.fromEntries(['before','after'].map(side=>[side,{
    retrieval:summarize(subset.map(r=>r.retrieval[side])),answer:answerStats(subset,side),
  }])));
  const contextPolicy=phase==='context'?{ranking:ruleRanking,chunking:ruleChunking,selectionCodeSha256:hash(selectRulePassages.toString()),
    supplementSha256:hash(supplement),expanded:rows.filter(r=>r.expansionReference).map(r=>r.id)}:undefined;
  save({selectionId,selected,contextPolicy,caseSetSha256,corpusSha256,anchorsSha256:hash(cases.map(c=>[c.id,anchors[c.id]])),
    answerModel:config.model,baseline,retrievalP95Ms:{before:baseData.retrievalP95Ms,after:data.retrievalP95Ms},summary,rows});
}

const cases=phase==='context'?[...all,...supplement]:phase==='confirm'?checkCases:phase==='repeat'?tuneCases.filter(c=>c.id===process.argv[3]):tuneCases;
if(!cases.length) throw new Error('复测须指定一条调参组的题号。');
validateAnchors(cases);
const dir=mkdtempSync(join(tmpdir(),'rule-tuning-'));
try {
  if(phase==='select') await select(dir);
  else await compare(dir,cases);
} finally {
  for (const item of readdirSync(dir)) unlinkSync(join(dir,item));
  rmdirSync(dir);
}
