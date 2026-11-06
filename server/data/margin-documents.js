// Both document checks run on the same warehouse and scope as the KPI totals.
// Keep the exact executed statements and bindings for the answer's audit trail.
export function marginDocuments(db,scope,previous){
  const queryEvidence=[];
  const filters=[],args=[];
  for(const [column,value] of [['s.region',scope.region==='全部区域'?null:scope.region],['s.product_id',scope.product],['p.product_line',scope.product_line]]){
    if(value){filters.push(column+'=?');args.push(value);}
  }
  const where=filters.length?' AND '+filters.join(' AND '):'';
  function read(label,tables,sql,params){
    const statement=db.prepare(sql),rows=statement.all(...params);
    queryEvidence.push({label,tables,sql:statement.sourceSQL,parameterSets:[params]});return rows;
  }
  const adjustments=read('折让与原销售单核对',['sales_adjustments','fact_sales','sales_links','dim_product'],`SELECT s.id,s.date,s.net_revenue_cents AS net,orig.id AS original
FROM fact_sales s JOIN dim_product p ON p.id=s.product_id
JOIN sales_adjustments a ON a.id=s.id JOIN sales_links l ON l.sale_id=s.id AND l.original_sale_id=a.original_sale_id
JOIN fact_sales orig ON orig.id=a.original_sale_id AND orig.order_id=s.order_id AND orig.product_id=s.product_id AND orig.shipment_id=s.shipment_id
WHERE s.date BETWEEN ? AND ? AND s.type='售后折让' AND s.qty=0 AND s.net_revenue_cents<0 AND orig.region=s.region
AND json_extract(a.body,'$.type')=s.type AND json_extract(a.body,'$.netRevenueCents')=s.net_revenue_cents
AND s.financial_cost_cents=0 AND s.business_cost_cents=0`+where+' ORDER BY s.date,s.id',[scope.start,scope.end,...args]);
  const promotions=previous?read('逐笔核对促销成交与前期同渠道常规售价',['fact_sales','dim_product','sales_links','order_lines','orders','pricing_agreements'],`WITH shipments AS (
 SELECT s.id AS sale,s.date,s.qty,s.net_revenue_cents AS net,p.id AS sku,p.name,json_extract(o.body,'$.channel') AS channel,pa.id AS agreement,
 ol.price_cents AS price,json_extract(pa.body,'$.reason') AS reason,json_extract(pa.body,'$.taxRate') AS tax,
 CASE WHEN s.sales_amount_cents=round(ol.price_cents*s.qty)
 AND ol.price_cents=json_extract(pa.body,'$.unitPriceCents') AND p.id=json_extract(pa.body,'$.sku') AND l.channel=json_extract(pa.body,'$.channel')
 AND l.channel=json_extract(o.body,'$.channel')
 AND json_extract(pa.body,'$.status')='已生效' AND json_extract(pa.body,'$.unit')='箱'
 AND substr(o.ordered_at,1,10) BETWEEN json_extract(pa.body,'$.from') AND json_extract(pa.body,'$.to')
 THEN 1 ELSE 0 END AS verified
 FROM fact_sales s JOIN dim_product p ON p.id=s.product_id LEFT JOIN sales_links l ON l.sale_id=s.id
 LEFT JOIN order_lines ol ON ol.id=l.order_line_id AND ol.order_id=s.order_id AND ol.product_id=s.product_id
 LEFT JOIN orders o ON o.id=s.order_id LEFT JOIN pricing_agreements pa ON pa.id=ol.pricing_reference_id AND pa.id=l.pricing_reference_id
 WHERE s.date BETWEEN ? AND ? AND s.type='发货确认' AND s.qty>0`+where+`
), priorShipments AS (SELECT * FROM shipments WHERE date BETWEEN ? AND ?
), prior AS (
 SELECT sku,channel,MIN(sale) AS priorSale,MIN(price) AS price,MIN(tax) AS tax
 FROM priorShipments WHERE sku NOT IN (SELECT sku FROM priorShipments WHERE channel IS NULL) GROUP BY sku,channel
 HAVING MIN(verified)=1 AND COUNT(DISTINCT price)=1 AND COUNT(DISTINCT tax)=1 AND COUNT(tax)=COUNT(*)
 AND SUM(CASE WHEN reason IS NULL OR reason LIKE '%促销%' THEN 1 ELSE 0 END)=0
)
SELECT c.sku,c.name,c.channel,c.agreement AS currentAgreement,c.price AS currentPrice,b.price AS priorPrice,
 MIN(c.sale) AS currentSale,b.priorSale,COUNT(*) AS shipmentCount,SUM(c.qty) AS boxes,
 SUM(round(round(b.price*c.qty)/(1+c.tax))-c.net) AS discountCents
FROM shipments c JOIN prior b ON b.sku=c.sku AND b.channel=c.channel AND b.tax=c.tax
WHERE c.date BETWEEN ? AND ? AND c.verified=1 AND c.reason LIKE '%促销%' AND c.price<b.price
AND c.net=round(round(c.price*c.qty)/(1+c.tax))
GROUP BY c.sku,c.channel,c.agreement,b.price
ORDER BY discountCents DESC,c.sku,c.channel`,[previous.start,scope.end,...args,previous.start,previous.end,scope.start,scope.end]):[];
  return {adjustments,promotions,queryEvidence};
}
