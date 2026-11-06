// Reproducible source documents. No KPI or answer text is seeded.
import { DAY, stamp, dateAt, START, AS_OF, MIN_SHELF_DAYS } from '../../shared/dates.js';
import { DATA_PROFILE } from '../../shared/data-profile.js';
import { skuCode, orderNumber } from '../../shared/identifiers.js';

const names = ['醇香淡奶油 1L','轻盈裱花奶油','餐饮乳脂基底','榛子风味酱','草莓果蓉','节庆栗蓉馅','烘焙黑巧克力块','香草卡仕达酱','焙悦植脂奶油','蓝莓果粒酱'];
const categories = ['奶油','奶油','奶油','酱料','果蓉','馅料','巧克力','西点酱','奶油','果酱'];
const flavors = ['原味','香草','可可','莓果','低糖','浓香'];
export const products = Array.from({length:60},(_,i) => {
  const c = categories[i%10], price = 180 + (i*37)%240;
  return {id:skuCode(i),sku_code:skuCode(i),cohort:i%10,name:i<10?names[i]:flavors[Math.floor(i/10)]+' '+names[i%10]+' '+(i+1)+'型',
    aliases:i===0?['淡奶油','烘焙原料A','原料A']:i===1?['裱花奶油','烘焙原料B','原料B']:i===2?['乳脂基底','烘焙原料C','原料C']:[],
    category:c,categoryId:'LINE-'+c,tradeCategory:c==='奶油'?'奶油':['巧克力','果酱','果蓉'].includes(c)?'果巧':'其他',
    specification:'1kg×12',unit:'箱',saleUnit:'箱',unitsPerBox:12,baseUnit:'件',taxRate:0.13,
    price,cost:Math.round(price*(i%10===3?0.78:0.59)),daily:2,leadDays:7+i%6,
    policy:i%10===5?'季节备货':'常规',shelfDays:120+(i%3)*60,
    launchedAt:i===58?'2026-07-15':START,discontinuedAt:i===59?'2026-09-15':null};
});
export const warehouses = ['E','E2','S','S2','N','N2','W','W2'].map((id,i)=>({id,name:DATA_PROFILE.regions[Math.floor(i/2)]+(i%2?'分仓':'仓'),region:DATA_PROFILE.regions[Math.floor(i/2)]}));
export const customers = Array.from({length:200},(_,i)=>({id:'C'+(i+1),name:['云杉','禾味','南岸','麦穗','岭南','青禾','谷雨','松林'][i%8]+['烘焙连锁','食品经销','餐饮供应','茶饮连锁'][i%4]+' '+String(i+1).padStart(3,'0'),
  warehouseId:warehouses[i%8].id,region:warehouses[i%8].region,type:['连锁烘焙','经销商','餐饮','连锁茶饮'][i%4],
  channel:['直营','经销','餐饮直供','直营'][i%4]}));
export const suppliers = Array.from({length:16},(_,i)=>({id:'SUP-'+(i+1),name:'演示供货方 '+(i+1),leadDays:7+i%6}));
export const product = id => products.find(p=>p.id===id);
export const warehouse = id => warehouses.find(w=>w.id===id)?.name;
export const customer = id => customers.find(c=>c.id===id);

export function generateDataset(onSnapshot = ()=>{}) {
  let state=DATA_PROFILE.seed;
  const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
  const integer=(lo,hi)=>lo+Math.floor(random()*(hi-lo+1));
  const pick=a=>a[integer(0,a.length-1)];
  const orders=[],receipts=[],shipments=[],allocations=[],deliveries=[],failures=[],agreements=[],plans=[],events=[],adjustments=[];
  const reservations=new Map();
  const pools=new Map(),openOrders=[],arrivals=new Map(),holds=new Map();
  const add=(map,k,v)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(v);};
  let orderSerial=0,eventSerial=0;
  const agreementsByKey=new Map();
  for(const p of products) for(const channel of ['直营','经销','餐饮直供']) {
    for(const [suffix,from,to,factor,reason] of [
      ['BASE',START,'2026-09-30',1,'年度客户价格协议'],
      ['Q4','2026-10-01','2026-12-31',p.cohort===0?0.72:1,p.cohort===0?'第四季度促销价格协议':'第四季度客户价格协议'],
    ]) {
      const a={id:'PRICE-'+p.id+'-'+channel+'-'+suffix,sku:p.id,channel,from,to,
        unitPriceCents:Math.round(p.price*100*factor*(channel==='经销'?0.94:1)),taxRate:p.taxRate,unit:'箱',reason,status:'已生效',recordedAt:stamp(from,'08:00')};
      agreements.push(a);agreementsByKey.set(p.id+channel+suffix,a);
    }
  }
  const event=(lot,day,kind,qty,reason,extra={})=>{
    const v={id:'STOCK-'+(++eventSerial),lotId:lot.id,sku:lot.sku,warehouseId:lot.warehouseId,
      at:stamp(day,kind==='入库'?'08:00':'16:00'),recordedAt:stamp(day,kind==='入库'?'08:00':'16:00'),kind,qty,reason,...extra};
    events.push(v);return v;
  };
  function supply(p,w,day,qty,{opening=false,overstock=false}={}) {
    const id='LOT-'+String(receipts.length+1).padStart(6,'0'),supplier=suppliers[(+p.id.slice(5)+warehouses.indexOf(w))%16];
    const planned=opening?day:dateAt(supplier.leadDays,day);
    let actual=planned,delay=random()<0.055?integer(2,7):0;
    if(opening)delay=0;
    if(p.cohort===1&&w.region==='华东'&&planned>='2026-10-18'&&planned<='2026-10-26')delay=7;
    actual=dateAt(delay,planned);
    const quarantine=!opening&&random()<0.07?integer(1,4):0;
    const cost=Math.round(p.cost*100*(day>='2026-09-20'&&p.cohort===1?1.2:1)*(0.99+random()*0.02))/100;
    const revision=delay?{id:'ETA-'+id,at:stamp(dateAt(-1,planned),'10:00'),from:stamp(planned,'08:00'),to:stamp(dateAt(quarantine,actual),'08:00'),reason:'供货方确认交期调整',source:'补货计划变更单'}:null;
    const produced=dateAt(opening?-integer(15,65):-5,planned);
    const lot={id,planId:'PLAN-'+id,sku:p.id,warehouseId:w.id,supplierId:supplier.id,qty,createdAt:stamp(day,'08:00'),
      plannedAt:stamp(dateAt(quarantine,planned),'08:00'),arrivalPlannedAt:stamp(planned,'08:00'),
      arrivedAt:stamp(actual,'08:00'),availableAt:stamp(dateAt(quarantine,actual),'08:00'),
      producedAt:stamp(produced,'00:00'),
      expiresAt:stamp(dateAt(p.shelfDays,produced),'23:59'),cost,
      costDocumentId:'COST-'+id,revisions:revision?[revision]:[],quarantine,balance:0,frozen:0,reserved:0};
    receipts.push(lot);plans.push({id:lot.planId,sku:p.id,warehouseId:w.id,supplierId:supplier.id,qty,createdAt:lot.createdAt,purpose:opening?'期初建账':overstock?'季度备货':'日常补货',
      expectedArrivalAt:lot.arrivalPlannedAt,expectedAvailableAt:lot.plannedAt,revisions:lot.revisions,status:'已确认'});
    add(arrivals,actual,lot);return lot;
  }
  for(const w of warehouses)for(const p of products){
    pools.set(p.id+':'+w.id,{p,w,lots:[],pending:[],demand:0,forecast:2});
    if(p.launchedAt===START){const lot=supply(p,w,START,integer(35,80),{opening:true});pools.get(p.id+':'+w.id).pending.push(lot);}
  }
  for(let day=START;day<=AS_OF;day=dateAt(1,day)) {
    const offset=Math.round((Date.parse(day)-Date.parse(START))/DAY),dow=new Date(day).getUTCDay(),month=+day.slice(5,7);
    for(const lot of arrivals.get(day)||[]){
      const pool=pools.get(lot.sku+':'+lot.warehouseId);pool.lots.push(lot);lot.balance=lot.qty;
      event(lot,day,'入库',lot.qty,'实际收货单');
      if(lot.quarantine){lot.frozen=lot.qty;event(lot,day,'待检',lot.qty,'到货质量检验');add(holds,dateAt(lot.quarantine,day),lot);}
    }
    for(const lot of holds.get(day)||[]){
      event(lot,day,'放行',lot.frozen,'检验合格放行单');lot.frozen=0;
    }
    for(const pool of pools.values())for(const lot of pool.lots)if(lot.balance>0&&lot.expiresAt<stamp(day,'00:00')){
      event(lot,day,'报废',-lot.balance,'过期库存报废单');lot.balance=0;lot.frozen=0;
    }
    const count=integer(dow===0?20:34,dow===0?36:58);
    for(let k=0;k<count;k++){
      const c=pick(customers),w=warehouses.find(w=>w.id===c.warehouseId);
      const eligible=products.filter(p=>p.launchedAt<=day&&(!p.discontinuedAt||day<p.discontinuedAt));
      const chosen=new Set();const lineCount=integer(1,5);
      while(chosen.size<lineCount)chosen.add(pick(eligible));
      const id=orderNumber(++orderSerial),due=dateAt(integer(2,8),day);
      const cancelled=random()<0.018,late=random()<0.035?integer(1,3):0;
      const o={id,orderedAt:stamp(day,String(integer(8,17)).padStart(2,'0')+':00'),recordedAt:stamp(day,'17:00'),
        dueAt:stamp(due),warehouseId:w.id,customerId:c.id,salesRegion:c.region,channel:c.channel,status:cancelled?'已取消':'有效',
        cancelledAt:cancelled?stamp(dateAt(1,day),'10:00'):null,readyAt:stamp(dateAt(late,due),'08:00'),lines:[]};
      for(const p of chosen){
        const group=p.cohort,season=p.policy==='季节备货'?(month>=8&&month<=10?1.7:0.4):1+0.12*Math.sin((month-2)*Math.PI/6);
        const factor=day>='2026-10-01'&&group===0?2.2:day>='2026-10-01'&&group===3?2.1:day>='2026-10-01'&&group===2?0.65:1;
        const qty=Math.max(1,Math.round(integer(3,13)*season*factor*(c.type==='经销商'?1.3:1)))+(random()<0.1?0.5:0);
        const a=agreementsByKey.get(p.id+c.channel+(day>='2026-10-01'?'Q4':'BASE'));
        o.lines.push({id:id+'-L'+(o.lines.length+1),sku:p.id,qty,price:a.unitPriceCents/100,priceAgreementId:a.id,
          standardCost:p.cost,shipped:0,baseUnit:'件',unitsPerBox:12});
        pools.get(p.id+':'+w.id).demand+=qty;
      }
      orders.push(o);if(!cancelled)openOrders.push(o);
    }
    // Confirmed standing orders are known now, although delivery is in the next month.
    if(day==='2026-10-25')for(let i=0;i<80;i++){
      const c=customers[i],p=products[i%products.length],id=orderNumber(++orderSerial);
      const due=dateAt(6+i%25,day),a=agreementsByKey.get(p.id+c.channel+'Q4');
      const o={id,orderedAt:stamp(day),recordedAt:stamp(day),dueAt:stamp(due),readyAt:stamp(due,'08:00'),warehouseId:c.warehouseId,
        customerId:c.id,salesRegion:c.region,channel:c.channel,status:'有效',cancelledAt:null,
        lines:[{id:id+'-L1',sku:p.id,qty:integer(5,25),price:a.unitPriceCents/100,priceAgreementId:a.id,standardCost:p.cost,shipped:0,baseUnit:'件',unitsPerBox:12}]};
      orders.push(o);openOrders.push(o);
    }
    for(const o of openOrders){
      if(o.dueAt.slice(0,10)>day)continue;
      for(const line of o.lines){
        let need=line.qty-line.shipped;if(need<=0)continue;
        const pool=pools.get(line.sku+':'+o.warehouseId);
        const reserved=reservations.get(line.id)||[];
        let unreserved=need-reserved.reduce((n,r)=>n+r.qty,0);
        // Reserve actual eligible stock once; delayed warehouse work retains its reservation.
        const eligible=pool.lots.filter(l=>l.balance-l.frozen-l.reserved>0&&Date.parse(l.expiresAt)-Date.parse(o.readyAt>stamp(day)?o.readyAt:stamp(day))>=MIN_SHELF_DAYS*DAY).sort((a,b)=>a.expiresAt.localeCompare(b.expiresAt));
        for(const lot of eligible){
          const qty=Math.min(unreserved,lot.balance-lot.frozen-lot.reserved);if(qty<=0)continue;
          const a={id:'ALLOC-'+String(allocations.length+1).padStart(7,'0'),orderId:o.id,orderLineId:line.id,sku:line.sku,warehouseId:o.warehouseId,lotId:lot.id,qty,at:stamp(day,'16:00')};
          allocations.push(a);reserved.push({allocation:a,lot,qty});lot.reserved+=qty;unreserved-=qty;
          if(!unreserved)break;
        }
        reservations.set(line.id,reserved);
        if(o.readyAt<=stamp(day,'16:00'))for(const reservation of reserved){
          const {lot,qty,allocation}=reservation;
          const s={id:'SHIP-'+String(shipments.length+1).padStart(7,'0'),orderId:o.id,orderLineId:line.id,sku:line.sku,warehouseId:o.warehouseId,lotId:lot.id,allocationId:allocation.id,qty,at:stamp(day,'16:00')};
          shipments.push(s);lot.balance-=qty;lot.reserved-=qty;line.shipped+=qty;need-=qty;event(lot,day,'出库',-qty,'订单出库单',{shipmentId:s.id,orderLineId:line.id});
          const signedAt=stamp(dateAt(1+shipments.length%4,day),'12:00');
          if(signedAt<=stamp(AS_OF))deliveries.push({id:'SIGN-'+s.id,shipmentId:s.id,orderId:o.id,orderLineId:line.id,sku:line.sku,warehouseId:o.warehouseId,qty,at:signedAt});
          if(random()<0.008)adjustments.push({id:'ADJ-'+(adjustments.length+1),shipmentId:s.id,orderLineId:line.id,at:stamp(dateAt(integer(3,12),day),'12:00'),
            amountCents:Math.round(qty*line.price*100*0.04),reason:'交付服务折让',type:'售后折让',qty:0});
        }
        if(o.readyAt<=stamp(day,'16:00'))reservations.delete(line.id);
        if(need&&day===o.dueAt.slice(0,10))failures.push({orderId:o.id,orderLineId:line.id,sku:line.sku,warehouseId:o.warehouseId,qty:need,at:o.dueAt,
          reason:o.readyAt>stamp(day,'16:00')?'仓库出库作业延后':pool.lots.some(l=>l.frozen>0)?'到货待检，合格库存不足':'合格库存不足',sourceId:o.readyAt>stamp(day,'16:00')?'TASK-'+o.id:'ALLOC-'+line.id});
      }
    }
    for(let i=openOrders.length-1;i>=0;i--)if(openOrders[i].lines.every(l=>l.shipped>=l.qty))openOrders.splice(i,1);
    for(const pool of pools.values()){
      const {p,w}=pool;pool.forecast=pool.forecast*0.96+pool.demand*0.04;pool.demand=0;
      pool.pending=pool.pending.filter(l=>l.arrivedAt>stamp(day));
      if(p.launchedAt>day||p.discontinuedAt&&day>=p.discontinuedAt)continue;
      const stock=pool.lots.reduce((n,l)=>n+Math.max(0,l.balance-l.frozen),0),incoming=pool.pending.filter(l=>l.arrivedAt>stamp(day)).reduce((n,l)=>n+l.qty,0);
      if(stock+incoming<pool.forecast*(p.leadDays+14))pool.pending.push(supply(p,w,day,Math.max(18,Math.round(pool.forecast*28))));
      // Documented over-purchasing happens at multiple dates/products, not only the demo end.
      if(offset%91===17&&(+p.id.slice(5)+warehouses.indexOf(w))%29===0)pool.pending.push(supply(p,w,day,Math.round(pool.forecast*95+80),{overstock:true}));
      pool.pending=pool.pending.filter(l=>l.arrivedAt>stamp(day));
    }
    const lots=[],inbound=[];
    for(const pool of pools.values()){
      for(const l of pool.lots)if(l.balance>0)lots.push({id:l.id,sku:l.sku,warehouseId:l.warehouseId,physical:l.balance,frozen:l.frozen,
        balance:Date.parse(l.expiresAt)-Date.parse(stamp(day))>=MIN_SHELF_DAYS*DAY?l.balance-l.frozen:0,expiresAt:l.expiresAt});
      for(const l of pool.pending){
        const revision=l.revisions.filter(r=>r.at<=stamp(day)).at(-1),eta=revision?.to||l.plannedAt;
        inbound.push({id:l.id,sku:l.sku,warehouseId:l.warehouseId,qty:l.qty,availableAt:eta,status:eta<=stamp(day)?'逾期未到':'已确认'});
      }
    }
    onSnapshot(day,lots,inbound);
  }
  // Remove private simulation state. Actual events beyond the data day do not become facts.
  orders.forEach(o=>{
    o.lines.forEach(l=>delete l.shipped);
    delete o.readyAt;
    if(o.cancelledAt&&o.cancelledAt>stamp(AS_OF)){o.status='有效';o.cancelledAt=null;}
  });
  return {orders,receipts,shipments,allocations,deliveries,failures,agreements,plans,events,adjustments:adjustments.filter(a=>a.at<=stamp(AS_OF))};
}
