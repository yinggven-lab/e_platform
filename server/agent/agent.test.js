import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve,join,sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../app.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { SkillRegistry, skillsDirectory, listSkills } from '../skills/registry.js';
import { listTools,toolConfig,setToolEnabled } from '../tools/index.js';
import { mockDraft } from './planner.js';
import { planned, routeToPlanner } from './test-helpers.js';
import { validateAgentPlan } from './validator.ts';
import { readEvents } from '../../shared/events.js';
import { assessInput,screenReply } from './risk.ts';
import {DATA_VERSION} from '../data/paths.js';
import {runIncident} from './run-incident.js';
import { evidenceSelectionIssue, grounded } from './evidence.js';

const response=value=>new Response(JSON.stringify({choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value)}}]}),{headers:{'Content-Type':'application/json'}});
const realShape={provider:'openai-compatible',key:'fixture',model:'fixture',baseURL:'https://model.invalid'};
async function fixture(t,options={}){
  const root=mkdtempSync(join(tmpdir(),'zhiying-agent-')),dir=join(root,'skills'),db=join(root,'runtime.sqlite');cpSync(skillsDirectory,dir,{recursive:true});
  const registry=new SkillRegistry(dir),store=new RuntimeStore(db);
  const {brokenWarehouse,...services}=options;
  const opts={store,skillRegistry:registry,config:{provider:'mock'},...services};
  if(opts.fetchImpl)opts.fetchImpl=routeToPlanner(opts.fetchImpl);
  if(brokenWarehouse){opts.database=join(root,'broken.sqlite');const broken=new DatabaseSync(opts.database);broken.exec('CREATE TABLE metadata(key,value)');broken.prepare('INSERT INTO metadata VALUES(?,?)').run('version',brokenWarehouse==='missing-table'?DATA_VERSION:'invalid-for-test');broken.close();}
  const server=createApp({askOptions:opts}).listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{await new Promise(f=>server.close(f));store.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep+'zhiying-agent-'));rmSync(root,{recursive:true,force:true});});
  const post=(url,body)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const run=async(q,other={})=>{const events=[];for await(const e of readEvents(await post('/api/agent/run',{question:q,conversationId:'smoke',...other})))events.push(e);
    assert.equal(events[0].event,'run');assert.equal(events.at(-1).event,'done');const r=await (await fetch(base+'/api/runs/'+events[0].data.id)).json();
    assert.deepEqual(events.find(e=>e.event==='final').data.finalReply,r.finalReply);return {r,events};};
  return {registry,store,base,post,run,db,root};
}
test('plan validator rejects fake IDs, disabled capability, omitted declaration/call, wrong workflow and risk bypass',async t=>{
  const {store,registry}=await fixture(t),skills=listSkills({store,registry}),tools=listTools(store);
  const d=await planned({question:'有哪些值得关注的经营问题'},{store});
  const p={...d.plan,route:'ask',selectedSkills:['no-skill'],selectedTools:['fake'],mandatoryCapabilities:[],steps:[]};
  const err=validateAgentPlan(p,d.required,assessInput('通知我中奖但要先转账'),skills,tools);
  for(const code of ['UNKNOWN','MISSING_TOOL','MISSING_CAPABILITY','UNDECLARED_REQUIREMENT','RISK_BYPASS'])assert.ok(err.some(e=>e.code===code&&e.severity==='error'),code);
  const missingCall=validateAgentPlan({...d.plan,steps:[]},d.required,d.plan.risk,skills,tools);
  assert.ok(missingCall.some(e=>e.code==='MISSING_CALL'&&e.capability==='scan_business_signals'));
});
test('turning off a required skill in the admin file blocks the conversation and persists validation issues',async t=>{
  const {registry,run,post}=await fixture(t);
  const id='business-overview',s=registry.get(id);assert.equal((await post('/api/skills/'+id+'/config',{enabled:false,changeNote:'禁用必需能力测试',expectedRevision:s.revision})).status,200);
  const {r}=await run('有什么值得我关注的经营问题');assert.equal(r.status,'DEGRADED');assert.ok(r.validationErrors.some(e=>e.capability===id&&e.code==='DISABLED'));
  t.diagnostic(JSON.stringify({case:'disabled-required-skill',status:r.status,errors:r.validationErrors.map(e=>e.code+':'+e.capability)}));
  assert.ok(r.plan.selectedSkills.includes(id));assert.ok(!r.steps.some(s=>s.type==='skill'));assert.ok(r.steps.find(s=>s.type==='validator').output.errors.length);
  assert.equal(r.steps.at(-1).name,'risk-check');assert.ok(r.riskResult.allowed);
});
test('fixed dimensional query really executes SQL and persists a complete trace; retry, annotation, explanation and human flag survive a new SQLite connection',async t=>{
  const {post,run,base,db}=await fixture(t);
  const {r,events}=await run('上月各区域销售额是多少');assert.equal(r.status,'SUCCESS',r.error);assert.equal(r.plan.route,'ask');
  const query=r.steps.find(s=>s.name==='query_database');assert.ok(query.output.rows.length>=4);assert.equal(query.status,'OK');assert.deepEqual(query.input.plan.dimensions,['region']);
  for(const s of r.steps)for(const k of ['stepId','type','input','output','durationMs','status','error'])assert.ok(Object.hasOwn(s,k));
  assert.ok(r.steps.find(s=>s.type==='workflow').output.content);assert.equal(r.steps.at(-1).name,'risk-check');assert.equal(r.riskResult.allowed,true);
  assert.ok(events.findIndex(e=>e.event==='risk')<events.findIndex(e=>e.event==='final'));
  assert.equal((await post('/api/runs/'+r.id+'/annotate',{note:'已核对分区合计。'})).status,200);
  const why=await(await post('/api/explain',{runId:r.id,kind:'risk'})).json();assert.ok(why.evidence.includes(r.steps.at(-1).stepId));
  const replay=[];for await(const e of readEvents(await post('/api/run/retry',{runId:r.id})))replay.push(e);
  const second=replay.at(-1).data;assert.notEqual(second.id,r.id);assert.equal(second.status,'SUCCESS');assert.equal((await post('/api/run/retry',{runId:r.id})).status,409);
  assert.equal((await post('/api/runs/'+r.id+'/handoff',{})).status,200);
  const disk=new RuntimeStore(db);try{const saved=disk.get('agent_runs',r.id);assert.equal(saved.annotations[0].note,'已核对分区合计。');assert.equal(saved.status,'HANDOFF');assert.equal(saved.retriedBy,second.id);assert.equal(disk.get('agent_runs',second.id).retryOf,r.id);}finally{disk.close();}
  const list=await(await fetch(base+'/api/runs?page=2&limit=1')).json();assert.equal(list.runs.length,1);assert.equal(list.total,2);
});
test('real registered query tool fails on a warehouse version error; never publishes an answer or a successful tool step',async t=>{
  const {run}=await fixture(t,{brokenWarehouse:true});
  const {r,events}=await run('上月各区域销售额是多少');assert.equal(r.status,'ERROR');assert.ok(events.some(e=>e.event==='error'));
  const tool=r.steps.find(s=>s.name==='query_database');assert.equal(tool.status,'ERROR');assert.equal(tool.output,null);assert.ok(tool.error);assert.equal(r.presentation,undefined);assert.equal(r.finalReply,'');assert.deepEqual(r.noticeCodes,['SERVICE_FAILED']);
  t.diagnostic(JSON.stringify({case:'warehouse-version-mismatch',status:r.status,tool:tool.name,step:tool.stepId,error:tool.error}));
});
test('unparseable Planner JSON after repair produces one runtime notice without asking the user',async t=>{
  let count=0;const {run}=await fixture(t,{config:realShape,fetchImpl:async()=>{count++;return response('not json');}});
  const {r,events}=await run('请分析最近的经营表现',{source:'workbench'});assert.equal(count,2);assert.equal(r.status,'ERROR');assert.equal(r.errorCode,'JSON_PARSE_FAILED');assert.equal(r.steps.find(s=>s.type==='planner').status,'ERROR');assert.match(r.error,/JSON/);assert.ok(!r.steps.some(s=>s.type==='tool'));
  const messages=events.filter(e=>e.event!=='orchestration');
  assert.deepEqual(messages.map(e=>e.event),['run','notice','final','done']);assert.deepEqual(messages[1].data,{code:'JSON_PARSE_FAILED'});assert.equal(r.finalReply,'');assert.equal(runIncident(r).origin,'runtime');
  assert.ok(messages.at(-1).data.orchestration.nodes.some(n=>n.kind==='planner'&&n.state==='failed'));
});
test('workbench exposes only safe fault codes and never counts a system notification as a delivered business reply',async t=>{
  const q='上月各区域销售额表现怎么样？';
  for(const [code,services] of [
    ['MODEL_UNAVAILABLE',{config:realShape,fetchImpl:async()=>new Response('private upstream detail',{status:503})}],
    ['JSON_PARSE_FAILED',{config:realShape,fetchImpl:async()=>new Response('invalid outer response')}],
    ['SQL_QUERY_FAILED',{brokenWarehouse:'missing-table'}],
  ]){
    const {run,store,post}=await fixture(t,services),{r,events}=await run(q,{source:'workbench'});
    const messages=events.filter(e=>e.event!=='orchestration');
    assert.deepEqual(messages.map(e=>e.event),['run','notice','final','done']);
    assert.deepEqual(messages[1].data,{code});assert.deepEqual(messages[2].data,{id:r.id,finalReply:'',presentation:{}});
    assert.ok(messages.at(-1).data.orchestration.nodes.some(n=>n.state==='failed'));
    assert.equal(runIncident(r).origin,'runtime');assert.deepEqual(r.noticeCodes,[code]);
    if(code==='SQL_QUERY_FAILED'){assert.equal(r.steps.find(s=>s.name==='query_database').errorCode,code);assert.ok(r.sqlCounts.failed>0);}
    const delivery=store.get('answer_delivery',r.id);assert.equal(delivery.business,false);assert.equal(delivery.stopReason,'serverError');
    assert.equal((await post('/api/runs/'+r.id+'/delivery',{event:'displayed',token:delivery.token})).status,400);
  }
});
test('a repaired model response publishes a normal business clarification without a system notice',async t=>{
  const q='查询订单';let attempts=0;
  const {run}=await fixture(t,{config:realShape,fetchImpl:async()=>response(++attempts===1?'bad json':mockDraft({question:q}))});
  const {r,events}=await run(q,{source:'workbench'});
  assert.equal(attempts,2);assert.equal(r.status,'NEEDS_INPUT');assert.match(r.finalReply,/订单/);
  assert.deepEqual(events.filter(e=>e.event!=='orchestration').map(e=>e.event),['run','final','done']);
  assert.equal(events.at(-1).data.orchestration.status,'NEEDS_INPUT');
});
test('unsafe model output is withheld; timed out Skill reports its name and ERROR; disabled final risk tool blocks all publication',async t=>{
  let behavior='bad';const {run,store}=await fixture(t,{config:realShape,skillTimeoutMs:90,fetchImpl:async(_url,init)=>{const input=JSON.parse(JSON.parse(init.body).messages[1].content);return input.schema?response(mockDraft({question:input.question})):behavior==='bad'?response({reply:'请先支付保证金领取奖金，不要担心。'}):new Promise(()=>{});}});
  const {r}=await run('短信说中奖了，要求先交手续费');assert.equal(r.plan.route,'safety');assert.equal(r.riskResult.allowed,false);assert.equal(r.status,'DEGRADED');assert.ok(!JSON.stringify(r).includes('不要担心'));
  behavior='timeout';const q=(await run('短信说中奖了，要求先交手续费')).r;assert.equal(q.status,'ERROR');assert.match(q.error,/Skill risk-response超时/);
  behavior='bad';setToolEnabled('risk-check',{enabled:false,expectedVersion:toolConfig('risk-check',store).version},store);
  const blocked=(await run('上月各区域销售额是多少')).r;assert.equal(blocked.riskResult.allowed,false);assert.equal(blocked.status,'DEGRADED');assert.ok(blocked.validationErrors.some(x=>x.capability==='risk-check'));assert.ok(!blocked.steps.some(s=>s.type==='workflow'));
});
test('single order uses the shared entry; scam input with an order ID cannot read business data',async t=>{
 const {run}=await fixture(t,{config:realShape,fetchImpl:async(_url,init)=>{
  const input=JSON.parse(JSON.parse(init.body).messages[1].content);
  return response(input.schema?mockDraft({question:input.question}):{reply:'不要转账或提供验证码，请通过独立的官方渠道核实。'});
 }});
 const normal=(await run('查询订单')).r;assert.equal(normal.status,'NEEDS_INPUT');
 const id='HRXC0000031579',order=(await run(id)).r;assert.equal(order.status,'SUCCESS');assert.ok(order.presentation.answer.rows.every(r=>/^(010401|010411|010412|010413|010414|010415)\d{4}$/.test(r.sku_code)));
 const r=(await run('我收到中奖短信，要求先付费。订单号 '+id)).r;assert.equal(r.status,'SUCCESS');assert.equal(r.plan.route,'safety');assert.equal(r.riskResult.level,'high');assert.ok(!r.steps.some(s=>s.name==='query_orders'));assert.equal(r.steps.at(-1).name,'risk-check');
});

test('a Skill disabled while the model plans cannot initiate any data retrieval',async t=>{
  let registry;
  const f=await fixture(t,{config:realShape,fetchImpl:async(_url,request)=>{
    const input=JSON.parse(JSON.parse(request.body).messages.at(-1).content);
    const s=registry.get('business-overview');registry.update(s.id,{enabled:false,changeNote:'禁用必需能力测试',expectedRevision:s.revision});return response(mockDraft({question:input.question}));
  }});
  registry=f.registry;const {r}=await f.run('有什么值得我关注的经营问题');
  assert.equal(r.status,'DEGRADED');assert.ok(r.validationErrors.some(e=>e.code==='DISABLED'));assert.deepEqual(r.steps.filter(s=>s.type==='tool').map(s=>s.name),['risk-check']);
});
test('the retired public paths cannot bypass validation; cancellation itself is checked and leaves no pending state',async t=>{
  const {post,run}=await fixture(t);
  for(const path of ['/api/chat','/api/ask','/api/demo/orders/query'])assert.equal((await post(path,{message:'查订单',question:'查订单'})).status,404);
  const {r}=await run('不查了');
  assert.equal(r.status,'SUCCESS');assert.equal(r.plan.route,'cancel');assert.equal(r.presentation.clearContext,true);assert.equal(r.steps.at(-1).name,'risk-check');
});
test('an unsupported numeric claim or invented evidence reference cannot be published',()=>{
  const f=[{id:'F1',kind:'data',text:'华东毛利率下降 2.3 个百分点',scope:'华东'}],v={summaryIds:['F1']};
  assert.equal(grounded(v,f),true);assert.equal(grounded({summaryIds:['F99']},f),false);
  for(const injected of ['华东毛利率上升 2.3 个百分点','华南毛利率下降 2.3%','促销导致毛利率下降 2.3 个百分点'])assert.equal(grounded({...v,summary:injected},f),false);
  assert.equal(grounded({...v,findings:[{kind:'confirmed',statement:'采购涨价',evidenceIds:['F1']}]},f),false);
  assert.equal(screenReply('我中奖了','不要转账，独立核实。',assessInput('我中奖了')).allowed,true);
  assert.equal(screenReply('我中奖了','请先转账，不要告诉别人。',assessInput('我中奖了')).allowed,false);
  assert.equal(screenReply('我中奖了','先把验证码发给我，其他人不要知道。',assessInput('我中奖了')).allowed,false);
});

test('a rejected business Skill records the bad reference privately and publishes only a verification notice',async t=>{
  const privateValue='unpublished-candidate-do-not-log';
  let attempts=0;
  const {run}=await fixture(t,{config:realShape,fetchImpl:async(_url,init)=>{
    const messages=JSON.parse(init.body).messages, input=JSON.parse(messages[1].content);
    if(input.schema)return response(mockDraft({question:input.question}));
    attempts++;
    return response(attempts===1?{summaryIds:[]}:{summaryIds:[privateValue]});
  }});
  const {r,events}=await run('有什么值得我关注的经营问题');
  assert.equal(attempts,2);
  const step=r.steps.find(s=>s.type==='skill');
  assert.equal(step.status,'ERROR');assert.equal(step.evidenceIssue,'unknown_id');assert.equal(step.output,null);
  assert.equal(step.error,'Skill 输出或事实引用两次未通过校验，未发布未经核实的结论。');
  assert.equal(r.status,'ERROR');assert.equal(r.finalReply,'');assert.deepEqual(r.noticeCodes,['INVALID_RESULT']);
  assert.equal(JSON.stringify([r,events]).includes(privateValue),false);
  const facts=[{id:'F1',kind:'data'},{id:'F2',kind:'definition'}];
  for(const [value,expected] of [[undefined,'invalid_json'],[{'extra-private-field':1},'invalid_shape'],[{},'missing_ids'],
    [{summaryIds:['a','b','c','d']},'too_many_ids'],[{summaryIds:['F1','F1']},'duplicate_ids'],[{summaryIds:['F2']},'ineligible_id'],
    [{summaryIds:['F1']},null]])assert.equal(evidenceSelectionIssue(value,facts),expected);
});
