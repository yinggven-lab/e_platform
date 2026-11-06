// Engineering fixtures use independent source SQL, never model replies as expected values.
import { copyFileSync, existsSync } from 'node:fs';
import { operationsPath } from './paths.js';
import { openWarehouse } from './database.js';
export function copyWarehouseFixture(path) {
  if(existsSync(path))throw new Error('不覆盖已有数据');
  copyFileSync(operationsPath,path);
}
export function sourceScalar(sql,...args) {
  const db=openWarehouse();
  try{return Object.values(db.prepare(sql).get(...args))[0];}finally{db.close();}
}
export function salesAmount(region=null,sku=null) {
  return sourceScalar("SELECT SUM(sales_amount_cents)/100.0 FROM fact_sales WHERE date BETWEEN '2026-09-01' AND '2026-09-30' AND (? IS NULL OR region=?) AND (? IS NULL OR product_id=?)",region,region,sku,sku);
}
