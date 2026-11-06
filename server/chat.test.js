import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createApp } from './app.js';
import { RuntimeStore } from './ask/runtime-store.js';
import { readEvents } from '../shared/events.js';

test('HTTP protects the unified business source and rejects removed external workflow inputs', async () => {
  const store = new RuntimeStore(':memory:');
  const server = createApp({askOptions:{store,config:{provider:'mock'}}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const post=(body,headers={})=>fetch(url+'/api/agent/run',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  try {
    for(const body of [{question:''},{question:'查询订单',workflowHint:'coze'},{question:'查询订单',resume:{eventId:'1/2',type:2}}])assert.equal((await post(body)).status,400);
    for(const extra of [{workflowHint:'analysis'},{asOf:'2026-10-28'},{previous:{task:{}}},{policy:{}},{plan:{}},{context:{kind:'agent',runId:'r1',plan:{}}},{context:{kind:'dashboard',metric:'fulfillment',filters:{start:'2026-10-22',end:'2026-10-28',region:'全部区域'},plan:{}}}])assert.equal((await post({question:'上月销售额',...extra})).status,400);
    assert.equal((await post({question:'查询订单'},{Origin:'https://example.org'})).status,403);
    assert.equal((await post({question:'查询订单'},{Host:'untrusted.example',Origin:'http://untrusted.example'})).status,403);
    const events=[];
    for await(const ev of readEvents(await post({question:'查询订单'})))events.push(ev);
    assert.equal(events[0].event,'run');assert.equal(events.at(-1).event,'done');
    assert.equal(events.find(e=>e.event==='final').data.status,'NEEDS_INPUT');
    assert.doesNotMatch(JSON.stringify(events),/api\.coze|Authorization|COZE_API_TOKEN/);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();}
});
