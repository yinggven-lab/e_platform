import {salesAmount} from '../data/test-helpers.js';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {RuntimeStore} from './runtime-store.js';
import {saveCase,confirmCase,activeCases,caseLibrary} from './case-library.js';
import {startEvaluation,publicationEvidence,compareResults} from './evaluation.js';
import {createIssue,updateIssue,issueDetail,linkIssues} from './issues.js';
import {createApp} from '../app.js';
import {providerConfig,validateModelConfig} from './provider.js';
const root=mkdtempSync(join(tmpdir(),'zhiying-ops-')),store=new RuntimeStore(join(root,'ops.sqlite')),config={provider:'mock'};
after(()=>{store.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+'\\zhiying-ops-'));rmSync(root,{recursive:true,force:true});});
const seed={turns:['最近销售怎么样','上月','销售额'],type:'歧义',expectedKind:'result',expected_metrics:['sales_amount'],expected_values:{sales_amount:salesAmount()},expected_plan:{start:'2026-09-01',end:'2026-09-30'},note:'工程夹具：复核现有多轮契约'};
test('draft cases never replace active expectations; confirmation creates versioned exploration set',()=>{
 const a=saveCase(store,seed);assert.ok(!activeCases(store).some(c=>c.id===a.id));confirmCase(store,a.revision);
 assert.equal(activeCases(store).find(c=>c.id===a.id).revision,a.revision);
 const b=saveCase(store,{...seed,id:a.id,expected_values:{sales_amount:1}});
 assert.equal(activeCases(store).find(c=>c.id===a.id).revision,a.revision);
 assert.equal(caseLibrary(store).find(c=>c.id===a.id).draft.revision,b.revision);
});
test('comparison pins both prompts and all turns; old evidence invalidates when a case or model changes',async()=>{
 const c=saveCase(store,seed);confirmCase(store,c.revision);
 const p=store.savePrompt({...store.prompt('p1'),note:'工程对照候选'});
 const job=await startEvaluation({store,config,promptId:p.id,baselineId:'p1',caseIds:[c.id]}).promise;
 assert.equal(job.status,'done');assert.equal(job.results[0].pass,true);assert.equal(job.baselineResults[0].pass,true);
 assert.equal(job.results[0].events.filter(e=>e.event==='run').length,3);assert.equal(job.comparisons[0].change,'无变化');
 assert.equal(publicationEvidence(store,config,p.id,job.id).caseCount,1);
 assert.throws(()=>publicationEvidence(store,{...config,model:'changed'},p.id,job.id),/环境|变化/);
 const changed=saveCase(store,{...seed,id:c.id,note:'工程测试修订'});confirmCase(store,changed.revision);
 assert.equal(job.cases[0].revision,c.revision);assert.throws(()=>publicationEvidence(store,config,p.id,job.id),/案例已更新/);
});
test('review cannot claim solved without matching current regression and a released fix',async()=>{
 store.recordRequest({id:'r1',question:'上月销售额',context:null,answer:{requestId:'r1',kind:'result',content:'工程夹具'},events:[]});
 const issue=createIssue(store,{requestId:'r1',reason:'核对回复'});
 assert.throws(()=>saveCase(store,{...seed,sourceIssue:issue.id}),/标注/);
 const mark={id:'review-r1',requestId:'r1',caseId:issue.id,status:'accepted',verdict:'defect',updatedAt:new Date().toISOString(),
   question:'上月销售额',answer:'工程夹具',expectedAnswer:'上月，含税销售额为 '+salesAmount().toLocaleString('zh-CN')+'元。'};
 store.put('annotations',mark.id,mark);
 const c=saveCase(store,{...seed,turns:[mark.question],sourceAnnotation:mark.id,sourceIssue:issue.id});confirmCase(store,c.revision);
 const p=store.savePrompt({...store.prompt('p1'),note:'用于验证的修复'}),j=await startEvaluation({store,config,promptId:p.id,caseIds:[c.id]}).promise;
 assert.equal(j.results[0].status,'PASS',j.results[0].reason);
 const review={status:'已解决',category:'表达不清',review:'工程复核',fixType:'Prompt',fixVersion:p.id,fixNote:'保留可追溯依据',regressionCaseId:c.id,verificationId:j.id};
 assert.throws(()=>updateIssue(store,issue.id,{...review,fixVersion:'p1'}),/当前生效/);
 updateIssue(store,issue.id,review);
 store.feedback({requestId:'r1',vote:'down',reason:'解释不清',comment:'再次提交'});
 const saved=store.get('cases',issue.id);assert.equal(saved.status,'已解决');assert.equal(saved.verificationId,j.id);assert.ok(saved.history.some(h=>h.action==='复核'));
 updateIssue(store,issue.id,{...review,status:'待处理',review:'发布后复发，重新核对'});
 assert.ok(store.get('cases',issue.id).history.some(h=>h.action==='重新打开'));
});
test('evaluation failures link to actual immutable events; manual issue grouping retains every source',async()=>{
 const c=saveCase(store,{...seed,expected_values:{sales_amount:1}});confirmCase(store,c.revision);
 const j=await startEvaluation({store,config,promptId:'p1',caseIds:[c.id]}).promise;
 assert.equal(j.results[0].pass,false);
 const issue=store.get('cases',j.id+'-'+c.id),detail=issueDetail(store,issue);
 assert.ok(detail.evaluation.events.length);assert.equal(detail.evaluationMeta.promptId,'p1');
 store.recordRequest({id:'r2',question:'工程测试',answer:{kind:'clarification',content:'请补充时间'},events:[]});
 const second=createIssue(store,{requestId:'r2',reason:'同类待核对'});linkIssues(store,issue.id,second.id);
 assert.equal(store.get('cases',second.id).parentId,issue.id);assert.throws(()=>linkIssues(store,second.id,issue.id),/循环|归并/);
});
test('comparison distinguishes regression, improvement, error and unchanged without weighted score',()=>{
 const before=[{id:'a',pass:true},{id:'b',pass:false},{id:'c',pass:true},{id:'d',pass:true}];
 assert.deepEqual(compareResults(before,[{id:'a',pass:false},{id:'b',pass:true},{id:'c',pass:false,error:'timeout'},{id:'d',pass:true}]).map(r=>r.change),['退化','改善','未完成','无变化']);
});
test('cancelled evaluation cannot become publication evidence',async()=>{
 const j=startEvaluation({store,config,promptId:'p1'});j.cancel();const result=await j.promise;
 assert.equal(result.status,'cancelled');assert.throws(()=>publicationEvidence(store,config,'p1',j.id),/已经完成/);
});
test('overview separates normal clarification/refusal, errors, cancelled calls and previews; previews do not publish',async()=>{
 const app=createApp({askOptions:{store,config}}),server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port;
 try{
  for(const [id,answer,error,cancelled] of [['normal-c',{kind:'clarification',content:'补充范围'}],['normal-r',{kind:'refused',content:'越界'}],['failure',null,'连接失败'],['cancel',null,'中断',true]])store.recordRequest({id,question:id,answer,error,cancelled,events:[],elapsedMs:100});
  const active=store.release().active,count=store.list('requests').length;
  const res=await fetch(base+'/api/admin/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:'上月销售额',draft:store.prompt('p1')})});
  const preview=await res.json();assert.equal(res.status,200);assert.equal(preview.answer.kind,'result');assert.equal(store.list('requests').length,count);assert.equal(store.release().active,active);assert.equal(store.list('previews').length,1);
  const summary=await(await fetch(base+'/api/admin/requests')).json();assert.equal(summary.summary.errors,1);assert.ok(summary.counts.clarification>=1);assert.equal(summary.counts.refused,1);assert.equal(summary.counts.cancelled,1);
  const bad=await fetch(base+'/api/admin/prompts/publish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'p1',percent:100,confirm:true,review:'missing proof'})});
  assert.equal(bad.status,404);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('model drafts are independent of Prompt activation and untested real connections cannot activate',async()=>{
 const isolated=new RuntimeStore(join(root,'model-release.sqlite'));
 const original={provider:'openai-compatible',baseURL:'https://model.example/v1',model:'original',key:'engineering-secret-never-return'};
 isolated.put('settings','model',original);
 const app=createApp({askOptions:{store:isolated}}),server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port;
 const post=async(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  assert.equal((await post('/api/admin/model',{...original,model:'untested',key:''})).status,200);
  assert.equal((await post('/api/admin/model/activate',{confirm:true})).status,400);
  assert.deepEqual(providerConfig({},isolated),original);
  const visible=await(await fetch(base+'/api/admin/model')).json();assert.equal(visible.draftPending,true);
  assert.ok(!JSON.stringify(visible).includes(original.key));
  const p=isolated.savePrompt({...isolated.prompt('p1'),note:'即时保存，不改变连接'});
  assert.equal(isolated.selectPrompt().id,p.id);assert.deepEqual(providerConfig({},isolated),original);
  assert.equal((await post('/api/admin/model',{provider:'mock'})).status,200);
  assert.equal((await post('/api/admin/model/activate',{})).status,400);
  assert.equal((await post('/api/admin/model/activate',{confirm:true})).status,200);
  assert.equal(providerConfig({},isolated).provider,'mock');assert.equal(isolated.get('settings','model_draft'),null);
  assert.equal(isolated.selectPrompt().id,p.id);
  assert.ok(!JSON.stringify(isolated.list('audit')).includes(original.key));
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));isolated.close();}
});

test('a blank credential cannot forward a saved key to a different model destination',()=>{
 const prior={provider:'openai-compatible',baseURL:'https://a.example/v1',model:'m',key:'secret'};
 assert.equal(validateModelConfig({...prior,key:''},prior).key,'secret');
 assert.throws(()=>validateModelConfig({...prior,baseURL:'https://b.example/v1',key:''},prior),/密钥/);
});
