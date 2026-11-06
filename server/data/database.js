import { DatabaseSync } from 'node:sqlite';
import { BusinessDatabase } from './sql-observation.js';
import { mkdirSync, existsSync, rmSync, renameSync, readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { products, warehouses, customers, suppliers, generateDataset } from './demo.js';
import { AS_OF, START, stamp } from '../../shared/dates.js';
import { operationsPath, DATA_VERSION, SCHEMA_VERSION } from './paths.js';
import { DATA_PROFILE } from '../../shared/data-profile.js';

export function seedDatabase(path=operationsPath, onProgress=()=>{}) {
  if(existsSync(path))throw new Error('数据文件已存在，不覆盖已有数据。');
  mkdirSync(dirname(path),{recursive:true});
  const temporary=path+'.'+randomUUID()+'.tmp',db=new DatabaseSync(temporary);
  try {
    db.exec('PRAGMA foreign_keys=ON; BEGIN; PRAGMA defer_foreign_keys=ON;');
    db.exec([
      'CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL)',
      'CREATE TABLE dim_product (id TEXT PRIMARY KEY,name TEXT NOT NULL,product_line TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE dim_warehouse (id TEXT PRIMARY KEY,name TEXT NOT NULL,region TEXT NOT NULL)',
      'CREATE TABLE customers (id TEXT PRIMARY KEY,name TEXT NOT NULL,warehouse_id TEXT REFERENCES dim_warehouse(id),body TEXT NOT NULL)',
      'CREATE TABLE suppliers (id TEXT PRIMARY KEY,body TEXT NOT NULL)',
      'CREATE TABLE pricing_agreements (id TEXT PRIMARY KEY,body TEXT NOT NULL)',
      'CREATE TABLE purchase_plans (id TEXT PRIMARY KEY,body TEXT NOT NULL)',
      'CREATE TABLE orders (id TEXT PRIMARY KEY,customer_id TEXT REFERENCES customers(id),warehouse_id TEXT REFERENCES dim_warehouse(id),ordered_at TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE order_lines (id TEXT PRIMARY KEY,order_id TEXT REFERENCES orders(id),product_id TEXT REFERENCES dim_product(id),qty REAL CHECK(qty>0),price_cents INTEGER,pricing_reference_id TEXT REFERENCES pricing_agreements(id),body TEXT NOT NULL)',
      'CREATE TABLE receipts (id TEXT PRIMARY KEY,product_id TEXT REFERENCES dim_product(id),warehouse_id TEXT REFERENCES dim_warehouse(id),created_at TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE cost_documents (id TEXT PRIMARY KEY,lot_id TEXT REFERENCES receipts(id),supplier_id TEXT REFERENCES suppliers(id),unit_cost_cents INTEGER NOT NULL,recorded_at TEXT NOT NULL)',
      'CREATE TABLE shipments (id TEXT PRIMARY KEY,order_id TEXT REFERENCES orders(id),product_id TEXT REFERENCES dim_product(id),lot_id TEXT REFERENCES receipts(id),at TEXT NOT NULL,qty REAL CHECK(qty>0),body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE allocations (id TEXT PRIMARY KEY,order_id TEXT REFERENCES orders(id),order_line_id TEXT REFERENCES order_lines(id),lot_id TEXT REFERENCES receipts(id),at TEXT NOT NULL,qty REAL CHECK(qty>0),body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE delivery_receipts (id TEXT PRIMARY KEY,shipment_id TEXT UNIQUE REFERENCES shipments(id),at TEXT NOT NULL,qty REAL CHECK(qty>0),body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE fulfillment_failures (id INTEGER PRIMARY KEY,order_id TEXT REFERENCES orders(id),at TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)))',
      'CREATE TABLE stock_events (id TEXT PRIMARY KEY,lot_id TEXT REFERENCES receipts(id),at TEXT NOT NULL,kind TEXT NOT NULL,qty REAL,body TEXT NOT NULL)',
      'CREATE TABLE fact_sales (id TEXT PRIMARY KEY,date TEXT,region TEXT,product_id TEXT REFERENCES dim_product(id),qty REAL,sales_amount_cents INTEGER,net_revenue_cents INTEGER,business_cost_cents INTEGER,financial_cost_cents INTEGER,is_demo INTEGER CHECK(is_demo=1),order_id TEXT REFERENCES orders(id),shipment_id TEXT REFERENCES shipments(id),customer_id TEXT REFERENCES customers(id),warehouse_id TEXT REFERENCES dim_warehouse(id),type TEXT)',
      'CREATE TABLE sales_links (sale_id TEXT PRIMARY KEY REFERENCES fact_sales(id),order_line_id TEXT REFERENCES order_lines(id),lot_id TEXT REFERENCES receipts(id),pricing_reference_id TEXT REFERENCES pricing_agreements(id),cost_document_id TEXT,channel TEXT,original_sale_id TEXT REFERENCES fact_sales(id))',
      'CREATE TABLE sales_adjustments (id TEXT PRIMARY KEY,original_sale_id TEXT REFERENCES fact_sales(id),body TEXT NOT NULL)',
      'CREATE TABLE expense_entries (id TEXT PRIMARY KEY,month TEXT,region TEXT,product_line TEXT,category TEXT,amount_cents INTEGER CHECK(amount_cents>=0),description TEXT,is_demo INTEGER CHECK(is_demo=1))',
      'CREATE TABLE inventory_lots (id TEXT REFERENCES receipts(id),snapshot_date TEXT,product_id TEXT REFERENCES dim_product(id),warehouse_id TEXT REFERENCES dim_warehouse(id),balance REAL CHECK(balance>=0),physical_balance REAL CHECK(physical_balance>=0),frozen REAL CHECK(frozen>=0 AND frozen<=physical_balance),expires_at TEXT,is_demo INTEGER CHECK(is_demo=1),PRIMARY KEY(id,snapshot_date),CHECK(balance<=physical_balance-frozen))',
      'CREATE TABLE inbound_plans (id TEXT REFERENCES receipts(id),snapshot_date TEXT,product_id TEXT REFERENCES dim_product(id),warehouse_id TEXT REFERENCES dim_warehouse(id),qty REAL CHECK(qty>=0),available_at TEXT,is_demo INTEGER CHECK(is_demo=1),PRIMARY KEY(id,snapshot_date))',
      'CREATE TABLE daily_stock (date TEXT,region TEXT,product_id TEXT,amount_cents INTEGER,PRIMARY KEY(date,region,product_id))',
      'CREATE TABLE coverage (source TEXT PRIMARY KEY,start TEXT,end TEXT,status TEXT,recorded_at TEXT,note TEXT)',
      'CREATE INDEX sales_scope ON fact_sales(date,region,product_id)',
      'CREATE INDEX inventory_scope ON inventory_lots(snapshot_date,warehouse_id,product_id)',
      'CREATE INDEX inbound_scope ON inbound_plans(snapshot_date,warehouse_id,product_id)',
      'CREATE INDEX orders_date ON orders(ordered_at)',
      'CREATE INDEX shipments_date ON shipments(at)',
      'CREATE INDEX shipments_order ON shipments(order_id,at)',
      'CREATE INDEX allocations_order ON allocations(order_id,at)',
      'CREATE INDEX allocations_line ON allocations(order_line_id,at)',
      'CREATE INDEX allocations_lot ON allocations(lot_id,at)',
      "CREATE UNIQUE INDEX shipment_allocation ON shipments(json_extract(body,'$.allocationId'))",
      "CREATE INDEX shipments_line ON shipments(json_extract(body,'$.orderLineId'))",
      'CREATE INDEX events_lot ON stock_events(lot_id,at)',
      'CREATE INDEX lines_order ON order_lines(order_id)',
      'CREATE INDEX links_original ON sales_links(original_sale_id)',
      'CREATE INDEX adjustments_original ON sales_adjustments(original_sale_id)',
      'CREATE INDEX links_line ON sales_links(order_line_id)',
      'CREATE INDEX sales_shipment ON fact_sales(shipment_id)',
      'CREATE INDEX shipment_lot ON shipments(lot_id)',
      'CREATE VIEW fact_finance AS WITH revenue AS (SELECT substr(s.date,1,7) month,s.region,p.product_line,SUM(s.net_revenue_cents) revenue_cents FROM fact_sales s JOIN dim_product p ON p.id=s.product_id GROUP BY 1,2,3),expenses AS (SELECT month,region,product_line,SUM(amount_cents) expense_cents FROM expense_entries GROUP BY 1,2,3),scopes AS (SELECT month,region,product_line FROM revenue UNION SELECT month,region,product_line FROM expenses) SELECT k.month,k.region,k.product_line,COALESCE(r.revenue_cents,0) revenue_cents,COALESCE(e.expense_cents,0) expense_cents,1 is_demo FROM scopes k LEFT JOIN revenue r USING(month,region,product_line) LEFT JOIN expenses e USING(month,region,product_line)',
    ].join(';\n'));
    const insert=(table,n)=>db.prepare('INSERT INTO '+table+' VALUES ('+Array(n).fill('?').join(',')+')');
    const p=insert('dim_product',4),w=insert('dim_warehouse',3),c=insert('customers',4);
    products.forEach(r=>p.run(r.id,r.name,r.category,JSON.stringify(r)));
    warehouses.forEach(r=>w.run(r.id,r.name,r.region));
    customers.forEach(r=>c.run(r.id,r.name,r.warehouseId,JSON.stringify(r)));
    const sup=insert('suppliers',2);suppliers.forEach(r=>sup.run(r.id,JSON.stringify(r)));
    const lot=insert('inventory_lots',9),incoming=insert('inbound_plans',7);
    const data=generateDataset((day,lots,plans)=>{
      if(day.endsWith('-01'))onProgress(day);
      for(const l of lots)lot.run(l.id,day,l.sku,l.warehouseId,l.balance,l.physical,l.frozen,l.expiresAt,1);
      for(const l of plans)incoming.run(l.id,day,l.sku,l.warehouseId,l.qty,l.availableAt,1);
    });
    onProgress('单据');
    for(const [table,rows] of [['pricing_agreements',data.agreements],['purchase_plans',data.plans]]){const s=insert(table,2);for(const v of rows)s.run(v.id,JSON.stringify(v.revisions?{...v,revisions:v.revisions.filter(x=>x.at<=stamp(AS_OF))}:v));}
    const o=insert('orders',5),ol=insert('order_lines',7),r=insert('receipts',5),s=insert('shipments',7),fail=insert('fulfillment_failures',4),ev=insert('stock_events',6);
    for(const v of data.orders){o.run(v.id,v.customerId,v.warehouseId,v.orderedAt,JSON.stringify(v));for(const l of v.lines)ol.run(l.id,v.id,l.sku,l.qty,Math.round(l.price*100),l.priceAgreementId,JSON.stringify(l));}
    for(const v of data.receipts){const {balance:_balance,frozen:_frozen,reserved:_reserved,quarantine:_quarantine,...body}=v;r.run(v.id,v.sku,v.warehouseId,v.createdAt,JSON.stringify({...body,arrivedAt:v.arrivedAt<=stamp(AS_OF)?v.arrivedAt:null,availableAt:v.availableAt<=stamp(AS_OF)?v.availableAt:null,revisions:v.revisions.filter(x=>x.at<=stamp(AS_OF))}));}
    const cost=insert('cost_documents',5);
    for(const v of data.receipts)cost.run(v.costDocumentId,v.id,v.supplierId,Math.round(v.cost*100),v.createdAt);
    for(const v of data.shipments)s.run(v.id,v.orderId,v.sku,v.lotId,v.at,v.qty,JSON.stringify(v));
    const allocation=insert('allocations',7),delivery=insert('delivery_receipts',5);
    for(const v of data.allocations)allocation.run(v.id,v.orderId,v.orderLineId,v.lotId,v.at,v.qty,JSON.stringify(v));
    for(const v of data.deliveries)delivery.run(v.id,v.shipmentId,v.at,v.qty,JSON.stringify(v));
    data.failures.forEach((v,i)=>fail.run(i+1,v.orderId,v.at,JSON.stringify(v)));
    for(const v of data.events)ev.run(v.id,v.lotId,v.at,v.kind,v.qty,JSON.stringify(v));
    const orderMap=new Map(data.orders.map(v=>[v.id,v])),lotMap=new Map(data.receipts.map(v=>[v.id,v])),shipmentMap=new Map(data.shipments.map(v=>[v.id,v]));
    const sale=insert('fact_sales',15),link=insert('sales_links',7),ledger=new Map();
    for(const v of data.shipments){
      const order=orderMap.get(v.orderId),line=order.lines.find(l=>l.id===v.orderLineId),product=products.find(p=>p.id===v.sku),batch=lotMap.get(v.lotId);
      const gross=Math.round(v.qty*Math.round(line.price*100)),net=Math.round(gross/(1+product.taxRate)),id='SALE-'+v.id;
      const row=[id,v.at.slice(0,10),order.salesRegion,v.sku,v.qty,gross,net,Math.round(Math.round(line.standardCost*100)*v.qty),Math.round(Math.round(batch.cost*100)*v.qty),1,order.id,v.id,order.customerId,v.warehouseId,'发货确认'];
      sale.run(...row);ledger.set(v.id,row);link.run(id,line.id,batch.id,line.priceAgreementId,batch.costDocumentId,order.channel,null);
    }
    const adjust=insert('sales_adjustments',3);
    for(const a of data.adjustments){
      const original=ledger.get(a.shipmentId),order=orderMap.get(original[10]),line=order.lines.find(l=>l.id===a.orderLineId),batch=lotMap.get(shipmentMap.get(a.shipmentId).lotId);
      const net=Math.round(a.amountCents/1.13);
      sale.run(a.id,a.at.slice(0,10),original[2],original[3],0,-a.amountCents,-net,0,0,1,...original.slice(10,14),'售后折让');
      adjust.run(a.id,original[0],JSON.stringify({...a,originalSaleId:original[0],netRevenueCents:-net}));
      link.run(a.id,line.id,batch.id,line.priceAgreementId,batch.costDocumentId,order.channel,original[0]);
    }
    onProgress('费用与校验');
    const expense=insert('expense_entries',8),lines=[...new Set(products.map(p=>p.category))];
    for(let month=START.slice(0,7);month<=AS_OF.slice(0,7);){
      for(const [ri,region] of DATA_PROFILE.regions.entries())for(const [i,line] of lines.entries())for(const [j,category] of ['销售费用','仓配费用','管理费用'].entries()){
        const amount=Math.round((3500+ri*700+i*210+j*500)*(1+(+month.slice(5)%4)*0.07)*100);
        expense.run('EXP-'+month+'-'+ri+'-'+i+'-'+j,month,region,line,category,amount,month+' '+line+category+'独立凭证',1);
      }
      const d=new Date(month+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);month=d.toISOString().slice(0,7);
    }
    db.exec("INSERT INTO daily_stock SELECT i.snapshot_date,w.region,i.product_id,CAST(ROUND(SUM(i.physical_balance*json_extract(r.body,'$.cost')*100)) AS INTEGER) FROM inventory_lots i JOIN receipts r ON r.id=i.id JOIN dim_warehouse w ON w.id=i.warehouse_id GROUP BY 1,2,3");
    const cover=insert('coverage',6);for(const source of ['销售','成本','库存','出库','补货','费用'])cover.run(source,START,AS_OF,'complete',stamp(AS_OF),'固定演示数据；当日之后仅有已知计划，无未来实际结果');
    const meta=insert('metadata',2);
    for(const [key,value] of Object.entries({is_demo:'true',version:DATA_VERSION,schema:String(SCHEMA_VERSION),seed:String(DATA_PROFILE.seed),as_of:AS_OF,from:START,
      description:'全量虚构的B2B烘焙原料经营数据；单据、出库、成本与库存共用同一事实链。'}))meta.run(key,value);
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('数据关联检查失败');
    db.exec('COMMIT; PRAGMA optimize;');db.close();renameSync(temporary,path);
  }catch(e){try{db.close();}catch{}if(existsSync(temporary))rmSync(temporary);throw e;}
}
export function openWarehouse(path=operationsPath){
  if(!existsSync(path))seedDatabase(path);
  const db=new BusinessDatabase(path,{readOnly:true,enableForeignKeyConstraints:true,allowExtension:false});db.exec('PRAGMA query_only=ON');
  if(db.prepare("SELECT value FROM metadata WHERE key='version'").get()?.value!==DATA_VERSION){db.close();throw new Error('经营数据版本不匹配，请重新生成并发布演示数据。');}
  return db;
}
export function warehouseDigest(db){
  const file=db.prepare('PRAGMA database_list').all().find(r=>r.name==='main').file;
  return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0,12);
}
export function warehouseIdentity(db) {
  return {label:'本机经营演示库',file:basename(db.location())};
}
