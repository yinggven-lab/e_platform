import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from './runtime-store.js';
import { activeCases, confirmCase, saveCase } from './case-library.js';
import { productChoiceChecks } from './evaluation.js';
import { products } from './catalog.js';

test('the supply follow-up seed is unique after repeated reads and keeps its expectations through the case editor', t => {
  const store = new RuntimeStore(':memory:');
  t.after(() => store.close());
  const [seed] = activeCases(store, ['S001']);
  assert.deepEqual(seed.turns, ['查询商品供给', '奶油']);
  assert.equal(seed.expected_product_choice, '奶油');
  assert.deepEqual(activeCases(store, ['S001']), [seed]);
  const saved = saveCase(store, {...seed, expectedKind:'clarification', note:'核对两轮用例的预期'});
  confirmCase(store, saved.revision);
  const active = activeCases(store).filter(c => c.id === seed.id);
  assert.equal(active.length, 1);
  assert.equal(active[0].expected_product_choice, seed.expected_product_choice);
});

test('a repeated generic question, invented choices or a premature query do not pass as a grounded product clarification', () => {
  const final = (finalReply, choices = []) => ({
    event:'final', data:{status:'NEEDS_INPUT', finalReply, presentation:{answer:{kind:'clarification', choices}}},
  });
  const first = final('请提供商品编码或商品名称。');
  const options = products.filter(p => p.line === '奶油').slice(0, 2).map(p => ({label:p.name, question:p.id}));
  const prompt = '你要查哪一款奶油？请选择具体商品。';
  const passed = events => productChoiceChecks('奶油', events).every(check => check.pass);
  assert.equal(passed([first, final(prompt, options)]), true);
  assert.equal(passed([first, first]), false);
  assert.equal(passed([first, final(prompt, [options[0], options[0]])]), false);
  assert.equal(passed([first, final(prompt, [options[0], {label:'虚构奶油',question:options[1].question}])]), false);
  const mislabeled = {...options[1], label:options[1].label+'（'+options[0].question+'）'};
  assert.equal(passed([first, final(prompt, [options[0], mislabeled])]), false);
  assert.equal(passed([{event:'step', data:{type:'tool', name:'query_product_supply'}}, first, final(prompt, options)]), false);
});
