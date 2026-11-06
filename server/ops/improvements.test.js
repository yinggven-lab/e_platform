import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import express from 'express';
import { RuntimeStore } from '../ask/runtime-store.js';
import { SkillRegistry, skillsDirectory } from '../skills/registry.js';
import { saveFeedbackVote,triageFeedback } from './reviews.js';
import { registerImprovementRoutes } from './improvements.js';

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zhiying-improvements-')), skillId = 'margin-diagnosis';
  copyFileSync(join(skillsDirectory, skillId + '.md'), join(dir, skillId + '.md'));
  const registry = new SkillRegistry(dir), store = new RuntimeStore(join(dir, 'runtime.sqlite'));
  const app = express(); app.use(express.json());
  registerImprovementRoutes(app, { store, registry });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/improvements';
  t.after(async () => {
    await new Promise(r => server.close(r)); store.close();
    assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + sep + 'zhiying-improvements-'));
    rmSync(dir, { recursive: true, force: true });
  });
  const run = { id: 'run-a', question: '比较毛利额与毛利率', finalReply: '仅回答了毛利率。', status: 'SUCCESS', createdAt: new Date().toISOString(),
    promptVersion: store.release().active, policyVersion: 'workspace-default', tasks: [], steps: [] };
  store.put('agent_runs', run.id, run);
  const click = saveFeedbackVote(store, { runId: run.id, vote:'down',reason:'解释不清',comment:'还问了毛利额，没有回答。' });
  const rating=triageFeedback(store,click.id,{action:'accept'});
  const pending=store.get('annotations',rating.annotationId);
  store.put('annotations',pending.id,{...pending,status:'accepted',verdict:'defect',score:1,annotator:'复核员',note:'没有说明金额。',
    expectedAnswer:'分别解释毛利额与毛利率。',problemType:'完整性',dimensions:{completeness:1}});
  const request = async (path, data) => {
    const response = await fetch(url + path, data ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)} : {});
    return { status: response.status, value: await response.json() };
  };
  return {store, registry, request, rating, skillId, run};
}

test('a reviewed display requirement is routed to presentation, with its original Run as the sample', async t => {
  const {store, request, rating, run} = await fixture(t);
  const mark = store.get('annotations',rating.annotationId);
  store.put('annotations',mark.id,{...mark, verdict:'defect', problemType:'其他', expectedAnswer:'显示两位小数。'});
  const groups = (await request('')).value.groups;
  assert.deepEqual(groups.map(group=>group.id),['display']);
  assert.equal(groups[0].samples[0].runId,run.id);
});

test('low review sources are grouped once; a Skill draft is isolated, confirmed, snapshotted and reversible', async t => {
  const {store, registry, request, rating, skillId, run} = await fixture(t);
  const groups = (await request('')).value.groups;
  assert.equal(groups.length,1);const [group] = groups;
  assert.deepEqual(group.directions.map(d=>d.type), ['Planner','Skill','Tool','Eval']);
  assert.equal(group.count,1);assert.equal(group.samples[0].runId,run.id);
  assert.match(group.samples[0].reason,/没有说明金额/);assert.match(group.samples[0].reason,/还问了毛利额/);
  assert.ok(group.samples[0].sources.includes('用户点踩'));assert.ok(group.samples[0].sources.includes('已采纳的数据标注'));
  const before = registry.get(skillId), promptBefore = store.selectPrompt().id;
  const draft = (await request('/generate-prompt',{groupId:group.id,target:'skill',skillId})).value;
  assert.equal(draft.status,'draft');assert.ok(draft.diff.includes('@@'));
  assert.match(draft.diff,/--- current-system-prompt.md/);
  assert.equal(registry.get(skillId).revision,before.revision);assert.equal(store.release().active,promptBefore);
  assert.equal((await request('/apply-prompt',{draftId:draft.id})).status,400);
  const applied = (await request('/apply-prompt',{draftId:draft.id,confirm:true})).value;
  assert.equal(applied.status,'applied');assert.equal(registry.get(skillId).systemPrompt,draft.after);
  assert.equal(registry.snapshot(skillId,before.revision).persisted,true);
  assert.equal(registry.snapshot(skillId,before.revision).systemPrompt,before.systemPrompt);
  assert.equal((await request('/apply-prompt',{draftId:draft.id,confirm:true})).value.appliedVersion,applied.appliedVersion);
  // Recover the exact committed file after interruption between the file commit and recording completion.
  const note = '应用改进 ' + draft.id;
  store.put('improvement_drafts',draft.id,{...draft,pending:{base:before.revision,note,rollback:false}});
  assert.equal((await request('')).value.drafts[0].appliedVersion,applied.appliedVersion);
  const rolled = (await request('/rollback',{draftId:draft.id,confirm:true})).value;
  assert.equal(rolled.status,'rolled_back');assert.equal(registry.get(skillId).systemPrompt,before.systemPrompt);
  assert.notEqual(rolled.rollbackVersion,before.revision);assert.equal(store.release().active,promptBefore);
});

test('repeat generation is idempotent, revisions replace the original classification, and verified findings survive a withdrawn vote',async t=>{
  const {store,registry,request,rating,run,skillId}=await fixture(t);
  const ref=registry.get(skillId).revision;
  const generate=()=>request('/generate-prompt',{groupId:'evidence',target:'skill',skillId});
  const draft=(await generate()).value;
  assert.equal((await generate()).value.id,draft.id);assert.equal(store.list('improvement_drafts').length,1);
  const annotation=store.get('annotations',rating.annotationId);
  store.put('annotations',annotation.id,{...annotation,problemType:'语气',note:'用语不合适。'});
  assert.deepEqual((await request('')).value.groups.map(g=>g.id),['safety']);
  assert.equal((await request('/apply-prompt',{draftId:draft.id,confirm:true})).status,409);
  saveFeedbackVote(store,{runId:run.id,vote:'none'});
  assert.deepEqual((await request('')).value.groups.map(g=>g.id),['safety']);
  assert.ok(store.get('cases',rating.caseId));assert.equal(registry.get(skillId).revision,ref);
  saveFeedbackVote(store,{runId:run.id,vote:'down'});
  store.put('annotations',annotation.id,{...annotation,status:'rejected'});
  assert.deepEqual((await request('')).value.groups,[]);
});

test('duplicates count as one Run sample; a legacy evaluation case respects the original policy version',async t=>{
  const {store,request,run}=await fixture(t);
  store.put('cases','triaged',{id:'triaged',runId:run.id,source:'人工发现',question:run.question,status:'处理中',
    category:'表达不清',review:'还缺少另一项回答。'});
  const sample=(await request('')).value.groups[0];
  assert.equal(sample.count,1);assert.equal(sample.samples[0].issueIds.length,2);
  store.put('evals','earlier',{snapshot:{policy:{version:'other-scope'}}});
  store.put('cases','old-eval',{id:'old-eval',evaluationId:'earlier',question:'不属于当前区域',status:'待处理'});
  assert.ok(!JSON.stringify((await request('')).value.groups).includes('不属于当前区域'));
});

test('restoration rejects history text that does not match its checksummed source',async t=>{
  const {registry,request,skillId}=await fixture(t);
  const before=registry.get(skillId);
  const after=registry.update(skillId,{systemPrompt:before.systemPrompt+'\n暂时调整',changeNote:'历史样本',expectedRevision:before.revision}).after;
  const historyFile=join(registry.historyDirectory(skillId),before.revision+'.json');
  const snapshot=JSON.parse(readFileSync(historyFile,'utf8'));
  writeFileSync(historyFile,JSON.stringify({...snapshot,systemPrompt:'与原文不一致'}));
  const response=await request('/restore-version',{target:'skill',skillId,version:before.revision,expectedVersion:after.revision,confirm:true});
  assert.equal(response.status,500);assert.equal(registry.get(skillId).systemPrompt,after.systemPrompt);
});

test('a concurrent Skill writer gets a conflict without losing the draft or the original Skill',async t=>{
  const {registry,request,skillId}=await fixture(t),before=registry.get(skillId);
  const draft=(await request('/generate-prompt',{groupId:'evidence',target:'skill',skillId})).value;
  const lock=join(registry.directory,'.'+skillId+'.lock');
  writeFileSync(lock,'other writer',{flag:'wx'});
  const apply=()=>request('/apply-prompt',{draftId:draft.id,confirm:true});
  assert.equal((await apply()).status,409);assert.equal(registry.get(skillId).revision,before.revision);
  assert.equal(readFileSync(lock,'utf8'),'other writer');
  unlinkSync(lock);
  assert.equal((await apply()).value.status,'applied');
});

test('explicit historical restoration uses immutable text; stale drafts cannot overwrite unrelated edits', async t => {
  const {store,registry,request,skillId} = await fixture(t), state = (await request('')).value;
  const initial = store.selectPrompt(), groupId = state.groups[0].id;
  const first = (await request('/generate-prompt',{groupId,target:'planner'})).value;
  const changed = structuredClone(initial.modules);changed.answer.userPrompt += '\n第二种输出要求';
  store.savePrompt({modules:changed,note:'其他人调整回答'},initial.id);
  assert.equal((await request('/apply-prompt',{draftId:first.id,confirm:true})).status,409);
  const group = (await request('/generate-prompt',{groupId,target:'planner'})).value;
  const applied = (await request('/apply-prompt',{draftId:group.id,confirm:true})).value;
  assert.equal(store.selectPrompt().modules.planner.systemPrompt,group.after);
  assert.deepEqual(store.selectPrompt().modules.answer,changed.answer);
  let result = await request('/restore-version',{target:'planner',version:initial.id,expectedVersion:applied.appliedVersion,confirm:true});
  assert.equal(result.status,200);assert.equal(store.selectPrompt().modules.planner.systemPrompt,initial.modules.planner.systemPrompt);
  assert.deepEqual(store.selectPrompt().modules.answer,changed.answer);
  assert.equal((await request('/rollback',{draftId:applied.id,confirm:true})).status,409);
  const ref = registry.get(skillId);
  const next = registry.update(skillId,{systemPrompt:ref.systemPrompt+'\n手工补充规则',expectedRevision:ref.revision,changeNote:'后台编辑'}).after;
  const history = (await request('/versions?target=skill&skillId='+skillId)).value;
  assert.equal(history.currentVersion,next.revision);assert.ok(history.versions.some(v=>v.version===ref.revision));
  result=await request('/restore-version',{target:'skill',skillId,version:ref.revision,expectedVersion:next.revision,confirm:true});
  assert.equal(result.status,200);assert.equal(registry.get(skillId).systemPrompt,ref.systemPrompt);
  assert.equal((await request('/restore-version',{target:'skill',skillId,version:ref.revision,expectedVersion:next.revision,confirm:true})).status,409);
  const version=store.release().active;
  const legacy=store.db.prepare('INSERT INTO prompt_versions(body) VALUES (?)').run(JSON.stringify({...initial,contractVersion:'retired'})).lastInsertRowid;
  assert.ok(!(await request('/versions?target=answer')).value.versions.some(v=>v.version==='p'+legacy));
  assert.equal((await request('/restore-version',{target:'answer',version:'p'+legacy,expectedVersion:version,confirm:true})).status,400);
  assert.equal(store.release().active,version);
});

test('policy changes remove prior samples from clusters and history and prevent applying hidden sample drafts', async t => {
  const {store,request,skillId} = await fixture(t);
  const groupId=(await request('')).value.groups[0].id;
  const draft=(await request('/generate-prompt',{groupId,target:'skill',skillId})).value;
  store.put('settings','workspace_policy',{version:'scope-changed',regions:['华南'],groups:['finance']});
  const state=(await request('')).value;
  assert.equal(state.groups.length,0);
  assert.deepEqual(state.drafts[0].samples,[]);
  assert.equal((await request('/apply-prompt',{draftId:draft.id,confirm:true})).status,403);
});
