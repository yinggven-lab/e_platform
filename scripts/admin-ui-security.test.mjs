import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
test('frontend security lint rejects executable HTML sinks and permits literal React text', () => {
  const folder = mkdtempSync(join(root, 'src', '.admin-security-'));
  const file = join(folder, 'fixture.jsx');
  const lint = source => {
    writeFileSync(file, source);
    return spawnSync(process.execPath, [join(root, 'node_modules/oxlint/bin/oxlint'), '--react-plugin', file], { cwd: root, encoding: 'utf8' });
  };
  try {
    const unsafe = lint(`
      export const html = value => <div dangerouslySetInnerHTML={{__html:value}}/>;
      export const frame = value => <iframe srcDoc={value}/>;
      export function inject(el, value) { el.innerHTML = value; el.outerHTML = value; el.insertAdjacentHTML('beforeend', value); }
      export function execute(value) { return eval(value); }
      export const link = <a href="javascript:alert(1)">click</a>;
    `);
    assert.equal(unsafe.status, 1, unsafe.stderr || unsafe.stdout);
    const messages = unsafe.stdout + unsafe.stderr;
    for (const rule of ['no-danger', 'forbid-dom-props', 'no-restricted-properties', 'no-eval', 'no-script-url']) {
      assert.ok(messages.includes(rule), 'Expected lint error: ' + rule);
    }
    const safe = lint(`
      export const text = value => <><p>{value}</p><pre>{JSON.stringify({value})}</pre><textarea value={value} readOnly/></>;
    `);
    assert.equal(safe.status, 0, safe.stderr || safe.stdout);
  } finally {
    assert.equal(dirname(resolve(folder)), resolve(root, 'src'));
    assert.ok(basename(folder).startsWith('.admin-security-'));
    rmSync(folder, { recursive: true, force: true });
  }
});
