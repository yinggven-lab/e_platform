import { metrics } from '../../shared/metrics.js';
import { methodScope } from '../../shared/calculation-methods.js';
import { profitBridge,rateBridge } from './margin-bridge.js';

export const display = n => n == null ? '无可比数值' : new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(n);
const amount = n => n==null?'无数值':display(n)+' 元';
const difference = (n,unit) => n == null ? '不可比较' : n===0 ? '持平' : (n>0?'上升 ':'下降 ')+display(Math.abs(n))+unit;
export const period = t => t.start+' 至 '+t.end;
export const reference = (tables,ref,text) => ({tables,ref,text});
const finding = (kind,statement,evidence,verify) => ({kind,statement,evidence,...(verify?{verify}:{})});

const money = n => Math.abs(n)>=10000 ? display(Math.abs(n)/10000)+' 万元' : display(Math.abs(n))+' 元';
// Show the leading changes in the observed direction. The full reconciliation
// (including offsets) stays with the supporting evidence.
function leadingEffects(delta,effects){
  const ordered=effects.filter(e=>Math.abs(e.value)>=.005).sort((x,y)=>Math.abs(y.value)-Math.abs(x.value));
  const same=ordered.filter(e=>Math.sign(e.value)===Math.sign(delta));
  return Math.abs(delta)<.005
    ? [ordered.find(e=>e.value<0),ordered.find(e=>e.value>0)].filter(Boolean)
    : same.slice(0,2).filter(e=>Math.abs(e.value)>=Math.abs(same[0].value)*.1);
}
function movement(e,unit){
  return unit==='元'?(e.value<0?'少赚了 ':'多赚了 ')+money(e.value)
    :'使毛利率'+(e.value<0?'下降 ':'上升 ')+display(Math.abs(e.value))+' 个百分点';
}
function explainChange(label,leads,unit){
  const sentence=(e,index)=>(!index&&e.lead?e.lead:e.label)+'，'+movement(e,unit)+'。'+(e.example||'');
  return {statement:leads.length?leads.map(sentence).join(''):label+'与前期基本持平。',
    ...(leads.some(e=>e.subject==='promotion')?{subject:'promotion'}:{})};
}

function combinedCauses(profit,rate){
  const same=(a,b)=>a?.factor&&a.factor===b?.factor&&Math.sign(a.value)===Math.sign(b.value);
  if(!same(profit[0],rate[0]))return null;
  const parts=profit.map((p,i)=>same(p,rate[i])
    ? (i===0&&p.lead?p.lead:p.label)+'，'+movement(p,'元')+'，'+movement(rate[i],'个百分点')+'。'+(p.example||'')
    : p.label+'，'+movement(p,'元')+'。'+(p.example||''));
  if(rate[1]&&!same(profit[1],rate[1]))parts.push(rate[1].label+'，'+movement(rate[1],'个百分点')+'。'+(rate[1].example||''));
  return {statement:parts.join(''),...([...profit,...rate].some(e=>e.subject==='promotion')?{subject:'promotion'}:{})};
}

function productFinding(metric,delta,groups,analysis){
  if(delta==null||Math.abs(delta)<.005||groups.length<2)return null;
  const isRate=metric==='gross_margin';
  const impact=g=>isRate?g.contribution:g.delta;
  const ranked=groups.filter(g=>Math.sign(impact(g))===Math.sign(delta)&&Math.abs(impact(g))>=.005)
    .sort((a,b)=>Math.abs(impact(b))-Math.abs(impact(a))||a.sku.localeCompare(b.sku)).slice(0,3);
  if(!ranked.length)return null;
  const change=(before,after,unit)=>'从 '+display(before)+unit+(after<before?'降到 ':'增至 ')+display(after)+unit;
  const explain=g=>{
    const p=g.previous,c=g.current;
    if(!isRate){
      const quantity=c.qty!==p.qty?'销量'+change(p.qty,c.qty,' 箱')+'，':'';
      const contrary=c.qty!==p.qty&&Math.sign(c.qty-p.qty)!==Math.sign(delta);
      return quantity+(contrary?'却':'')+(delta<0?'少赚了 ':'多赚了 ')+money(impact(g));
    }
    let observation='';
    const oldShare=(p.net_revenue??0)*100/analysis.previous.net_revenue,newShare=(c.net_revenue??0)*100/analysis.current.net_revenue;
    if(Math.abs(g.mixEffect??0)>Math.abs(g.rateEffect??0)&&Math.abs(newShare-oldShare)>=.01)
      observation='这款商品占销售收入的比重'+change(oldShare,newShare,'%');
    else if(g.change!=null&&Math.abs(g.change)>=.01)
      observation='这款商品自身的毛利率'+change(p.gross_margin,c.gross_margin,'%');
    return (delta<0?'拉低':'拉高')+'整体毛利率 '+display(Math.abs(impact(g)))+' 个百分点'+(observation?'。'+observation:'');
  };
  const statement=ranked.map(g=>'• '+g.name+'，'+explain(g)+'。').join('\n');
  const evidence=ranked.map(g=>{
    const gp=t=>t.gross_profit==null?'未取得可核对数值':amount(t.gross_profit);
    const basis='前期毛利额 '+gp(g.previous)+'，本期 '+gp(g.current)+'。';
    const formula=isRate?'各期先扣除该款净收入按前期整体毛利率 '+display(analysis.previous.gross_margin)+'% 可赚的金额，再分别除以查询范围内前期、本期净收入 '+amount(analysis.previous.net_revenue)+'、'+amount(analysis.current.net_revenue)+'。本期减前期为 '+display(impact(g))+' 个百分点。':'差额 '+amount(impact(g))+'。';
    const observed=(s,k,fmt)=>!s.sourceCount||s[k]==null?'无可核对数值':fmt(s[k]);
    const records=isRate?'该商品两期的净收入分别为 '+observed(g.previous,'net_revenue',amount)+'、'+observed(g.current,'net_revenue',amount)+'。':'两期销量分别为 '+observed(g.previous,'qty',v=>display(v)+' 箱')+'、'+observed(g.current,'qty',v=>display(v)+' 箱')+'。';
    return reference(['fact_sales','dim_product'],g.sku,g.name+'。'+basis+formula+records);
  });
  return {...finding('contribution',statement,evidence),metric,subject:'products'};
}

// Sign, unit, population and comparison period travel together. The model can
// select this statement but cannot substitute a different metric or direction.
export function metricComparison(metric,current,previous,scope,comparisonPeriod) {
  const unit=metrics[metric].unit, changeUnit=unit==='%'?' 个百分点':' '+unit;
  const delta=current!=null&&previous!=null&&comparisonPeriod?current-previous:null;
  return {metric,scope,comparisonPeriod,current,previous:comparisonPeriod?previous:null,unit,delta,changeUnit:changeUnit.trim(),
    direction:delta==null?'unavailable':delta>0?'up':delta<0?'down':'flat',
    text:metrics[metric].label+(current==null?'暂无法计算':'为 '+display(current)+(unit==='%'?'':' ')+unit)+'，'+(delta==null?'两期数据不足，无法比较':'较前期'+difference(delta,changeUnit))};
}
export function marginDiagnosis(a,s,source) {
  const prev=a.previousPeriod?{start:a.previousPeriod.start,end:a.previousPeriod.end}:null;
  const scope=[period(s),prev?'对比 '+period(prev):'前期无完整覆盖',s.region||'全部区域',
    source.products.find(p=>p.id===s.product)?.name||(s.product_line?s.product_line+'类目':'全部商品'),methodScope(['gross_margin'],{sales_cost:s.sales_cost})].join(' · ');
  const comparisons=['sales_amount','gross_profit','gross_margin'].map(id=>metricComparison(id,a.current[id],a.previous[id],s,prev));
  comparisons.push(metricComparison('sales_qty',a.current.sourceCount?a.current.qty:null,a.previous.sourceCount?a.previous.qty:null,s,prev));
  const findings=[], comparable=comparisons[1].delta!=null;
  const ref=(text)=>reference(['fact_sales','dim_product'],scope,text);
  const docs=source.marginDocuments(s,prev);
  const discounts=new Map();
  for(const p of docs.promotions)discounts.set(p.sku,(discounts.get(p.sku)??0)+p.discountCents/100);
  const boxes=docs.promotions.reduce((n,p)=>n+p.boxes,0);
  const promotionLabel=discounts.size+' 款商品改按促销价卖出 '+display(boxes)+' 箱';
  const sample=docs.promotions[0];
  const promotion={factor:'promotion',subject:'promotion',label:promotionLabel,
    lead:discounts.size+' 款商品降价促销，影响最大。这 '+display(boxes)+' 箱卖得比前期同渠道的常规价便宜',
    example:sample?'例如，'+sample.name+'在'+sample.channel+'渠道的每箱售价从 '+amount(sample.priorPrice/100)+'降到 '+amount(sample.currentPrice/100)+'。':''};
  const promoEvidence=docs.promotions.map(p=>reference(['fact_sales','sales_links','order_lines','pricing_agreements'],p.currentSale+' / '+p.priorSale,
    p.name+'（'+p.sku+'），'+p.channel+'渠道。前期常规价每箱 '+amount(p.priorPrice/100)+'，本期促销协议 '+p.currentAgreement+' 每箱 '+amount(p.currentPrice/100)+'（含税）。匹配 '+p.shipmentCount+' 笔发货，合计 '+display(p.boxes)+' 箱，不含税价差共 '+money(p.discountCents/100)+'。'));
  if(comparable){
    const changes=a.groups.map(g=>({...g,delta:(g.current.gross_profit??0)-(g.previous.gross_profit??0),promotionDiscount:discounts.get(g.sku)??0}));
    const delta=changes.reduce((n,g)=>n+g.delta,0);
    if(Math.abs(delta-comparisons[1].delta)>0.011)throw new Error('商品贡献与两期毛利变化未核平。');
    const b=profitBridge(changes);
    if(Math.abs(Object.values(b).reduce((v,n)=>v+n,0)-delta)>.011)throw new Error('量、价、商品结构与毛利变化未核平。');
    const matched=changes.filter(g=>g.current.qty>0&&g.previous.qty>0);
    const matchedQtyChange=matched.reduce((v,g)=>v+g.current.qty-g.previous.qty,0);
    const priceLabel=v=>(discounts.size?'扣除已核实的促销影响，':'')+'同样的商品平均每箱卖得更'+(v<0?'便宜':'贵');
    const effects=[
      {...promotion,value:b.promotion},
      {factor:'price',label:priceLabel(b.price),value:b.price},
      {label:'两期都有销售的商品'+(matchedQtyChange<0?'少卖':'多卖')+'了 '+display(Math.abs(matchedQtyChange))+' 箱',value:b.volume},
      {label:'卖出去的货里，每箱赚得'+(b.mix<0?'少':'多')+'的商品占比更高',value:b.mix},
      {factor:'cost',label:'同样的商品每箱成本'+(b.cost<0?'变高':'变低')+'了',value:b.cost},
      {label:'售后折让等收入调整'+(b.adjustments<0?'比前期多扣了钱':'比前期少扣了钱'),value:b.adjustments},
      {label:'部分商品只在其中一期有销售',value:b.assortment},
    ];
    const qty='总销量'+(a.current.qty===a.previous.qty?'持平于 '+display(a.current.qty)+' 箱':'由 '+display(a.previous.qty)+' 箱'+(a.current.qty>a.previous.qty?'增':'降')+'至 '+display(a.current.qty)+' 箱');
    const profitLeads=leadingEffects(delta,effects),profit=explainChange('毛利额',profitLeads,'元');
    const profitProof=[ref(effects.map(e=>e.label+' '+amount(e.value)).join('；')+'。合计 '+amount(delta)+'。'+qty+'。'),
      ref('成交均价为发货确认的不含税收入除以发货箱数，售后折让另计。仅当同商品、同渠道的前期发货全部对应唯一的非促销协议价时，比较本期实际促销发货与按前期价格销售相同箱数的价差；该部分从总售价影响中扣除。价格和成本差按本期销量折算，总箱数变化按前期平均每箱毛利折算。其余销量影响为不同商品销量占比变化，按前期各款每箱毛利计算。')];
    findings.push({kind:'contribution',...profit,metric:'gross_profit',evidence:[...profitProof,...(profit.subject?promoEvidence:[])]});
    const rateDelta=comparisons[2].delta;
    if(rateDelta!=null){
      const r=rateBridge(changes,a.current.net_revenue);
      if(Math.abs(Object.values(r).reduce((v,n)=>v+n,0)-rateDelta)>.00001)throw new Error('商品毛利率和收入结构贡献未核平。');
      const rateEffects=[{...promotion,value:r.promotion},{factor:'price',value:r.price,label:priceLabel(r.price)},
        {factor:'cost',value:r.cost,label:'同样的商品每箱成本'+(r.cost<0?'变高':'变低')+'了'},
        {value:r.adjustments,label:'售后折让等收入调整'+(r.adjustments<0?'比前期多扣了钱':'比前期少扣了钱')},
        {value:r.mix,label:'每卖 100 元赚得'+(r.mix<0?'少':'多')+'的商品，占销售收入的比重变大了'},{value:r.other,label:'本期有些商品新增、停售或缺少可比毛利率'}];
      const rateLeads=leadingEffects(rateDelta,rateEffects),rate=explainChange('毛利率',rateLeads,'个百分点');
      const rateProof=[ref(rateEffects.map(e=>e.label+' '+display(e.value)+' 个百分点').join('；')+'。合计 '+display(rateDelta)+' 个百分点。'),
        ref('以本期收入占比加权，固定前期每箱成本，依次比较前期平均售价、将已核实的促销还原为前期常规价后的本期均价、实际本期均价。之后按本期售价计算成本变化，折让单列。收入占比的变化乘以该款前期毛利率与前期整体毛利率之差。单期或无法计算商品毛利率的记录也按同一整体基准单列。合计按未舍入的数值计算。')];
      findings.push({kind:'contribution',...rate,metric:'gross_margin',evidence:[...rateProof,...(rate.subject?promoEvidence:[])]});
      const both=Math.abs(delta)>=.005&&Math.abs(rateDelta)>=.005&&combinedCauses(profitLeads,rateLeads);
      if(both)findings.push({kind:'contribution',...both,metric:'both',evidence:[...profitProof,...rateProof,...(both.subject?promoEvidence:[])]});
    }
    findings.push(...[productFinding('gross_profit',delta,changes,a),productFinding('gross_margin',rateDelta,changes,a)].filter(Boolean));
    findings.push({...finding('hypothesis',
      '没有供应商的采购单价数据，暂时不知道采购是否涨价。',
      [ref('每箱成本变化对毛利额的影响为 '+amount(b.cost)+'；'+(s.sales_cost==='standard'?'本口径不使用实际采购价。':'实际出库成本同时受采购价格与发货批次构成影响。'))],
      s.sales_cost==='standard'?'核对两期适用的标准成本版本和实际采购凭证。':'对照两期同款商品的采购凭证和实际出库批次。'),subject:'purchase_cost'});
  }
  if(docs.adjustments.length){
    const rows=docs.adjustments, net=rows.reduce((n,r)=>n+r.net,0)/100, sample=rows[0];
    findings.push(finding('confirmed','本期 '+rows.length+' 笔售后折让合计冲减毛利 '+amount(-net)+'。',
      [reference(['sales_adjustments','sales_links','fact_sales'],sample.id+' → '+sample.original,'已匹配原销售记录的折让共 '+rows.length+' 笔，净收入合计 '+amount(net)+'。例如 '+sample.date+' 的折让单 '+sample.id+' 对应原销售单 '+sample.original+'，冲减净收入 '+amount(-sample.net/100)+'；折让数量和对应新增成本均为零。')]));
  }
  if(discounts.size)findings.push({...finding('confirmed',promotionLabel+'。',promoEvidence),subject:'promotion'});
  if(!comparable)findings.push(finding('hypothesis','缺少可比的两期毛利，暂时无法判断变动原因。',
    [ref(comparisons.map(c=>c.text).join('；')+'。')],'先核对两期销售记录、净收入和成本是否齐全。'));
  return {scope,comparisons,findings:['contribution','confirmed','hypothesis'].flatMap(kind=>findings.filter(f=>f.kind===kind).map(f=>({...f,scope}))),queryEvidence:[...a.queryEvidence,...docs.queryEvidence]};
}

export function fulfillmentFindings(a,scope,metric) {
  const findings=[], proof=new Map();
  const missed=new Set(a.current.late.map(o=>o.id)), documented=new Set();
  for(const order of a.current.late)for(const record of a.failuresByOrder.get(order.id)||[]){
    documented.add(order.id);
    if(!proof.has(record.reason))proof.set(record.reason,[]);
    proof.get(record.reason).push(record);
  }
  // A documented late line explains that line, not every missed order or
  // the full change in the rate. Never replace the recorded reason.
  const uniqueOrders=records=>new Set(records.map(r=>r.orderId)).size;
  for(const [reason,records] of [...proof].sort((a,b)=>uniqueOrders(b[1])-uniqueOrders(a[1]))){
    const count=uniqueOrders(records);
    findings.push(finding('confirmed','本期有 '+count+' 笔订单因'+reason+'未按时发货。',
      records.slice(0,2).map(r=>reference(['fulfillment_failures','order_lines','shipments'],r.sourceId,
        '订单 '+r.orderId+'，行 '+r.orderLineId+'，SKU '+r.sku+'，仓库 '+r.warehouseId+'；承诺时点 '+r.at+'，记录缺口 '+display(r.qty)+' 箱，原因：'+r.reason+'。'))));
  }
  const delta=a.current.rate!=null && a.previous?.rate!=null ? a.current.rate-a.previous.rate : 0;
  const lead=a.attribution.filter(g=>Number.isFinite(g.points)&&Math.abs(g.points)>=.005&&Math.sign(-g.points)===Math.sign(delta))
    .sort((left,right)=>Math.abs(right.points)-Math.abs(left.points))[0];
  if(metric==='fulfillment'&&lead)findings.push(finding('contribution',lead.warehouse+'的'+lead.name+'对本期变化影响最大。这个商品组的逾期订单占全部到期订单的比重'+(delta<0?'变高':'变低')+'，使整体履约率'+(delta<0?'下降 ':'提高 ')+display(Math.abs(lead.points))+' 个百分点。',
    [reference(['orders','order_lines','shipments'],lead.sku+' / '+lead.warehouseId,'该组本期未达标 '+lead.current.length+' 单 / 全部到期 '+a.current.total+' 单；前期 '+lead.previous.length+' 单 / '+a.previous.total+' 单。分组按订单的首个未按期出库行计一次，不是对全部延迟的原因认定。')]));
  if(missed.size>documented.size)findings.push(finding('hypothesis',(documented.size?'其余 ':'有 ')+(missed.size-documented.size)+' 笔未按时发货的订单没有对应的异常记录，暂时不知道延误原因。',
    [reference(['orders','shipments','fulfillment_failures'],scope,'本期未达标 '+missed.size+' 单，其中 '+documented.size+' 单有能对应到承诺时点、仓库和商品行的异常记录。')],
    '核对这些订单在承诺发货时的分配记录和仓库出库作业记录。'));
  return findings.map(f=>({...f,scope}));
}
