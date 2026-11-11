import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../app.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { SkillRegistry, skillsDirectory } from '../skills/registry.js';
import { executeRun } from './runner.js';
import { mockDraft } from './planner.js';
import { workspacePolicy } from '../ask/policy.js';

const model={provider:'openai-compatible',key:'fixture',model:'fixture-model',baseURL:'https://model.invalid'};
const response=value=>Response.json({choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value)}}]});
async function fixture(t,options={}){
  const root=mkdtempSync(join(tmpdir(),'zhiying-management-')),dir=join(root,'skills'),db=join(root,'runtime.sqlite');
  cpSync(skillsDirectory,dir,{recursive:true});
  const registry=new SkillRegistry(dir),store=new RuntimeStore(db),opts={store,skillRegistry:registry,config:{provider:'mock'},...options};
  const server=createApp({askOptions:opts}).listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep+'zhiying-management-'));rmSync(root,{recursive:true,force:true});});
  const get=async path=>(await fetch(base+path)).json();
  const post=(path,value)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  return {root,dir,registry,store,opts,db,get,post};
}
const fields=c=>({allowedSkills:c.allowedSkills,allowedTools:c.allowedTools,mandatoryCapabilities:c.mandatoryCapabilities});
const previewBody=data=>({question:'有什么值得我关注的经营问题',expectedVersion:data.configuration.version,expectedPromptVersion:data.prompt.version});

test('Skill save archives both versions, exposes body/diff/changeNote and survives registry restart',async t=>{
  const f=await fixture(t),s=f.registry.get('business-overview');
  const source=readFileSync(join(f.dir,s.id+'.md'),'utf8'),next=s.systemPrompt+'\n核对每项证据的统计期间。';
  const result=await f.post('/api/skills/'+s.id+'/config',{systemPrompt:next,changeNote:'补充期间核对',expectedRevision:s.revision});
  assert.equal(result.status,200);const after=await result.json();
  const list=await f.get('/api/skills/'+s.id+'/versions');assert.ok(list.versions.some(v=>v.revision===s.revision));assert.ok(list.versions.some(v=>v.revision===after.revision&&v.current));
  const old=await f.get('/api/skills/'+s.id+'/versions/'+s.revision),detail=await f.get('/api/skills/'+s.id+'/versions/'+after.revision);
  assert.equal(old.source,source);assert.equal(detail.changeNote,'补充期间核对');assert.equal(detail.systemPrompt,next);assert.match(detail.diff,/\+核对每项证据的统计期间/);
  assert.equal(new SkillRegistry(f.dir).versionDetail(s.id,after.revision).source,detail.source);
  assert.equal((await f.post('/api/skills/'+s.id+'/config',{name:'陈旧编辑',changeNote:'冲突检查',expectedRevision:s.revision})).status,409);
  assert.equal(f.registry.get(s.id).revision,after.revision);
});

test('snapshot write failure and invalid fields preserve the exact active Skill bytes',async t=>{
  const f=await fixture(t),s=f.registry.get('margin-diagnosis'),path=join(f.dir,s.id+'.md'),bytes=readFileSync(path,'utf8');
  // A regular file where a snapshot directory is required causes a real filesystem error.
  const history=join(f.dir,'.versions');
  if(readFileSync(path,'utf8')!==bytes)assert.fail('fixture changed');
  // This fixture has no changes; remove only its copied history if the developer workspace has history.
  assert.ok(resolve(history).startsWith(resolve(f.root)+sep));rmSync(history,{recursive:true,force:true});writeFileSync(history,'not a directory');
  const failed=await f.post('/api/skills/'+s.id+'/config',{name:'新名称',changeNote:'写入失败检查',expectedRevision:s.revision});
  assert.equal(failed.status,500);assert.equal((await failed.json()).code,'SAVE_FAILED');assert.equal(readFileSync(path,'utf8'),bytes);
  assert.equal((await f.post('/api/skills/'+s.id+'/config',{temperature:99,changeNote:'非法参数',expectedRevision:s.revision})).status,400);
  assert.equal(readFileSync(path,'utf8'),bytes);
});

test('Tool test returns server input/output/timing, rejects fabricated success and scopes output examples',async t=>{
  const f=await fixture(t),tools=(await f.get('/api/tools')).tools,tool=tools.find(t=>t.id==='risk-check');
  const ok=await f.post('/api/tools/risk-check/test',{input:tool.testInput});assert.equal(ok.status,200);const result=await ok.json();
  assert.equal(result.ok,true);assert.deepEqual(result.input,tool.testInput);assert.equal(typeof result.elapsedMs,'number');assert.equal(typeof result.output.allowed,'boolean');
  assert.deepEqual((await f.get('/api/tools')).tools.find(t=>t.id==='risk-check').outputExample.output,result.output);
  const forged=await f.post('/api/tools/risk-check/test',{input:tool.testInput,ok:true,output:{allowed:true},elapsedMs:0});assert.equal(forged.status,400);assert.equal((await forged.json()).ok,false);
  const bad=await f.post('/api/tools/risk-check/test',{input:{unexpected:1}}),failure=await bad.json();assert.equal(bad.status,400);assert.equal(failure.ok,false);assert.equal(failure.output,null);assert.equal(typeof failure.elapsedMs,'number');assert.deepEqual(failure.input,{unexpected:1});
  f.store.put('settings','workspace_policy',{...workspacePolicy(f.store),version:'other-scope'});
  assert.equal((await f.get('/api/tools')).tools.find(t=>t.id==='risk-check').outputExample,null);
});

test('Planner settings persist and constrain the actual Agent; stale saves and risk omission are rejected',async t=>{
  const f=await fixture(t),before=await f.get('/api/planner'),configuration=fields(before.configuration);
  configuration.allowedSkills=configuration.allowedSkills.filter(id=>id!=='business-overview');
  const res=await f.post('/api/planner',{...configuration,changeNote:'限制综合巡检能力',expectedVersion:before.configuration.version});assert.equal(res.status,200);const saved=await res.json();
  const reopened=new RuntimeStore(f.db);assert.equal(reopened.get('settings','planner').version,saved.version);reopened.close();
  assert.equal((await f.post('/api/planner',{...configuration,changeNote:'旧版本覆盖',expectedVersion:before.configuration.version})).status,409);
  const invalid={...configuration,mandatoryCapabilities:[]};assert.equal((await f.post('/api/planner',{...invalid,changeNote:'移除风险检查',expectedVersion:saved.version})).status,400);
  const data=await f.get('/api/planner'),preview=await (await f.post('/api/planner/preview',previewBody(data))).json();
  assert.equal(preview.validation.valid,false);assert.ok(preview.validation.errors.some(e=>e.code==='PLANNER_NOT_ALLOWED'&&e.capability==='business-overview'));
  const run=await executeRun({question:'有什么值得我关注的经营问题'},f.opts);
  assert.equal(run.status,'DEGRADED');assert.equal(run.plannerVersion,saved.version);assert.ok(!run.steps.some(s=>s.type==='skill'));assert.ok(run.validationErrors.some(e=>e.code==='PLANNER_NOT_ALLOWED'));
  assert.ok(run.riskResult.allowed);
});

test('Planner preview uses the same real model payload and validator, without running Tools or Skills',async t=>{
  let calls=0,payload;
  const f=await fixture(t,{config:model,fetchImpl:async(_url,init)=>{
    payload=JSON.parse(init.body);const input=JSON.parse(payload.messages[1].content);
    if(input.metricCatalog)return response({route:'planner'});
    calls++;return response(mockDraft({question:input.question}));
  }});
  const data=await f.get('/api/planner');assert.ok(data.prompt.systemPrompt);assert.equal(data.model.model,model.model);assert.ok(!JSON.stringify(data).includes('"key"'));
  const res=await f.post('/api/planner/preview',previewBody(data));assert.equal(res.status,200);const p=await res.json();
  assert.equal(calls,1);assert.equal(p.validation.valid,true,JSON.stringify(p.validation));assert.equal(p.executed,false);assert.ok(p.plan.selectedSkills.includes('business-overview'));assert.ok(p.plan.selectedTools.includes('scan_business_signals'));
  assert.equal(f.store.list('agent_runs').length,0);assert.equal(f.store.list('tool_examples').length,0);assert.equal(payload.messages[0].content,data.prompt.systemPrompt);
  const draft={...fields(data.configuration),mandatoryCapabilities:['risk-check','sales-performance']};
  const extra=await (await f.post('/api/planner/preview',{...previewBody(data),configuration:draft})).json();
  assert.equal(extra.validation.valid,false);assert.ok(extra.validation.errors.some(e=>e.capability==='sales-performance'));
  assert.ok(!Object.hasOwn(JSON.parse(payload.messages.at(-1).content),'draft'));
});

test('the workbench preview bypasses the planning model for a fixed request, while a model connection test must call it',async t=>{
  let calls=0;
  const f=await fixture(t,{config:model,fetchImpl:async(_url,init)=>{
    calls++;const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    if(input.metricCatalog)return response({route:'metric',metrics:['sales_amount'],period:'上月',region:'华东'});
    assert.ok(input.schema);return response(mockDraft({question:input.question}));
  }});
  const data=await f.get('/api/planner');
  const preview=await (await f.post('/api/planner/preview',{...previewBody(data),question:'上月华东销售额是多少？'})).json();
  assert.equal(preview.fixedWorkflow,'summarize_metrics');assert.equal(preview.executed,false);assert.equal(preview.validation.valid,true);
  assert.equal(preview.routing.source,'router');assert.equal(calls,1);assert.equal(f.store.list('agent_runs').length,0);
  const probe=await f.post('/api/admin/model/test',model);
  assert.equal(probe.status,200);assert.equal((await probe.json()).ok,true);assert.equal(calls,2);
});

test('Planner preview exposes illegal capability/risk errors and safe JSON fallback',async t=>{
  let behavior='invalid';
  const f=await fixture(t,{config:model,fetchImpl:async(_url,init)=>{
    if(JSON.parse(JSON.parse(init.body).messages[1].content).metricCatalog)return response({route:'planner'});
    if(behavior==='json')return response('not valid JSON');
    const d=mockDraft({question:JSON.parse(JSON.parse(init.body).messages[1].content).question});
    d.understanding.tasks[0].skills=['fabricated-skill'];
    return response(d);
  }});
  const data=await f.get('/api/planner');
  const invalid=await (await f.post('/api/planner/preview',previewBody(data))).json();assert.equal(invalid.validation.valid,false);assert.ok(invalid.validation.errors.some(e=>e.code==='INVALID_PLAN'));assert.equal(invalid.plan,null);
  behavior='json';const failed=await (await f.post('/api/planner/preview',previewBody(data))).json();assert.equal(failed.plan,null);assert.equal(failed.validation.valid,false);assert.match(failed.planningError,/JSON/);assert.deepEqual(failed.validation.errors.map(e=>e.code),['JSON_PARSE_FAILED']);
});

test('Router drafts preview the actual model, stay isolated until saved, and become the workbench version on save',async t=>{
  const calls=[],directive='工程试问统一交给 Planner。';
  const f=await fixture(t,{config:model,fetchImpl:async(_,init)=>{
    const {messages}=JSON.parse(init.body),input=JSON.parse(messages[1].content);
    if(input.metricCatalog){
      calls.push(messages[0].content);
      return response(messages[0].content.endsWith(directive)?{route:'planner'}:{route:'rule'});
    }
    assert.ok(input.schema);return response(mockDraft({question:input.question}));
  }});
  const data=await f.get('/api/planner'),admin=await f.get('/api/admin/prompts'),current=f.store.selectPrompt();
  assert.equal(data.routerPrompt.systemPrompt,current.modules.router.systemPrompt);
  assert.ok(admin.modules.some(m=>m.id==='router'));assert.ok(admin.preview.router.metricCatalog.sales_amount);
  const modules=structuredClone(current.modules);modules.router.systemPrompt+='\n'+directive;
  const options={...previewBody(data),question:'毛利率如何计算？',routeOnly:true};
  const preview=async body=>(await f.post('/api/planner/preview',body)).json();
  assert.equal((await preview(options)).routing.route,'rule');
  const draft=await preview({...options,modules});assert.equal(draft.routing.route,'planner');
  assert.equal(draft.draft,true);assert.equal(draft.executed,false);assert.equal(f.store.list('agent_runs').length,0);
  assert.equal(f.store.release().active,current.id);assert.deepEqual(calls,[current.modules.router.systemPrompt,modules.router.systemPrompt]);
  const saved=await(await f.post('/api/admin/prompts',{modules,note:'测试路由版本',expectedActive:current.id})).json();
  const run=await executeRun({question:'查询订单'},f.opts);
  assert.equal(run.status,'NEEDS_INPUT',run.error);
  assert.deepEqual(run.steps.slice(0,2).map(s=>s.name),['intent-router','planner']);
  assert.equal(run.steps[0].output.promptVersion,saved.id);assert.equal(run.promptSnapshot.modules.router.systemPrompt,modules.router.systemPrompt);
  assert.equal((await f.post('/api/planner/preview',options)).status,409);
  const direct=await preview({...options,expectedPromptVersion:saved.id,question:'订单 HRXC0000031579 的发货进度'});
  assert.equal(direct.routing.source,'direct');assert.equal(calls.length,3);
});
