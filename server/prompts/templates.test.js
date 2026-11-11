import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultModules } from './defaults.js';
import { placeholders, promptDocument, renderPrompt, promptMessages, skillPromptContext } from '../../shared/prompt-templates.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { createApp } from '../app.js';
import { executeRun } from '../agent/runner.js';
import { mockDraft } from '../agent/planner.js';
import { runSkill } from '../agent/evidence.js';
import { loadSkill } from '../skills/registry.js';

test('User expansion preserves missing/null/zero and resolves nested inputs and same-role references',()=>{
  const modules=defaultModules();
  modules.writing.userPrompt='区域 {{input.scope.region}}；{{input.facts.0.text}}；{{input.missing}}；{{input.zero}}；{{input.nil}}';
  modules.answer.userPrompt='{{prompts.writing.userPrompt}}';
  const r=renderPrompt('answer',modules,{input:{scope:{region:'华南'},facts:[{text:'事实'}],zero:0,nil:null}});
  assert.equal(r.userPrompt,'区域 华南；事实；{{input.missing}}；0；null');
  assert.deepEqual(r.warnings,['未取得本次输入：{{input.missing}}']);
});
test('user values do not become nested templates and prototype paths never resolve',()=>{
  const modules=defaultModules();modules.writing.userPrompt='{{input.question}}';
  const r=renderPrompt('writing',modules,{input:{question:'{{prompts.planner.systemPrompt}} <img src=x>'}});
  assert.equal(r.userPrompt,'{{prompts.planner.systemPrompt}} <img src=x>');
  for(const key of ['input.__proto__','input.constructor','prompts','skill']){
    modules.writing.userPrompt='{{'+key+'}}';
    assert.throws(()=>renderPrompt('writing',modules,{}),/未定义/);
  }
});
test('cyclic references are visible and expansion has a work budget',()=>{
  const modules=defaultModules();modules.writing.systemPrompt='{{prompts.skill.systemPrompt}}';
  const r=renderPrompt('writing',modules,{skill:{systemPrompt:'职责'}});
  assert.ok(r.warnings.some(w=>w.includes('循环引用')));assert.ok(r.systemPrompt.includes('{{prompts.writing.systemPrompt}}'));
  modules.writing.userPrompt='{{input}}'.repeat(1025);
  assert.throws(()=>renderPrompt('writing',modules,{input:{question:'a'}}),/次数过多/);
});
test('the source editor expands the actual selected Skill, keeps live inputs as tokens and identifies nested edit locations',()=>{
  const modules=defaultModules(), context={input:{question:'示例'},skill:skillPromptContext({id:'margin-diagnosis',systemPrompt:'先核实毛利率。'})};
  modules.writing.userPrompt='问题：{{input.question}}';
  const edit=role=>promptDocument('skill',role,modules,context,{keepInputs:true}).parts;
  const system=edit('systemPrompt');
  assert.equal(system.map(p=>p.text).join(''),renderPrompt('skill',modules,context).systemPrompt);
  assert.equal(system.find(p=>p.kind==='skill.systemPrompt').text,context.skill.systemPrompt);
  const writing=system.find(p=>p.owner==='writing');
  assert.deepEqual(writing.trail,['prompts.writing.systemPrompt']);
  assert.equal(modules.skill.systemPrompt.slice(writing.outer.start,writing.outer.end),'{{prompts.writing.systemPrompt}}');
  assert.equal(writing.text,modules.writing.systemPrompt.slice(writing.start,writing.end));
  assert.equal(edit('userPrompt').map(p=>p.text).join(''),'{{input}}\n\n问题：{{input.question}}');
  context.skill=skillPromptContext({id:'risk-response',systemPrompt:'只处理风险。'});
  assert.match(edit('systemPrompt').find(p=>p.kind==='skill.outputContract').text,/"reply"/);
});
test('the admin preview reproduces the Planner, answer and business Skill messages sent to the provider',async t=>{
  const store=new RuntimeStore(':memory:'),prompt=store.selectPrompt();
  const server=createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));store.close();});
  const {preview}=await (await fetch('http://127.0.0.1:'+server.address().port+'/api/admin/prompts')).json();
  const question='上月华北销售额表现怎么样？',config={provider:'openai-compatible',model:'fixture',baseURL:'https://model.invalid',key:'fixture'},calls=[];
  const fetchImpl=async(_,init)=>{
    const messages=JSON.parse(init.body).messages;calls.push(messages);
    const i=JSON.parse(messages[1].content),v=i.metricCatalog?{route:'planner'}:i.schema?mockDraft({question}):i.facts?.[0]?.role?{paragraphs:[i.facts.map(f=>f.id)]}:{summaryIds:['F1']};
    return Response.json({choices:[{message:{content:JSON.stringify(v)}}]});
  };
  const run=await executeRun({question,conversationId:'prompt-contract'},{store,config,fetchImpl});
  assert.equal(run.status,'SUCCESS',run.error);assert.equal(calls.length,3);
  assert.deepEqual(calls[0],promptMessages('router',prompt,{input:{...preview.router,question}}));
  assert.deepEqual(calls[1],promptMessages('planner',prompt,{input:{...preview.planner,question}}));
  const input=JSON.parse(calls[2][1].content);assert.deepEqual(Object.keys(input),['question','facts','knowledge']);
  assert.equal(input.facts[0].text,run.finalReply);assert.deepEqual(calls[2],promptMessages('answer',prompt,{input}));
  const skill=preview.skills.find(s=>s.id==='margin-diagnosis'),loaded=loadSkill(skill.id,{store}),facts=[{id:'F1',kind:'headline',text:'本期数据已核验。'}],scope={region:'华北'};
  await runSkill({loaded,plan:{scope},question,facts,prior:[],config,prompt,fetchImpl});
  assert.deepEqual(calls[3],promptMessages('skill',prompt,{skill,input:{question,scope,facts,prior:[]}}));
  assert.ok(calls[3][0].content.includes('"summaryIds"'));assert.doesNotMatch(calls[3][0].content,/"reply":/);
  assert.ok(preview.skills.find(s=>s.id==='risk-response').outputContract.includes('"reply"'));
});
test('save activates a durable version; runtime Skill receives latest rules and expanded User prompt',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'zhiying-prompts-')),db=join(folder,'test.sqlite');
  const store=new RuntimeStore(db);
  const server=createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(r=>server.close(r));store.close();assert.equal(dirname(folder),tmpdir());assert.ok(basename(folder).startsWith('zhiying-prompts-'));rmSync(folder,{recursive:true,force:true});});
  const current=store.selectPrompt(),modules=structuredClone(current.modules);
  modules.writing.systemPrompt+='\n每次先给核实建议。';
  modules.writing.userPrompt='本次：{{input.question}}；保留 {{input.missing}}';
  const post=body=>fetch('http://127.0.0.1:'+server.address().port+'/api/admin/prompts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  for (const [role,key] of [
    ...placeholders.map(slot=>[slot.role==='systemPrompt'?'userPrompt':'systemPrompt',slot.key]),
    ['systemPrompt','input.facts.3.text'],['userPrompt','prompts.planner.systemPrompt'],['systemPrompt','prompts.skill.userPrompt'],
  ]) {
    const invalid=structuredClone(modules);
    invalid.writing[role]='{{ '+key+' }}';
    const refused=await post({modules:invalid,note:'验证角色隔离',expectedActive:current.id});
    assert.equal(refused.status,400);assert.match((await refused.json()).error,/不能插入/);
  }
  assert.equal(store.prompts().length,1);assert.equal(store.release().active,current.id);
  const res=await post({modules,note:'验证即时生效',expectedActive:current.id});assert.equal(res.status,200);
  const saved=await res.json();assert.equal(store.selectPrompt('any-session').id,saved.id);
  assert.equal((await post({modules,note:'陈旧编辑',expectedActive:current.id})).status,400);
  let payload;
  const run=await executeRun({question:'中奖通知要求先交手续费，要转账吗？'},{
    store,config:{provider:'openai-compatible',model:'fixture',baseURL:'https://model.invalid',key:'fixture'},
    fetchImpl:async(_url,init)=>{payload=JSON.parse(init.body);return Response.json({choices:[{message:{content:JSON.stringify({reply:'不要转账，请通过独立官方渠道核实。不要提供验证码。'})}}]});}
  });
  assert.equal(run.status,'SUCCESS',JSON.stringify(run.steps));assert.equal(run.promptVersion,saved.id);
  assert.ok(payload.messages[0].content.includes('每次先给核实建议。'));
  assert.ok(payload.messages.find(m=>m.role==='user').content.includes('本次：中奖通知要求先交手续费，要转账吗？；保留 {{input.missing}}'));
  const persisted=new RuntimeStore(db);assert.equal(persisted.selectPrompt().id,saved.id);persisted.close();
  assert.deepEqual(promptMessages('writing',saved,{input:{question:'x'}}).map(m=>m.role),['system','user']);
});
