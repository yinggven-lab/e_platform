import { mkdirSync, writeFileSync } from 'node:fs';
import { verifyDataset } from '../server/data/verify.js';
import { operationsPath } from '../server/data/paths.js';
import { openWarehouse, warehouseDigest } from '../server/data/database.js';
import { queryDatabase } from '../server/ask/query.js';
import { emptyPlan } from '../server/ask/catalog.js';
import { financialAnalysis, inventoryAnalysis, fulfillmentAnalysis, metricRows } from '../server/analytics/dashboard.js';
import { presentOrders } from '../server/data/business-messages.js';
import { executeTool } from '../server/tools/index.js';
import { RuntimeStore } from '../server/ask/runtime-store.js';
const store = new RuntimeStore(':memory:');
import { DEFAULT_POLICY } from '../server/ask/policy.js';
import { DATA_PROFILE } from '../shared/data-profile.js';

const report=verifyDataset(operationsPath),db=openWarehouse();
const checks=report.checks;
const check=(name,passed,detail)=>checks.push({name,passed:Boolean(passed),detail});
const close=(a,b)=>Math.abs(a-b)<0.000001;
try {
  report.fingerprint=warehouseDigest(db);
  for(const region of [null,...DATA_PROFILE.regions])for(const time of [{start:'2026-10-01',end:'2026-10-28'},{start:'2025-09-01',end:'2025-09-30'}]){
    const plan={...emptyPlan(),domain:'sales',metrics:['sales_amount','net_revenue','gross_profit','gross_margin'],methods:{sales_cost:'actual'},time,filters:{...emptyPlan().filters,region},dimensions:['product_line','sku']};
    const result=queryDatabase(db,plan),source=financialAnalysis({...time,region:region||'全部区域'});
    check((region||'全部区域')+' '+time.start+' 看板与问数销售、毛利一致',result.validation.every(c=>c.passed)&&plan.metrics.every(k=>close(result.totals[k],source.current[k])));
  }
  for(const day of ['2024-11-01','2025-09-30','2026-10-28']){
    const result=queryDatabase(db,{...emptyPlan(),domain:'inventory',metrics:['on_hand','in_transit'],dimensions:['product','warehouse'],time:{start:day,end:day}});
    const inventory=inventoryAnalysis(day);
    const warehouseNames=new Map(db.prepare('SELECT id,name FROM dim_warehouse').all().map(r=>[r.id,r.name]));
    const quantities=new Map(inventory.rows.map(r=>[r.product.name+'|'+warehouseNames.get(r.warehouseId),r.onHand]));
    check(day+' 所有 SKU/仓库库存与看板一致',result.validation.every(c=>c.passed)&&result.rows.every(row=>close(row.on_hand,quantities.get(row.product+'|'+row.warehouse)||0)));
    const categories=queryDatabase(db,{...emptyPlan(),domain:'inventory',metrics:['on_hand','in_transit'],dimensions:['product_line','region'],time:{start:day,end:day}});
    check(day+' 类目/区域分组不重复累加批次或在途',categories.validation.every(c=>c.passed)&&close(categories.totals.on_hand,result.totals.on_hand)&&close(categories.totals.in_transit,result.totals.in_transit));
  }
  const filters={start:'2026-10-01',end:'2026-10-28',region:'全部区域'};
  const a=fulfillmentAnalysis(filters),orders=metricRows({filters},'fulfillment');
  // Keep 16 cases and both states without assuming the data always has eight
  // still-pending orders in this particular window.
  const waiting=orders.filter(o=>o.pending>0).slice(0,8);
  const cases=[...waiting,...orders.filter(o=>o.pending===0).slice(0,16-waiting.length)];
  const orderChecks=await Promise.all(cases.map(async o=>{
    const answer=presentOrders(await executeTool('query_orders',{orderIds:[o.id],asOf:filters.end},{store,policy:DEFAULT_POLICY}));
    const pending=answer.rows.filter(l=>l.pending>0);
    return close(answer.pending,o.pending)&&answer.rows.length===o.order.lines.length&&pending.length===o.pendingProducts.length&&pending.every((l,i)=>l.sku_code===o.pendingProducts[i].sku&&close(l.pending,o.pendingProducts[i].qty));
  }));
  check('看板订单、演示查询和实际出库数量一致',cases.length===16&&waiting.length>0&&orderChecks.every(Boolean),{pendingCases:waiting.length,completedCases:cases.length-waiting.length});
  check('履约率使用完整订单而非订单行作为分母',a.current.total===orders.length&&new Set(orders.map(o=>o.id)).size===orders.length&&close(a.current.rate,a.current.onTime/orders.length*100));
  report.examples=cases.slice(0,4).map(o=>({orderId:o.id,pending:o.pending,due:o.due}));
  report.passed=checks.every(c=>c.passed);report.verificationType='工程一致性与场景探索，不构成正式产品验收';
  mkdirSync('evidence',{recursive:true});writeFileSync('evidence/demo-data-verification.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({passed:report.passed,checks:checks.length,failed:checks.filter(c=>!c.passed),counts:report.counts,scenarios:Object.fromEntries(Object.entries(report.scenarios).map(([key,rows])=>[key,rows.length])),examples:report.examples},null,2));
  if(!report.passed)process.exitCode=1;
}finally{db.close();store.close();}
