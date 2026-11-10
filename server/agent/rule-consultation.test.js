import assert from 'node:assert/strict';
import test from 'node:test';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from './runner.js';
import {executeTool} from '../tools/index.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {businessDefaults} from '../ask/default-settings.js';
import {knowledgeInventory, rankRuleCandidates, selectRulePassages, splitRuleBody, verifyRuleResult} from '../ask/rule-knowledge.js';
import {answerRule} from './rule-answer.js';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {mockDraft} from './planner.js';
import {saveCase} from '../ask/case-library.js';
import {startEvaluation} from '../ask/evaluation.js';

function setup(t){
  const store=new RuntimeStore(':memory:');
  t.after(()=>store.close());
  return store;
}
const mock={provider:'mock'};
const customer='给老客户留的货还能卖给别人吗？';
const approval='谁有权批准解除占用并转售？';
const model={provider:'openai-compatible',model:'rule-test',key:'fixture',baseURL:'https://fixture.invalid'};
const completion=value=>Response.json({choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value)}}]});

test('offline cross-domain questions publish both the queried amount and its retrieved definition with separate evidence',async t=>{
  const run=await executeRun({question:'上月华东销售额是多少；含税销售额怎么计算？'},{store:setup(t),config:mock,observeSql:true});
  assert.equal(run.status,'SUCCESS');
  assert.match(run.finalReply,/2,493,742\.66/);assert.match(run.finalReply,/含税售后折让/);
  const query=run.steps.find(s=>s.name==='query_database'),rule=run.steps.find(s=>s.name==='retrieve_rules');
  assert.ok(query&&rule);assert.notEqual(query.taskId,rule.taskId);
  const answers=run.presentation.answer.details.map(d=>d.answer);
  assert.ok(answers.some(a=>a.queryEvidence?.length));
  assert.ok(answers.some(a=>a.ruleEvidence?.sources.length));
});

test('catalogue covers current chapters; hybrid candidates respect the workspace and supplied reference',async t=>{
  const store=setup(t),inventory=knowledgeInventory();
  assert.equal(new Set(inventory.map(s=>s.locator)).size,41);
  const {hybrid:top}=await rankRuleCandidates(customer);
  assert.equal(top[0].section,'订单占用与未占用合格库存');
  const restricted={...DEFAULT_POLICY,groups:['fulfillment'],regions:['华东']};
  const rows=await executeTool('retrieve_rules',{question:'履约率如何计算？',topic:'履约率',reference:{kind:'metric',id:'fulfillment'}},{store,policy:restricted});
  assert.ok(rows.passages.some(s=>s.section==='履约率'&&s.exact));
  assert.ok(rows.passages.every(p=>inventory.find(i=>i.locator===p.doc+'#'+p.section).groups.every(g=>restricted.groups.includes(g))));
  assert.ok(rows.passages.every(p=>inventory.find(i=>i.locator===p.doc+'#'+p.section).metrics.includes('fulfillment')));
  assert.ok(rows.passages.every(p=>p.vectorRank!==null && p.cosineDistance!==null));
  await assert.rejects(executeTool('retrieve_rules',{question:'ABC 分类',topic:'ABC',reference:{kind:'rule',id:'abc'}},{store,policy:restricted}),e=>e.code==='ACCESS_DENIED');
});

test('a paraphrase brings vector-only evidence into the normal tool output and preserves its original words', async t=>{
  const store=setup(t), question='账面上这批货能熬多少天才见底？';
  const out=await executeTool('retrieve_rules',{question,topic:question},{store});
  const hit=out.passages.find(p=>p.section==='库存覆盖天数');
  assert.equal(out.retrieval.method,'rrf');
  assert.ok(hit && hit.keywordRank===null && hit.vectorRank>0);
  assert.equal(hit.rrfScore,1/(out.retrieval.rrfConstant+hit.vectorRank));
  assert.ok(hit.excerpt.includes(hit.text));
  assert.equal(new Set(out.passages.map(p=>p.id)).size,out.passages.length);
});

test('the normal rule tool can supply both clauses of a compound question without a planner reference',async t=>{
  const question='费用率里用哪种收入？月还没结束怎么和前期比？';
  const out=await executeTool('retrieve_rules',{question,topic:question},{store:setup(t)});
  const expense=out.passages.filter(p=>p.doc==='metric_expense_ratio.md');
  assert.ok(expense.some(p=>p.section==='定义'&&p.text.includes('销售收入为不含税收入')));
  assert.ok(expense.some(p=>p.section==='期间比较'&&p.text.includes('未满整月时只给本期累计')));
  assert.equal(out.retrieval.expansionReference,'metric:expense_ratio');
  assert.equal(out.retrieval.returnedK,out.passages.length);
  assert.equal(out.retrieval.returnedK,4);
});

test('overlapping windows cannot masquerade as two sections to admit a fourth source',()=>{
  const hit=(section,catalogRefs)=>({doc:'scope.md',section,catalogRefs});
  const one=hit('公式',['metric:sales']),same={...one},other=hit('库存',['metric:stock']),extra=hit('期间',['metric:sales']);
  const ranked=[one,same,other,extra];
  assert.equal(selectRulePassages(ranked).passages.length,3);
  assert.equal(selectRulePassages(ranked,{kind:'metric',id:'sales'}).passages.length,4);
  assert.equal(selectRulePassages([...ranked.slice(0,3),same],{kind:'metric',id:'sales'}).passages.length,3);
});

test('short clauses stay whole; long clauses overlap with no lost text and citations retain original offsets',()=>{
  assert.deepEqual(splitRuleBody('定义。条件。'),[{start:0,end:6,text:'定义。条件。'}]);
  const body=Array.from({length:18},(_,i)=>'第'+i+'款，'+'适用条件'.repeat(9)+'。').join('');
  const slices=splitRuleBody(body);
  assert.ok(slices.length>1);
  assert.equal(slices[0].start,0);assert.equal(slices.at(-1).end,body.length);
  for(const [i,s] of slices.entries()){
    assert.equal(s.text,body.slice(s.start,s.end));assert.ok(s.text.length<=400);
    if(i){assert.ok(s.start<slices[i-1].end);assert.ok(s.end>slices[i-1].end);assert.equal(body[s.start-1],'。');}
  }
});

test('a rule turn publishes cited clauses with no warehouse SQL and rejects tampered source material',async t=>{
  const store=setup(t);
  const run=await executeRun({question:customer,source:'api'},{store,config:mock,observeSql:true});
  assert.equal(run.plan?.route,'rule-consultation');assert.equal(run.status,'PARTIAL');assert.deepEqual(run.sqlCounts,{ok:0,failed:0});
  const evidence=run.presentation.answer.ruleEvidence;
  assert.ok(evidence.claims.length && evidence.uncovered.length);
  assert.ok(evidence.claims.every(c=>c.sourceIds.every(id=>evidence.sources.some(s=>s.id===id&&s.excerpt.includes(c.statement)))));
  assert.deepEqual(store.get('agent_runs',run.id).presentation.answer.ruleEvidence,evidence);
  const fake=structuredClone(evidence);
  fake.sources[0].excerpt+='区域经理可直接批准转售。';fake.claims[0].statement='区域经理可直接批准转售。';
  assert.throws(()=>verifyRuleResult(fake,DEFAULT_POLICY,businessDefaults(store)),e=>e.code==='INVALID_RESULT');
  const dangling=structuredClone(evidence);dangling.claims[0].sourceIds=['unused'];
  assert.throws(()=>verifyRuleResult(dangling,DEFAULT_POLICY,businessDefaults(store)),e=>e.code==='INVALID_RESULT');
});

test('a source about an external policy cannot settle an authorization question; fabricated citations never become an answer',async t=>{
  const store=setup(t),args={question:approval,topic:'订单占用',reference:{kind:'rule',id:'inventory-reservation'}};
  const retrieved=await executeTool('retrieve_rules',args,{store});
  const nativeModel={...model,baseURL:'https://api.deepseek.com',model:'deepseek-flash'};
  const result=await answerRule({...args,retrieved,config:nativeModel,fetchImpl:async(_url,init)=>{
    const request=JSON.parse(init.body);
    assert.deepEqual(request.thinking,{type:'disabled'});
    const input=JSON.parse(request.messages[1].content);
    return completion({ids:[input.passages.find(p=>p.scopeNote).id],uncovered:[]});
  }});
  assert.ok(result.uncovered.includes(approval));
  await assert.rejects(answerRule({...args,retrieved,config:model,fetchImpl:()=>completion({ids:['guessed'],uncovered:[]})}),e=>e.code==='INVALID_RESULT');
});

test('knowledge read and JSON failures are technical notices and cannot masquerade as absent policy',async t=>{
  const store=setup(t);
  const error=await executeRun({question:customer},{store,config:mock,observeSql:true,executeTool:(id,args,ctx)=>{
    if(id==='retrieve_rules')throw Object.assign(new Error('读取失败'),{code:'KNOWLEDGE_UNAVAILABLE'});
    return executeTool(id,args,ctx);
  }});
  assert.equal(error.finalReply,'');assert.deepEqual(error.noticeCodes,['KNOWLEDGE_UNAVAILABLE']);
  const bad=await executeRun({question:customer},{store,config:model,fetchImpl:(_url,init)=>{
    const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    return completion(input.schema ? mockDraft({question:customer}) : '{');
  }});
  assert.equal(bad.finalReply,'');assert.deepEqual(bad.noticeCodes,['JSON_PARSE_FAILED']);
});

test('draft evaluation replays the same rule task and retains its exact evidence',async t=>{
  const store=setup(t);
  const problem=saveCase(store,{name:'核对规则引用',question:'订单占用怎么计算？',category:'指标口径与比较',
    expectedBehavior:'rule',requiredCapabilities:['retrieve_rules'],forbiddenCapabilities:['query_database'],note:'工程隔离试跑'});
  const batch=await startEvaluation({store,config:mock,promptId:store.selectPrompt().id,caseIds:[problem.id],suite:'draft',trialRevision:problem.revision}).promise;
  const row=batch.results[0],run=store.get('agent_runs',row.runId);
  assert.equal(row.status,'PASS',row.reason);
  assert.equal(row.planningVersions[0].contract,PLANNING_CONTRACT_VERSION);
  assert.ok(run.presentation.answer.ruleEvidence.claims.length);
});
