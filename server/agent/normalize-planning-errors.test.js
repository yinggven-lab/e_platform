import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeDraft} from './normalize-plan.js';
import {mockDraft} from './planner.js';
import {compileProposal} from './business-tasks.js';
import {executionFixture as queryDraft} from './test-helpers.js';
import {rulePlan} from '../ask/plan.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {INITIAL_DEFAULTS} from '../../shared/business-defaults.js';

const context=question=>({input:{question},settings:{mandatoryCapabilities:['risk-check']},skills:[],
  defaults:{version:'initial',values:INITIAL_DEFAULTS},policy:DEFAULT_POLICY});
const normalize=(proposal,question,extra={})=>{
  const options={...context(question),...extra};
  return normalizeDraft({draft:proposal.understanding.tasks.some(t=>t.goal)?proposal:compileProposal(proposal,options.input,options.policy)},options);
};
const fault=plan=>assert.ok(plan.validationErrors?.some(e=>e.code==='INVALID_PLAN'),JSON.stringify(plan.response));

test('invented, missing and duplicate evidence are internal planning issues',()=>{
  const question='上月华东0104011001销售额';
  for(const mutate of [
    t=>{t.evidence[0].quote='不存在的引文';},
    t=>{t.evidence=[];},
    t=>{t.evidence.push({...t.evidence[0]});},
    t=>{t.evidence.push({field:'calls.0.input.plan.filters.city',source:'user',quote:'华东'});},
    t=>{t.calls[0].input.plan.filters.product='0104111002';},
    t=>{t.request='上月华南销售额';},
  ]){
    const draft=queryDraft(rulePlan(question),question);mutate(draft.understanding.tasks[0]);fault(normalize(draft,question));
  }
});

test('omitted explicit scope, mismatched tools and invalid tool parameters are planning issues',()=>{
  const question='上月华东销售额';
  for(const mutate of [
    t=>{t.calls[0].input.plan.filters.region=null;t.evidence=t.evidence.filter(e=>!e.field.endsWith('.region'));},
    t=>{t.calls[0].input.plan.time={start:null,end:null};t.evidence=t.evidence.filter(e=>!e.field.endsWith('.time'));},
    t=>{t.calls[0].tool='analyze_operations';t.calls[0].input.question=question;},
    t=>{t.calls[0].input.unexpected='field';},
  ]){
    const draft=queryDraft(rulePlan(question),question);mutate(draft.understanding.tasks[0]);fault(normalize(draft,question));
  }
});

test('genuine missing input, expired context and permission refusals keep their meaning',()=>{
  for(const question of ['查询订单','查询商品供给','查01040110019库存']){
    const plan=normalize(mockDraft({question}),question);assert.equal(plan.disposition,'clarify');assert.equal(plan.validationErrors,undefined);
  }
  const question='查询订单HRXC0000031579',draft=mockDraft({question});
  const expired=normalize(draft,question,{input:{question,contextIssue:'原任务已失效，请重新说明完整查询条件。'}});
  assert.equal(expired.disposition,'clarify');assert.equal(expired.validationErrors,undefined);
  const denied=normalize(draft,question,{policy:{...DEFAULT_POLICY,groups:['inventory']}});
  assert.equal(denied.disposition,'refuse');assert.equal(denied.response.kind,'refused');assert.equal(denied.validationErrors,undefined);
});

test('an unknown user-provided location needs clarification, while an invalid result reference is a planning issue',()=>{
  for(const [field,value,output] of [['region','未知区域','regions'],['warehouse','unknown-warehouse','warehouses']]){
    const question='查询商品供给0104011001 '+value,draft=mockDraft({question}),task=draft.understanding.tasks[0];
    task.arguments={products:['0104011001'],quantities:['onHand'],[field]:value};
    task.evidence=[{field,source:'user',quote:value}];
    const unknown=normalize(draft,question);assert.equal(unknown.disposition,'clarify');assert.equal(unknown.validationErrors,undefined);
    const ref='查询商品供给0104011001，沿用订单范围',input={question:ref,historyResults:new Map([['earlier:order',{plan:{draft:{businessTask:{operation:'lookup_orders'},calls:[{tool:'query_orders'}]}}}]])};
    task.request=ref;delete task.arguments[field];task.evidence=[];
    task.bindings=[{field,runId:'earlier',taskId:'order',output,mode:'one',quote:'沿用订单范围'}];
    const compiled=compileProposal(draft,input),job=compiled.understanding.tasks[0],key=field==='warehouse'?'warehouseId':'region';
    job.calls[0].input[key]=value;
    const invalid=normalizeDraft({draft:compiled},{...context(ref),input,resolved:new Map([['calls.0.input.'+key,{taskId:'order',value}]])});
    fault(invalid);
  }
});

test('unparseable user dates remain clarification while mismatching known dates are internal errors',()=>{
  const question='某个比较忙的月份华东销售额',draft=queryDraft(rulePlan('上月华东销售额'),question),task=draft.understanding.tasks[0];
  task.calls[0].input.plan.time={start:null,end:null};
  task.evidence=task.evidence.filter(e=>!e.field.endsWith('.time'));
  task.evidence.push({field:'calls.0.input.plan.time',source:'user',quote:'某个比较忙的月份'});
  const unclear=normalize(draft,question);assert.equal(unclear.disposition,'clarify');assert.equal(unclear.validationErrors,undefined);
  const known='上月华东销售额',wrong=queryDraft(rulePlan(known),known);
  wrong.understanding.tasks[0].calls[0].input.plan.time={start:'2026-10-01',end:'2026-10-28'};
  fault(normalize(wrong,known));
});
