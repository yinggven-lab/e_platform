import test from 'node:test';
import assert from 'node:assert/strict';
import {openWarehouse} from '../data/database.js';
import {repository} from '../data/repository.js';
import {financialAnalysis,fulfillmentAnalysis} from './dashboard.js';
import {marginDiagnosis,fulfillmentFindings} from './diagnosis.js';
import {profitBridge,rateBridge} from './margin-bridge.js';
import {diagnosticReply} from '../agent/diagnostic-reply.js';

const range={start:'2026-10-01',end:'2026-10-28',region:'华东'},source=repository();
const diagnose=(s)=>marginDiagnosis(financialAnalysis(s,s.product,{sales_cost:s.sales_cost},s.product_line,source),s,source);
test('profit separates price, unit cost, volume, SKU mix and credits, even when comparable product volume and total volume disagree',()=>{
  const result=(qty,price,unitCost,adjustmentRevenue=0)=>({qty,net_revenue:qty*price+adjustmentRevenue,cost:qty*unitCost,gross_profit:qty*(price-unitCost)+adjustmentRevenue,adjustmentRevenue});
  const groups=[
    {previous:result(4,20,10),current:result(1,15,12,-3)},
    {previous:result(2,13,10),current:result(6,13,10)},
    {previous:result(3,4,3),current:result(0,0,0)},
  ];
  const e=profitBridge(groups);
  assert.equal(e.price,-5);assert.equal(e.cost,-2);assert.equal(e.adjustments,-3);assert.equal(e.assortment,-3);
  assert.ok(Math.abs(e.volume-46/6)<1e-9);assert.ok(Math.abs(e.mix-(-18-46/6))<1e-9);
  assert.equal(Object.values(e).reduce((a,b)=>a+b,0),-31);
  // The same transaction prices with additional credits must not become a price cut.
  assert.deepEqual(profitBridge([{previous:result(10,20,10),current:result(10,20,10,-8)}]),{price:0,promotion:0,cost:0,adjustments:-8,assortment:0,volume:0,mix:0});
  const previous={...result(10,20,10),gross_margin:50}, current={...result(10,15,10),gross_margin:100/3};
  const sku={previous,current,promotionDiscount:40,rateEffect:-100/6,mixEffect:0,nonComparableEffect:0};
  const partial=profitBridge([sku]),rate=rateBridge([sku],150);
  assert.equal(partial.price,-10);assert.equal(partial.promotion,-40);
  assert.ok(Math.abs(rate.price-(100-1000/19-50))<1e-9);
  assert.ok(Math.abs(rate.promotion-(100/3-(100-1000/19)))<1e-9);
});
test('margin evidence reconciles both periods and cost methods, and explains promotions only for matched regular-price comparisons',()=>{
  const db=openWarehouse();
  try{
    for(const method of ['actual','standard']){
      const scope={...range,product_line:'奶油',product:null,sales_cost:method},d=diagnose(scope);
      const cost=method==='actual'?'financial_cost_cents':'business_cost_cents';
      const check=db.prepare('SELECT sum(qty) AS sales_qty,sum(sales_amount_cents)/100.0 AS sales_amount,sum(net_revenue_cents-'+cost+')/100.0 AS gross_profit,sum(net_revenue_cents-'+cost+')*100.0/sum(net_revenue_cents) AS gross_margin FROM fact_sales s JOIN dim_product p ON p.id=s.product_id WHERE date BETWEEN ? AND ? AND region=? AND product_line=?');
      for(const c of d.comparisons){
        const read=t=>check.get(t.start,t.end,scope.region,scope.product_line)[c.metric];
        assert.equal(c.current,read(scope));assert.equal(c.previous,read(c.comparisonPeriod));assert.equal(c.delta,c.current-c.previous);
        assert.equal(c.changeUnit,({gross_margin:'个百分点',sales_qty:'箱'})[c.metric]??'元');assert.equal(c.direction,c.delta<0?'down':'up');
      }
      for(const q of d.queryEvidence)for(const args of q.parameterSets)assert.doesNotThrow(()=>db.prepare(q.sql).all(...args));
      const adj=d.findings.find(f=>f.kind==='confirmed'&&f.evidence[0].tables.includes('sales_adjustments'));
      const credit=db.prepare("SELECT count(*) AS n,-sum(net_revenue_cents)/100.0 AS value FROM fact_sales JOIN dim_product ON product_id=dim_product.id WHERE type='售后折让' AND date BETWEEN ? AND ? AND region=? AND product_line=?").get(scope.start,scope.end,scope.region,scope.product_line);
      assert.ok(adj.statement.includes(String(credit.n)+' 笔')&&adj.statement.includes(credit.value.toLocaleString('zh-CN')));
      assert.ok(d.findings.some(f=>f.kind==='hypothesis'&&f.verify.includes(method==='actual'?'采购凭证':'标准成本版本')));
    }
    const whole=diagnose({...range,sales_cost:'actual'}),price=whole.findings.find(f=>f.kind==='confirmed'&&f.evidence[0].tables.includes('pricing_agreements'));
    const profit=whole.findings.find(f=>f.metric==='gross_profit'),rate=whole.findings.find(f=>f.metric==='gross_margin');
    assert.equal(profit.subject,'promotion');assert.equal(rate.subject,'promotion');assert.match(profit.statement,/促销.*少赚/);assert.match(rate.statement,/促销.*个百分点/);
    assert.equal(price.subject,'promotion');
    const [currentSale,priorSale]=price.evidence[0].ref.split(' / ');
    const row=id=>db.prepare('SELECT s.product_id,l.channel,ol.price_cents,pa.body FROM fact_sales s JOIN sales_links l ON s.id=l.sale_id JOIN order_lines ol ON ol.id=l.order_line_id JOIN pricing_agreements pa ON pa.id=l.pricing_reference_id WHERE s.id=?').get(id);
    const x=row(currentSale),y=row(priorSale);assert.equal(x.product_id,y.product_id);assert.equal(x.channel,y.channel);assert.ok(x.price_cents<y.price_cents);assert.match(JSON.parse(x.body).reason,/促销/);
    const documents=source.marginDocuments(range,{start:'2026-09-03',end:'2026-09-30'}).promotions;
    // Reconstruct each current promotional shipment against its SKU/channel's observed prior asking price.
    // This warehouse window contains one stable, non-promotional prior price per channel.
    const lines=db.prepare(`SELECT s.product_id AS sku,l.channel,s.qty,s.net_revenue_cents AS net,ol.price_cents AS price,
      json_extract(pa.body,'$.taxRate') AS tax,json_extract(pa.body,'$.reason') AS reason
      FROM fact_sales s JOIN sales_links l ON l.sale_id=s.id JOIN order_lines ol ON ol.id=l.order_line_id
      JOIN pricing_agreements pa ON pa.id=l.pricing_reference_id WHERE s.type='发货确认' AND s.region=? AND s.date BETWEEN ? AND ?`);
    const prior=lines.all(range.region,'2026-09-03','2026-09-30'),curr=lines.all(range.region,range.start,range.end).filter(r=>r.reason.includes('促销'));
    const savings=curr.reduce((n,r)=>{
      const prev=prior.filter(p=>p.sku===r.sku&&p.channel===r.channel);
      assert.ok(prev.length&&prev.every(p=>p.price===prev[0].price&&!p.reason.includes('促销')));
      return n+Math.round(Math.round(prev[0].price*r.qty)/(1+r.tax))-r.net;
    },0);
    assert.equal(documents.reduce((n,d)=>n+d.shipmentCount,0),curr.length);
    assert.equal(documents.reduce((n,d)=>n+d.discountCents,0),savings);
    assert.equal(documents.reduce((n,d)=>n+d.boxes,0),curr.reduce((n,r)=>n+r.qty,0));
    assert.equal(source.marginDocuments({...range,start:'2026-10-22'},{start:'2026-10-15',end:'2026-10-21'}).promotions.length,0);
    assert.equal(diagnose({...range,start:'2024-11-01',end:'2024-11-02',sales_cost:'actual'}).comparisons.every(c=>c.delta===null&&c.direction==='unavailable'),true);
  }finally{db.close();}
});
test('the three products explaining a change are ranked by net amount or weighted rate in the direction asked',()=>{
  const db=openWarehouse();
  try{
    for(const scope of [range,{...range,start:'2026-09-01',end:'2026-09-24',region:'华南'}]){
      const d=diagnose({...scope,sales_cost:'actual'}),prev=d.comparisons[0].comparisonPeriod;
      const totals=t=>db.prepare(`SELECT product_id AS sku,sum(net_revenue_cents-financial_cost_cents) AS profit,sum(net_revenue_cents) AS revenue
        FROM fact_sales WHERE date BETWEEN ? AND ? AND region=? GROUP BY product_id`).all(t.start,t.end,scope.region);
      const current=totals(scope),previous=totals(prev),products=[...new Set([...current,...previous].map(g=>g.sku))];
      const revenue=rows=>rows.reduce((s,r)=>s+r.revenue,0);
      const benchmark=previous.reduce((s,r)=>s+r.profit,0)/revenue(previous);
      for(const metric of ['gross_profit','gross_margin']){
        const dir=Math.sign(d.comparisons.find(c=>c.metric===metric).delta);
        const weights=products.map(sku=>{
          const c=current.find(r=>r.sku===sku),p=previous.find(r=>r.sku===sku);
          const cp=c?.profit??0,pp=p?.profit??0;
          const surplus=r=>(r?.profit??0)-benchmark*(r?.revenue??0);
          return {sku,v:metric==='gross_profit'?(cp-pp)/100:100*(surplus(c)/revenue(current)-surplus(p)/revenue(previous))};
        });
        const expected=weights.filter(r=>Math.sign(r.v)===dir&&Math.abs(r.v)>=.005).sort((a,b)=>dir*(b.v-a.v)||a.sku.localeCompare(b.sku)).slice(0,3);
        const result=d.findings.find(f=>f.metric===metric&&f.subject==='products');
        assert.deepEqual(result.evidence.map(e=>e.ref),expected.map(r=>r.sku));
      }
    }
    assert.ok(!diagnose({...range,product:source.products[0].id,sales_cost:'actual'}).findings.some(f=>f.subject==='products'));
  }finally{db.close();}
});
test('the combined explanation describes a shared promotion once, preserves the two mix measures and keeps unrelated causes separate',()=>{
  const data=diagnose({...range,sales_cost:'actual'});
  const both=data.findings.find(f=>f.metric==='both');
  assert.equal(both.subject,'promotion');assert.equal(both.statement.match(/促销/g)?.length,1);
  assert.match(both.statement,/少赚了 6.54 万元，使毛利率下降 2.33 个百分点/);
  assert.match(both.statement,/每箱赚得少.*2.79 万元/);assert.match(both.statement,/每卖 100 元赚得少.*1 个百分点/);
  assert.ok(both.evidence.some(e=>e.tables.includes('pricing_agreements')));
  const other=diagnose({...range,start:'2026-09-01',end:'2026-09-24',region:'华南',sales_cost:'actual'});
  assert.ok(!other.findings.some(f=>f.metric==='both'));
});
test('reallocating sales among SKUs at the prior overall margin leaves every SKU with zero rate impact, including entrants and exits',()=>{
  const row=(sku,qty)=>({sku,qty,sales_amount_cents:qty*10000,net_revenue_cents:qty*10000,financial_cost_cents:qty*7500});
  const before=[row('A',80),row('B',10),row('C',10)],after=[row('A',10),row('B',65),row('D',25)];
  const source={products:['A','B','C','D'].map(id=>({id,name:id})),salesRecords:end=>end===range.end?after:before};
  const a=financialAnalysis(range,null,{sales_cost:'actual'},null,source);
  assert.equal(a.current.gross_margin,25);assert.equal(a.previous.gross_margin,25);
  for(const sku of a.groups) {
    assert.ok(Math.abs(sku.contribution)<1e-12);
    assert.ok(Math.abs((sku.mixEffect??0)+(sku.rateEffect??0)+(sku.nonComparableEffect??0))<1e-12);
  }
});
test('fulfillment reasons cite matching deadline and line, and missing documentation leaves only a hypothesis',()=>{
  const a=fulfillmentAnalysis(range),findings=fulfillmentFindings(a,'华东', 'fulfillment'),confirmed=findings.filter(f=>f.kind==='confirmed');
  assert.ok(confirmed.length>=2);
  for(const f of confirmed)for(const e of f.evidence){
    const rows=[...a.failuresByOrder.values()].flat(),r=rows.find(r=>e.ref===r.sourceId&&e.text.includes(r.orderLineId));
    assert.ok(r&&f.statement.includes(r.reason));assert.ok(e.text.includes(r.at)&&e.text.includes(r.warehouseId)&&e.text.includes(r.sku));
  }
  const stripped=fulfillmentFindings({...a,failuresByOrder:new Map()},'华东','fulfillment');
  assert.ok(stripped.every(f=>f.kind!=='confirmed'));assert.match(stripped.find(f=>f.kind==='hypothesis').statement,new RegExp(a.current.late.length+' 笔'));
});

test('after the sales check, each margin measure leads with its result, followed by its documented cause',()=>{
  const d=diagnose({...range,sales_cost:'actual'});
  const output={comparisons:d.comparisons,reasonFindings:d.findings};
  const request='本月华东销售涨了，为什么毛利降了';
  for(const [metric,label,unit] of [['gross_profit','毛利额','6.54 万元'],['gross_margin','毛利率','2.33 个百分点']]){
    const text=diagnosticReply({request,marginQuestion:request,marginFocus:metric,salesPremiseShown:true},output);
    const [headline,cause]=text.split('\n\n');
    assert.ok(headline.startsWith('本月，华东'+label+'为 '));assert.match(headline,/比前期下降/u);
    assert.match(cause,/降价促销/u);assert.ok(cause.includes(unit));
    assert.doesNotMatch(text.split('\n\n')[0],/总销量|含税销售额|7,930/);
    assert.match(text,/采购单价数据.*不知道/u);
  }
});

test('a worsening or improving fulfillment rate uses a contribution in its actual direction',()=>{
  const group=(name,points,now,prior)=>({sku:name,warehouse:'甲仓',warehouseId:'A',name,points,current:Array(now),previous:Array(prior)});
  const summary=rate=>({rate,total:100,late:[]});
  for(const [rate,selected] of [[80,'甲商品'],[95,'乙商品']]){
    const a={current:summary(rate),previous:summary(90),failuresByOrder:new Map(),
      attribution:[group('甲商品',10,16,6),group('乙商品',-5,2,7)]};
    const cause=fulfillmentFindings(a,'本期','fulfillment').find(f=>f.kind==='contribution');
    assert.ok(cause.statement.includes(selected));assert.match(cause.statement,rate<90?/下降 10 个百分点/:/提高 5 个百分点/);
  }
});
