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

test('two semantic rules from the same section cannot admit a fourth source by themselves',()=>{
  const hit=(section,catalogRefs)=>({doc:'scope.md',section,catalogRefs});
  const one=hit('公式',['metric:sales']),same={...one},other=hit('库存',['metric:stock']),extra=hit('期间',['metric:sales']);
  const ranked=[one,same,other,extra];
  assert.equal(selectRulePassages(ranked).passages.length,3);
  assert.equal(selectRulePassages(ranked,{kind:'metric',id:'sales'}).passages.length,4);
  assert.equal(selectRulePassages([...ranked.slice(0,3),same],{kind:'metric',id:'sales'}).passages.length,3);
});

test('topic boundaries preserve complete rules, common conditions and exact source offsets',()=>{
  const longRule='适用条件'.repeat(120)+'。';
  const qualified=longRule+'\r\n\r\n但库存冻结时除外。';
  const named='### 库存\n#### 放行\n'+qualified+'\n\n#### 复核\n先核对订单。\n\n### 到货\n📦 签收后确认。';
  const pieces=splitRuleBody(named);
  assert.deepEqual(pieces.map(s=>[s.topic,s.text]),[['库存 › 放行',qualified],['库存 › 复核','先核对订单。'],['到货','📦 签收后确认。']]);
  assert.ok(pieces.every(s=>named.slice(s.start,s.end)===s.text));
  assert.deepEqual(splitRuleBody(qualified+'\n\n单独核算费用。').map(p=>p.text),[qualified,'单独核算费用。']);
  const shared='仅对已签约客户适用。\n\n### 本地\n发往本省。\n### 异地\n发往外省。';
  assert.deepEqual(splitRuleBody(shared).map(p=>p.text),[shared]);
  const list='发货须满足：\n\n- 有订单\n- 已付款\n\n否则暂缓发货。';
  assert.deepEqual(splitRuleBody(list).map(p=>p.text),[list]);
  const clauses='第一条 以签收为准。\r\n第二条 成本按批次计算。第三条 但成本缺失时待复核。';
  assert.deepEqual(splitRuleBody(clauses).map(p=>p.text),['第一条 以签收为准。','第二条 成本按批次计算。第三条 但成本缺失时待复核。']);
  const exception='### 归还\n签收后归还。\n\n### 例外\n节假日顺延。\n\n### 发货\n验收后发货。';
  assert.deepEqual(splitRuleBody(exception).map(p=>p.text),['签收后归还。\n\n### 例外\n节假日顺延。','验收后发货。']);
});

test('a rule turn publishes cited clauses with no warehouse SQL and rejects tampered source material',async t=>{
  const store=setup(t);
  const run=await executeRun({question:customer,source:'api'},{store,config:mock,observeSql:true});
  assert.equal(run.plan?.route,'rule-consultation');assert.equal(run.status,'DEGRADED');assert.deepEqual(run.sqlCounts,{ok:0,failed:0});
  assert.match(run.finalReply,/没有明确规定/);assert.match(run.finalReply,/哪款商品/);assert.doesNotMatch(run.finalReply,/公式回答数量问题/);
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
  const {evidence:result}=await answerRule({...args,retrieved,config:nativeModel,fetchImpl:async(_url,init)=>{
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
    return completion(input.metricCatalog ? {route:'rule'} : input.schema ? mockDraft({question:customer}) : '{');
  }});
  assert.equal(bad.finalReply,'');assert.deepEqual(bad.noticeCodes,['JSON_PARSE_FAILED']);
  assert.ok(bad.steps.some(s=>s.name==='select-rule-evidence'&&s.status==='ERROR'));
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
