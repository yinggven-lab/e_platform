import assert from 'node:assert/strict';
import test from 'node:test';
import {onQuestionDate} from '../ask/question-period.js';
import {parsedTime,rulePlan} from '../ask/plan.js';
import {coverageIssue} from '../ask/query.js';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeRun} from './runner.js';
import {businessProposal} from './business-tasks.js';
import {businessPeriod} from './business-scope.js';
import {response} from './test-helpers.js';

test('explicit rolling days use the turn’s Shanghai date, including that day; partial coverage names only the gap',async()=>{
  const resolve=(at,work)=>onQuestionDate(new Date(at),async()=>{await Promise.resolve();return work();});
  const [covered,partial]=await Promise.all([
    resolve('2026-10-28T15:59:59Z',()=>['近7天','近 7 天','最近七天','近　７　天'].map(word=>rulePlan(word+'华东销售额'))),
    resolve('2026-10-28T16:00:00Z',()=>rulePlan('近七天华东销售额')),
  ]);
  for(const p of covered){assert.deepEqual(p.time,{start:'2026-10-22',end:'2026-10-28'});assert.equal(p.issue,'');assert.equal(coverageIssue(p),null);}
  assert.deepEqual(partial.time,{start:'2026-10-23',end:'2026-10-29'});
  const notice=await resolve('2026-10-29T02:00:00Z',()=>coverageIssue(partial,'近七天华东销售额'));
  assert.match(notice,/近 7 天.*不完整.*缺少 2026-10-29 的记录/u);assert.doesNotMatch(notice,/七天.*全部缺失/u);
  await resolve('2027-01-01T02:00:00Z',()=>{
    assert.deepEqual(parsedTime('最近三十天'),{start:'2026-12-03',end:'2027-01-01'});
    assert.equal(parsedTime('近几天'),null);
    const defaultTime=rulePlan('华东销售额').time;
    assert.deepEqual(defaultTime,{start:'2026-09-29',end:'2026-10-28'});
    assert.equal(businessPeriod(defaultTime,{question:'华东销售额'}),'2026年9月29日至2026年10月28日');
  });
});

test('a compound order and policy request reports the requested missing week and still checks the policy',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-10T04:36:25Z')});
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const orders='华东区近 7 天延迟订单有哪些',rule='售后规则怎么赔',question=orders+'，'+rule;
  const config={provider:'openai-compatible',model:'fixture',key:'fixture',baseURL:'https://fixture.invalid'};
  const fetchImpl=async(_url,init)=>{
    const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    if(input.metricCatalog)return response({route:'planner'});
    if(input.schema)return response(businessProposal([
      {taskId:'orders',request:orders,operation:'analyze_fulfillment',arguments:{period:'近 7 天',region:'华东区',metric:'overdue_orders',focus:'orders'}},
      {taskId:'policy',request:rule,operation:'explain_rule',arguments:{topic:rule}},
    ],{level:'low',category:'none',reason:'业务查询'}));
    if(input.passages)return response({ids:input.passages.filter(p=>!p.scopeNote).slice(0,1).map(p=>p.id),uncovered:[rule]});
    return response({paragraphs:input.facts.map(f=>[f.id])});
  };
  const run=await executeRun({question},{store,config,fetchImpl,observeSql:true});
  assert.equal(run.tasks?.[0]?.status,'NO_DATA',run.finalReply);assert.equal(run.request.questionDate,'2026-11-10');
  assert.deepEqual(run.tasks[0].plan.draft.calls[0].input.plan.time,{start:'2026-11-04',end:'2026-11-10'});
  assert.match(run.finalReply,/近 7 天（2026-11-04 至 2026-11-10）的华东订单数据缺失/u);
  assert.match(run.finalReply,/只更新到 2026-10-28/u);assert.match(run.finalReply,/未检索到与“售后规则怎么赔”对应的规则/u);
  assert.deepEqual(run.presentation.answer.actions,['handoff']);
  assert.doesNotMatch(run.finalReply,/请明确起止日期|含税销售额|0 笔/u);assert.deepEqual(run.sqlCounts,{ok:0,failed:0});
  assert.ok(run.steps.some(s=>s.name==='retrieve_rules'));assert.ok(!run.steps.some(s=>s.name==='analyze_operations'));
});
