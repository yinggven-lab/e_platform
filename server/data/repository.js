import { openWarehouse, warehouseIdentity } from './database.js';
import { AS_OF, START, stamp } from '../../shared/dates.js';
import { operationsPath } from './paths.js';
import { marginDocuments } from './margin-documents.js';
import { readOrderRecords } from './order-records.js';
import {inventoryGaps} from './inventory-coverage.js';

const repositories=new Map();
export function repository(path=operationsPath){
  if(repositories.has(path))return repositories.get(path);
  const db=openWarehouse(path);
  const decode=rows=>rows.map(r=>JSON.parse(r.body));
  const catalogQueries=[];
  function read(label,table,sql,params,log){
    const stmt=db.prepare(sql),rows=stmt.all(...params);
    log.push({label,tables:[table],sql:stmt.sourceSQL,parameterSets:[params]});
    return rows;
  }
  const products=decode(read('商品资料','dim_product','SELECT body FROM dim_product',[],catalogQueries));
  const warehouses=read('仓库和区域','dim_warehouse','SELECT * FROM dim_warehouse',[],catalogQueries);
  const customers=decode(db.prepare('SELECT body FROM customers').all());
  const cache=new Map();
  // Immutable source documents are read once; daily batch snapshots are fetched by indexed date.
  let documents;
  const documentQueries=[];
  const rows=(label,table,sort)=>decode(read(label,table,'SELECT body FROM '+table+' ORDER BY '+sort,[],documentQueries));
  function docs(){return documents ||= {
    orders:rows('订单原始记录','orders','ordered_at'),
    receipts:rows('到货和补货原始记录','receipts','created_at'),
    shipments:rows('出库原始记录','shipments','at'),
    allocations:rows('库存分配原始记录','allocations','at'),
    deliveries:rows('签收原始记录','delivery_receipts','at'),
    failures:rows('到期异常原始记录','fulfillment_failures','at'),
  };}
  function createDataset(day=AS_OF){
    if(day<START||day>AS_OF)throw new Error('经营数据覆盖 '+START+' 至 '+AS_OF);
    if(cache.has(day))return cache.get(day);
    const asOf=stamp(day),all=docs();
    const queryEvidence=[...catalogQueries,...documentQueries];
    const balances=new Map(read('快照日批次结存','inventory_lots','SELECT * FROM inventory_lots WHERE snapshot_date=?',[day],queryEvidence).map(r=>[r.id,r]));
    const receipts=all.receipts.filter(r=>r.createdAt<=asOf).map(r=>({
      ...r,arrivedAt:r.arrivedAt&&r.arrivedAt<=asOf?r.arrivedAt:null,
      availableAt:r.availableAt&&r.availableAt<=asOf?r.availableAt:null,
      revisions:r.revisions.filter(v=>v.at<=asOf),
    }));
    const value={day,asOf,queryEvidence,orders:all.orders.filter(o=>o.orderedAt<=asOf).map(o=>({...o,status:o.cancelledAt&&o.cancelledAt>asOf?'有效':o.status,
      cancelledAt:o.cancelledAt&&o.cancelledAt<=asOf?o.cancelledAt:null})),
      receipts,lots:receipts.filter(r=>balances.has(r.id)).map(r=>({...r,balance:balances.get(r.id).physical_balance,frozen:balances.get(r.id).frozen})),
      shipments:all.shipments.filter(s=>s.at<=asOf),allocations:all.allocations.filter(s=>s.at<=asOf),deliveries:all.deliveries.filter(s=>s.at<=asOf),failures:all.failures.filter(f=>f.at<=asOf)};
    cache.set(day,value);if(cache.size>5)cache.delete(cache.keys().next().value);
    return value;
  }
  const salesRecords=(day=AS_OF,start=START,region=null,sku=null,category=null,capture=null)=>{
    const conditions=['date BETWEEN ? AND ?'],args=[start,day];
    if(region&&region!=='全部区域'){conditions.push('region=?');args.push(region);}
    if(sku){conditions.push('product_id=?');args.push(sku);}
    if(category){conditions.push('product_id IN (SELECT id FROM dim_product WHERE product_line=?)');args.push(category);}
    const stmt=db.prepare('SELECT id,date,region,product_id AS sku,qty,sales_amount_cents,net_revenue_cents,business_cost_cents,financial_cost_cents,order_id AS orderId,shipment_id AS shipmentId,customer_id AS customerId,warehouse_id AS warehouseId,type FROM fact_sales WHERE '+conditions.join(' AND ')+' ORDER BY date,id');
    const rows=stmt.all(...args);capture?.({label:'两期销售与成本取数',sql:stmt.sourceSQL,tables:category?['fact_sales','dim_product']:['fact_sales'],parameterSets:[args]});return rows;
  };
  function stockValue(day,region,sku,capture){
    const conditions=['date=?'],args=[day];
    if(region&&region!=='全部区域'){conditions.push('region=?');args.push(region);}
    if(sku){conditions.push('product_id=?');args.push(sku);}
    const stmt=db.prepare('SELECT SUM(amount_cents)/100.0 AS value FROM daily_stock WHERE '+conditions.join(' AND '));
    const {value}=stmt.get(...args);
    capture?.({label:'每日库存金额',sql:stmt.sourceSQL,tables:['daily_stock'],parameterSets:[args]});
    return value;
  }
  const metadata=Object.fromEntries(db.prepare('SELECT * FROM metadata').all().map(r=>[r.key,r.value]));
  function deadlineFailures(f,sku,warehouseId){
    const params=[f.start,f.end],filters=[];
    if(f.region&&f.region!=='全部区域'){filters.push('w.region=?');params.push(f.region);}
    if(warehouseId){filters.push('w.id=?');params.push(warehouseId);}
    if(sku){filters.push('EXISTS (SELECT 1 FROM order_lines ol WHERE ol.order_id=o.id AND ol.product_id=?)');params.push(sku);}
    const stmt=db.prepare(`SELECT f.body FROM fulfillment_failures f JOIN orders o ON o.id=f.order_id
JOIN dim_warehouse w ON w.id=o.warehouse_id JOIN order_lines l ON l.order_id=o.id AND l.id=json_extract(f.body,'$.orderLineId')
WHERE substr(f.at,1,10) BETWEEN ? AND ? AND f.at=json_extract(o.body,'$.dueAt')
AND w.id=json_extract(f.body,'$.warehouseId') AND l.product_id=json_extract(f.body,'$.sku')`+
      (filters.length?' AND '+filters.join(' AND '):'')+' ORDER BY f.at,f.id');
    return {records:decode(stmt.all(...params)),queryEvidence:{label:'到期异常记录及对应订单行',tables:['fulfillment_failures','orders','order_lines','dim_warehouse'],sql:stmt.sourceSQL,parameterSets:[params]}};
  }
  const result={warehouse:warehouseIdentity(db),products,warehouses,customers,createDataset,salesRecords,stockValue,
    inventoryGaps:(day,filters,evidence)=>inventoryGaps(db,day,filters,evidence),
    deadlineFailures,orderRecords:scope=>readOrderRecords(db,scope),marginDocuments:(scope,prev)=>marginDocuments(db,scope,prev),metadata,close(){db.close();cache.clear();repositories.delete(path);}};
  repositories.set(path,result);return result;
}
export const {products,warehouses,customers,createDataset,salesRecords,stockValue,metadata}=repository();
export const product=id=>products.find(p=>p.id===id);
export const warehouse=id=>warehouses.find(w=>w.id===id)?.name;
export const customer=id=>customers.find(c=>c.id===id);
