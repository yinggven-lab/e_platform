import test from 'node:test';
import assert from 'node:assert/strict';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import {RuntimeStore,promptReleaseKey} from '../ask/runtime-store.js';
import {listSkills} from '../skills/registry.js';
import {listTools} from '../tools/index.js';
import {DEFAULT_POLICY} from '../ask/policy.js';
import {businessDefaults} from '../ask/default-settings.js';
import {operationCatalog} from './operation-catalog.js';
import {plannerInput,mockDraft} from './planner.js';
import {executeRun} from './runner.js';
import {localContinuation} from './conversation-state.js';
import {defaultModules} from '../prompts/defaults.js';

const setup=t=>{const store=new RuntimeStore(':memory:');t.after(()=>store.close());return store;};
test('runtime catalogue exposes only implemented operations, permitted metrics and named outputs',t=>{
  const store=setup(t),skills=listSkills({store}),tools=listTools(store),defaults=businessDefaults(store);
  const all=operationCatalog(skills,tools,DEFAULT_POLICY),wire=mockDraft({question:'上月华东销售额'});
  assert.deepEqual(all.operations.map(o=>o.id).sort(),['lookup_orders','product_supply','explain_rule','summarize_metrics','analyze_fulfillment','analyze_inventory','analyze_profitability','diagnose_margin','business_overview'].sort());
  assert.ok(all.validate(wire));assert.deepEqual(all.operations.find(o=>o.id==='lookup_orders').outputs.toSorted(),['asOf','orderIds','products','regions','warehouses']);
  const policy={...DEFAULT_POLICY,groups:['inventory'],regions:['华东']},limited=operationCatalog(skills,tools,policy);
  assert.ok(!limited.validate(wire));const inv=limited.operations.find(o=>o.id==='analyze_inventory');
  assert.ok(!inv.arguments.properties.subject.enum.includes('abc'));
  const input=plannerInput({input:{question:'查库存'},skills,tools,defaults,policy},limited);
  assert.deepEqual(input.schema,limited.schema);assert.ok(!input.tools&&!input.skills&&!input.querySchema);
  assert.equal(input.metrics.sales_amount,undefined);assert.ok(input.warehouses.every(w=>w.region==='华东'));
  for(const operation of ['compare_category_margin']){const d=structuredClone(wire);d.understanding.tasks[0].operation=operation;assert.ok(!all.validate(d));}
});
test('expired business references cannot access data; old answers stay readable and fresh requests work',async t=>{
  const store=setup(t),config={provider:'mock'},conversationId='contract-switch';
  const old=await executeRun({question:'查订单 HRXC0000031579',conversationId},{store,config});
  assert.equal(old.status,'SUCCESS');old.plan.contractVersion='planning-v5';old.planningContractVersion='planning-v5';store.put('agent_runs',old.id,old);
  const context={kind:'agent',runId:old.id,taskId:old.tasks[0].taskId},state={refs:[context]};
  const blocked=await executeRun({question:'那华南呢',conversationId},{store,config,conversationState:state});
  assert.equal(blocked.status,'NEEDS_INPUT');assert.match(blocked.finalReply,/旧版规划/);assert.deepEqual(localContinuation(state,blocked).refs,[]);
  const click=await executeRun({question:'再看这些商品',context,conversationId},{store,config});
  assert.equal(click.status,'NEEDS_INPUT');assert.ok(![blocked,click].some(r=>r.steps.some(s=>s.type==='tool'&&s.name!=='risk-check')));
  assert.equal(store.get('agent_runs',old.id).finalReply,old.finalReply);
  const fresh=await executeRun({question:'上月华东销售额',conversationId},{store,config});
  assert.equal(fresh.status,'SUCCESS');assert.equal(fresh.planningContractVersion,PLANNING_CONTRACT_VERSION);assert.equal(fresh.promptSnapshot.planningContractVersion,PLANNING_CONTRACT_VERSION);
});
test('publishing the matching planner preserves other modules and never activates an incompatible historical prompt',t=>{
  const store=setup(t),current=store.selectPrompt(),modules=defaultModules();
  store.db.prepare('INSERT INTO prompt_versions(body) VALUES (?)').run(JSON.stringify({note:'历史单模板版本'}));
  const retiredRouter={...current,routingContractVersion:'router-v1'};
  const oldRouterId='p'+store.db.prepare('INSERT INTO prompt_versions(body) VALUES (?)').run(JSON.stringify(retiredRouter)).lastInsertRowid;
  assert.throws(()=>store.selectPrompt('',oldRouterId),/业务路由契约/);
  assert.deepEqual(store.prompt(oldRouterId).modules,retiredRouter.modules);
  const old={...current,modules:{...modules,planner:{...modules.planner,systemPrompt:'旧的工具规划协议'}},planningContractVersion:'planning-v5'};
  const row=store.db.prepare('INSERT INTO prompt_versions(body) VALUES (?)').run(JSON.stringify(old)),id='p'+row.lastInsertRowid;
  store.put('settings','release',{active:id});assert.equal(store.selectPrompt().id,current.id);assert.throws(()=>store.selectPrompt('',id),/规划契约/);
  assert.throws(()=>store.savePrompt({modules:old.modules,note:'旧版本恢复'},current.id),/已移除/);
  const next=store.savePrompt({modules:{...old.modules,planner:modules.planner},note:'同步发布业务规划器'},current.id);
  assert.equal(store.get('settings',promptReleaseKey).active,next.id);assert.equal(store.get('settings','release').active,id);
  for(const k of ['writing','skill','answer'])assert.deepEqual(next.modules[k],old.modules[k]);
});
