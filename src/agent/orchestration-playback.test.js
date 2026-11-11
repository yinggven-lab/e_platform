import test from 'node:test';
import assert from 'node:assert/strict';
import {createTracePlayback} from './orchestration-playback.js';

function setup(t){
  t.mock.timers.enable({apis:['setTimeout','Date']});
  t.mock.method(performance,'now',()=>Date.now());
  const frames=[],controller=new AbortController();
  const player=createTracePlayback((view,playing)=>frames.push({view,playing}),controller.signal);
  t.after(()=>player.stop());
  return {player,frames,controller,last:()=>frames.at(-1).view};
}
const route={id:'r',kind:'route',title:'请求分流',durationMs:8,state:'done',destination:'订单进度'};
const tool={id:'t',kind:'tool',title:'查询订单',durationMs:720,state:'done',sections:['有依据的结果']};
const publish={id:'p',kind:'publish',title:'整理并发布回复',durationMs:15,state:'done'};
const view=(status,nodes)=>({id:'order',status,durationMs:status==='RUNNING'?null:812,nodes});

test('one buffered response reveals each actual step in turn, then releases the unchanged final trace',async t=>{
  const {player,frames,last}=setup(t);
  const final=view('SUCCESS',[route,tool,publish]);player.update(final);
  assert.deepEqual(last().nodes.map(n=>[n.id,n.state]),[['r','running']]);assert.equal(last().durationMs,null);
  t.mock.timers.tick(900);
  assert.deepEqual(last().nodes.map(n=>[n.id,n.state]),[['r','done'],['t','running']]);
  assert.deepEqual(last().nodes[0],route);assert.equal(last().nodes[1].sections,undefined);
  t.mock.timers.tick(900);assert.equal(last().nodes.length,2,'the slower tool gets a longer interval');
  t.mock.timers.tick(1500);assert.deepEqual(last().nodes.map(n=>n.id),['r','t','p']);
  assert.equal(last().status,'RUNNING');assert.deepEqual(last().nodes[1],tool);
  t.mock.timers.tick(1000);await player.finished;
  assert.deepEqual(frames.at(-1),{view:final,playing:false});
});

test('a slow or split stream cannot spend the next step’s display time, or publish before a late clarification',async t=>{
  const {player,last}=setup(t);
  player.update(view('RUNNING',[{...route,state:'running',durationMs:null}]));
  t.mock.timers.tick(7500);
  player.update(view('RUNNING',[route,tool,{...publish,state:'running'}]));
  assert.deepEqual(last().nodes.map(n=>n.state),['done','running']);
  t.mock.timers.tick(4000);assert.deepEqual(last().nodes.map(n=>n.id),['r','t']);
  const clarify={id:'c',kind:'outcome',title:'等待确认',state:'limited'};
  const final=view('NEEDS_INPUT',[route,tool,clarify,publish]);player.update(final);
  assert.deepEqual(last().nodes.map(n=>[n.id,n.state]),[['r','done'],['t','done'],['c','limited']]);
  t.mock.timers.tick(900);assert.equal(last().nodes.at(-1).id,'p');
  t.mock.timers.tick(900);await player.finished;assert.deepEqual(last(),final);
});

test('an interrupted playback does not present later steps or a successful finish',async t=>{
  const {player,frames,controller,last}=setup(t);
  const failed={...tool,state:'failed',note:'所需能力未开放'};
  player.update(view('DEGRADED',[failed,publish]));
  assert.equal(last().nodes[0].state,'failed');
  controller.abort();await player.finished;t.mock.timers.tick(10000);
  assert.equal(frames.length,1);assert.equal(last().status,'RUNNING');
});
