import test from 'node:test';
import assert from 'node:assert/strict';
import { comparisonCorrections, explicitComparisonClaims } from './comparison-claims.js';
import { validDraft, mockExecutionDraft as mockDraft } from './planner.js';

const observed = {metric:'sales_amount',scope:{start:'2026-10-01',end:'2026-10-28',region:'华东'},comparisonPeriod:{start:'2026-09-03',end:'2026-09-30'},current:96,previous:100,direction:'down'};

test('a contradictory premise is matched to the checked metric and an original quote',()=>{
  const question='本月华东销售额涨了，为什么毛利额降了？是促销还是采购涨价？';
  const draft=mockDraft({question}),task=draft.understanding.tasks[0];
  assert.equal(validDraft(draft),true);
  assert.deepEqual(comparisonCorrections(task,[observed]),[{metric:'sales_amount',direction:'up',basis:'preceding_period',quote:'销售额涨了',actualDirection:'down'}]);
  assert.deepEqual(comparisonCorrections({request:question},[observed]),comparisonCorrections(task,[observed]));
  assert.deepEqual(comparisonCorrections(task,[{...observed,direction:'up',current:102}]),[]);
  assert.deepEqual(comparisonCorrections(task,[{...observed,comparisonPeriod:null}]),[]);
  assert.deepEqual(comparisonCorrections(task,[{...observed,previous:null}]),[]);
});

test('questions, conditions and other comparison bases do not create a false contradiction, even with an incomplete planner quote',()=>{
  const claim={metric:'sales_amount',quote:'销售额上涨',direction:'up',basis:'preceding_period'};
  for(const request of ['本月销售额上涨了吗？','本月销售额上涨？','本月销售额是否上涨？','如果销售额上涨，毛利会怎样？','我听说销售额上涨','销售额上涨是同比数据，毛利环比呢？','去年销售额上涨','本月销售额上涨还是下跌？','销售额未上涨']){
    assert.deepEqual(comparisonCorrections({request,comparisonClaims:[claim]},[observed]),[],request);
    assert.deepEqual(explicitComparisonClaims(request),[],request);
  }
  assert.deepEqual(comparisonCorrections({request:'销售额上涨',comparisonClaims:[{...claim,basis:'other'}]},[observed]),[]);
  for(const request of ['华南销售额上涨','上月销售额上涨','不含税销售额上涨']){
    assert.deepEqual(comparisonCorrections({request},[observed]),[],request);
  }
});

test('volume, revenue, profit and margin rate stay distinct',()=>{
  const request='销量上涨，净销售收入下降，毛利率上涨，毛利额下降';
  const claims=explicitComparisonClaims(request);
  assert.deepEqual(claims.map(c=>c.metric),['sales_qty','net_revenue','gross_margin','gross_profit']);
  const task={request,comparisonClaims:claims},rate={...observed,metric:'gross_margin'};
  assert.deepEqual(comparisonCorrections(task,[observed,rate]).map(c=>c.metric),['gross_margin']);
  assert.deepEqual(comparisonCorrections({request:'销售量上涨',comparisonClaims:[{...claims[1],metric:'sales_amount',quote:'销售量上涨'}]},[observed]),[]);
  assert.deepEqual(comparisonCorrections({request:'华东销售涨了',comparisonClaims:[{metric:'sales_amount',direction:'up',basis:'preceding_period',quote:'销售涨了'}]},[observed]),[]);
});
