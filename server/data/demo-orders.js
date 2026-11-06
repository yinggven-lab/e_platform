import { openWarehouse } from './database.js';
import { AS_OF, START, stamp } from '../../shared/dates.js';
import { validSkuCode } from '../../shared/identifiers.js';

import { workspacePolicy, PolicyError } from '../ask/policy.js';

function fail(message, status=400) { const e=new Error(message);e.status=status;throw e; }
function scope(db, policy, day, region) {
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<START||day>AS_OF||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)fail('请选择数据范围内的有效日期。');
  if(!policy.groups.includes('fulfillment'))throw new PolicyError('当前工作区未开放订单履约查询。');
  const regions=db.prepare('SELECT DISTINCT region FROM dim_warehouse').all().map(r=>r.region);
  if(region&&!regions.includes(region))fail('请选择有效区域。');
  if(region&&policy.regions&&!policy.regions.includes(region))throw new PolicyError('该区域不在当前工作区开放范围内。');
  return region?[region]:policy.regions;
}
export function listDemoOrders({database,policy,asOf=AS_OF,region=null,page=1,sku=null}={}) {
  const db=openWarehouse(database);
  try {
    const regions=scope(db,policy,asOf,region);
    if(!Number.isSafeInteger(page)||page<1||page>10000)fail('页码无效。');
    if(sku&&!validSkuCode(sku))fail('商品编码应为指定前缀的十位数字。');
    const where=['o.ordered_at<=?'],args=[stamp(asOf)];
    if(regions){where.push('w.region IN ('+regions.map(()=>'?').join(',')+')');args.push(...regions);}
    if(sku){where.push('EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id=o.id AND l.product_id=?)');args.push(sku);}
    const from=' FROM orders o JOIN customers c ON c.id=o.customer_id JOIN dim_warehouse w ON w.id=o.warehouse_id WHERE '+where.join(' AND ');
    const total=db.prepare('SELECT COUNT(*) n'+from).get(...args).n;
    const rows=db.prepare("SELECT o.id,c.name customer,w.name warehouse,w.region,o.ordered_at orderedAt,json_extract(o.body,'$.dueAt') dueAt,json_array_length(o.body,'$.lines') lineCount"+from+' ORDER BY o.ordered_at DESC,o.id DESC LIMIT 12 OFFSET ?').all(...args,(page-1)*12);
    return {asOf,total,page,pages:Math.max(1,Math.ceil(total/12)),rows};
  }finally{db.close();}
}
export function registerDemoOrderRoutes(app,{store,database}={}) {
  const route=fn=>(req,res)=>{try{res.json(fn(req,{policy:workspacePolicy(store),database}));}catch(e){res.status(e.status||500).json({error:e.status?e.message:'演示订单暂时无法读取，请重试。'});}};
  app.get('/api/demo/orders',route((req,options)=>listDemoOrders({...options,asOf:req.query.asOf||AS_OF,region:req.query.region||null,page:Number(req.query.page||1),sku:req.query.sku||null})));

}
