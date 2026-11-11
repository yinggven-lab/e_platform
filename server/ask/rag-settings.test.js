import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../app.js';
import {executeRun} from '../agent/runner.js';
import {executeTool} from '../tools/index.js';
import {RuntimeStore} from './runtime-store.js';
import {activeRag} from './rag-settings.js';
import {factoryRagConfig,scopedRagConfig} from './rag-library.js';
import {DEFAULT_POLICY} from './policy.js';
import {ruleChunking} from '../../shared/rag-config.js';

const question='周转箱归还时限怎么计算？';
const clause='蓝色周转箱须在签收后五个工作日内归还收货仓。';
const mock={provider:'mock'};
function document() {
  return {id:'借箱细则.md',header:'# 借箱细则\n\n',sections:[{markdown:'## 周转箱归还时限\n'+clause+'\n\n',
    groups:['inventory'],metrics:[],rules:[],aliases:['周转箱归还时限'],scopeNotes:[]}]};
}
async function setup(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),'rag-admin-test-')),store=new RuntimeStore(join(dir,'ask.sqlite'));
  const app=createApp({askOptions:{store,config:mock,...options}});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));store.close();
    for(const item of readdirSync(dir,{withFileTypes:true})){
      const path=join(dir,item.name);
      if(item.isDirectory()){for(const f of readdirSync(path))unlinkSync(join(path,f));rmdirSync(path);}
      else unlinkSync(path);
    }
    rmdirSync(dir);
  });
  const base='http://127.0.0.1:'+server.address().port+'/api/admin/rag';
  async function request(action='',body) {
    const r=await fetch(base+(action?'/'+action:''),body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const json=await r.json();return {status:r.status,json};
  }
  async function ok(action,body){const {status,json}=await request(action,body);assert.equal(status,200,json.error);return json;}
  return {dir,store,request,ok};
}

test('draft comparison writes nothing; publication, normal run, deletion, reset and undo share one library',async t=>{
  const {store,ok,request}=await setup(t);
  const initial=await ok(),draft=structuredClone(initial.active.config);
  assert.equal(draft.documents.length,5);assert.equal(draft.documents.flatMap(d=>d.sections).length,35);
  draft.documents.push(document());
  draft.ranking={channelK:6,baseK:2,topK:2,rrfConstant:25};
  const changes=()=>store.db.prepare('SELECT total_changes() AS n').get().n;
  const before=changes();
  const preview=await ok('preview',{question,draft,expectedVersion:initial.version});
  assert.equal(changes(),before);assert.equal(preview.left.label,'当前生效');assert.equal(preview.right.label,'编辑草稿');
  assert.ok(!preview.left.answer.includes(clause));assert.ok(preview.right.answer.includes(clause));
  assert.ok(preview.right.candidates.some(c=>c.doc==='借箱细则.md'&&c.selected&&c.cited&&c.fusedRank===1));
  assert.equal(preview.right.retrieval.chunking,ruleChunking);
  assert.equal(preview.right.counts.selected,2);assert.equal(preview.right.counts.vector,6);
  assert.deepEqual((await ok()).active,initial.active);
  const saved=await ok('save',{expectedVersion:initial.version,draft});
  assert.ok(saved.canRollback&&!saved.isDefault);
  const conflict=await request('save',{expectedVersion:initial.version,draft});assert.equal(conflict.status,409);
  const dbReads=changes();
  const livePreview=await ok('preview',{question,expectedVersion:saved.version});
  assert.equal(changes(),dbReads);assert.equal(livePreview.left.label,'上次生效');assert.equal(livePreview.right.label,'当前生效');
  assert.deepEqual(livePreview.right.evidence,preview.right.evidence);
  const run=await executeRun({question},{store,config:mock,observeSql:true});
  assert.equal(run.status,'SUCCESS',run.error||run.finalReply);assert.ok(run.finalReply.includes(clause));
  assert.equal(run.ragVersion,activeRag(store).token);assert.deepEqual(run.sqlCounts,{ok:0,failed:0});
  const original=structuredClone(run.presentation.answer.ruleEvidence);
  const empty=await ok('save',{expectedVersion:saved.version,draft:{...draft,documents:[]}});
  const output=await executeTool('retrieve_rules',{question,topic:question},{store});
  assert.deepEqual(output.passages,[]);
  const noKnowledge=await executeRun({question},{store,config:mock});
  assert.equal(noKnowledge.plan.route,'rule-consultation');assert.match(noKnowledge.finalReply,/未检索到.*对应的规则/u);
  assert.deepEqual(noKnowledge.presentation.answer.ruleEvidence.sources,[]);assert.deepEqual(noKnowledge.presentation.answer.actions,['handoff']);
  const reset=await ok('reset',{expectedVersion:empty.version});
  assert.deepEqual(reset.active.config,initial.active.config);assert.ok(reset.isDefault&&reset.canRollback);
  const backEmpty=await ok('rollback',{expectedVersion:reset.version});assert.deepEqual(backEmpty.active.config.documents,[]);
  const backDraft=await ok('rollback',{expectedVersion:backEmpty.version});assert.deepEqual(backDraft.active.config,draft);
  const backDefault=await ok('rollback',{expectedVersion:backDraft.version});assert.deepEqual(backDefault.active.config,initial.active.config);
  assert.notEqual(backDefault.version,initial.version);assert.equal(backDefault.canRollback,false);
  assert.deepEqual(store.get('agent_runs',run.id).presentation.answer.ruleEvidence,original);
});

test('scope applies to both sides, hidden sections survive edits, and stale or invalid requests cannot publish',async t=>{
  const {store,request,ok}=await setup(t);
  const all=await ok();
  const policy={...DEFAULT_POLICY,version:'inventory-only',groups:['inventory']};
  store.put('settings','workspace_policy',policy);
  assert.equal((await request('preview',{question,expectedVersion:all.version})).status,409);
  const restricted=await ok(),draft=structuredClone(restricted.active.config);
  assert.ok(draft.documents.every(d=>d.sections.every(s=>s.groups.every(g=>g==='inventory'))));
  assert.ok(draft.documents.length<all.active.config.documents.length);
  const hidden=all.active.config.documents.find(d=>!draft.documents.some(visible=>visible.id===d.id));
  const collision={...document(),id:hidden.id};
  assert.equal((await request('save',{expectedVersion:restricted.version,draft:{...draft,documents:[...draft.documents,collision]}})).status,403);
  assert.equal((await request('preview',{question,expectedVersion:restricted.version,draft:{...draft,chunking:{size:32,overlap:32}}})).status,400);
  draft.documents.push(document());
  const saved=await ok('save',{expectedVersion:restricted.version,draft});
  assert.deepEqual(activeRag(store).config.documents.find(d=>d.id===hidden.id),hidden);
  assert.ok(saved.canRollback);
  const preview=await ok('preview',{expectedVersion:saved.version,question});
  for(const side of [preview.left,preview.right])assert.ok(side.candidates.every(c=>!c.doc.includes('gross_margin')&&c.doc!==hidden.id));
  const undone=await ok('rollback',{expectedVersion:saved.version});
  assert.deepEqual(undone.active.config,scopedRagConfig(factoryRagConfig(),policy));
  assert.deepEqual(activeRag(store).config,all.active.config);
});

test('preview, citations and the live tool agree on full semantic units and reject partial indexing',async t=>{
  const {store,ok,request}=await setup(t);
  const initial=await ok(),draft=structuredClone(initial.active.config),doc=document();
  const rule='归还时需要核对包装记录。'+'包装需要逐项核对。'.repeat(44)+'\n\n但封签破损须先验收。';
  const other='运输费按实际路线结算。';
  const body='### 包装归还\n'+rule+'\n\n### 运费\n'+other;
  doc.sections[0].markdown='## 周转箱归还时限\n'+body+'\n';
  draft.documents.push(doc);
  const probe='包装归还需要核对什么？';
  const preview=await ok('preview',{expectedVersion:initial.version,question:probe,draft});
  const selected=preview.right.candidates.find(p=>p.topic==='包装归还');
  assert.ok(selected?.selected&&selected.cited);
  assert.equal(selected.text,rule);
  assert.equal(selected.text,body.slice(selected.start,selected.end));
  assert.ok(preview.right.evidence.claims.some(c=>c.statement===rule&&c.sourceIds.includes(selected.id)));
  await ok('save',{expectedVersion:initial.version,draft});
  const live=await executeTool('retrieve_rules',{question:probe,topic:probe},{store});
  assert.ok(live.passages.some(p=>p.id===selected.id&&p.text===rule));
  const before=await ok(),oversize=structuredClone(before.active.config);
  oversize.documents.at(-1).sections[0].markdown='## 归还\n### 包装归还\n'+'核对包装记录'.repeat(140)+'。';
  const trial=await ok('preview',{expectedVersion:before.version,question:probe,draft:oversize});
  assert.equal(trial.right.error.code,'RULE_TOO_LONG');
  assert.match(trial.right.error.message,/包装归还/);
  const failed=await request('save',{expectedVersion:before.version,draft:oversize});
  assert.equal(failed.status,400);
  assert.equal((await ok()).version,before.version);
});

test('concurrent saves compare-and-swap; preview retains retrieval on answer failures and never records a failed run',async t=>{
  const model={provider:'openai-compatible',model:'fixture',baseURL:'https://fixture.invalid',key:'fixture'};
  const {ok,request,store}=await setup(t,{config:model,fetchImpl:async()=>Response.json({},{status:503})});
  const state=await ok();
  const competing=[1,2].map(n=>({...state.active.config,documents:[{...document(),id:'parallel'+n+'.md'}]}));
  const results=await Promise.all(competing.map(draft=>request('save',{expectedVersion:state.version,draft})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const fresh=await ok();
  const changes=store.db.prepare('SELECT total_changes() n').get().n;
  const compared=await ok('preview',{question,expectedVersion:fresh.version});
  for(const side of [compared.left,compared.right]){
    assert.equal(side.error.code,'MODEL_UNAVAILABLE');assert.ok(side.counts.selected>0);assert.equal(side.counts.cited,null);assert.ok(!side.answer);
  }
  assert.equal(store.db.prepare('SELECT total_changes() n').get().n,changes);
  assert.equal(store.list('agent_runs').length,0);
});
