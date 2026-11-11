import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../app.js';
import {RuntimeStore} from '../ask/runtime-store.js';
import {executeTool as registeredTool} from '../tools/index.js';
import {readEvents} from '../../shared/events.js';
import {chatOrchestration} from './chat-orchestration.js';
import {workspacePolicy} from '../ask/policy.js';
import {runMonitor} from '../ops/monitor.js';

test('a workbench sees the actual tool while it is still running; history returns the same scoped summary', {timeout:20000}, async t=>{
  const store=new RuntimeStore(':memory:');
  let release;const gate=new Promise(r=>release=r);
  const server=createApp({askOptions:{store,config:{provider:'mock'},executeTool:async(id,args,opts)=>{
    if(id==='query_orders')await gate;return registeredTool(id,args,opts);
  }}}).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(async()=>{release();server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  const base='http://127.0.0.1:'+server.address().port,conversationId='order-progress';
  const stream=await fetch(base+'/api/agent/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source:'workbench',conversationId,question:'查询订单 OUBWJ0000031176 的发货进度'})});
  let sawLive=false,finalView;
  for await(const {event,data} of readEvents(stream)){
    if(event==='orchestration'){
      const tool=data.nodes.find(n=>n.capability==='query_orders');
      if(tool?.state==='running'){
        assert.equal(data.route,'订单进度 · 单号直查');assert.ok(Date.parse(tool.startedAt));assert.equal(tool.durationMs,null);
        assert.ok(!data.nodes.some(n=>n.kind==='planner'));sawLive=true;release();
      }
    }else if(event==='done')finalView=data.orchestration;
  }
  assert.ok(sawLive);assert.equal(finalView.status,'SUCCESS');
  const tool=finalView.nodes.find(n=>n.capability==='query_orders');
  assert.equal(tool.state,'done');assert.equal(tool.durationMs,store.get('agent_runs',finalView.id).steps.find(s=>s.name==='query_orders').durationMs);
  assert.deepEqual(finalView.nodes.map(n=>n.kind),['route','tool','publish']);
  const scope=id=>base+'/api/conversations/'+id+'/runs/'+finalView.id+'/orchestration';
  assert.deepEqual(await (await fetch(scope(conversationId))).json(),finalView);
  assert.equal((await fetch(scope('another-chat'))).status,404);
  assert.doesNotMatch(JSON.stringify(finalView),/OUBWJ|risk-check|plan-validator|promptVersion|SELECT|replyDigest/);
});

test('partial failure points at the actual tool, skips its dependent and keeps an independent Skill visible',()=>{
  const task=(id,op)=>({taskId:id,draft:{businessTask:{operation:op}}});
  const step=(stepId,taskId,type,name,status='OK')=>({stepId,taskId,type,name,status,durationMs:31,input:{private:'原始参数'},error:'原始错误含 SQL'});
  const view=chatOrchestration({id:'r',status:'PARTIAL',finalReply:'另一个分支完成了。',durationMs:520,plan:{tasks:[task('a','lookup_orders'),task('b','product_supply'),task('c','diagnose_margin')]},
    tasks:[{taskId:'a',status:'ERROR'},{taskId:'b',status:'BLOCKED',dependsOn:['a']},{taskId:'c',status:'SUCCESS'}],
    steps:[{...step('s1',null,'router','intent-router'),output:{route:'planner',reason:'内部判断'}},step('s2',null,'planner','planner'),step('s3',null,'validator','plan-validator'),
      step('s4','a','workflow','query','ERROR'),{...step('s5','a','tool','query_orders','ERROR'),errorCode:'SQL_QUERY_FAILED'},
      step('s6','c','skill','margin-diagnosis'),step('s7',null,'tool','risk-check')]});
  assert.deepEqual(view.nodes.map(n=>n.kind),['route','planner','tool','outcome','skill','publish']);
  assert.deepEqual(view.nodes.filter(n=>n.state==='failed').map(n=>n.id),['s5']);
  assert.match(view.nodes[3].note,/前置任务.*没有执行/);assert.equal(view.nodes[3].durationMs,undefined);
  assert.equal(view.nodes[4].title,'收入与毛利诊断');assert.equal(view.nodes[4].group,'任务 3 · 毛利诊断');
  assert.doesNotMatch(JSON.stringify(view),/原始|内部判断|SELECT|plan-validator|risk-check/);
});

test('a failed internal check appears as one business checkpoint; a blocked release does not look successful',()=>{
  const base={id:'r',status:'DEGRADED',error:'私有异常',errorCode:'BLOCKED',durationMs:10};
  const check={type:'validator',name:'plan-validator',stepId:'s1',status:'BLOCKED',durationMs:3};
  assert.deepEqual(chatOrchestration({...base,steps:[check]}).nodes.map(n=>[n.title,n.state]),[['确认执行条件','failed']]);
  const output=chatOrchestration({...base,steps:[{type:'tool',name:'risk-check',stepId:'s2',status:'OK',durationMs:7,output:{allowed:false,reason:'私密内容'}}]});
  assert.equal(output.nodes[0].state,'failed');assert.equal(output.nodes[0].durationMs,7);assert.doesNotMatch(JSON.stringify(output),/私密|异常/);
});

test('chat actions use the originating conversation, preserve successful retry delivery, and queue rule and access requests',async t=>{
  const store=new RuntimeStore(':memory:');
  let slow=true;
  const server=createApp({askOptions:{store,config:{provider:'mock'},toolTimeoutMs:5000,executeTool:(id,args,ctx)=>{
    if(id==='query_orders'&&slow)return new Promise((_,reject)=>ctx.signal.addEventListener('abort',()=>reject(ctx.signal.reason),{once:true}));
    return registeredTool(id,args,ctx);
  }}}).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const frames=async response=>{assert.ok(response.ok);const events=[];for await(const e of readEvents(response))events.push(e);return events;};
  const ask=async(question,conversationId)=>{const events=await frames(await post('/api/agent/run',{question,conversationId,source:'workbench'}));return events.find(e=>e.event==='final').data;};
  const path=(cid,id)=>'/api/conversations/'+cid+'/runs/'+id;
  const timeout=await ask('查询订单 HRXC0000031579 的发货进度','retry');
  assert.match(timeout.finalReply,/1 项未返回/);assert.deepEqual(timeout.presentation.answer.actions,['retry']);
  assert.equal((await post(path('other',timeout.id)+'/retry',{})).status,404);
  slow=false;
  const retried=await frames(await post(path('retry',timeout.id)+'/retry',{}));
  assert.ok(retried.some(e=>e.event==='run'&&e.data.deliveryToken));
  assert.ok(retried.every(e=>['run','orchestration','notice','final','done'].includes(e.event)));
  assert.match(retried.find(e=>e.event==='final').data.finalReply,/出库/);
  assert.equal((await post(path('retry',timeout.id)+'/retry',{})).status,409);
  assert.equal(store.get('agent_runs',retried.at(-1).data.id).retryOf,timeout.id);
  const consent=await ask('华东仓给客户预留的货可以转卖吗？','inventory');
  assert.deepEqual(consent.presentation.answer.actions,['handoff']);assert.match(consent.finalReply,/哪款商品/);
  const support=path('inventory',consent.id)+'/support';
  assert.equal((await post(path('other',consent.id)+'/support',{kind:'handoff'})).status,404);
  assert.equal((await post(support,{kind:'access'})).status,400);
  for(let i=0;i<2;i++)assert.deepEqual(await (await post(support,{kind:'handoff'})).json(),{kind:'handoff',status:'pending'});
  assert.equal(runMonitor(store,{status:'pending-support'}).total,1);
  const next=await ask('原料B','inventory');
  assert.match(next.finalReply,/未占用合格库存为 [\d.]+/);
  const nextTask=store.get('agent_runs',next.id).tasks[0].plan.draft.supply.task;
  assert.deepEqual(nextTask.arguments.quantities,['unreserved']);
  assert.equal(nextTask.arguments.warehouse,'华东仓');assert.match(next.finalReply,/华东仓的未占用合格库存为 138\.5 箱/);
  assert.equal(nextTask.evidence.find(e=>e.field==='quantities').sourceTask.runId,consent.id);
  await post('/api/runs/'+consent.id+'/handoff',{});
  assert.equal((await (await fetch(base+path('inventory',consent.id)+'/actions')).json()).request.status,'accepted');
  assert.equal(runMonitor(store,{status:'pending-support'}).total,0);
  store.put('settings','workspace_policy',{...workspacePolicy(store),groups:['inventory'],version:'inventory-only'});
  const denied=await ask('查询订单 HRXC0000031579 的发货进度','access');
  assert.deepEqual(denied.presentation.answer.actions,['access']);assert.match(denied.finalReply,/没有.*权限/);assert.doesNotMatch(denied.finalReply,/已出库|未查询到/);
  assert.deepEqual(await (await post(path('access',denied.id)+'/support',{kind:'access'})).json(),{kind:'access',status:'pending'});
  assert.deepEqual(workspacePolicy(store).groups,['inventory']);
});
