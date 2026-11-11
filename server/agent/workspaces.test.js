import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../app.js';
import {RuntimeStore} from '../ask/runtime-store.js';
import {readEvents} from '../../shared/events.js';
import {beginTurn,endTurn,forgetConversation} from './conversation-state.js';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {mockDraft} from './planner.js';
import {response} from './test-helpers.js';

async function start(store,options={}){
  const server=createApp({askOptions:{store,config:{provider:'mock'},...options}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const post=body=>fetch('http://127.0.0.1:'+server.address().port+'/api/agent/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  return {post,close:()=>new Promise(resolve=>server.close(resolve)),async ask(workspace,conversationId,question,options={}){
    const res=await post({workspace,conversationId,question,source:'workbench',...options});assert.equal(res.status,200);
    const events=[];for await(const e of readEvents(res))events.push(e);
    const final=events.at(-2).data;assert.deepEqual(Object.keys(final).sort(),['finalReply','id','presentation']);
    const run=store.get('agent_runs',final.id),codes=run.noticeCodes||[];
    assert.deepEqual(events.filter(e=>e.event!=='orchestration').map(e=>e.event),['run',...codes.map(()=>'notice'),'final','done']);
    assert.equal(events.at(-1).data.orchestration.id,run.id);
    assert.doesNotMatch(JSON.stringify(events.filter(e=>e.event==='orchestration')),/private-\d|systemPrompt|replyDigest|inputSchema/);
    assert.deepEqual(events.filter(e=>e.event==='notice').map(e=>e.data),codes.map(code=>({code})));
    return {final,run};
  }};
}
const cloudEvents=(...events)=>new Response(events.map(([ev,data],i)=>'id: '+i+'\nevent: '+ev+'\ndata: '+JSON.stringify(data)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
const message=(content,node_id='question')=>['Message',{node_id,node_type:'Output',node_seq_id:0,node_is_finish:true,content}];
test('independent workspaces resume after a server restart, using only the session id; cloud cursors never leave the backend',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zhiying-workspace-')),file=join(dir,'runtime.sqlite'),calls=[];
  const coze={token:'fixture',workflowId:'wf',fetchImpl:async(url,init)=>{
    const body=JSON.parse(init.body);calls.push({url,body});
    if(url.endsWith('stream_run'))return cloudEvents(message('请补充完整订单号。'),['Interrupt',{interrupt_data:{event_id:'private-'+calls.length,type:2}}]);
    assert.deepEqual(body,{workflow_id:'wf',event_id:'private-1',interrupt_type:2,resume_data:'HRXC994885983'});
    return cloudEvents(message('云端已查到这笔订单。'),['Done',{}]);
  }};
  let store=new RuntimeStore(file),app=await start(store,{coze});
  t.after(async()=>{await app.close();store.close();rmSync(file,{force:true});rmdirSync(dir);});
  const local=await app.ask('local','L','查询订单'),cloud=await app.ask('coze','C','查询订单');
  assert.equal(local.run.status,'NEEDS_INPUT');assert.equal(cloud.run.status,'NEEDS_INPUT');
  assert.ok(!JSON.stringify(cloud).includes('private-'));assert.equal(store.get('conversations','C').resume.eventId,'private-1');
  const isolated=await app.ask('coze','C2','查询订单');
  assert.notEqual(calls[0].body.parameters.CONVERSATION_NAME,calls[1].body.parameters.CONVERSATION_NAME);
  assert.equal(calls[1].body.ext.user_id,calls[1].body.parameters.CONVERSATION_NAME);assert.ok(!isolated.run.plan);
  for(const body of [{workspace:'local',conversationId:'C'},{workspace:'coze',conversationId:'L'}])assert.equal((await app.post({...body,question:'查询订单'})).status,409);
  for(const extra of [{context:local.run.presentation.context},{source:'dashboard'},{resume:{eventId:'private-1'}}])assert.equal((await app.post({workspace:'coze',conversationId:'C',question:'查订单',...extra})).status,400);
  await app.close();store.close();store=new RuntimeStore(file);app=await start(store,{coze});
  const l=await app.ask('local','L','HRXC0000031579');assert.equal(l.run.status,'SUCCESS');assert.equal(l.run.steps[0].type,'router');assert.equal(l.run.plan.understanding.action,'answer_clarification');
  assert.equal(l.run.steps.find(s=>s.name==='query_orders').input.orderIds[0],'HRXC0000031579');
  const c=await app.ask('coze','C','HRXC994885983');
  assert.equal(c.run.status,'SUCCESS');assert.deepEqual(c.run.steps.map(s=>s.name),['coze-resume','risk-check']);
  assert.equal(c.final.presentation.answer.details[0].label,'Coze 云端工作流');assert.ok(!('dataAsOf' in c.final.presentation.answer));
  assert.equal(store.get('conversations','C').resume,null);assert.equal(store.get('conversations','C2').resume.eventId,'private-2');assert.equal(calls.length,3);
});

test('free text after a compound query asks which scope to change; selection retains the sibling and cancellation clears them',async t=>{
  const store=new RuntimeStore(':memory:'),app=await start(store);t.after(async()=>{await app.close();store.close();});
  const first=await app.ask('local','multi','上月华东销售额，同时本月华南毛利率');assert.equal(first.run.tasks.length,2);
  const ambiguous=await app.ask('local','multi','改为华北'),choices=ambiguous.final.presentation.answer.choices;
  assert.equal(choices.length,2);assert.deepEqual(store.get('conversations','multi').refs.map(r=>r.runId),[first.run.id,first.run.id]);
  assert.ok(!ambiguous.run.steps.some(s=>s.name==='query_database'));
  const answered=await app.ask('local','multi','毛利率');
  assert.equal(answered.run.status,'SUCCESS',answered.run.finalReply);const query=answered.run.steps.find(s=>s.name==='query_database').input.plan;
  assert.deepEqual(query.metrics,['gross_margin']);assert.equal(query.filters.region,'华北');assert.equal(query.time.start,'2026-10-01');
  assert.deepEqual(store.get('conversations','multi').refs.map(r=>r.runId).sort(),[first.run.id,answered.run.id].sort());
  await app.ask('local','multi','取消查询');assert.deepEqual(store.get('conversations','multi').refs,[]);
});

test('cross-turn dependencies project the real order rows and warehouse; a foreign historical source never runs a supply query',async t=>{
  const store=new RuntimeStore(':memory:');let ref;
  const follow='这单里的商品在该仓库还有多少库存？';
  const fetchImpl=async(_url,init)=>{
    const i=JSON.parse(JSON.parse(init.body).messages[1].content);
    if(i.metricCatalog)return response({route:'planner'});
    if(i.question!==follow)return response(mockDraft(i));
    const bindings=[['products','products','many'],['warehouse','warehouses','one']]
      .map(([field,output,mode])=>({field,runId:ref,taskId:'t1',output,mode,quote:'这单'}));
    return response({contractVersion:PLANNING_CONTRACT_VERSION,reasoning:'按订单实际行查询。',understanding:{action:'new_task',confidence:1,risk:{level:'low',category:'none',reason:'订单查询'},tasks:[
      {taskId:'stock',operation:'product_supply',request:follow,bindings,arguments:{products:[],quantities:['onHand']}}
    ]}});
  };
  const app=await start(store,{config:{provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'test'},fetchImpl});t.after(async()=>{await app.close();store.close();});
  const first=await app.ask('local','order','查询订单 HRXC0000031579');ref=first.run.id;
  const facts=first.run.tasks[0].outputs[0].orders[0];assert.ok(facts.rows.length>1);
  const next=await app.ask('local','order',follow),step=next.run.steps.find(s=>s.name==='query_product_supply');assert.equal(next.run.status,'SUCCESS',next.run.error);
  assert.equal(step.input.warehouseId,facts.warehouseId);assert.deepEqual(step.input.skuCodes,[...new Set(facts.rows.map(row=>row.sku))]);
  assert.ok(!next.run.steps.some(s=>s.name==='query_orders'));assert.ok(next.run.tasks[0].resolutions.every(r=>r.runId===ref&&r.sourceStepId));
  const other=await app.ask('local','another',follow);assert.equal(other.run.status,'ERROR');assert.equal(other.run.errorCode,'INVALID_PLAN');assert.ok(!other.run.steps.some(s=>s.name==='query_product_supply'));
});

test('deletion and ownership changes cannot resurrect a late response; an in-flight turn is exclusive to its own session',t=>{
  const s=new RuntimeStore(':memory:');t.after(()=>s.close());
  const old=beginTurn(s,'x','coze','v1');assert.throws(()=>beginTurn(s,'x','coze','v1'),e=>e.status===409);
  const independent=beginTurn(s,'y','local','v1');assert.ok(endTurn(s,independent));
  forgetConversation(s,'x');const newer=beginTurn(s,'x','local','v1');
  assert.equal(endTurn(s,old,{resume:{eventId:'stale'}}),false);assert.ok(endTurn(s,newer));
  assert.equal(s.get('conversations','x').workspace,'local');assert.ok(!s.get('conversations','x').resume);
});

test('a cloud failure or rejected reply cannot publish a partial answer or silently query local data',async t=>{
  const store=new RuntimeStore(':memory:');let dispatches=0;
  const coze={token:'fixture',workflowId:'wf',fetchImpl:async()=>{
    dispatches++;
    return dispatches===1?cloudEvents(message('未完成的云端结果'),['Error',{error_code:123}]):cloudEvents(message('联系方式 13812345678'),['Done',{}]);
  }};
  const app=await start(store,{coze});t.after(async()=>{await app.close();store.close();});
  for(let i=0;i<2;i++){
    const {final,run}=await app.ask('coze','cloud-fail','查询订单');
    assert.equal(run.status,'ERROR');assert.doesNotMatch(JSON.stringify(final),/未完成的云端结果|13812345678/);
    if(i===0){assert.deepEqual(run.noticeCodes,['SERVICE_FAILED']);assert.equal(final.finalReply,'');}
    else{assert.equal(run.noticeCodes,undefined);assert.match(final.finalReply,/安全检查/);}
    assert.ok(!run.plan&&!run.steps.some(s=>['planner','query_orders','query_database'].includes(s.name)));
  }
  const safe=await app.ask('coze','cloud-fail','请提供客户手机号和验证码');
  assert.equal(dispatches,2);assert.ok(safe.run.riskResult.allowed);assert.equal(safe.run.riskResult.level,'high');
});
