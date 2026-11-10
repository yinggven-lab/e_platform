import test from 'node:test';
import assert from 'node:assert/strict';
import { parsedTime } from '../ask/plan.js';
import { literalScope, requestCoverageIssues } from './request-coverage.js';
import { validateConfiguredPlan } from './planning-service.js';
import { executionFixture as queryDraft } from './test-helpers.js';
import { rulePlan } from '../ask/plan.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { businessDefaults } from '../ask/default-settings.js';
import { workspacePolicy } from '../ask/policy.js';
import { listSkills } from '../skills/registry.js';
import { listTools } from '../tools/index.js';
import { plannerConfiguration } from './planner-config.js';

const query=(request,metrics,{period=null,region=null,cost=null}={})=>({
  goal:'metric_query', request, calls:[{tool:'query_database',input:{plan:{metrics,time:parsedTime(period||''),filters:{region},methods:{sales_cost:cost}}}}],
  evidence:[],unresolved:[],bindings:[],
});
const check=(question,...tasks)=>requestCoverageIssues(question,{understanding:{action:'new_task',tasks}});
const pending=(request,quote=request)=>({goal:'unsupported',request,calls:[],unresolved:[{quote,reason:'该口径暂时无法查询'}]});
const missing=(question,...tasks)=>assert(check(question,...tasks).some(i=>i.code==='REQUEST_COVERAGE'));

test('dashboard order references preserve the order and snapshot without interpreting characters inside other IDs as warehouses',()=>{
  const order='OUBWJ0000031148', question='查询订单 '+order+'，截至 2026-10-28';
  const args={orderIds:[order],asOf:'2026-10-28'};
  const task={goal:'order_query',request:question,calls:[{tool:'query_orders',input:args}],bindings:[]};
  assert.deepEqual(check(question,task),[]);
  args.asOf='2026-10-27';missing(question,task);
  args.asOf='2026-10-28';args.orderIds=['OUBWJ0000031176'];missing(question,task);
  assert.deepEqual(literalScope('查 W2 仓库存').warehouses,['W2']);
  assert.deepEqual(literalScope('查 W 仓库存，不查 W2').warehouses,['W']);
});

test('whole-question text and auxiliary calls cannot satisfy a missing metric',()=>{
  const question='上月销售额和毛利率',sales=query(question,['sales_amount'],{period:'上月'});
  missing(question,sales);
  sales.calls.push({tool:'retrieve_metrics',input:{metricIds:['gross_margin']}});
  missing(question,sales);
  sales.calls[0].input.plan.metrics.push('gross_margin');
  assert.deepEqual(check(question,sales),[]);
});

test('explicit dimensions and independently added requests cannot disappear inside a full-text task',()=>{
  const q='上月按区域查销售额，同时按商品查本月毛利率';
  const sales=query('上月按区域查销售额',['sales_amount'],{period:'上月'});
  const margin=query('按商品查本月毛利率',['gross_margin'],{period:'本月'});
  sales.calls[0].input.plan.dimensions=['region'];
  missing(q,sales,margin);
  margin.calls[0].input.plan.dimensions=['product'];
  assert.deepEqual(check(q,sales,margin),[]);
  const other='上月销售额；预测明年销量';
  missing(other,{...sales,request:other});
  assert.deepEqual(check(other,sales,pending('预测明年销量')),[]);
});

test('literal obligations match the same call and keep independent periods, regions and cost methods',()=>{
  const question='上月华东按实际成本查毛利率，同时本月华南按标准成本查毛利率';
  const east=query('上月华东按实际成本查毛利率',['gross_margin'],{period:'上月',region:'华东',cost:'actual'});
  const south=query('本月华南按标准成本查毛利率',['gross_margin'],{period:'本月',region:'华南',cost:'standard'});
  assert.deepEqual(check(question,east,south),[]);
  missing(question,east,{...east,request:question});
  south.calls[0].input.plan.methods.sales_cost='actual';
  missing(question,east,south);
  east.calls[0].input.plan.methods.sales_cost='standard';
  missing(question,east,south);
});

test('a single named metric can be shared between two explicitly selected ranges',()=>{
  for (const [question,a,b] of [
    ['华东和华南的销售额',{region:'华东'},{region:'华南'}],
    ['上月和本月销售额分别多少',{period:'上月'},{period:'本月'}],
  ]) {
    const first=query(question,['sales_amount'],a),second=query(question,['sales_amount'],b);
    missing(question,first);
    assert.deepEqual(check(question,first,second),[]);
  }
});

test('only the owning task may defer a unique product to the normalizer and an existing wrong SKU never counts',()=>{
  const text='淡奶油库存；本月华南销售额',stock='淡奶油库存',sales=query('本月华南销售额',['sales_amount'],{period:'本月',region:'华南'});
  const supply={request:stock,goal:'product_query',calls:[{tool:'query_product_supply',input:{skuCodes:[]}}]};
  assert.deepEqual(check(text,supply,sales),[]);
  missing(text,{...supply,request:'本月华南销售额'},sales);
  supply.calls[0].input.skuCodes=['0104111002'];
  missing(text,supply,sales);
  const metric=query(stock,['on_hand']);
  assert.deepEqual(check(text,metric,sales),[]);
  metric.calls[0].input.plan.filters.product='0104111002';
  missing(text,metric,sales);
  const margin=query('本月华东毛利率',['gross_margin'],{period:'本月',region:'华东',cost:'actual'});
  assert.deepEqual(check('本月华东毛利率，不要标准成本，也不是要更换算法',margin),[]);
});

test('known fixed workflows, pending category selection, and independent queries are accounted for by their actual calls',()=>{
  const question='查询商品供给，同时查上月毛利率';
  const margin=query('查上月毛利率',['gross_margin'],{period:'上月'});
  missing(question,{...margin,request:question});
  const supply={request:'查询商品供给',goal:'product_query',calls:[{tool:'query_product_supply',input:{skuCodes:[]}}]};
  assert.deepEqual(check(question,supply,margin),[]);
  const category='奶油还有多少库存，毛利怎么样';
  const second=query('毛利怎么样',['gross_margin']);
  second.calls[0].input.plan.intent='performance';
  assert.deepEqual(check(category,{...supply,request:'奶油还有多少库存'},second),[]);
  missing(category,{...second,request:category});
  assert.deepEqual(check('查库存风险，同时查上月毛利率',query('查库存风险',['shortage_skus']),margin),[]);
  missing('查库存风险，同时查上月毛利率',margin);
});

test('calendar comparisons cannot be answered as raw totals or equal-duration previous periods',()=>{
  for (const question of ['本月销售额同比增幅','本月销售额环比','本月销售额比2026年7月增长了多少','用2026年7月作为对比期查本月销售额']) {
    missing(question,query(question,['sales_amount']));
    assert.deepEqual(check(question,pending(question)),[]);
  }
  const q='上月销售额，同时查毛利率同比';
  const sales=query('上月销售额',['sales_amount'],{period:'上月'});
  missing(q,sales);
  assert.deepEqual(check(q,sales,pending('查毛利率同比','同比')),[]);
  assert.deepEqual(check('销售额，不用同比',query('销售额',['sales_amount'])),[]);
});

test('delegated dates, safe clarification, cancellations and task selection remain available',()=>{
  const q='上月华东销售额；本月华南毛利率';
  const sales=query('上月华东销售额',['sales_amount'],{region:'华东'});
  sales.evidence.push({field:'calls.0.input.plan.time',source:'user',quote:'上月'});
  assert.deepEqual(check(q,sales,pending('本月华南毛利率')),[]);
  sales.evidence[0].quote='本月';
  missing(q,sales,pending('本月华南毛利率'));
  assert.deepEqual(check(q,{goal:'safety',request:q,calls:[]}),[]);
  for (const action of ['select_task','cancel']) assert.deepEqual(requestCoverageIssues(q,{understanding:{action,tasks:[sales]}}),[]);
});

test('configured validation rejects an incomplete externally supplied valid-shaped draft before execution',t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const question='上月销售额和毛利率', draft=queryDraft(rulePlan('上月销售额'),question);
  const decision={draft,inputRisk:draft.understanding.risk};
  const skills=listSkills({store}),tools=listTools(store),settings=plannerConfiguration(store,skills,tools);
  const errors=validateConfiguredPlan(decision,settings,skills,tools,{input:{question},defaults:businessDefaults(store),policy:workspacePolicy(store)});
  assert(errors.some(i=>i.code==='REQUEST_COVERAGE' && i.message.includes('毛利率')));
});
