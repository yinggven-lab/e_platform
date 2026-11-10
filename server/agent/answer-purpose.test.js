import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { ruleInterpret } from '../ask/intent.js';
import { mockExecutionDraft as mockDraft } from './planner.js';
import { planned, queryDraft, response } from './test-helpers.js';
import { requestCoverageIssues } from './request-coverage.js';
import { explicitAnswerIntent } from '../../shared/answer-presentation.js';

test('the same metric and filters retain three distinct purposes in the offline plan',()=>{
  for(const [metric,domain,tool] of [['销售额','sales','query_database'],['履约率','operations','analyze_operations'],['费用率','finance','query_database'],['库存','inventory','query_database']]){
    for(const [suffix,expected] of [['是多少','result'],['变化如何','performance'],['为什么下降','attribution']]){
      const question='华北'+metric+suffix,d=mockDraft({question}),[c]=d.understanding.tasks[0].calls,p=c.input.plan;
      assert.equal(c.tool,tool,question);assert.equal(p.domain,domain,question);
      assert.equal(p.filters.region,'华北');assert.equal(p.issue,'',question);
      assert.equal(p.analysis?.focus||(p.intent==='query'?'result':p.intent),expected,question);
      assert.deepEqual(requestCoverageIssues(question,d),[]);
    }
  }
});

test('an independent requested comparison cannot be reduced to a number or changed into a cause',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const question='上月华北销量变化如何',p=ruleInterpret(question);
  const config={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
  for(const incorrect of ['query','attribution']){
    let calls=0;
    const decision=await planned({question},{store,config,fetchImpl:async()=>{
      const draft=queryDraft({...p,intent:++calls===1?incorrect:'performance'},question);return response(draft);
    }});
    assert.equal(calls,2);assert.deepEqual(decision.errors,[]);assert.equal(decision.plan.tasks[0].draft.calls[0].input.plan.intent,'performance');
  }
});

test('a changed scope retains the purpose; a new direct question can narrow it back to a number',()=>{
  for(const question of ['上月华南销量变化如何','上月华南履约情况如何']){
    const prior=ruleInterpret(question);
    const focus=p=>p.analysis?.focus||(p.intent==='query'?'result':p.intent);
    const next=ruleInterpret('改为华北',prior);
    assert.equal(focus(next),'performance');assert.equal(next.filters.region,'华北');
    const scalar=ruleInterpret('具体是多少',next);
    assert.equal(focus(scalar),'result');assert.equal(scalar.issue,'');
  }
});

test('an excluded diagnosis or a stated calculation method does not change the requested purpose',()=>{
  assert.equal(explicitAnswerIntent('不要分析原因，只看销量变化'),'performance');
  assert.equal(explicitAnswerIntent('按标准成本口径，为什么毛利率下降'),'attribution');
  assert.equal(explicitAnswerIntent('毛利率变化主要来自哪些商品'),'attribution');
});
