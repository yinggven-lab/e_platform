import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeStore} from '../ask/runtime-store.js';
import {BusinessDatabase,sqlObservation} from '../data/sql-observation.js';
import {beginTurn,endTurn} from '../agent/conversation-state.js';
import {startDelivery,finishDelivery,receipt,outcomeReport} from './outcomes.js';
import {SESSION_IDLE_MS} from '../../shared/session-window.js';

test('receipts, clarified inquiries and idle expiration are distinct from a technical interruption',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-04T01:00:00Z')});
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const report=()=>outcomeReport(store,{policyVersion:'v'});
  function turn(conversation,id,states,refs=[],display=true,reason){
    const state=beginTurn(store,conversation,'local','v'),row=startDelivery(store,id,state);
    const status=states.includes('NEEDS_INPUT')?'NEEDS_INPUT':'SUCCESS';
    const tasks=states.map((status,i)=>({taskId:'t'+(i+1),status,plan:{route:'ask'}}));
    const run={id,question:id,status,request:{taskRefs:refs.map(runId=>({runId}))},tasks,
      plan:{route:'ask',understanding:{action:refs.length?'answer_clarification':'new_task'}}};
    finishDelivery(store,row,run,state,reason);
    endTurn(store,state,{refs:[{runId:id}]});
    if(display)assert.ok(receipt(store,id,row.token,'displayed'));
    return row;
  }
  turn('done','a',['SUCCESS']);
  turn('left','b',['NEEDS_INPUT']);
  turn('replied','c',['SUCCESS','NEEDS_INPUT']);
  turn('replied','d',['SUCCESS','SUCCESS'],['c']);
  const absent=turn('ack-missing','e',['NEEDS_INPUT'],[],false);
  turn('network','f',['SUCCESS'],[],false,'disconnected');
  assert.equal(report().clarification.total,0);
  assert.equal(report().completion.count,2);
  assert.equal(report().cases.length,5);
  assert.equal(receipt(store,'e','unauthorized','displayed'),false);
  // The original prompt is still clickable, but the inquiry was answered by d.
  assert.equal(turn('replied','g',['SUCCESS'],['c']).inquiryId,'g');
  t.mock.timers.tick(SESSION_IDLE_MS-1);
  assert.equal(report().cases.find(x=>x.runId==='b').outcome,'waiting');
  t.mock.timers.tick(1);
  assert.deepEqual(report().clarification,{count:1,total:2,percent:50});
  assert.equal(report().cases.find(x=>x.runId==='a').outcome,'complete');
  assert.equal(report().cases.find(x=>x.runId==='e').outcome,'unknown');
  assert.equal(report().deliveries.interrupted,1);
  assert.equal(report().deliveries.unknown,1);
  receipt(store,'e',absent.token,'displayed');assert.equal(report().deliveries.unknown,1);
  assert.equal(report().cases.find(x=>x.runId==='d').question,'c');
  const restarted=beginTurn(store,'left','local','v');
  assert.deepEqual(restarted.refs,[]);assert.equal(restarted.selection,null);
  assert.ok(store.get('answer_delivery','b'));endTurn(store,restarted);
});

test('SQL counts actual executions, including zero rows, repeated statements, and database failures',()=>{
  const db=new BusinessDatabase(':memory:'),counts={ok:0,failed:0};
  try{
    const statement=db.prepare('SELECT 1 WHERE ?');
    sqlObservation.run(counts,()=>{
      statement.all(0);statement.all(1);
      assert.throws(()=>statement.get(1,2));
      assert.throws(()=>db.prepare('SELECT bad FROM nonexistent'));
      db.prepare('PRAGMA database_list').all();
    });
    assert.deepEqual(counts,{ok:2,failed:2});
  }finally{db.close();}
});
