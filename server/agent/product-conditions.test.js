import test from 'node:test';
import assert from 'node:assert/strict';
import { products,emptyPlan } from '../ask/catalog.js';
import { businessIdentifiers,namedProducts,productMentions } from '../data/entities.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { collectRun,planned,queryDraft,response } from './test-helpers.js';
import { beginTurn,endTurn,localContinuation } from './conversation-state.js';
import { workspacePolicy } from '../ask/policy.js';

test('whole names and registered aliases win over nested categories, but ambiguous or qualified aliases never pick a SKU',()=>{
  const first=products.find(p=>p.aliases.includes('淡奶油')),variant=products.find(p=>p.name.startsWith('香草 ')&&p.name.includes('醇香淡奶油'));
  for(const [text,expected] of [['淡奶油',first],['查'+first.name+'库存',first],[variant.name,variant]])assert.deepEqual(namedProducts(text,products),[expected]);
  const collision=[{id:'a',name:'甲号',aliases:['同名']},{id:'b',name:'乙号',aliases:['同名']}];
  assert.deepEqual(namedProducts('查询同名',collision),[]);assert.deepEqual(productMentions('查询同名',collision)[0].candidates,collision);
  assert.deepEqual(productMentions('香草淡奶油库存',products)[0].candidates,[variant]);
  for(const text of ['香草淡奶油库存','排除淡奶油','不要查香草淡奶油','淡奶油 250ml','淡奶油香草味'])assert.deepEqual(namedProducts(text,products),[]);
  for(const text of ['01040110019','X0104011001','XHRXC123','HRXC123X','HRXC123-B','000.0104011001'])assert.equal(businessIdentifiers(text).invalid.length,1);
});

const fixture={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
const mock={provider:'mock'};
const storeFor=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
const supply=(request,id='s')=>({taskId:id,request,goal:'product_query',dependsOn:[],bindings:[],skills:[],unresolved:[],evidence:[],
  calls:[{tool:'query_product_supply',input:{skuCodes:[],asOf:null,region:null,warehouseId:null}}]});
function planner(tasks){
  const d=queryDraft(emptyPlan(),'草案');d.understanding.tasks=tasks;
  return async(_url,init)=>{const payload=JSON.parse(JSON.parse(init.body).messages[1].content);
    return response(payload.schema?d:{paragraphs:[payload.facts.filter(f=>f.required).map(f=>f.id)]});};
}
test('an empty SKU slot is filled from a unique literal identifier or registered alias; confidence alone cannot block it',async t=>{
  const store=storeFor(t),p=products.find(p=>p.aliases.includes('淡奶油'));
  for(const name of [p.id,'淡奶油']){
    const q=name+'库存',s=supply(q);s.unresolved=[{field:'calls.0.input.skuCodes',quote:name,reason:'商品待确认'}];
    const draft=queryDraft(emptyPlan(),q);draft.understanding.tasks=[s];draft.understanding.confidence=0.3;
    const r=await planned({question:q},{store,config:fixture,fetchImpl:async()=>response(draft)});
    assert.equal(r.plan.disposition,'execute',r.plan.response?.content);assert.deepEqual(r.plan.steps[0].input.skuCodes,[p.id]);
    assert.equal(r.plan.tasks[0].draft.evidence.find(e=>e.field.endsWith('skuCodes')).quote,name);
  }
});
test('resolving one registered SKU cannot discharge an unknown second product',async t=>{
  const store=storeFor(t),q='查淡奶油和目录外样品的库存',s=supply(q);
  s.unresolved=[{field:'calls.0.input.skuCodes',quote:'目录外样品',reason:'“目录外样品”没有匹配到完整商品。'}];
  const r=await planned({question:q},{store,config:fixture,fetchImpl:planner([s])});
  assert.equal(r.plan.disposition,'clarify');assert.match(r.plan.response.content,/目录外样品/);
});
test('a short quote sliced from an invalid order/SKU token, qualified name, or exclusion cannot authorize lookup',async t=>{
  const store=storeFor(t);
  for(const [token,id,order] of [['01040110019','0104011001'],['XHRXC123','HRXC123',true],['香草淡奶油','0104011001'],['排除淡奶油','0104011001']]){
    const q='查'+token+(order?'订单':'库存'),s=supply(q),key=order?'orderIds':'skuCodes';
    if(order){s.goal='order_query';s.calls=[{tool:'query_orders',input:{orderIds:[id],asOf:null}}];}
    else s.calls[0].input.skuCodes=[id];
    s.evidence=[{field:'calls.0.input.'+key,source:'user',quote:q.includes(id)?id:'淡奶油'}];
    const run=await collectRun(q,{store,config:fixture,fetchImpl:planner([s])});
    assert.equal(run.run.status,'NEEDS_INPUT',q+': '+run.run.finalReply);
    assert(!run.run.steps.some(s=>['query_orders','query_product_supply'].includes(s.name)));
  }
});
test('a category can aggregate margin while stock waits; a real stock choice retains original date and warehouse only',async t=>{
  const store=storeFor(t),q='2026-10-24 华东仓奶油库存，毛利率怎么样',stock=supply('2026-10-24 华东仓奶油库存');
  Object.assign(stock.calls[0].input,{asOf:'2026-10-24',warehouseId:'E',region:'华东'});
  for(const key of ['asOf','warehouseId','region'])stock.evidence.push({field:'calls.0.input.'+key,source:'user',quote:stock.request});
  const profit=queryDraft({...emptyPlan(),domain:'sales',metrics:['gross_margin'],analysis:{metric:'gross_margin',focus:'performance',subject:'standard'}},'毛利率怎么样').understanding.tasks[0];
  const r=await collectRun(q,{store,config:fixture,fetchImpl:planner([stock,profit])});
  assert.equal(r.run.status,'PARTIAL',r.run.finalReply);
  assert.equal(r.run.tasks[1].plan.draft.calls[0].input.plan.filters.product_line,'奶油');
  const waiting=r.run.tasks[0],choice=waiting.presentation.answer.choices[1];
  assert(products.some(p=>p.line==='奶油'&&p.id===choice.question&&choice.label.includes(p.name)));
  const next=await collectRun(choice.question,{store,config:mock,context:waiting.presentation.context});
  assert.equal(next.run.status,'SUCCESS',next.run.finalReply);assert.equal(next.run.tasks.length,1);
  const actual=next.run.steps.find(s=>s.name==='query_product_supply');assert.deepEqual(actual.input,{skuCodes:[choice.question],asOf:'2026-10-24',warehouseId:'E',region:'华东'});
  assert(!next.run.steps.some(s=>s.name==='query_database'));
});
test('a clicked SKU fills every active task waiting on the same original mention without changing their dates',async t=>{
  const store=storeFor(t),id='shared-catalog-subject';
  const turn=async(q,opts)=>{
    const state=beginTurn(store,id,'local',workspacePolicy(store).version);
    const r=await collectRun(q,{store,conversationId:id,conversationState:state,...opts});
    endTurn(store,state,localContinuation(state,r.run));return r;
  };
  const a=supply('奶油在2026-10-23的库存','first'),b=supply('2026-10-24的库存','second');
  for(const [task,day] of [[a,'2026-10-23'],[b,'2026-10-24']]){
    task.calls[0].input.asOf=day;task.evidence=[{field:'calls.0.input.asOf',source:'user',quote:day}];
  }
  const r=await turn(a.request+'，'+b.request,{config:fixture,fetchImpl:planner([a,b])});
  assert.equal(r.run.status,'NEEDS_INPUT',r.run.finalReply);assert(r.run.tasks.every(t=>t.plan.clarifications[0].product?.start===0));
  const from=r.run.tasks[0].presentation;
  const next=await turn(from.answer.choices[0].question,{context:from.context,config:mock});
  assert.equal(next.run.status,'SUCCESS',next.run.finalReply);assert.equal(next.run.tasks.length,2);
  assert.deepEqual(next.run.steps.filter(s=>s.name==='query_product_supply').map(s=>s.input.asOf),['2026-10-23','2026-10-24']);
});
