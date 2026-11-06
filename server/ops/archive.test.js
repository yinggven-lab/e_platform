import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {RuntimeStore} from '../ask/runtime-store.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {createApp} from '../app.js';

test('archived feedback evidence is readable while new operations count only active runs, queries and deliveries',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const policyVersion=DEFAULT_POLICY.version,createdAt='2026-11-06T02:00:00.000Z',archivedAt='2026-11-06T03:00:00.000Z';
  for(const [id,status,archive]of [['old','ERROR',archivedAt],['new','SUCCESS',undefined]]){
    store.put('agent_runs',id,{id,question:id,source:'workbench',status,policyVersion,createdAt,archivedAt:archive,
      finalReply:'原答 '+id,steps:status==='ERROR'?[{type:'tool',name:'query_database',status:'ERROR'}]:[],
      sqlCounts:status==='ERROR'?{ok:0,failed:5}:{ok:1,failed:0},riskResult:{level:status==='ERROR'?'high':'low'},annotations:[]});
    store.put('requests','ask-'+id,{id:'ask-'+id,question:'历史查询 '+id,createdAt,archivedAt:archive,policy:{version:policyVersion},
      answer:{kind:'result',content:'查询原答 '+id},elapsedMs:100});
    store.put('answer_delivery',id,{id,conversationId:id,inquiryId:id,policyVersion,createdAt,archivedAt:archive,
      finishedAt:Date.parse(createdAt),receivedAt:Date.parse(createdAt)+1,business:true,question:id,outcomes:{t1:'complete'},waitingTasks:[]});
  }
  store.put('feedback','vote-old',{id:'vote-old',source:'vote',revision:1,runId:'old',vote:'down',policyVersion,
    annotationId:'mark-old',caseId:'issue-old',assessment:{status:'done'},createdAt});
  store.put('annotations','mark-old',{id:'mark-old',feedbackId:'vote-old',caseId:'issue-old',runId:'old',policyVersion,
    question:'old',answer:'原答 old',status:'accepted',verdict:'defect',updatedAt:createdAt,dimensions:{}});
  store.put('cases','issue-old',{id:'issue-old',source:'用户反馈',feedbackId:'vote-old',runId:'old',policyVersion,status:'待处理',question:'old',history:[]});
  const server=createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const get=async path=>{const res=await fetch('http://127.0.0.1:'+server.address().port+path);assert.equal(res.status,200,path);return res.json();};
  const report=await get('/api/ops/monitor');
  assert.equal(report.summary.total,1);assert.equal(report.summary.successRate,100);
  assert.deepEqual(report.observed.sql,{count:1,total:1,percent:100});
  assert.equal(report.observed.completion.total,1);assert.equal(report.total,1);
  assert.deepEqual(report.failedSteps,[]);assert.deepEqual(report.riskDistribution,[{level:'low',count:1}]);
  assert.equal((await get('/api/runs')).total,1);
  assert.equal((await get('/api/admin/requests')).summary.total,1);
  const feed=await get('/api/eval/records?source=conversation');
  assert.equal(feed.total,2);assert.ok(feed.items.every(row=>!row.id.endsWith('old')));
  assert.equal((await get('/api/runs/old')).finalReply,'原答 old');
  assert.equal((await get('/api/admin/requests/ask-old')).answer.content,'查询原答 old');
  assert.equal((await get('/api/eval/records/run:old')).reply,'原答 old');
  assert.equal((await get('/api/eval/records/ask:ask-old')).reply,'查询原答 old');
  assert.equal((await get('/api/ratings')).items.length,1);
  assert.equal((await get('/api/annotations')).items.length,1);
  assert.equal((await get('/api/admin/badcases')).items.length,1);
});
