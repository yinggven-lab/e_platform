import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../app.js';
import {RuntimeStore} from '../ask/runtime-store.js';

test('A/B runs both pinned Prompt versions on the same case and leaves the active Prompt alone', async t=>{
  const store=new RuntimeStore(':memory:');
  const baseline=store.selectPrompt();
  const candidate=store.savePrompt({modules:baseline.modules,note:'用于对照'},baseline.id);
  const server=createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const start=(a,b)=>fetch(base+'/api/ab-tests',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({baselineId:a,promptId:b,caseIds:['S001']})});
  assert.equal((await start(candidate.id,candidate.id)).status,400);
  const response=await start(baseline.id,candidate.id);
  assert.equal(response.status,200);
  const {id}=await response.json();
  let job;
  for(let attempt=0;attempt<100;attempt++){
    job=await (await fetch(base+'/api/ab-tests/'+id)).json();
    if(!['queued','running'].includes(job.status))break;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.equal(job.status,'done');
  assert.deepEqual(job.baselineResults.map(r=>r.id),['S001']);
  assert.deepEqual(job.results.map(r=>r.id),['S001']);
  assert.equal(store.selectPrompt().id,candidate.id);
  const listing=await (await fetch(base+'/api/ab-tests')).json();
  assert.equal(listing.items[0].id,id);
  assert.equal((await (await fetch(base+'/api/eval/batch/'+id)).json()).batch.caseSetHash,job.caseSetHash);
  store.put('settings','workspace_policy',{...job.snapshot.policy,version:'changed'});
  for(const path of ['/api/ab-tests/'+id,'/api/eval/batch/'+id]) assert.equal((await fetch(base+path)).status,404);
  assert.equal((await (await fetch(base+'/api/ab-tests')).json()).items.length,0);
});
