import { DatabaseSync } from 'node:sqlite';
import { validOrderNumber, validSkuCode } from '../../shared/identifiers.js';
import { DAY } from '../../shared/dates.js';
export function verifyDataset(path, onCheck = () => {}) {
  const db=new DatabaseSync(path,{readOnly:true}),checks=[];
  const scalar=sql=>Object.values(db.prepare(sql).get())[0];
  const check=(name,passed,detail)=>{const result={name,passed:Boolean(passed),detail};checks.push(result);onCheck(result);};
  try {
    const metadata=Object.fromEntries(db.prepare('SELECT * FROM metadata').all().map(r=>[r.key,r.value]));
    const count=t=>scalar('SELECT COUNT(*) FROM '+t);
    const tables=['dim_product','dim_warehouse','customers','suppliers','orders','order_lines','receipts','shipments','allocations','delivery_receipts','fact_sales','sales_adjustments','pricing_agreements','stock_events','inventory_lots','inbound_plans','expense_entries'];
    const counts=Object.fromEntries(tables.map(t=>[t,count(t)]));
    const start=metadata.from,end=metadata.as_of,days=(Date.parse(end)-Date.parse(start))/DAY+1;
    check('数据库结构与外键完整',scalar('PRAGMA integrity_check')==='ok'&&!db.prepare('PRAGMA foreign_key_check').all().length);
    check('销售订单号符合 HRXC/OUBWJ 加数字',db.prepare('SELECT id FROM orders').all().every(r=>validOrderNumber(r.id)));
    check('所有SKU为指定前缀的十位数字',db.prepare('SELECT id FROM dim_product').all().every(r=>validSkuCode(r.id)));
    check('时间与规模达到设计目标',days===727&&counts.dim_product===60&&counts.dim_warehouse===8&&counts.customers===200&&counts.orders>=25000&&counts.order_lines>=75000,counts);
    const dates=scalar('SELECT COUNT(DISTINCT date) FROM fact_sales'),snapshots=scalar('SELECT COUNT(DISTINCT snapshot_date) FROM inventory_lots');
    check('销售和库存覆盖连续历史',dates>=days-2&&snapshots===days,{days,salesDays:dates,snapshotDays:snapshots,note:'开账前两日仅有订单，尚未达到承诺出库日'});
    const uniqueRevenue=scalar('SELECT COUNT(DISTINCT amount) FROM (SELECT date,SUM(net_revenue_cents) amount FROM fact_sales GROUP BY date)');
    check('日收入不再机械重复',uniqueRevenue>days*0.9,{uniqueRevenue,days});
    check('取消订单未产生出库',scalar("SELECT COUNT(*) FROM shipments s JOIN orders o ON o.id=s.order_id WHERE json_extract(o.body,'$.status')='已取消'")===0);
    check('订单行数量与出库约束',scalar("WITH shipped AS MATERIALIZED (SELECT json_extract(body,'$.orderLineId') id,SUM(qty) qty FROM shipments GROUP BY 1) SELECT COUNT(*) FROM order_lines l JOIN shipped s ON s.id=l.id WHERE s.qty>l.qty")===0);
    check('分配不超过订单行数量',scalar('SELECT COUNT(*) FROM (SELECT order_line_id,SUM(qty) qty FROM allocations GROUP BY 1) a JOIN order_lines l ON l.id=a.order_line_id WHERE a.qty>l.qty')===0);
    check('出库对应相同订单行与批次的分配',scalar("SELECT COUNT(*) FROM shipments s LEFT JOIN allocations a ON a.id=json_extract(s.body,'$.allocationId') WHERE a.id IS NULL OR a.order_id!=s.order_id OR a.order_line_id!=json_extract(s.body,'$.orderLineId') OR a.lot_id!=s.lot_id OR s.at<a.at OR s.qty!=a.qty")===0);
    check('分配不重复出库',scalar("SELECT COUNT(*) FROM (SELECT json_extract(body,'$.allocationId') FROM shipments GROUP BY 1 HAVING COUNT(*)>1)")===0);
    check('分配先于实际出库且已到货放行',scalar("SELECT COUNT(*) FROM allocations a JOIN receipts r ON r.id=a.lot_id JOIN orders o ON o.id=a.order_id WHERE a.at<o.ordered_at OR json_extract(r.body,'$.availableAt') IS NULL OR a.at<json_extract(r.body,'$.availableAt')")===0);
    check('签收对应实际出库且数量一致',scalar('SELECT COUNT(*) FROM delivery_receipts d JOIN shipments s ON s.id=d.shipment_id WHERE d.at<s.at OR d.qty!=s.qty')===0);
    check('分配和签收不泄露未来事件',scalar("SELECT COUNT(*) FROM (SELECT at FROM allocations UNION ALL SELECT at FROM delivery_receipts) WHERE at>'"+end+"T18:00:00+08:00'")===0);
    check('逐日订单占用不超过合格库存',scalar("WITH movements AS (SELECT lot_id,substr(at,1,10) day,SUM(qty) delta FROM (SELECT lot_id,at,qty FROM allocations UNION ALL SELECT lot_id,at,-qty FROM shipments) GROUP BY 1,2),outstanding AS (SELECT i.id,i.snapshot_date,i.balance,SUM(COALESCE(m.delta,0)) OVER (PARTITION BY i.id ORDER BY i.snapshot_date) reserved FROM inventory_lots i LEFT JOIN movements m ON m.lot_id=i.id AND m.day=i.snapshot_date) SELECT COUNT(*) FROM outstanding WHERE reserved>balance+0.000001 OR reserved<0")===0);
    const lifecycle={allocatedWaiting:scalar("SELECT COUNT(*) FROM allocations a WHERE NOT EXISTS(SELECT 1 FROM shipments s WHERE json_extract(s.body,'$.allocationId')=+a.id)"),allocationOver24h:scalar("SELECT COUNT(*) FROM allocations a JOIN shipments s ON json_extract(s.body,'$.allocationId')=+a.id WHERE julianday(s.at)-julianday(a.at)>1"),inTransit:counts.shipments-counts.delivery_receipts,signed:counts.delivery_receipts};
    check('分配待发、分配超时、在途与签收均有事实覆盖',Object.values(lifecycle).every(n=>n>0),lifecycle);
    check('销售确认一一对应出库',scalar("SELECT COUNT(*) FROM shipments s LEFT JOIN fact_sales f ON f.shipment_id=s.id AND f.type='发货确认' WHERE f.id IS NULL OR f.qty!=s.qty OR f.product_id!=s.product_id")===0&&scalar("SELECT COUNT(*) FROM fact_sales WHERE type='发货确认'")===counts.shipments);
    check('收入与订单成交价一致',scalar("SELECT COUNT(*) FROM fact_sales f JOIN sales_links x ON x.sale_id=f.id JOIN order_lines l ON l.id=x.order_line_id WHERE f.type='发货确认' AND (f.sales_amount_cents!=ROUND(f.qty*l.price_cents) OR f.net_revenue_cents!=ROUND(f.sales_amount_cents/1.13))")===0);
    check('实际成本来自所出批次成本凭证',scalar("SELECT COUNT(*) FROM fact_sales f JOIN sales_links x ON x.sale_id=f.id LEFT JOIN cost_documents c ON c.id=x.cost_document_id AND c.lot_id=x.lot_id WHERE f.type='发货确认' AND (c.id IS NULL OR f.financial_cost_cents!=ROUND(f.qty*c.unit_cost_cents))")===0);
    check('订单使用有效价格协议',scalar("SELECT COUNT(*) FROM order_lines l JOIN orders o ON o.id=l.order_id JOIN pricing_agreements p ON p.id=l.pricing_reference_id WHERE substr(o.ordered_at,1,10) NOT BETWEEN json_extract(p.body,'$.from') AND json_extract(p.body,'$.to') OR l.price_cents!=json_extract(p.body,'$.unitPriceCents')")===0);
    check('折让关联原销售且不伪造销量',scalar("SELECT COUNT(*) FROM sales_adjustments a JOIN fact_sales f ON f.id=a.id WHERE f.qty!=0 OR f.net_revenue_cents!=json_extract(a.body,'$.netRevenueCents') OR f.financial_cost_cents!=0")===0);
    check('库存余额与全部收发报废事件闭合',scalar("SELECT COUNT(*) FROM (SELECT r.id,COALESCE((SELECT SUM(e.qty) FROM stock_events e WHERE e.lot_id=r.id AND e.kind IN ('入库','出库','报废')),0) balance,COALESCE((SELECT physical_balance FROM inventory_lots i WHERE i.id=r.id AND i.snapshot_date='"+end+"'),0) snapshot FROM receipts r) WHERE ABS(balance-snapshot)>0.000001")===0);
    check('没有负库存或超额冻结',scalar('SELECT COUNT(*) FROM inventory_lots WHERE balance<0 OR frozen<0 OR frozen>physical_balance OR balance>physical_balance-frozen')===0);
    check('未来实际到货未进入数据',scalar("SELECT COUNT(*) FROM receipts WHERE json_extract(body,'$.arrivedAt')>'"+end+"T23:59:59+08:00'")===0);
    check('已到货批次不重复计入在途',scalar("SELECT COUNT(*) FROM inbound_plans b JOIN receipts r ON r.id=b.id WHERE json_extract(r.body,'$.arrivedAt') IS NOT NULL AND substr(json_extract(r.body,'$.arrivedAt'),1,10)<=b.snapshot_date")===0);
    check('每条出库满足当时到货、放行和效期约束',scalar("SELECT COUNT(*) FROM shipments s JOIN receipts r ON r.id=s.lot_id WHERE json_extract(r.body,'$.availableAt') IS NULL OR s.at<json_extract(r.body,'$.arrivedAt') OR s.at<json_extract(r.body,'$.availableAt') OR julianday(json_extract(r.body,'$.expiresAt'))-julianday(s.at)<14")===0);
    check('逐日库存总量与收发报废流水闭合',scalar("WITH movements AS (SELECT substr(at,1,10) day,SUM(qty) delta FROM stock_events WHERE kind IN ('入库','出库','报废') GROUP BY 1),snapshots AS (SELECT snapshot_date day,SUM(physical_balance) qty FROM inventory_lots GROUP BY 1),balances AS (SELECT s.day,s.qty snapshot,SUM(COALESCE(m.delta,0)) OVER (ORDER BY s.day) qty FROM snapshots s LEFT JOIN movements m USING(day)) SELECT COUNT(*) FROM balances WHERE ABS(snapshot-qty)>0.000001")===0);
    check('模拟未来状态未作为订单事实发布',scalar("SELECT COUNT(*) FROM orders WHERE json_type(body,'$.readyAt') IS NOT NULL OR json_extract(body,'$.cancelledAt')>'"+end+"T18:00:00+08:00'")===0);
    const multi=scalar("SELECT COUNT(*) FROM orders WHERE json_array_length(body,'$.lines')>1");
    const partial=scalar('SELECT COUNT(*) FROM (SELECT order_id FROM shipments GROUP BY order_id HAVING COUNT(DISTINCT substr(at,1,10))>1)');
    const cancelled=scalar("SELECT COUNT(*) FROM orders WHERE json_extract(body,'$.status')='已取消'");
    check('多商品、分批履约和取消均有覆盖',multi>counts.orders/2&&partial>20&&cancelled>100,{multi,partial,cancelled});
    const comparison=db.prepare("WITH a AS (SELECT product_id,SUM(net_revenue_cents) r,SUM(net_revenue_cents-financial_cost_cents) p FROM fact_sales WHERE date BETWEEN '2026-10-01' AND '2026-10-28' GROUP BY 1),b AS (SELECT product_id,SUM(net_revenue_cents) r,SUM(net_revenue_cents-financial_cost_cents) p FROM fact_sales WHERE date BETWEEN '2026-09-01' AND '2026-09-28' GROUP BY 1) SELECT a.product_id,a.r/100.0 revenue,b.r/100.0 previousRevenue,a.p/100.0 profit,b.p/100.0 previousProfit,1.0*a.p/a.r margin,1.0*b.p/b.r previousMargin FROM a JOIN b USING(product_id) WHERE a.r>0 AND b.r>0").all();
    const scenarios={
      revenue_up_profit_down:comparison.filter(r=>r.revenue>r.previousRevenue&&r.profit<r.previousProfit),
      revenue_profit_up_margin_down:comparison.filter(r=>r.revenue>r.previousRevenue&&r.profit>r.previousProfit&&r.margin<r.previousMargin),
      healthy_growth:comparison.filter(r=>r.revenue>r.previousRevenue&&r.profit>r.previousProfit&&r.margin>=r.previousMargin),
    };
    for(const [name,rows] of Object.entries(scenarios))check(name,rows.length>=2,rows.slice(0,6));
    const facts={
      price_changes:scalar("SELECT COUNT(*) FROM (SELECT product_id FROM order_lines GROUP BY product_id HAVING COUNT(DISTINCT price_cents)>1)"),
      supplier_delays:scalar("SELECT COUNT(*) FROM receipts WHERE json_array_length(body,'$.revisions')>0"),
      quality_releases:scalar("SELECT COUNT(*) FROM stock_events WHERE kind='放行'"),
      writeoffs:scalar("SELECT COUNT(*) FROM stock_events WHERE kind='报废'"),
      credit_notes:counts.sales_adjustments,
      expired_half_life:scalar("SELECT COUNT(*) FROM inventory_lots i JOIN receipts r ON r.id=i.id WHERE i.snapshot_date='"+end+"' AND julianday('"+end+"')-julianday(json_extract(r.body,'$.producedAt'))>(julianday(i.expires_at)-julianday(json_extract(r.body,'$.producedAt')))/2"),
      old_stock:scalar("SELECT COUNT(*) FROM inventory_lots i JOIN receipts r ON r.id=i.id WHERE i.snapshot_date='"+end+"' AND julianday('"+end+"')-julianday(json_extract(r.body,'$.arrivedAt'))>=90"),
    };
    for(const [name,n] of Object.entries(facts))check(name,n>0,{records:n});
    const examples=db.prepare("SELECT o.id,substr(o.ordered_at,1,10) date,c.name customer,json_array_length(o.body,'$.lines') lineCount FROM orders o JOIN customers c ON c.id=o.customer_id WHERE json_extract(o.body,'$.status')='有效' ORDER BY o.ordered_at DESC,o.id LIMIT 5").all();
    return {dataVersion:metadata.version,from:start,asOf:end,isDemo:true,counts,checks,passed:checks.every(c=>c.passed),examples,scenarios};
  }finally{db.close();}
}
