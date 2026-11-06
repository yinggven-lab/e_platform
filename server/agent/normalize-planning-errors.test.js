import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeDraft} from './normalize-plan.js';
import {mockDraft} from './planner.js';
import {queryDraft} from './test-helpers.js';
import {rulePlan} from '../ask/plan.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {INITIAL_DEFAULTS} from '../../shared/business-defaults.js';

const context=question=>({input:{question},settings:{mandatoryCapabilities:['risk-check']},skills:[],
  defaults:{version:'initial',values:INITIAL_DEFAULTS},policy:DEFAULT_POLICY});
const normalize=(draft,question,extra={})=>normalizeDraft({draft},{...context(question),...extra});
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
  for(const [field,value] of [['region','未知区域'],['warehouseId','unknown-warehouse']]){
    const question='查询商品供给0104011001 '+value,draft=mockDraft({question}),task=draft.understanding.tasks[0];
    task.calls[0].input[field]=value;
    task.evidence.push({field:'calls.0.input.'+field,source:'user',quote:value});
    const unknown=normalize(draft,question);assert.equal(unknown.disposition,'clarify');assert.equal(unknown.validationErrors,undefined);
    task.evidence=task.evidence.filter(e=>e.field!=='calls.0.input.'+field);
    task.evidence.push({field:'calls.0.input.'+field,source:'result',taskId:'order'});
    const invalid=normalize(draft,question,{resolved:new Map([['calls.0.input.'+field,{taskId:'order',value}]])});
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
