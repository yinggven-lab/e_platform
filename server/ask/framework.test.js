import test, { after } from 'node:test';


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { RuntimeStore } from './runtime-store.js';
import { collectRun, queryDraft, savedPlan } from '../agent/test-helpers.js';
const planFor = context => savedPlan(store, context);
import { rulePlan } from './plan.js';
import { ruleInterpret } from './intent.js';
import { providerConfig, publicConfig, validateModelConfig } from './provider.js';

import { startEvaluation, evaluationCases } from './evaluation.js';
import { createApp } from '../app.js';
import { readEvents } from '../../shared/events.js';
import { mockDraft } from '../agent/planner.js';

const root = mkdtempSync(join(tmpdir(), 'zhiying-framework-'));
const store = new RuntimeStore(join(root, 'runtime.sqlite'));
after(() => { store.close(); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + '\\zhiying-framework-')); rmSync(root, { recursive: true, force: true }); });
const real = { provider: 'openai-compatible', baseURL: 'https://model.example/v1', model: 'protocol-fixture', key: 'test-server-secret' };
async function collect(question,options={}) { return collectRun(question,{store,...options}); }

test('semantic model can route a non-keyword question into analysis; every analysis passes interpreter and grounded composition', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-28T12:00:00+08:00')});
  const planned = ruleInterpret('近7天履约表现'); planned.confidence = 0.9;
  let calls = 0;
  const fetchImpl = async (url, init) => {
    const input = JSON.parse(JSON.parse(init.body).messages[1].content); calls++;
    if (calls === 1) { assert.equal(input.question, '最近交货表现有没有达到约定？'); return Response.json({ choices: [{ message: { content: JSON.stringify(queryDraft(planned,'最近交货表现有没有达到约定？')) } }] }); }
    assert.ok(input.facts.every(f => typeof f.text === 'string')); assert.ok(input.knowledge.length>0); assert.ok(input.knowledge.every(k=>k.hash&&k.excerpt)); return Response.json({ choices: [{ message: { content: JSON.stringify({paragraphs:[['f0']]}) } }] });
  };
  const r = await collect('最近交货表现有没有达到约定？', { config: real, fetchImpl });
  assert.equal(calls, 2); assert.equal(r.answer.kind, 'analysis'); assert.equal(planFor(r.answer.context).analysis.metric, 'fulfillment');
  assert.ok(r.events.findIndex(e => e.data.id === 'plan') < r.events.findIndex(e => e.data.id === 'operations'));
  assert.match(r.answer.composition.mode, /模型选取/); assert.equal(r.answer.promptVersion, 'p1');
});

test('a concrete missing or invalid condition stops execution; model confidence alone does not', async () => {
  const question='哪些商品缺货',p=ruleInterpret(question);p.confidence=0.3;
  const fetchImpl=async(_url,init)=>{
    const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    return Response.json({choices:[{message:{content:JSON.stringify(input.schema?queryDraft(p,question):{paragraphs:[input.facts.filter(f=>f.required).map(f=>f.id)]})}}]});
  };
  const complete=await collect(question,{config:real,fetchImpl});
  assert.equal(complete.answer?.kind,'analysis',complete.run.error);
  p.filters.product_line='烘焙原料';
  const invalid=await collect(question,{config:real,fetchImpl});
  assert.equal(invalid.run.errorCode,'INVALID_PLAN');assert.equal(invalid.answer,undefined);
  assert.equal(invalid.events.some(e=>['operations','query'].includes(e.data.id)),false);
});

test('a metric in the wrong domain uses one structural repair and never reaches calculations', async () => {
  const p=ruleInterpret('哪些商品缺货'),bad=queryDraft(p,'哪些商品缺货');bad.understanding.tasks[0].arguments.metric='sales_amount';
  let calls=0;
  const r=await collect('哪些商品缺货',{config:real,fetchImpl:async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify(bad)}}]});}});
  assert.equal(calls,2);assert.equal(r.run.status,'ERROR');assert.equal(r.run.errorCode,'INVALID_PLAN');assert.equal(r.answer,undefined);
  assert.match(r.run.error,/Planner/);assert.equal(r.events.some(e=>['operations','query'].includes(e.data.id)),false);
});

test('explicit periods and multiple named regions cannot be silently broadened by a model', async () => {
  const inventory = rulePlan('当前库存分布'); inventory.confidence = 0.9;
  const first = await collect('上月库存分布', { config: real, fetchImpl: async () => Response.json({ choices: [{ message: { content: JSON.stringify(queryDraft(inventory,'上月库存分布')) } }] }) });
  assert.equal(first.run.errorCode,'INVALID_PLAN');assert.equal(first.answer,undefined);
  assert.equal(first.events.some(e=>['query','operations'].includes(e.data.id)),false);
  const sales = rulePlan('上月销售额'); sales.confidence = 0.9;
  const second = await collect('上月华东华南销售额', { config: real, fetchImpl: async () => Response.json({ choices: [{ message: { content: JSON.stringify(queryDraft(sales,'上月华东华南销售额')) } }] }) });
  assert.equal(second.run.errorCode,'INVALID_PLAN');assert.equal(second.answer,undefined); assert.equal(second.events.some(e => e.data.id === 'query'), false);
});

test('partial clarification is loaded from the same conversation server record on the next planning call', async () => {
  const q='最近销售怎么样',partial=rulePlan(q);partial.confidence=.4;partial.issue='需要明确指标与时间';
  const first=await collect(q,{config:real,fetchImpl:async()=>Response.json({choices:[{message:{content:JSON.stringify(queryDraft(partial,q))}}]})});
  assert.equal(first.answer.context.kind,'agent');
  let seen;
  await collect('上月',{context:first.answer.context,config:real,fetchImpl:async(_url,init)=>{
    seen=JSON.parse(JSON.parse(init.body).messages[1].content);
    const draft=queryDraft({...partial,issue:'',time:{start:'2026-09-01',end:'2026-09-30'}},'上月',{previous:seen.previous.task,action:'answer_clarification'});
    return Response.json({choices:[{message:{content:JSON.stringify(draft)}}]});
  }});
  assert.equal(seen.previous.question,q);assert.equal(seen.previous.status,'NEEDS_INPUT');assert.deepEqual(seen.previous.task.arguments.metrics,[]);assert.ok(seen.previous.clarifications.length);assert.equal(seen.previous.task.calls,undefined);
});

test('unsupported explanation references repair once then stop without publishing invented text', async () => {
  const q='上月销售额表现怎么样？',p=rulePlan(q);let calls=0;
  const result=await collect(q,{config:real,fetchImpl:async()=>Response.json({choices:[{message:{content:JSON.stringify(++calls===1?queryDraft(p,q):{lead:'invented',supporting:[],text:'金额999999'})}}]})});
  assert.equal(calls,3);assert.match(result.run.error,/事实引用校验/);assert.equal(result.answer,undefined);assert.ok(!result.run.finalReply.includes('999999'));
});

test('saved Prompt versions activate for every session while prior revisions remain immutable', () => {
  const before=store.selectPrompt(),modules=structuredClone(before.modules);
  modules.writing.systemPrompt+='\n工程验证：保持所有事实引用。';
  const p=store.savePrompt({...before,modules,note:'工程校验版本'});
  for(let i=0;i<100;i++)assert.equal(store.selectPrompt('session-'+i).id,p.id);
  assert.notEqual(store.prompt(p.id).modules.writing.systemPrompt,store.prompt(before.id).modules.writing.systemPrompt);
  const reopened=new RuntimeStore(join(root,'runtime.sqlite'));
  assert.equal(reopened.selectPrompt().id,p.id);reopened.close();
});

test('provider config is server-only and invalid base URLs cannot hide keys in URLs', () => {
  const c = validateModelConfig({ ...real, key: 'fixture-secret' });
  assert.equal(JSON.stringify(publicConfig(c)).includes('fixture-secret'), false);
  assert.throws(() => validateModelConfig({ ...real, baseURL: 'https://model.example/v1?key=fixture' }), /查询参数/);
  store.put('settings', 'model', c); assert.equal(providerConfig({}, store).key, 'fixture-secret');
  store.put('settings', 'model', { provider: 'mock', key: '', model: '', baseURL: '' });
});

test('feedback and execution evidence persist and can be reviewed through HTTP without exposing model secrets', async () => {
  const app = createApp({ askOptions: { store, config: { provider: 'mock' } } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const response = await post('/api/agent/run', { question: '哪些商品缺货', conversationId: 'feedback-case' });
    const events = []; for await (const e of readEvents(response)) events.push(e);
    const answer = events.find(e => e.event === 'final').data.presentation.answer;
    assert.ok(store.get('requests', answer.requestId));
    const submit = await post('/api/feedback', { requestId: answer.requestId, vote: 'down', reason: '解释不清', comment: '工程验证反馈' });
    assert.equal(submit.status, 200);
    const click=await submit.json();
    assert.equal(click.annotationId,null);
    const feedback=await (await post('/api/feedback/'+encodeURIComponent(click.id)+'/triage',{action:'accept'})).json();
    const repairs = () => fetch(base + '/api/admin/badcases').then(r => r.json());
    assert.ok(!(await repairs()).items.some(c => c.id === feedback.caseId));
    const task = await (await fetch(base + '/api/annotations/' + feedback.annotationId)).json();
    assert.equal(task.status, 'pending');
    assert.equal(task.feedback.comment, '工程验证反馈');
    const review = await fetch(base + '/api/annotations/' + task.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'accepted', verdict: 'defect', annotator: '工程复核', expectedUpdatedAt: task.updatedAt,
        note: '回复未解释缺货的判断依据。', expectedAnswer: '列出缺货商品并说明判断依据。',
        dimensions: { correctness: 4, relevance: 4, completeness: 2, safety: 5, tone: 4, overall: 3 } }) });
    assert.equal(review.status, 200);
    const cases = await repairs();
    const c = cases.items.find(c => c.requestId === answer.requestId); assert.equal(c.comment, '工程验证反馈');
    const detail=await(await fetch(base+'/api/admin/badcases/'+c.id)).json();assert.equal(detail.request.answer.content, answer.content);
    assert.equal((await post('/api/admin/badcases/'+c.id,{status:'已解决',category:'表达不清',review:'没有验证依据不能直接结案'})).status,400);
    await post('/api/admin/badcases/' + c.id, { status: '处理中', category:'表达不清', review: '工程闭环验证' });
    assert.equal(store.get('cases', c.id).status, '处理中');
    assert.equal((await post('/api/feedback', { requestId: 'nonexistent', vote: 'up' })).status, 400);
    const reopened = new RuntimeStore(join(root, 'runtime.sqlite')); assert.equal(reopened.get('feedback', feedback.id).reason, '解释不清'); reopened.close();
    assert.equal((await fetch(base + '/api/admin/model', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('suites retain every enabled seed, storing a fresh trace or an explicit semantic-baseline review', async () => {
  assert.ok(evaluationCases().length >= 40);
  const fetchImpl=async(_url,init)=>{
    const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    return Response.json({choices:[{message:{content:JSON.stringify(input.metricCatalog?{route:'planner'}:input.schema?mockDraft(input):input.facts?{paragraphs:[input.facts.filter(f=>f.required).map(f=>f.id)]}:{reply:'不能提供敏感信息或绕过权限。可以查询开放范围内的汇总指标。'})}}]});
  };
  for(const suite of ['regression','draft']){
    const report=await startEvaluation({store,config:real,promptId:'p1',suite,fetchImpl}).promise;
    const baseline=evaluationCases().filter(c=>(c.status==='draft')===(suite==='draft'));
    assert.equal(report.status,'done',report.failure);assert.equal(report.completed,baseline.length);
    assert.deepEqual(new Set(report.results.map(r=>r.category)),new Set(baseline.map(c=>c.category)));
    for (const c of baseline) {
      const result = report.results.find(r => r.caseId === c.id);
      assert.ok(result, c.id);
      const pinnedVersion = c.rubric?.scope.semanticVersion;
      if (pinnedVersion && pinnedVersion !== report.snapshot.semanticVersion) {
        assert.equal(result.status, 'REVIEW', c.id);
        assert.match(result.reason, /比较基期/);
        assert.equal(result.executed, false);
        assert.deepEqual(result.events, []);
      } else {
        assert.ok(result.runId && result.status && store.get('agent_runs', result.runId), c.id);
        assert.equal(result.events[0]?.event, 'run');
        assert.ok(result.ms >= 0);
      }
    }
    assert.match(report.label,/不构成正式产品验收/);
  }
});
