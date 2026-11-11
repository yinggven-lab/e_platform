import test from 'node:test';
import assert from 'node:assert/strict';
import {assessRoutes} from './routing-accuracy.js';
import {validateMeasurement} from '../ask/eval-fields.js';

test('an allowed alternative is graded against the approved button direction from its own parent',()=>{
  const script=[{}, {click:{from:1,direction:'breakdown',alternate:true}}];
  const measurement={routes:['planner',{byAction:{breakdown:'metric',drivers:'planner'}}]};
  validateMeasurement(measurement,'result',2,script);
  assert.throws(()=>validateMeasurement(measurement,'result',2,[{},{}]),/逐轮/);
  const routeRun=route=>({source:'evaluation',policyVersion:'local',steps:[{type:'router',status:'OK',output:{route}}]});
  const runs={parent:routeRun('planner'),button:{...routeRun('metric'),request:{context:{kind:'agent',runId:'parent',followUp:'drivers'}}}};
  const item={turns:['某项分析','从父轮点击'],measurement,rubric:{script}};
  const check=()=>assessRoutes(item,{runIds:['parent','button']},{get:(_,id)=>runs[id]},'local')[1];
  assert.equal(check().expected,'planner');assert.equal(check().state,'miss');
  runs.button.request.context.followUp='breakdown';assert.equal(check().state,'hit');
  runs.button.request.context.runId='other';assert.equal(check().state,'unverified');
  assert.equal(assessRoutes(item,{runIds:['parent']},{get:(_,id)=>runs[id]},'local')[1].state,'unrun');
});
