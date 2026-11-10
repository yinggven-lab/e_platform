import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {embeddingFingerprint, nearestRuleChunks, prepareRuleIndex} from './rule-vector-index.js';

const chunk = (id, embeddingText) => ({id, embeddingText, fingerprint:embeddingFingerprint(embeddingText)});

test('a persisted index filters before top-k, reuses unchanged vectors and refuses obsolete evidence', async t=>{
  const dir = mkdtempSync(join(tmpdir(),'rule-vectors-'));
  const path = join(dir,'index.sqlite');
  t.after(()=>{
    for (const suffix of ['','-wal','-shm']) rmSync(path+suffix,{force:true});
    rmdirSync(dir);
  });
  const stock = chunk('stock','库存覆盖天数与在途库存');
  const margin = chunk('margin','净收入为零时毛利率未定义');
  assert.equal((await prepareRuleIndex([stock,margin],path)).encoded,2);
  assert.equal((await prepareRuleIndex([stock,margin],path)).encoded,0);
  const question='净收入为零时如何计算毛利率？';
  assert.equal((await nearestRuleChunks(question,[stock,margin],1,path))[0].id,'margin');
  assert.equal((await nearestRuleChunks(question,[stock],1,path))[0].id,'stock');
  const changed = chunk('stock','库存覆盖天数使用同一日期的库存快照');
  await assert.rejects(nearestRuleChunks(question,[margin,changed],1,path),/索引与原文版本不一致/u);
  const update=await prepareRuleIndex([changed],path);
  assert.equal(update.encoded,1);
  assert.equal(update.removed,1);
  assert.equal((await nearestRuleChunks(question,[changed],1,path))[0].id,'stock');
  await assert.rejects(nearestRuleChunks(question,[margin],1,path),/索引与原文版本不一致/u);
});
