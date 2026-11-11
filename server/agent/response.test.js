import test from 'node:test';
import assert from 'node:assert/strict';
import {composeAnswer} from '../ask/provider.js';
import {skillReply} from './evidence.js';
import {defaultModules} from '../prompts/defaults.js';
import {responseFacts} from './response.js';
import {businessPeriod} from './business-scope.js';
import {scopeText} from '../ask/query.js';
import {validDraft} from './plan-schema.js';
import {executionFixture as queryDraft} from './test-helpers.js';
import {rulePlan} from '../ask/plan.js';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from './runner.js';
const config={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const prompt={id:'test',modules:defaultModules()};
const facts=[{id:'f0',required:true,text:'甲商品截至 2026-10-28，库存为 10 箱。'},{id:'f1',required:true,text:'乙商品 2026-09-01 至 2026-09-30，毛利率为 20%。'},{id:'f2',required:false,text:'缺少原因记录，不能确认业务原因。'}];
const response=v=>Response.json({choices:[{message:{content:JSON.stringify(v)}}]});
test('a diagnosis takes precedence over the intermediate totals for its scope, even when the model selects them',()=>{
  const scope={start:'2026-10-01',end:'2026-10-28',region:'华东'};
  const facts=[
    {id:'a',kind:'headline',text:'辅助比较',periodScope:scope},
    {id:'b',kind:'comparison',diagnosis:true,businessBrief:true,text:'已证实的主要影响。',periodScope:scope},
    {id:'c',kind:'headline',text:'其他地区结果',periodScope:{...scope,region:'华南'}},
  ];
  const reply=skillReply({summaryIds:['a']},facts);
  assert.ok(reply.startsWith('已证实的主要影响。'));assert.doesNotMatch(reply,/辅助比较/);
  assert.match(reply,/其他地区结果/);
});
test('unified composition groups complete scoped facts once without rewriting values or adding prose',async()=>{
 let count=0;
 const a=await composeAnswer({question:'甲库存和乙毛利',facts,config,prompt,fetchImpl:async(_url,init)=>{count++;const input=JSON.parse(JSON.parse(init.body).messages[1].content);assert.deepEqual(input.facts,facts);return response({paragraphs:[['f0','f1'],['f2']]});}});
 assert.equal(count,1);assert.equal(a.content,facts[0].text+facts[1].text+'\n\n'+facts[2].text);assert.deepEqual(a.composition.factIds,['f0','f1','f2']);
});
test('omitted outcomes, duplicate facts, invented references, free prose and old protocol fail closed',async()=>{
 for(const value of [{paragraphs:[['f0']]},{paragraphs:[['f0','f1','f0']]},{paragraphs:[['f0','f1','fake']]},{paragraphs:[['f0','f1']],text:'库存导致毛利下降'},{lead:'f0',supporting:['f1']}]){
  let count=0;await assert.rejects(composeAnswer({question:'测试',facts,config,prompt,fetchImpl:async()=>{count++;return response(value);}}),/事实引用校验/);assert.equal(count,2);
 }
});
test('a mixed reply leads with an available result and still includes the pending question',async()=>{
 const inputs=[{id:'p',required:true,role:'notice',text:'库存要查哪款商品？'},
   {id:'k',required:true,role:'result',text:'上月华东销售额为 20 万元。'}];
 for(const provider of [config,{provider:'mock'}]){
   const a=await composeAnswer({question:'库存和上月华东销售额',facts:inputs,config:provider,prompt,
     fetchImpl:async()=>response({paragraphs:[['p'],['k']]})});
   assert.ok(a.content.startsWith(inputs[1].text));assert.ok(a.content.endsWith(inputs[0].text));
   assert.deepEqual(a.composition.factIds,['k','p']);
 }
});
test('the same scoped fact uses a readable lead and retains the exact scope in evidence',ctx=>{
 ctx.mock.timers.enable({apis:['Date'],now:new Date('2026-10-28T12:00:00+08:00')});
 const t={taskId:'m',status:'SUCCESS',content:'本期毛利率为 8.39%，较前期下降 1 个百分点。',plan:{draft:{goal:'metric_query',calls:[{input:{plan:{metrics:['gross_margin'],filters:{product:'0104011001',region:'华东'},time:{start:'2026-09-29',end:'2026-10-28'},methods:{sales_cost:'actual'}}}}]}},presentation:{answer:{scope:'原始范围',comparisonPeriod:{start:'2026-08-30',end:'2026-09-28'}}}};
 const query=t.plan.draft.calls[0].input.plan,answer=t.presentation.answer;
 answer.scope=scopeText(query);
 const f=responseFacts([t])[0];
 assert.equal(f.text,'近 30 天，华东醇香淡奶油 1L的毛利率为 8.39%，比前 30 天下降 1 个百分点。');
 assert.equal(f.role,'result');assert.equal(f.required,true);assert.equal(f.scope,answer.scope);
 assert.match(f.scope,/2026-09-29 至 2026-10-28.*华东/);assert.doesNotMatch(f.scope,/成本/);
 assert.deepEqual(answer.comparisonPeriod,{start:'2026-08-30',end:'2026-09-28'});
});
test('business periods honor the requested calendar window, historical dates and snapshot grain',()=>{
 const current={start:'2026-10-01',end:'2026-10-28'},prior={start:'2026-09-01',end:'2026-09-30'};
 assert.equal(businessPeriod(current,{question:'本月华南销售额'}),'本月');
 assert.equal(businessPeriod(prior,{question:'上月销售额'}),'上月');
 assert.equal(businessPeriod(prior,{question:'2026年9月销售额'}),'9月');
 assert.equal(businessPeriod({start:'2026-09-29',end:'2026-10-28'},{question:'2026-09-29 至 2026-10-28 的履约率'}),'9月29日至10月28日');
 assert.equal(businessPeriod({start:'2025-12-24',end:'2026-01-03'}),'2025年12月24日至2026年1月3日');
 assert.equal(businessPeriod(current,{metricIds:['on_hand']}),'截至10月28日');
 assert.equal(businessPeriod({start:'2026-10-28',end:'2026-10-28'},{metricIds:['sales_amount']}),'10月28日');
});
test('a mixed answer reports missing and unexecuted branches without leaking technical details or inventing an absence',()=>{
 const failed={taskId:'o',status:'ERROR',content:'query_orders secret internal failure',plan:{dependsOn:[],draft:{goal:'order_query',calls:[]}}};
 const blocked={taskId:'s',status:'BLOCKED',noticeCode:'SQL_QUERY_FAILED',content:'上游任务 o BLOCKED',plan:{dependsOn:['o'],draft:{goal:'product_query',calls:[]}}};
 const noData={taskId:'other',status:'NO_DATA',content:'该商品没有匹配的库存记录。',plan:{dependsOn:[],draft:{goal:'product_query',calls:[]}}};
 const result=responseFacts([failed,blocked,noData]);assert.deepEqual(result.map(f=>f.taskId),['o','s','other']);
 assert.ok(result.every(f=>f.required&&f.role==='notice'));
 assert.match(result[0].text,/没能查到订单情况/);assert.match(result[1].text,/所需的信息没有取得.*未执行/);
 assert.match(result[2].text,/没有匹配的库存记录/);
 assert.doesNotMatch(result.map(f=>f.text).join(' '),/secret|query_orders|SQL_QUERY_FAILED|BLOCKED|上游任务/);
});

test('the answer retains a business limitation without promoting supporting method notes to prose',()=>{
 const t={taskId:'m',status:'SUCCESS',content:'商品贡献为负，采购价格是否变化暂无数据。',plan:{draft:{goal:'metric_query',calls:[]}},presentation:{answer:{intent:'attribution',detailNotes:['贡献是数学分解，不能据此确认业务原因。']}}};
 const facts=responseFacts([t]);assert.equal(facts.length,1);assert.equal(facts[0].required,true);
 assert.match(facts[0].text,/采购价格是否变化暂无数据/);
 assert.doesNotMatch(facts[0].text,/数学分解/);assert.equal(t.presentation.answer.detailNotes.length,1);
});

test('query drafts reject mixed Skill responsibilities and mismatched metric domains before execution',()=>{
 const draft=queryDraft(rulePlan('上月毛利率'),'上月毛利率');
 assert.equal(validDraft(draft),true);
 const mixed=structuredClone(draft);mixed.understanding.tasks[0].skills=['cross-domain-analysis'];
 assert.equal(validDraft(mixed),false);
 const wrong=structuredClone(draft);wrong.understanding.tasks[0].calls[0].input.plan.domain='operations';
 assert.equal(validDraft(wrong),false);
});

test('Skill replies preserve actual SQL, parameters, metric definitions, source excerpts and data date outside Trace',async t=>{
 const store=new RuntimeStore(':memory:');t.after(()=>store.close());let calls=0;
 const question='本月华东销售涨了，为什么毛利额降了？是促销还是采购涨价？';
 const plan={...rulePlan('本月华东销售额'),metrics:['sales_amount','net_revenue','gross_profit','gross_margin']};
 const draft=queryDraft(plan,question);
 draft.understanding.tasks=[{taskId:'t1',request:question,operation:'diagnose_margin',arguments:{period:'本月',region:'华东'}}];
 const run=await executeRun({question,conversationId:'skill-evidence'},{store,config,fetchImpl:async(_url,init)=>{
  const input=JSON.parse(JSON.parse(init.body).messages[1].content);
  if(input.metricCatalog)return response({route:'planner'});
  calls++;
  if(input.schema)return response(draft);
  const fact=input.facts.find(f=>f.kind==='comparison');return response({summaryIds:[fact.id]});
 }});
 assert.equal(run.status,'SUCCESS',run.error||run.finalReply);assert.equal(calls,2);
 const a=run.presentation.answer;assert.equal(a.kind,'response');assert.equal(a.dataAsOf,'2026-10-28');
 const query=run.steps.find(s=>s.name==='query_database'),retrieval=run.steps.find(s=>s.name==='retrieve_metrics');
 const detail=a.details.find(d=>d.answer?.sql)?.answer;
 assert.ok(detail);assert.equal(detail.sql,query.output.sql);assert.deepEqual(detail.params,query.output.params);
 assert.deepEqual(detail.totalQuery,query.output.totalQuery);assert.deepEqual(detail.tables,query.output.tables);
 assert.ok(detail.definitions.every(d=>d.formula&&d.version));assert.deepEqual(detail.sources,retrieval.output.sources);
 assert.ok(a.details.some(d=>d.evidence?.length));
 assert.ok(a.reasonFindings.some(f=>f.kind==='contribution')&&a.reasonFindings.some(f=>f.kind==='hypothesis'));
 assert.ok(a.reasonFindings.every(f=>f.scope&&f.evidence.length&&f.evidence.every(e=>e.tables.length&&e.ref&&e.text)));
 assert.ok(a.details.some(d=>d.answer.queryEvidence?.some(q=>q.sql.includes('sales_adjustments'))));
 assert.equal(run.finalReply,a.summaryContent);const [lead,measured,reason,items,direct]=run.finalReply.split('\n\n');
 assert.match(lead,/华东/);assert.match(lead,/销量/);assert.match(lead,/销售额/);
 for(const value of ['7,930','8,010.5','225.53','217.41'])assert.ok(lead.includes(value),lead);
 assert.doesNotMatch(lead,/并未上[涨升]|对比 2026-|全部商品 ·/);
 assert.match(measured,/^本月，华东毛利额为 49\.15 万元.*下降 8\.66 万元/);
 assert.match(reason,/促销.*6\.54 万元.*2\.79 万元/);
 assert.equal(items.split('\n').filter(s=>s.startsWith('• ')).length,3);
 assert.match(items,/节庆栗蓉馅/);assert.match(direct,/没有.*采购单价/);
 assert.doesNotMatch(run.finalReply,/可比商品|不含税成交均价|毛利率为/);
 assert.doesNotMatch(run.finalReply,/已证实的原因：|可核算的贡献：|核实方法：/);
});
