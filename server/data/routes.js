import { buildDashboard, metricRows, metricTrend, financialAnalysis, inventoryAnalysis } from '../analytics/dashboard.js';
import { riskCard } from '../analytics/responses.js';
import { pendingQty, sum } from '../analytics/model.js';
import { repository } from './repository.js';
import { validFilters, metricTopic } from '../../shared/dashboard-config.js';
import { AS_OF } from '../../shared/dates.js';
import { runtimeStore } from '../ask/runtime-store.js';
import { workspacePolicy, checkAccess, metricGroup } from '../ask/policy.js';
import { registerCatalogRoutes } from './catalog.js';
import { resolveMethods } from '../../shared/calculation-methods.js';
import { registerDemoOrderRoutes } from './demo-orders.js';
import { businessDefaults } from '../ask/default-settings.js';

const publicValue=value=>JSON.parse(JSON.stringify(value,function(key,value){
  if(key==='cost'&&('averageStock' in this||'gross_profit' in this))return value;
  return ['cost','price','financial_cost_cents','business_cost_cents'].includes(key)?undefined:value;
}));
export function registerDataRoutes(app,{store=runtimeStore(),database}={}){
  registerCatalogRoutes(app,{store,database});
  registerDemoOrderRoutes(app,{store,database});
  const route=fn=>(req,res)=>{try{res.json(fn(req));}catch(e){res.status(e.status||400).json({error:e.status===403||e.message?.includes('请选择')?e.message:'数据暂时无法读取，请重试。'});}};
  const scope=req=>{
    const {filters,metric,range}=req.body||{};
    if(!validFilters(filters)||!metricTopic(metric)||range&&!validFilters({...filters,...range}))throw new Error('请选择有效的指标、日期和区域。');
    checkAccess(workspacePolicy(store),[metric],filters.region==='全部区域'?null:filters.region,req.body.warehouseId);
    if(range?.region&&range.region!==filters.region)throw new Error('请选择相同区域的明细。');
    return {filters,metric,range,methods:resolveMethods(['gross_margin','gross_profit'],req.body.methods,businessDefaults(store).values)};
  };
  const visibleCatalog=()=>{
  const source=repository(database);
  const {products,warehouses,customers,metadata}=source;
  const catalog={dataVersion:metadata.version,from:metadata.from,asOf:metadata.as_of,isDemo:true,products:products.map(({id,name,category,tradeCategory,specification,unit,saleUnit,unitsPerBox})=>({id,name,category,tradeCategory,specification,unit,saleUnit,unitsPerBox})),warehouses,customers};

    const policy=workspacePolicy(store),visibleWarehouses=warehouses.filter(w=>!policy.regions||policy.regions.includes(w.region));
    return {...catalog,warehouses:visibleWarehouses,customers:customers.filter(c=>visibleWarehouses.some(w=>w.id===c.warehouseId)),policy,defaults:businessDefaults(store)};
  };
  app.get('/api/data/catalog',route(visibleCatalog));
  app.post('/api/analytics/dashboard',route(req=>{
    const source=repository(database);
    const {filters,metric,range,methods}=scope(req),v=buildDashboard(filters,methods,source);
    const view={filters:v.filters,cards:v.cards,asOf:v.asOf,finance:{groups:v.finance.groups},fulfillment:{current:{rate:v.fulfillment.current.rate},previous:v.fulfillment.previous?{rate:v.fulfillment.previous.rate}:null,attribution:v.fulfillment.attribution.map(g=>({...g,current:g.current.map(o=>({id:o.id})),previous:g.previous.map(o=>({id:o.id}))}))},inventory:{abc:{version:v.inventory.abc.version},shortages:v.inventory.shortages}};
    const policy=workspacePolicy(store);
    view.methods=v.methods;
    view.cards=view.cards.filter(c=>policy.groups.includes(metricGroup(c.id)));
    if(!policy.groups.includes('finance'))delete view.finance;
    if(!policy.groups.includes('fulfillment'))delete view.fulfillment;
    if(!policy.groups.includes('inventory'))delete view.inventory;
    return publicValue({view,catalog:visibleCatalog(),trend:metricTrend(v,metric,source),rows:metricRows(v,metric,range,source)});
  }));
  app.post('/api/analytics/detail',route(req=>{
    const source=repository(database),{products,warehouses,createDataset}=source;
    const {filters,metric,range,methods}=scope(req),f=range?{...filters,...range}:filters,{sku,warehouseId,orderId}=req.body;
    if(sku&&!products.some(p=>p.id===sku)||warehouseId&&!warehouses.some(w=>w.id===warehouseId))throw new Error('请选择有效的商品或仓库。');
    if(orderId){
      const d=createDataset(f.end),order=d.orders.find(o=>o.id===orderId);
      if(!order||filters.region!=='全部区域'&&warehouses.find(w=>w.id===order.warehouseId)?.region!==filters.region)throw new Error('请选择当前范围内的订单。');
      return publicValue({order,pending:sum(order.lines,l=>pendingQty(d,order,l)),failures:d.failures.filter(r=>r.orderId===orderId),shipments:d.shipments.filter(r=>r.orderId===orderId)});
    }
    if(metricTopic(metric)==='finance')return publicValue({finance:financialAnalysis(f,sku,methods,null,source)});
    const context={kind:'dashboard',metric,filters:f,sku,warehouseId,snapshotDate:f.end};
    return {inventory:inventoryAnalysis(context.snapshotDate,f.region,sku,source).rows.filter(r=>!warehouseId||r.warehouseId===warehouseId).map(r=>({id:r.id,warehouseId:r.warehouseId,onHand:r.onHand,card:r.risk?riskCard(r,context):null}))};
  }));
}
