import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { runMonitor } from './monitor.js';
import { workspacePolicy } from '../ask/policy.js';

test('monitor counts whole Runs, separates interrupted steps and preserves the result before human takeover', t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const policyVersion=workspacePolicy(store).version;
  const put=(id,status,durationMs,extra={})=>store.put('agent_runs',id,{id,createdAt:'2026-11-03T16:30:00Z',policyVersion,
    question:id,status,durationMs,steps:[],riskResult:{level:'low'},...extra});
  put('done','HANDOFF',100,{handoff:{at:'2026-11-04T02:00:00Z',previousStatus:'SUCCESS'}});
  put('running','RUNNING',40);
  put('error','ERROR',300,{riskResult:{level:'high'},steps:[{type:'tool',name:'query_database',status:'ERROR'}]});
  put('other-policy','SUCCESS',10,{policyVersion:'obsolete'});
  put('prior-day','SUCCESS',20,{createdAt:'2026-11-03T15:59:00Z'});
  store.put('requests','sub-query',{id:'sub-query'});
  const report=runMonitor(store,{start:'2026-11-04',end:'2026-11-04'});
  assert.deepEqual(report.summary,{total:3,finished:2,successes:1,handoffs:1,timed:2,successRate:50,handoffRate:50,avgDurationMs:200});
  assert.deepEqual(report.failedSteps,[{runId:'error',type:'tool',name:'query_database',count:1}]);
  assert.deepEqual(Object.fromEntries(report.riskDistribution.map(r=>[r.level,r.count])),{low:2,high:1});
  assert.equal(report.runs.find(r=>r.id==='done').handoff,true);
  assert.deepEqual(runMonitor(store,{page:2}).runs,[]);
  assert.throws(()=>runMonitor(store,{start:'2026-02-30'}),/日期/);
  assert.equal(runMonitor(store,{start:'2027-01-01'}).summary.successRate,null);
});

test('the chronological list filters results before pagination without changing period metrics',t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const policyVersion=workspacePolicy(store).version;
  for(let i=0;i<43;i++)store.put('agent_runs',String(i),{id:String(i),question:'记录 '+i,policyVersion,
    createdAt:new Date(Date.UTC(2026,10,4,0,i)).toISOString(),status:i%2?'SUCCESS':'ERROR',steps:[]});
  store.put('agent_runs','evaluation',{id:'evaluation',source:'evaluation',policyVersion,status:'ERROR',createdAt:'2026-11-04T01:00:00Z',steps:[]});
  const first=runMonitor(store,{status:'ERROR'}),second=runMonitor(store,{status:'ERROR',page:2});
  assert.equal(first.total,22);assert.equal(first.summary.total,43);
  assert.equal(first.runs.length,20);assert.equal(first.runs[0].id,'42');
  assert.ok(first.runs.every(r=>r.status==='ERROR'));
  assert.deepEqual(second.runs.map(r=>r.id),['2','0']);
  assert.deepEqual(first.summary,runMonitor(store).summary);
  assert.equal(runMonitor(store,{status:'NEEDS_INPUT'}).total,0);
  assert.equal(runMonitor(store,{start:'2026-11-05',status:'ERROR'}).total,0);
  assert.throws(()=>runMonitor(store,{status:'unknown'}),/筛选无效/);
});
