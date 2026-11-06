import test from 'node:test';
import assert from 'node:assert/strict';
import {executeTool} from '../tools/index.js';
import {ruleInterpret} from './intent.js';
import {RuntimeStore} from './runtime-store.js';
import {openWarehouse} from '../data/database.js';
import {presentQueryResult} from '../../shared/answer-presentation.js';
import {presentBusinessQuery} from './query-comparison.js';

test('amount lookup, performance and explanation use different facts and replayable evidence',async t=>{
  const store=new RuntimeStore(':memory:'),db=openWarehouse();
  t.after(()=>{db.close();store.close();});
  const run=async question=>{
    const plan=ruleInterpret(question);
    const result=await executeTool('query_database',{plan},{store});
    return presentQueryResult(result,plan);
  };
  const lookup=await run('本月华东销售额是多少');
  const performance=await run('本月华东销售额表现如何');
  const explanation=await run('本月华东销售额为什么下降');
  assert.equal(lookup.intent,'result');assert.equal(lookup.comparisonPeriod,undefined);
  assert.doesNotMatch(lookup.content,/前期|原因/);
  assert.equal(performance.totals.sales_amount,lookup.totals.sales_amount);
  assert.match(performance.content,/较前期下降/);assert.doesNotMatch(performance.content,/原因|主要影响/);
  const {volume,priceMix}=explanation.salesEffects;
  assert.ok(Math.abs(volume+priceMix-(lookup.totals.sales_amount-explanation.previousTotals.sales_amount))<0.01);
  assert.ok(priceMix<0 && volume>0);assert.match(explanation.content,/^含税销售额[^。]+下降[^。]+。\n\n平均每箱销售额/);
  assert.doesNotMatch(explanation.content,/促销|采购涨价/);
  const q=explanation.queryEvidence.find(q=>q.label==='前期合计');
  assert.equal(db.prepare(q.sql).get(...q.parameterSets[0]).sales_amount,explanation.previousTotals.sales_amount);
  const wrong='本月华东销售额为什么上涨',p=ruleInterpret(wrong);
  const corrected=presentBusinessQuery(await executeTool('query_database',{plan:p},{store}),p,wrong);
  assert.match(corrected.content,/^实际查到的含税销售额[^。]*下降/);
  const mixed={...p,metrics:['sales_amount','gross_profit','gross_margin'],methods:{sales_cost:'actual'}};
  const multiResult=await executeTool('query_database',{plan:mixed},{store});
  assert.ok(multiResult.salesEffects.currentQty>0);
  const scoped=presentBusinessQuery(multiResult,mixed,wrong);
  assert.doesNotMatch(scoped.content,/毛利/);
  assert.ok(scoped.definitions.some(d=>d.id==='gross_margin'),'辅助指标仍可在依据中核对');
});

test('unavailable history and month-to-date financial totals never imply a change',async t=>{
  const store=new RuntimeStore(':memory:'); t.after(()=>store.close());
  for(const question of ['2024年11月销量表现如何','本月费用率表现如何']){
    const plan=ruleInterpret(question);
    const answer=presentQueryResult(await executeTool('query_database',{plan},{store}),plan);
    assert.equal(answer.comparisonPeriod,null);assert.equal(answer.queryEvidence.length,0);
    assert.match(answer.content,/缺少可比的前期数据/);assert.doesNotMatch(answer.content,/较前期(?:上升|下降)/);
  }
});
