import test from 'node:test';
import assert from 'node:assert/strict';
import {copyableAnswer, groupReferences} from './answer-display.js';

const cost = {doc:'metric_gross_margin.md', hash:'oct-policy', index:1, section:'公式', excerpt:'已保存的公式'};
const costScope = {...cost, index:2, section:'适用范围', excerpt:'已保存的条件'};
test('one document per saved revision, with all matched sections retained', () => {
  const old = {...cost,hash:'sep-policy'};
  const unknown = {...cost,hash:undefined};
  const result = groupReferences([cost,{...cost},costScope,old,unknown]);
  assert.deepEqual(result.map(d => [d.doc,d.hash,d.sections.map(s => s.section)]), [
    [cost.doc,cost.hash,['公式','适用范围']],
    [cost.doc,'sep-policy',['公式']],
    [cost.doc,null,['公式']],
  ]);
});
test('copied compound evidence keeps scopes and SQL local, and lists each reference once', () => {
  const warehouse = {label:'本机演示经营库',file:'operations.sqlite'};
  const answer = {
    kind:'response', content:'华南和华东的查询已完成。', details:[
      {label:'华南毛利率', answer:{scope:'2026-09-29 至 2026-10-28 · 华南 · 全部商品 · 实际成本',
        dataAsOf:'2026-10-28',warehouse, tables:['fact_sales','dim_product'],sources:[cost,costScope],
        sql:'SELECT gross_margin FROM test_sales WHERE region = ?',params:['华南']}},
      {label:'华东毛利额', answer:{scope:'2026-10-01 至 2026-10-28 · 华东 · 全部商品 · 标准成本',
        sources:[cost],sql:'SELECT gross_profit FROM test_sales WHERE region = ?',params:['华东']}},
    ],
  };
  const text = copyableAnswer({content:answer.content,answer});
  assert.ok(text.startsWith(answer.content));
  const south = text.slice(text.indexOf('华南毛利率'),text.indexOf('华东毛利额'));
  const east = text.slice(text.indexOf('华东毛利额'),text.indexOf('引用资料'));
  assert.match(south,/查询范围：[^\n]*华南/);
  assert.doesNotMatch(south,/查询范围：[^\n]*实际成本/);
  assert.match(south,/计算口径：实际成本/);
  assert.match(south,/数据更新至 2026-10-28/);
  assert.match(south,/operations\.sqlite/);
  assert.match(south,/销售记录、商品资料/);
  assert.match(south,/SELECT gross_margin [^\n]+\n绑定参数[^\n]+\n\["华南"\]/);
  assert.match(east,/计算口径：标准成本/);
  assert.match(east,/SELECT gross_profit [^\n]+\n绑定参数[^\n]+\n\["华东"\]/);
  assert.doesNotMatch(east,/operations\.sqlite/);
  assert.equal(text.match(/文档：metric_gross_margin\.md/g)?.length,1);
  assert.match(text,/毛利率口径说明（公式、适用范围）/);
});
