import test from 'node:test';
import assert from 'node:assert/strict';
import {answerBody as chatBody} from './chat-body.js';
import {answerBody as publishedBody} from '../../shared/answer-body.js';

test('chat formats each frozen scope independently without altering its result or the recorded answer', () => {
  const scopes=['2026-09-01 至 2026-09-30 · 华东 · 全部商品','2026-09-29 至 2026-10-28 · 华南 · 全部商品 · 实际成本'];
  const content='全部商品（华东）2026-09-01 至 2026-09-30，销售额为 2,493,742.66元。\n\n全部商品（华南）2026-09-29 至 2026-10-28，实际成本，毛利率为 27.79%。';
  const answer={details:scopes.map(scope=>({answer:{scope,asOf:'2026-10-28'}}))};
  assert.equal(chatBody({content,answer}),'上月，华东销售额为 2,493,742.66元。\n\n近 30 天，华南毛利率为 27.79%。');
  assert.equal(publishedBody({content,answer}),content);
  const otherQuestion=content.replace('全部商品（华东）','全部商品（华北）');
  assert.ok(chatBody({content:otherQuestion,answer}).startsWith('全部商品（华北）'));
});

test('cost comparisons preserve the only distinction between two rates in the same range', () => {
  const scope='2026-09-01 至 2026-09-30 · 华东 · 全部商品';
  const methods=['实际成本','标准成本'];
  const answer={details:methods.map(method=>({answer:{scope:scope+' · '+method,asOf:'2026-10-28'}}))};
  const content=methods.map((method,i)=>'全部商品（华东）2026-09-01 至 2026-09-30，'+method+'，毛利率为 '+(27+i)+'%。').join('\n');
  assert.equal(chatBody({content,answer}),'上月，按实际成本计算，华东毛利率为 27%。\n上月，按标准成本计算，华东毛利率为 28%。');
});
