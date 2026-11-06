import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { SkillRegistry, skillsDirectory, listSkills, loadSkill } from './registry.js';
import { RuntimeStore } from '../ask/runtime-store.js';
import { setToolEnabled, toolConfig } from '../tools/index.js';
import { createApp } from '../app.js';

const root = mkdtempSync(join(tmpdir(), 'zhiying-skills-'));
after(() => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'zhiying-skills-')); rmSync(root, { recursive: true }); });
function fixture() {
  const directory = join(root, randomUUID()); mkdirSync(directory);
  for (const file of readdirSync(skillsDirectory)) if (file.endsWith('.md')) copyFileSync(join(skillsDirectory, file), join(directory, file));
  return new SkillRegistry(directory);
}
function changed(registry, id, value) { return registry.update(id, { ...value, changeNote:'工程测试变更', expectedRevision: registry.get(id).revision }); }
const nextVersion = version => { const [major, minor, patch] = version.split('.').map(Number); return `${major}.${minor}.${patch + 1}`; };

test('product skills have complete file-backed definitions and load only declared real tools', () => {
  const store = new RuntimeStore(':memory:'), registry = fixture();
  try {
    const items = listSkills({ registry, store });
    assert.equal(items.length, 7);
    assert.equal(new Set(items.map(s => s.id)).size, 7);
    for (const s of items) {
      for (const key of ['id', 'name', 'description', 'enabled', 'model', 'temperature', 'maxTokens', 'requiredTools', 'version', 'filePath', 'systemPrompt']) assert.ok(Object.hasOwn(s, key), key);
      const raw = readFileSync(join(registry.directory, s.id + '.md'), 'utf8');
      assert.ok(raw.endsWith(s.systemPrompt + '\n'));
      const result = loadSkill(s.id, { registry, store });
      assert.equal(result.systemMessage.role, 'system');
      assert.equal(result.systemMessage.content, s.systemPrompt);
      assert.deepEqual(result.tools.map(t => t.id), s.allowedTools);
      assert.ok(s.requiredTools.every(id=>s.allowedTools.includes(id)));
      if(s.id==='sales-performance'){
        assert.ok(s.allowedTools.includes('analyze_operations')&&!s.requiredTools.includes('analyze_operations'));
        assert.throws(()=>registry.update(s.id,{expectedRevision:s.revision,changeNote:'验证授权上限',requiredTools:[...s.requiredTools,'query_orders']}),e=>e.code==='INVALID_SKILL');
      }
      assert.ok(result.tools.every(t => t.inputSchema && t.outputSchema));
      assert.equal(result.modelSettings.model, s.model);
      assert.equal(result.modelSettings.temperature, s.temperature);
      assert.equal(result.modelSettings.maxTokens, s.maxTokens);
    }
  } finally { store.close(); }
});

test('editing a skill changes the single source file and survives a fresh registry, with stale edits rejected', () => {
  const registry = fixture(), before = registry.get('margin-diagnosis');
  const { after: saved } = changed(registry, before.id, { model: 'fixture-model', temperature: 0.4, maxTokens: 3000, systemPrompt: before.systemPrompt + '\n\n仅依据当前数据范围。' });
  assert.equal(saved.version, nextVersion(before.version)); assert.notEqual(saved.revision, before.revision);
  assert.equal(new SkillRegistry(registry.directory).get(before.id).systemPrompt, saved.systemPrompt);
  assert.deepEqual(Object.fromEntries(['model', 'temperature', 'maxTokens'].map(k => [k, saved[k]])), { model: 'fixture-model', temperature: 0.4, maxTokens: 3000 });
  assert.throws(() => registry.update(before.id, { enabled: false, changeNote:'工程测试变更', expectedRevision: before.revision }), e => e.code === 'CONFIG_CONFLICT');
  assert.equal(registry.get(before.id).enabled, true);
  assert.equal(readdirSync(registry.directory).filter(f => f.endsWith('.tmp')).length, 0);
});

test('external prompt edits are visible immediately and invalidate the previous content revision', () => {
  const registry = fixture(), old = registry.get('business-overview'), path = join(registry.directory, old.id + '.md');
  writeFileSync(path, readFileSync(path, 'utf8') + '\n先核对数据覆盖范围。\n');
  const current = registry.get(old.id);
  assert.notEqual(current.revision, old.revision);
  assert.ok(current.systemPrompt.endsWith('先核对数据覆盖范围。'));
  assert.throws(() => registry.update(old.id, { enabled: false, changeNote:'工程测试变更', expectedRevision: old.revision }), e => e.code === 'CONFIG_CONFLICT');
});

test('disabled skills and unavailable dependencies cannot be loaded', () => {
  const registry = fixture(), store = new RuntimeStore(':memory:');
  try {
    changed(registry, 'business-overview', { enabled: false });
    assert.throws(() => loadSkill('business-overview', { registry, store }), e => e.code === 'SKILL_DISABLED');
    changed(registry, 'business-overview', { enabled: true });
    const skill = registry.get('business-overview');
    setToolEnabled('query_database', { enabled: false, expectedVersion: toolConfig('query_database', store).version }, store);
    assert.equal(listSkills({ registry, store }).find(s => s.id === skill.id).availability.loadable, false);
    assert.throws(() => loadSkill(skill.id, { registry, store }), e => e.code === 'TOOL_UNAVAILABLE');
    assert.doesNotThrow(() => loadSkill('fulfillment-diagnosis', { registry, store }));
    setToolEnabled('query_database', { enabled: true, expectedVersion: toolConfig('query_database', store).version }, store);
    assert.doesNotThrow(() => loadSkill(skill.id, { registry, store, expectedRevision: skill.revision }));
    changed(registry, skill.id, { temperature: 0.3 });
    assert.throws(() => loadSkill(skill.id, { registry, store, expectedRevision: skill.revision }), e => e.code === 'CONFIG_CONFLICT');
  } finally { store.close(); }
});

test('invalid fields, fabricated tools and path changes never overwrite a valid file', () => {
  const registry = fixture(), s = registry.get('inventory-supply'), path = join(registry.directory, s.id + '.md'), before = readFileSync(path, 'utf8');
  for (const slot of ['{{input.question}}','{{prompts.writing.userPrompt}}']) {
    assert.throws(()=>changed(registry,s.id,{systemPrompt:s.systemPrompt+'\n'+slot}),/不能插入 System Prompt/);
    assert.equal(readFileSync(path,'utf8'),before);
  }
  const invalid = [{ model: '' }, { model: '  secret  ' }, { name: ' ' }, { temperature: 2.1 }, { temperature: '0.1' }, { maxTokens: 1 }, { maxTokens: 2048.5 }, { maxTokens: 32769 }, { requiredTools: ['execute_sql'] }, { requiredTools: ['retrieve_metrics', 'retrieve_metrics'] }, { systemPrompt: '' }, { systemPrompt: 'x'.repeat(8001) }, { enabled: 'false' }, { id: 'different' }, { version: '99.0.0' }, { filePath: '../../server/app.js' }];
  for (const value of invalid) {
    assert.throws(() => registry.update(s.id, { ...value, expectedRevision: s.revision }), e => e.code === 'INVALID_SKILL');
    assert.equal(readFileSync(path, 'utf8'), before);
  }
  for (const id of ['../../server/app', '..\\..\\server\\app', 'unknown-skill']) assert.throws(() => registry.get(id), e => e.code === 'SKILL_NOT_FOUND');
});

test('invalid registration files fail explicitly instead of becoming empty or default prompts', () => {
  const registry = fixture(), s = registry.get('sales-performance'), path = join(registry.directory, s.id + '.md');
  writeFileSync(path, '# Missing metadata\n');
  assert.throws(() => registry.list(), e => e.code === 'INVALID_SKILL' && e.status === 500);
  const source = readFileSync(join(skillsDirectory, s.id + '.md'), 'utf8');
  writeFileSync(path, source.replace('"sales-performance"', '"another-skill"'));
  assert.throws(() => registry.get(s.id), e => e.code === 'INVALID_SKILL');
  writeFileSync(path, source.replace('"query_database"', '"made_up_tool"'));
  assert.throws(() => registry.get(s.id), e => e.code === 'INVALID_SKILL');
});

test('admin API exposes files, persists audited settings, rejects concurrent stale saves and loads without model execution', async () => {
  const registry = fixture(), store = new RuntimeStore(':memory:'); let networkCalls = 0;
  const server = createApp({ askOptions: { store, skillRegistry: registry, config: { provider: 'mock' }, fetchImpl: async () => { networkCalls++; throw new Error('Registry must not call a model'); } } }).listen(0, '127.0.0.1');
  await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const list = await (await fetch(base + '/api/skills')).json();
    assert.equal(list.skills.length, 7); assert.equal(list.integration.automaticRouting, true);
    const before = list.skills.find(s => s.id === 'cross-domain-analysis'), endpoint = '/api/skills/' + before.id;
    const responses = await Promise.all([0.3, 0.4].map(temperature => post(endpoint + '/config', { temperature, changeNote:'并发更新测试', expectedRevision: before.revision })));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    const after = await (await fetch(base + endpoint)).json();
    assert.equal(after.version, nextVersion(before.version));
    assert.equal(store.list('audit').filter(r => r.action === '更新 Skill 文件').length, 1);
    const loaded = await (await post(endpoint + '/load', { expectedRevision: after.revision })).json();
    assert.equal(loaded.loaded, true); assert.equal(loaded.executed, false); assert.equal(loaded.modelSettings.temperature, after.temperature);
    assert.equal(loaded.systemMessage.content, after.systemPrompt); assert.equal(networkCalls, 0);
    assert.equal((await post(endpoint + '/load', { expectedRevision: before.revision })).status, 409);
    assert.equal((await post(endpoint + '/load', { expectedRevision: after.revision, systemPrompt: 'injected' })).status, 400);
    assert.equal((await fetch(base + '/configs/skills/' + before.id + '.md')).status, 403);
    assert.equal((await fetch(base + '/api/skills/no-such-skill')).status, 404);
    assert.equal((await fetch(base + '/api/skills', { headers: { Origin: 'https://untrusted.invalid' } })).status, 403);
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); store.close(); }
});
