import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {collectRun,planned,response} from './test-helpers.js';
import {normalizeDraft} from './normalize-plan.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {businessDefaults} from '../ask/default-settings.js';
import {listSkills} from '../skills/registry.js';
import {mockExecutionDraft as mockDraft} from './planner.js';
import {openWarehouse} from '../data/database.js';
import {marginChoiceDraft} from './margin-choice.js';
import {salesComparisonLead,salesMeasures} from './sales-premise.js';
import {metricComparison} from '../analytics/diagnosis.js';

test('missing evidence about a proposed cause belongs in the diagnosis; real scope limitations remain pending',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const q='本月华东销售涨了，为什么毛利降了？是促销还是采购涨价？';
  const basis={field:'采购进价证据',quote:'采购涨价',reason:'缺少采购单价，采购涨价需核对采购凭证。'};
  async function plan(question,unresolved){
    const draft=mockDraft({question:q}),task=draft.understanding.tasks[0];
    task.request=question;task.unresolved=unresolved;
    for(const evidence of task.evidence)if(evidence.quote===q)evidence.quote=question;
    return normalizeDraft({draft},{input:{question},settings:{mandatoryCapabilities:['risk-check']},policy:DEFAULT_POLICY,skills:listSkills({store}),defaults:businessDefaults(store)}).tasks[0];
  }
  for(const missing of [basis,{...basis,field:'采购涨价证据',quote:'是促销还是采购涨价？'},
    {...basis,field:'promotion_evidence',quote:'促销'}, {field:'毛利指标',quote:'毛利',reason:'需确认毛利额或毛利率。'},
    {field:'销售变化口径',quote:'销售涨了',reason:'需确认指销量还是销售额。'}]){
    const task=await plan(q,[missing]);
    assert.deepEqual(task.clarifications[0].fields,['margin_metric'],JSON.stringify(task.response));
    assert.equal(task.steps.filter(s=>s.capabilityId==='query_database').length,2);
    assert.equal(task.draft.unresolved.length,0);
  }
  const actual=await plan(q.replace('毛利降','毛利率降'),[basis]);
  assert.equal(actual.disposition,'execute');assert.ok(actual.steps.some(s=>s.capabilityId==='explain_margin_change'));
  for(const [field,quote] of [['供应商','只看远山供应商'],['渠道','只看直营渠道'],['时间','指定期间'],['采购进价证据','按供应商采购涨价筛选']]){
    const task=await plan(q+quote,[basis,{field,quote,reason:'该限制尚无法核对。'}]);
    assert.equal(task.disposition,'clarify');
    assert.ok(task.clarifications[0].fields.includes(field));
    assert(!task.clarifications[0].fields.includes('margin_metric'));
  }
});

test('an ambiguous margin diagnosis publishes only the asked sales comparison, then resumes the original diagnosis for each metric',async t=>{
  const store=new RuntimeStore(':memory:'),db=openWarehouse();
  t.after(()=>{store.close();db.close();});
  const options={store,config:{provider:'mock'}},question='本月华东销售涨了，为什么毛利降了';
  const r=await collectRun(question,options);
  assert.equal(r.run.status,'NEEDS_INPUT',r.run.error);
  assert.deepEqual(r.answer.choices.map(c=>c.label),['毛利额','毛利率','两个都看']);
  assert(!r.run.steps.some(s=>s.name==='explain_margin_change'||s.type==='skill'));
  assert.match(r.answer.content,/销量[^。]+含税销售额[^。]+。\s+你想看毛利额/u);
  assert.deepEqual(r.answer.definitions.map(d=>d.id),['sales_qty','sales_amount']);
  assert.ok(r.answer.sources.some(s=>s.doc==='metric_sales_amount.md'&&s.hash));
  const [{sql,parameterSets}]=r.answer.queryEvidence;
  const [current,previous]=parameterSets.map(args=>db.prepare(sql).get(...args));
  assert.equal(current.sales_qty,8010.5);assert.equal(previous.sales_qty,7930);
  assert.ok(current.sales_amount<previous.sales_amount);
  const task=r.run.tasks[0];
  for(const [answer,focus] of [['先看金额吧','gross_profit'],['我想了解的是毛利率','gross_margin'],['两个都看','both']]){
    const confirmed=await collectRun(answer,{store,context:r.answer.context,
      config:{provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'},
      fetchImpl:async(_url,init)=>{
        const {facts}=JSON.parse(JSON.parse(init.body).messages[1].content);
        return response({summaryIds:[facts.find(f=>f.kind==='comparison').id]});
      }});
    assert.equal(confirmed.run.status,'SUCCESS',confirmed.run.error);
    const [plan]=confirmed.run.plan.tasks;
    assert.equal(plan.marginFocus,focus);assert.equal(plan.marginQuestion,question);
    assert.equal(plan.request,answer);assert.deepEqual(plan.scope,task.plan.scope);
    assert.equal(plan.salesPremiseShown,true);
    assert.ok(plan.steps.some(s=>s.capabilityId==='explain_margin_change'));
    assert.doesNotMatch(confirmed.answer.content,/7,930 箱|225\.53 万元/);
  }
  const prior={task:task.plan.draft,status:task.status,clarifications:task.plan.clarifications};
  assert.equal(marginChoiceDraft({question:'毛利率，这次只看华南',previous:prior}),null);
  assert.equal(marginChoiceDraft({question:'毛利额是多少，另外查库存',previous:prior}),null);
  const invalid=await collectRun('毛利率',{...options,conversationId:'another-session',context:r.answer.context});
  assert.equal(invalid.run.status,'NEEDS_INPUT');assert(!invalid.run.steps.some(s=>s.name==='query_database'));
});

test('sales premise uses the measured directions and only the named metrics; unavailable baselines never imply a trend',()=>{
  const ids=['sales_qty','sales_amount'],scope={region:'华南',start:'2026-09-01',end:'2026-09-30'};
  assert.deepEqual(salesMeasures('上月华南销售下滑，毛利为什么下降'),ids);
  assert.deepEqual(salesMeasures('销量增加，毛利下降'),['sales_qty']);
  assert.deepEqual(salesMeasures('不含税销售额下降，毛利减少'),[]);
  assert.deepEqual(salesMeasures('采购价格变了吗，毛利为何下降'),[]);
  const lead=(quantities,amounts,comparisonPeriod={start:'2026-08-01',end:'2026-08-31'})=>
    salesComparisonLead([quantities,amounts].map(([current,previous],i)=>metricComparison(ids[i],current,previous,scope,comparisonPeriod)),ids,'上月华南销售涨了，毛利降了吗');
  assert.match(lead([30,40],[300,200]),/涨的是含税销售额.*销量却下降/);
  assert.match(lead([30,30],[300,200]),/涨的是含税销售额.*销量持平/);
  assert.match(lead([40,30],[300,200]),/销量增长.*含税销售额增长/);
  assert.match(lead([20,30],[100,200]),/销量下降.*含税销售额下降/);
  const unavailable=lead([20,null],[300,null],null);
  assert.match(unavailable,/销量为 20 箱.*含税销售额为 300 元/);
  assert.match(unavailable,/前期没有可比数据，无法判断涨跌/);
  assert.doesNotMatch(unavailable,/增长|下降|持平/);
});

test('a known choice or linked margin rate bypasses the question, while unspecified margin alone does not query sales',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const options={store,config:{provider:'mock'}};
  const r=await collectRun('本月华东毛利怎么样',options);
  assert.equal(r.run.status,'NEEDS_INPUT');assert.equal(r.run.steps.some(s=>s.name==='query_database'),false);
  const resolved=await collectRun('毛利额',{...options,context:r.answer.context});
  assert.equal(resolved.run.status,'SUCCESS',resolved.run.error);
  assert.equal(resolved.plan.analysis.metric,'gross_profit');
  const both=await collectRun('两个都看',{...options,context:r.answer.context});
  assert.equal(both.run.status,'SUCCESS',both.run.error);
  assert.match(both.answer.content,/毛利额[^。]+比前 28 天[^。]+。毛利率[^。]+比前 28 天[^。]+个百分点/u);
  assert.ok(both.answer.sources.some(s=>s.doc==='metric_gross_margin.md'));
  const linked=await collectRun('毛利怎么样',{...options,context:{kind:'dashboard',metric:'gross_margin',filters:{start:'2026-09-01',end:'2026-09-30',region:'华东'}}});
  assert.equal(linked.run.status,'SUCCESS',linked.run.error);assert.equal(linked.run.tasks[0].plan.marginFocus,'gross_margin');
  const {plan}=await planned({question:'上月华东销量如何',dashboard:{plan:{metrics:['gross_margin']}}},options);
  const [sales]=plan.tasks;
  assert.equal(sales.marginFocus,undefined);
  assert.equal(marginChoiceDraft({previous:{status:'SUCCESS',task:sales.draft},question:'前者'}),null);
});
