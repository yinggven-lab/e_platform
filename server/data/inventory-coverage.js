import {stamp} from '../../shared/dates.js';

// Lot snapshots are sparse: a depleted lot disappears. A catalogue row alone
// is not stock evidence. For absent SKU/warehouse pairs a reconciled movement
// balance can establish zero; no movements, or a positive balance, cannot.
export function inventoryGaps(db,day,{skus,product,product_line,region,warehouse}={},evidence=[]) {
  const filters=["json_extract(p.body,'$.launchedAt')<=?"],params=[day];
  if(skus){filters.push('p.id IN (SELECT value FROM json_each(?))');params.push(JSON.stringify(skus));}
  for(const [column,value] of [['p.id',product],['p.product_line',product_line],['w.region',region==='全部区域'?null:region],['w.id',warehouse]]){
    if(value){filters.push(column+'=?');params.push(value);}
  }
  const absent=db.prepare(`SELECT p.id sku,p.name,w.id warehouseId,w.name warehouse,COUNT(i.id) stockRows,
    EXISTS(SELECT 1 FROM inventory_lots WHERE snapshot_date=? AND warehouse_id=w.id) warehouseCovered
    FROM dim_product p CROSS JOIN dim_warehouse w
    LEFT JOIN inventory_lots i ON i.snapshot_date=? AND i.warehouse_id=w.id AND i.product_id=p.id
    WHERE ${filters.join(' AND ')} GROUP BY p.id,w.id
    HAVING COUNT(i.id)=0 OR COUNT(i.balance)<COUNT(i.id) OR COUNT(i.physical_balance)<COUNT(i.id) OR COUNT(i.frozen)<COUNT(i.id)
    ORDER BY p.id,w.id`);
  const args=[day,day,...params],pairs=absent.all(...args);
  evidence.push({label:'所选商品与仓库的快照覆盖',tables:['dim_product','dim_warehouse','inventory_lots'],sql:absent.sourceSQL,parameterSets:[args]});
  if(!pairs.length)return [];
  const balance=db.prepare(`SELECT CASE WHEN count(e.qty)=count(*) THEN sum(e.qty) END physical
    FROM receipts r JOIN stock_events e ON e.lot_id=r.id
    WHERE r.product_id=? AND r.warehouse_id=? AND e.at<=? AND e.kind IN ('入库','出库','报废')`);
  const parameterSets=[];
  const gaps=pairs.filter(p=>{
    if(!p.warehouseCovered||p.stockRows)return true;
    const args=[p.sku,p.warehouseId,stamp(day)];parameterSets.push(args);
    return balance.get(...args).physical!==0;
  });
  if(parameterSets.length)evidence.push({label:'无批次结存时复核收发流水',tables:['receipts','stock_events'],sql:balance.sourceSQL,parameterSets});
  return gaps;
}

export function inventoryGapText(day,gaps) {
  const byWarehouse=new Map();
  for(const g of gaps){
    if(!g.warehouseCovered){byWarehouse.set(g.warehouse,null);continue;}
    if(!byWarehouse.has(g.warehouse))byWarehouse.set(g.warehouse,[]);
    byWarehouse.get(g.warehouse)?.push(g.name);
  }
  return day+' 的'+[...byWarehouse].map(([w,names])=>w+'缺少'+(names?names.join('、')+'的完整':'')+'库存快照').join('；')+'，无法核实所选范围的完整数量。';
}
