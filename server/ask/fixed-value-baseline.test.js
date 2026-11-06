import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {operationsPath} from '../data/paths.js';
import {evaluationCases,manageCase,saveCase} from './case-library.js';
import {RuntimeStore} from './runtime-store.js';
import {startEvaluation} from './evaluation.js';
import {AS_OF,DATA_VERSION} from './catalog.js';
import {fixedValueScopeMismatch,warehouseFingerprint} from './fixed-value-baseline.js';
import {DEFAULT_POLICY} from './policy.js';

// Rebuild the control total from source documents. Neither the Agent's SQL
// compiler nor its fact_sales aggregate is an oracle for its own evaluation.
function shipmentControl(db,scope){
  const rows=db.prepare(`
    SELECT s.qty, l.price_cents price, json_extract(l.body,'$.standardCost') cost,
      json_extract(p.body,'$.taxRate') vat
    FROM shipments s JOIN orders o ON o.id=s.order_id
      JOIN order_lines l ON l.id=json_extract(s.body,'$.orderLineId')
      JOIN dim_product p ON p.id=s.product_id
    WHERE substr(s.at,1,10) BETWEEN ? AND ?
      AND (? IS NULL OR json_extract(o.body,'$.salesRegion')=?)
      AND (? IS NULL OR s.product_id=?)`).all(scope.start,scope.end,scope.region,scope.region,scope.product,scope.product);
  const allowances=db.prepare(`
    SELECT json_extract(a.body,'$.amountCents') amount,json_extract(p.body,'$.taxRate') vat
    FROM sales_adjustments a JOIN shipments s ON s.id=json_extract(a.body,'$.shipmentId')
      JOIN orders o ON o.id=s.order_id JOIN dim_product p ON p.id=s.product_id
    WHERE substr(json_extract(a.body,'$.at'),1,10) BETWEEN ? AND ?
      AND (? IS NULL OR json_extract(o.body,'$.salesRegion')=?)
      AND (? IS NULL OR s.product_id=?)`).all(scope.start,scope.end,scope.region,scope.region,scope.product,scope.product);
  let sales=0,net=0,cost=0;
  for(const row of rows){
    const cents=Math.round(row.qty*row.price);
    sales+=cents;
    net+=Math.round(cents/(1+row.vat));
    cost+=Math.round(row.qty*Math.round(row.cost*100));
  }
  for(const allowance of allowances){
    sales-=allowance.amount;
    net-=Math.round(allowance.amount/(1+allowance.vat));
  }
  return {sales_amount:sales/100,gross_margin:100*(net-cost)/net};
}

test('frozen numeric and price expectations reconcile to shipment, adjustment and order documents',t=>{
  const db=new DatabaseSync(operationsPath,{readOnly:true});t.after(()=>db.close());
  const hash=warehouseFingerprint(operationsPath);
  const cases=evaluationCases();
  for(const id of ['E001','E043','E044','Z005']){
    const item=cases.find(c=>c.id===id);
    assert.deepEqual(item.fixedValueBaseline,{asOf:AS_OF,dataVersion:DATA_VERSION,dataHash:hash,regions:null});
    if(item.expectedPrice!=null){
      const rows=db.prepare('SELECT price_cents FROM order_lines WHERE order_id=? AND product_id=?')
        .all('HRXC0000031579','0104151018');
      assert.deepEqual(rows.map(r=>r.price_cents/100),[item.expectedPrice]);continue;
    }
    const scope=item.expected_plan;
    assert.equal(scope.start,'2026-09-01');assert.equal(scope.end,'2026-09-30');
    assert.equal(scope.product,item.id==='E043'?'0104011001':null);
    assert.equal(scope.region,item.id==='E043'?'华南':null);
    if(item.id==='E043')assert.equal(scope.methods.sales_cost,'standard');
    const control=shipmentControl(db,scope);
    for(const [metric,amount] of Object.entries(item.expected_values))assert.equal(amount,control[metric],item.id+' '+metric);
  }
});

test('drift in calibrated data or access scope prevents comparison with a frozen value',()=>{
  const sample=evaluationCases().find(item=>item.id==='E001');
  const snapshot={warehouseHash:sample.fixedValueBaseline.dataHash,dataVersion:DATA_VERSION,policy:DEFAULT_POLICY};
  assert.equal(fixedValueScopeMismatch(sample,snapshot),null);
  assert.match(fixedValueScopeMismatch(sample,{...snapshot,warehouseHash:'different'}),/经营数据/);
  assert.match(fixedValueScopeMismatch(sample,{...snapshot,policy:{...DEFAULT_POLICY,regions:['华东']}}),/权限/);
  assert.match(fixedValueScopeMismatch(sample,{...snapshot,policy:{...DEFAULT_POLICY,groups:['inventory']}}),/权限/);
});

test('data drift stays REVIEW across copy and note edits; writing a new numeric expectation pins the new warehouse',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zhiying-fixed-')),path=join(dir,'warehouse.sqlite');
  const store=new RuntimeStore(':memory:');
  t.after(()=>{store.close();assert.equal(dirname(resolve(dir)),resolve(tmpdir()));rmSync(dir,{recursive:true});});
  const write=sql=>{const db=new DatabaseSync(path);try{db.exec(sql);}finally{db.close();}};
  write('CREATE TABLE control (id INTEGER PRIMARY KEY)');
  const initial=saveCase(store,{question:'上月销售额',expectedBehavior:'result',expected_metrics:['sales_amount'],
    expected_values:{sales_amount:100},note:'工程测试的初始固定值'},undefined,path);
  write('INSERT INTO control VALUES (1)');
  const copy=manageCase(store,initial.id,'copy');
  const revised=saveCase(store,{id:copy.id,note:'只改变说明'},undefined,path);
  assert.deepEqual(revised.fixedValueBaseline,initial.fixedValueBaseline);
  const newValue=saveCase(store,{id:copy.id,expected_values:{sales_amount:101}},undefined,path);
  assert.notEqual(newValue.fixedValueBaseline.dataHash,initial.fixedValueBaseline.dataHash);
  const job=await startEvaluation({store,database:path,config:{provider:'mock'},promptId:store.release().active,caseIds:['E001']}).promise;
  assert.equal(job.results[0].status,'REVIEW');
  assert.deepEqual(job.results[0].runIds,[]);
  assert.equal(job.failed,0);
});
