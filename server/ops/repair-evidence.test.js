import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {RuntimeStore} from '../ask/runtime-store.js';
import {SkillRegistry,skillsDirectory} from '../skills/registry.js';
import {executeRun} from '../agent/runner.js';
import {mockDraft} from '../agent/planner.js';
import {environment} from '../ask/ops-context.js';
import {saveCase,confirmCase} from '../ask/case-library.js';
import {startEvaluation} from '../ask/evaluation.js';
import {triageFeedback} from './reviews.js';
import {updateIssue} from '../ask/issues.js';

const config={provider:'openai-compatible',key:'fixture',model:'fixture',baseURL:'http://fixture.invalid'};
// Exercise the real planner, skill and report code using only fixture model responses.
async function fetchImpl(_url,init){
  const input=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  const output=input.metricCatalog?{route:'planner'}:input.schema?mockDraft({question:input.question}):
    {summaryIds:[input.facts.find(f=>['headline','comparison','data'].includes(f.kind)).id]};
  return Response.json({choices:[{message:{content:JSON.stringify(output)}}]});
}
test('a confirmed feedback defect can close only with its current annotation, matching passing case and real Skill execution',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'repair-evidence-')),store=new RuntimeStore(':memory:');
  t.after(()=>{store.close();assert.equal(dirname(dir),tmpdir());assert.ok(basename(dir).startsWith('repair-evidence-'));rmSync(dir,{recursive:true,force:true});});
  for(const file of readdirSync(skillsDirectory).filter(f=>f.endsWith('.md')))copyFileSync(join(skillsDirectory,file),join(dir,file));
  const skillRegistry=new SkillRegistry(dir),settings={store,config,skillRegistry,fetchImpl};
  const question='有什么值得我关注的经营问题';
  const run=await executeRun({question,conversationId:'fixture'},settings);
  assert.equal(run.status,'SUCCESS',run.error);
  const f=triageFeedback(store,store.feedback({runId:run.id,vote:'down'}).id,{action:'accept'}),pending=store.get('annotations',f.annotationId);
  const mark={...pending,status:'accepted',verdict:'defect',annotator:'工程测试',updatedAt:new Date().toISOString(),expectedAnswer:f.answer};
  store.put('annotations',mark.id,mark);
  const spec={turns:[question],type:'多指标',expectedKind:'response',expected_metrics:[],note:'工程复核'};
  const related=saveCase(store,{...spec,sourceAnnotation:mark.id}),unrelated=saveCase(store,spec);
  for(const candidate of [related,unrelated])confirmCase(store,candidate.revision);
  const changed=skillRegistry.get('business-overview');
  skillRegistry.update(changed.id,{expectedRevision:changed.revision,systemPrompt:changed.systemPrompt+'\n复核本轮事实。',changeNote:'测试技能修复'});
  const tested=skillRegistry.get(changed.id);
  const report=await startEvaluation({...settings,promptId:'p1',caseIds:[related.id,unrelated.id]}).promise;
  assert.equal(report.status,'done',report.failure);
  const result=report.results.find(r=>r.id===related.id);
  assert.equal(result.pass,true,JSON.stringify(result.checks));
  assert.deepEqual(result.skillUses,[{id:tested.id,turn:1,version:tested.version,revision:tested.revision}]);
  const review={status:'已解决',category:'表达不清',review:'确认参考回答和版本',fixType:'Skill',fixSkillId:tested.id,fixVersion:tested.revision,
    fixNote:'调整整体经营分析技能正文',regressionCaseId:related.id,verificationId:report.id};
  const close=extra=>updateIssue(store,f.caseId,{...review,...extra},config,undefined,skillRegistry);
  assert.throws(()=>close({regressionCaseId:unrelated.id}),/这条反馈/);
  const unused=skillRegistry.get('inventory-supply');
  assert.throws(()=>close({fixSkillId:unused.id,fixVersion:unused.revision}),/实际成功执行/);
  const saved=close({});
  assert.deepEqual(saved.repairEvidence.skill,{id:tested.id,turns:[1],version:tested.version,revision:tested.revision,originalRunId:run.id,originalRevisions:[changed.revision]});
  const same=structuredClone(run);
  same.steps.find(s=>s.type==='skill'&&s.name===tested.id).input.revision=tested.revision;
  store.put('agent_runs',run.id,same);
  assert.throws(()=>close({}),/同一版本/);
  store.put('agent_runs',run.id,run);
  assert.equal(saved.repairEvidence.annotationUpdatedAt,mark.updatedAt);
  const next={...mark,updatedAt:new Date(Date.parse(mark.updatedAt)+1).toISOString()};
  store.put('annotations',mark.id,next);
  assert.throws(()=>close({}),/数据标注已修改/);
  store.put('annotations',mark.id,{...mark,verdict:'meets_expectation'});
  assert.throws(()=>close({}),/确认缺陷/);
  store.put('annotations',mark.id,mark);
  skillRegistry.update(tested.id,{expectedRevision:tested.revision,systemPrompt:tested.systemPrompt+'\n新版。',changeNote:'测试报告失效'});
  assert.notEqual(environment(config,store,undefined,skillRegistry).fingerprint,report.snapshot.fingerprint);
  assert.throws(()=>close({}),/验证环境/);
});
