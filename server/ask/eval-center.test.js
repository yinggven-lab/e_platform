import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {resolve,join,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {RuntimeStore} from './runtime-store.js';
import {createApp} from '../app.js';
import {readEvents} from '../../shared/events.js';
import {activeCases} from './case-library.js';
import {libraryStats,validCoverage} from '../../shared/case-coverage.js';

async function open(store,options={config:{provider:'mock'}}){
  const server=createApp({askOptions:{store,...options}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const request=(path,method='GET',data)=>fetch('http://127.0.0.1:'+server.address().port+path,{method,
    headers:{'Content-Type':'application/json'},body:data&&JSON.stringify(data)});
  async function trial(c,suite){
    const response=await request('/api/agent/run','POST',{evalCaseId:c.id,revision:c.revision,suite});
    assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/event-stream/);
    const events=[];for await(const e of readEvents(response))events.push(e);
    const done=events.at(-1);assert.equal(done.event,'evaluation');
    const {batch:job}=await (await request('/api/eval/batch/'+done.data.jobId)).json();
    assert.equal(job.caseResults[0].status,done.data.status);
    return {events,job,result:job.caseResults[0]};
  }
  return {request,trial,close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();}};
}
const question='订单 HRXC0000031579 出库了吗？';
const example={name:'核对订单是否发货',question,category:'订单与商品供给',expectedBehavior:'result',
  expectedKeywords:[['HRXC0000031579'],['待出库','待发']],requiredCapabilities:['query_orders'],tags:['订单']};

test('library coverage is independent of grading; current candidate results are counted once per case and suite',async t=>{
  const store=new RuntimeStore(':memory:'),http=await open(store);t.after(http.close);
  const library=async()=>(await(await http.request('/api/eval')).json()).cases;
  const cases=await library();assert.ok(cases.every(c=>validCoverage(c.coverage)));
  const a=cases.find(c=>c.id==='E043'),b=cases.find(c=>c.id==='E001'),draft=cases.find(c=>c.id==='Z001');
  assert.deepEqual(a.coverage,{tasks:['metric'],form:'follow'});
  const save=(id,body)=>http.request('/api/eval/cases/'+id,'PATCH',body);
  assert.equal((await save(a.id,{coverage:{tasks:['invented'],form:'follow'},expectedRevision:a.revision})).status,400);
  const coverage={tasks:['metric','analysis'],form:'compound'};
  assert.equal((await save(a.id,{coverage,expectedRevision:a.revision})).status,200);
  const filed=(await library()).find(c=>c.id===a.id);assert.equal(filed.active.revision,a.revision);assert.equal(filed.draft,null);assert.deepEqual(filed.coverage,coverage);
  const result=(c,status,score)=>({id:c.id,revision:c.revision,status,score,executed:true});
  function batch(id,suite,results,baselineResults=[]){
    store.put('evals',id,{id,suite,status:'done',cases:results.map(({id,revision})=>({id,revision})),results,baselineResults,total:results.length});
  }
  batch('first','regression',[result(a,'PASS',98),result(b,'PASS',null)]);
  batch('second','regression',[result(a,'FAIL',86),result(b,'ERROR',0)],[result(a,'PASS',100)]);
  batch('old','regression',[{...result(a,'PASS',100),revision:'previous'}]);
  batch('trial','draft',[result(draft,'PASS',null),result(a,'PASS',100)]);
  batch('skipped','regression',[{...result(a,'ERROR',0),executed:false}]);
  const rows=(await library()).filter(c=>[a.id,b.id,draft.id].includes(c.id)).map(head=>({head,suites:head.active?['regression']:['draft']}));
  const s=libraryStats(rows,'regression');assert.deepEqual(s,{total:3,ran:3,ranBySuite:{regression:2,draft:1},regression:2,draft:1,passed:0,failed:1,scored:1,average:86});
  const trials=libraryStats(rows,'draft');assert.equal(trials.passed,1);assert.equal(trials.average,null);
});

test('one library persists CRUD and a single real SSE run; revised keywords change the decision and frozen reports survive deletion',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zhiying-eval-center-')),file=join(dir,'test.sqlite');
  let store=new RuntimeStore(file),http=await open(store);
  t.after(async()=>{await http.close();assert.ok(resolve(dir).startsWith(resolve(tmpdir())+sep+'zhiying-eval-center-'));rmSync(dir,{recursive:true,force:true});});
  const create=await http.request('/api/eval/cases','POST',example);assert.equal(create.status,200);const c=await create.json();
  await http.close();store=new RuntimeStore(file);http=await open(store);
  const list=async()=>await(await http.request('/api/eval')).json(),catalog=await list();
  assert.ok(catalog.skills.length&&catalog.tools.some(t=>t.id==='query_orders')&&catalog.batches);
  assert.equal(catalog.cases.find(x=>x.id===c.id).name,example.name);assert.ok(!activeCases(store).some(x=>x.id===c.id));
  const path='/api/eval/cases/'+c.id;
  for(const input of [{expectedPrice:-1},{expectedKeywords:[[]]},{category:'未知'},{forbiddenCapabilities:['query_orders']},{difficulty:'unknown'}])
    assert.equal((await http.request(path,'PATCH',input)).status,400);
  assert.equal((await http.request('/api/agent/run','POST',{evalCaseId:c.id,revision:c.revision,suite:'regression'})).status,400);
  const first=await http.trial(c,'draft');
  assert.equal(first.job.suite,'draft');
  assert.equal(first.result.status,'PASS',first.result.reason);
  assert.ok(first.events.some(e=>e.event==='final'&&e.data.finalReply.includes('36.5')));
  assert.equal(first.result.runId,(await(await http.request('/api/runs/'+first.result.runId)).json()).id);
  assert.ok(first.result.events.every(e=>e.runId===first.result.runId));assert.ok(first.result.evidence.every(e=>e.runId===first.result.runId));
  const generated=await(await http.request('/api/eval/source/'+first.result.runId)).json();assert.deepEqual(generated.turns,[question]);
  const fromRun=await http.request('/api/eval/cases','POST',{...example,sourceRunId:generated.sourceRunId,turns:generated.turns});
  assert.equal(fromRun.status,400);assert.match((await fromRun.json()).error,/标注/);
  const updated=await(await http.request(path,'PATCH',{expectedRevision:c.revision,expectedKeywords:[['找不到的关键词']]})).json();
  assert.notEqual(updated.revision,c.revision);assert.equal((await http.request(path,'PATCH',{expectedRevision:c.revision,expectedPrice:1})).status,409);
  const second=await http.trial(updated);assert.equal(second.result.status,'FAIL');assert.notEqual(first.result.runId,second.result.runId);
  assert.equal(first.result.content,second.result.content);assert.deepEqual(second.result.keywordMisses,[['找不到的关键词']]);
  assert.ok(!second.result.issueId);assert.deepEqual(store.get('evals',first.job.id).cases[0].expectedKeywords,c.expectedKeywords);
  assert.equal((await http.request(path+'/confirm','POST',{confirm:true,revision:updated.revision})).status,200);
  assert.ok(activeCases(store).some(x=>x.id===c.id));
  assert.equal((await http.request('/api/agent/run','POST',{evalCaseId:c.id,revision:updated.revision,suite:'draft'})).status,400);
  const copy=await(await http.request(path+'/copy','POST',{})).json();assert.notEqual(copy.id,c.id);assert.equal(copy.status,'draft');
  assert.equal((await http.request(path,'PATCH',{enabled:false})).status,200);assert.ok(!activeCases(store).some(x=>x.id===c.id));
  assert.equal((await http.request('/api/agent/run','POST',{evalCaseId:c.id,revision:updated.revision})).status,400);
  assert.equal((await http.request(path,'PATCH',{enabled:true})).status,200);assert.ok(activeCases(store).some(x=>x.id===c.id));
  assert.equal((await http.request(path,'DELETE',{})).status,200);assert.ok(!(await list()).cases.some(x=>x.id===c.id));
  assert.equal((await http.request(path,'PATCH',{enabled:true})).status,404);assert.ok(store.get('evals',first.job.id));
});

test('a provider failure becomes a traceable ERROR and no repair, while an unavailable semantic judge is REVIEW',async t=>{
  const offline=await open(new RuntimeStore(':memory:'));t.after(()=>offline.close());
  const c=await(await offline.request('/api/eval/cases','POST',{...example,llmJudgePrompt:'是否讲清楚实际发货状态？'})).json();
  const pending=await offline.trial(c);assert.equal(pending.result.status,'REVIEW',pending.result.reason);
  const store=new RuntimeStore(':memory:'),http=await open(store,{config:{provider:'openai-compatible',baseURL:'https://model.test/v1',model:'unavailable',key:'test-only'},
    fetchImpl:async()=>new Response('model unavailable',{status:503})});t.after(()=>http.close());
  const confirmed=await(await http.request('/api/eval/cases','POST',example)).json();
  await http.request('/api/eval/cases/'+confirmed.id+'/confirm','POST',{confirm:true,revision:confirmed.revision});
  const failed=await http.trial(confirmed);
  assert.equal(failed.result.status,'ERROR');assert.equal(failed.result.passed,null);assert.ok(failed.result.error&&failed.result.runId);
  assert.ok(failed.result.events.some(x=>x.event==='error'));assert.equal(store.list('cases').length,0);
});
