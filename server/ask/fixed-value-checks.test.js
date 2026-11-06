import assert from 'node:assert/strict';
import test from 'node:test';
import {fixedValueChecks} from './fixed-value-checks.js';

const totals={sales_amount:9732801.08,gross_margin:33.455457970216145};
const item={expected_values:totals,fixedValueBaseline:{}};
const single={...item,expected_values:{sales_amount:totals.sales_amount}};
const hidden={totals,hideTotals:true};
const visible={totals,columns:[{type:'number',key:'sales_amount',unit:'元'}],rows:[totals]};

test('checks the displayed metric and unit independently of the full-precision query result',()=>{
  const check=body=>fixedValueChecks(item,hidden,body).map(c=>c.pass);
  assert.deepEqual(check('上月含税销售额为 9,732,801.08 元，毛利率为 33.46%。'),[true,true,true,true]);
  assert.deepEqual(check('上月销售额为 973.28 万元，毛利率为 33.46%。'),[true,true,true,true]);
  assert.deepEqual(check('销售额为 252,800 元，毛利率为 33.46%。'),[true,false,true,true]);
  assert.deepEqual(check('销售额为 973.28 元，毛利率为 33.46%。'),[true,false,true,true]);
  const mismatch=fixedValueChecks(single,{totals:{sales_amount:252800}},'销售额为 9,732,801.08 元。');
  assert.deepEqual(mismatch.map(c=>c.pass),[false,true]);
});

test('a hidden total, an unrelated value or a previous period cannot prove a visible answer',()=>{
  const check=(body,answer=hidden)=>fixedValueChecks(single,answer,body)[1].pass;
  assert.equal(check('已查询。'),false);
  assert.equal(check('不含税销售额为 9,732,801.08 元。'),null);
  assert.equal(check('前期销售额为 9,732,801.08 元。'),null);
  assert.equal(check('销售额为 9,732,801.08 箱。',visible),null);
  assert.equal(check('252,800 元。'),false);
  assert.equal(check('9,732,801.08 元。'),true);
  assert.equal(check('',visible),true);
  assert.equal(check('',{...visible,rowsPurpose:'evidence'}),false);
  assert.equal(check('销售额为 9,732,801.08 元。',{...hidden,summaryContent:'销售额为 252,800 元。'}),false);
});
