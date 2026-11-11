import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,cpSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {RuntimeStore,promptReleaseKey} from '../ask/runtime-store.js';
import {skillsDirectory} from '../skills/registry.js';
import {operationsPath} from '../data/paths.js';
import {archiveWorkspace,loadHostedWorkspace} from './workspace.js';
import {createHostedApp} from './app.js';
import {readEvents} from '../../shared/events.js';

test('returning visitors get the current router once and keep their original records',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zy-release-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  cpSync(skillsDirectory,join(dir,'skills'),{recursive:true});
  const previous=new RuntimeStore(join(dir,'workspace.sqlite'));
  const prompt=previous.selectPrompt(),oldRelease=previous.release();
  const {id,...historicalPrompt}=prompt;
  delete historicalPrompt.routingContractVersion;
  delete historicalPrompt.modules.router;
  previous.db.prepare('UPDATE prompt_versions SET body=? WHERE id=1').run(JSON.stringify(historicalPrompt));
  previous.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run('settings',promptReleaseKey);
  previous.put('settings','prompt-release:'+prompt.planningContractVersion,oldRelease);
  previous.put('agent_runs','earlier-run',{id:'earlier-run',question:'上月销售额'});
  previous.close();

  let saved={bytes:archiveWorkspace(dir),etag:'original'},writes=0;
  const storage={
    read:async()=>saved,
    write:async(_path,bytes,etag)=>{
      if(saved.etag!==etag)throw Object.assign(new Error('Concurrent activation'),{status:409});
      saved={bytes,etag:String(++writes)};
      return saved.etag;
    }
  };
  const visits=await Promise.all([loadHostedWorkspace(storage,'visitor'),loadHostedWorkspace(storage,'visitor')]);
  for(const {space} of visits){
    try{
      assert.ok(space.store.selectPrompt().modules.router);
      assert.equal(space.store.prompts().length,2);
      assert.deepEqual(space.store.prompt(id),{...historicalPrompt,id});
      assert.equal(space.store.get('agent_runs','earlier-run').question,'上月销售额');
    }finally{space.close();}
  }
  assert.equal(writes,1);
});

test('independent Vercel instances share durable visitor state, without leaking it between visitors',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zy-host-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  cpSync(skillsDirectory,join(dir,'skills'),{recursive:true});new RuntimeStore(join(dir,'workspace.sqlite')).close();
  const files=new Map(),jobs=[],seed=archiveWorkspace(dir);
  let version=0,holdWrite;
  const storage={read:async path=>files.get(path)||null,write:async(path,bytes,etag)=>{
    if(holdWrite)await holdWrite;
    assert.equal(files.get(path)?.etag,etag);const next=String(++version);files.set(path,{bytes,etag:next});return next;
  },remove:async path=>files.delete(path)};
  const nodes=[];
  for(let n=0;n<2;n++){
    const server=createHostedApp({seed,storage,database:operationsPath,keepAlive:job=>jobs.push(job)}).listen(0,'127.0.0.1');
    await once(server,'listening');nodes.push('http://127.0.0.1:'+server.address().port);
    t.after(()=>new Promise(r=>server.close(r)));
  }
  const cookie=async()=> (await fetch(nodes[0]+'/api/workspace',{method:'POST'})).headers.get('set-cookie').split(';')[0];
  const a=await cookie(),b=await cookie();assert.notEqual(a,b);
  const req=(n,path,body,visitor=a)=>fetch(nodes[n]+path,{method:body?'POST':'GET',headers:{cookie:visitor,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  const json=async(...args)=>{const r=await req(...args),value=await r.json();assert.ok(r.ok,JSON.stringify(value));return value;};
  // The visitor can see a step while the durable write is held. Neither the
  // answer nor the final timeline can be observed until that write succeeds.
  let release;holdWrite=new Promise(r=>{release=r;});
  const deadline=AbortSignal.timeout(6000);
  try{
    const stream=await fetch(nodes[0]+'/api/agent/run',{method:'POST',signal:deadline,headers:{cookie:b,'Content-Type':'application/json'},
      body:JSON.stringify({source:'workbench',conversationId:'stream-proof',question:'查询订单 OUBWJ0000031176 的发货进度'})});
    const it=readEvents(stream);
    assert.equal((await it.next()).value.event,'run');
    const progress=(await it.next()).value;assert.equal(progress.event,'orchestration');assert.equal(progress.data.status,'RUNNING');assert.equal(version,0);
    release();holdWrite=null;
    const rest=[];for await(const e of it)rest.push(e);
    assert.ok(version>0);assert.deepEqual(rest.slice(-2).map(e=>e.event),['final','done']);
    assert.equal(rest.at(-1).data.orchestration.status,'SUCCESS');
  }finally{release();holdWrite=null;}
  const ask=async(n,question,context)=>{
    const r=await req(n,'/api/agent/run',{question,context,conversationId:'visitor-chat',source:'workbench'}),stream=await r.text();
    assert.ok(r.ok,stream);return JSON.parse(/event: final\ndata: ([^\n]+)/.exec(stream)[1]);
  };
  const low=await ask(0,'查华东仓蛋奶油的未占用库存'),choice=low.presentation.answer.choices.find(c=>c.label.includes('0104011001'));
  assert.equal((await json(1,'/api/runs/'+low.id)).sqlCounts.ok,0);
  const correct=await ask(1,choice.question,choice.context);assert.match(correct.finalReply,/195\.5 箱/);
  const feedback=await json(0,'/api/feedback',{runId:correct.id,vote:'down',reason:'解释不清'});
  assert.ok((await json(1,'/api/ratings')).items.some(r=>r.id===feedback.id));
  assert.equal((await req(1,'/api/runs/'+correct.id,undefined,b)).status,404);
  const prompts=await json(0,'/api/admin/prompts');
  const saved=await json(1,'/api/admin/prompts',{expectedActive:prompts.release.active,modules:prompts.versions[0].modules,note:'跨实例保存核对'});
  assert.equal((await json(0,'/api/admin/prompts')).release.active,saved.id);
  assert.equal((await json(1,'/api/admin/prompts',undefined,b)).release.active,prompts.release.active);
  assert.equal((await req(0,'/api/admin/model/test',{provider:'openai-compatible'})).status,403);
  const {batchId}=await json(0,'/api/eval/batch/run',{caseIds:['E001'],name:'跨实例复跑'});
  await Promise.all(jobs);
  const {batch}=await json(1,'/api/eval/batch/'+batchId);
  assert.equal(batch.status,'done');assert.equal(batch.completed,1);assert.ok(batch.caseResults[0].runId);
  // A real rubric turn waits for a UI click; the other instance has no local
  // handle for this batch and must send the choice back to its live worker.
  const manual=await json(0,'/api/eval/batch/run',{caseIds:['R04'],interactive:true});
  const url='/api/eval/batch/'+manual.batchId;
  try{
    let pending;
    for(let i=0;i<30&&!pending;i++){await delay(250);pending=(await json(1,url)).batch.pendingAction;}
    assert.ok(pending,'应等待用户点击商品');
    const sku=pending.answer.choices.find(c=>c.label.includes('0104011001'));
    assert.ok((await json(1,url+'/action',{actionId:pending.id,question:sku.question,context:sku.context})).ok);
    await Promise.all(jobs);
    const report=(await json(0,url)).batch;
    assert.equal(report.status,'done');assert.equal(report.pendingAction,undefined);
    assert.ok(report.caseResults[0].runIds.length>=3);
  }finally{
    if((await json(1,url)).batch.status==='running')await req(1,url+'/stop',{});
  }
});
