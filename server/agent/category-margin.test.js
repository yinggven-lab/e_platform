import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeStore } from '../ask/runtime-store.js';
import { collectRun } from './test-helpers.js';
import { openWarehouse } from '../data/database.js';

test('category margin evaluation keeps both periods and every detail within the same real category',async t=>{
  const store=new RuntimeStore(':memory:'),db=openWarehouse();t.after(()=>{store.close();db.close();});
  const options={store,config:{provider:'mock'}};
  const first=await collectRun('上月华东奶油类目的毛利怎么样',options);
  assert.equal(first.run.status,'NEEDS_INPUT',first.run.error||first.run.finalReply);
  assert(!first.run.steps.some(s=>s.name==='analyze_operations'));
  const {run,answer}=await collectRun('毛利率',{...options,context:first.answer.context});
  assert.equal(run.status,'SUCCESS',run.error||run.finalReply);
  const p=run.steps.find(s=>s.name==='analyze_operations').input.plan;
  assert.deepEqual(p.filters,{region:'华东',warehouse:null,product:null,product_line:'奶油'});
  assert.match(answer.scope,/奶油类目/);
  const names=new Set(db.prepare('SELECT name FROM dim_product WHERE product_line=?').all('奶油').map(p=>p.name));
  assert.ok(answer.rows.length>1&&answer.rows.every(row=>names.has(row.name)));
  const sql=db.prepare('SELECT 100.0*(SUM(s.net_revenue_cents)-SUM(s.financial_cost_cents))/SUM(s.net_revenue_cents) AS rate FROM fact_sales s JOIN dim_product p ON p.id=s.product_id WHERE p.product_line=? AND s.region=? AND s.date BETWEEN ? AND ?');
  const rate=time=>sql.get('奶油','华东',time.start,time.end).rate;
  const round=n=>Number(n.toFixed(1));
  assert.deepEqual(answer.comparisonPeriod,{start:'2026-08-01',end:'2026-08-31',region:'华东',days:31});
  assert.ok(answer.content.includes(round(rate(p.time))+'%'),answer.content);
  const diff=rate(p.time)-rate(answer.comparisonPeriod);
  assert.ok(answer.content.includes((diff>0?'上升':'下降')+' '+round(Math.abs(diff))+' 个百分点'),answer.content);
  assert.ok(answer.sources.some(s=>s.doc==='metric_gross_margin.md'&&s.hash));
});
