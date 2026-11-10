import {methodsForMetrics} from '../../shared/calculation-methods.js';
import {validPlan} from '../ask/plan.js';
import {literalScope} from './request-coverage.js';

// A continuation addresses a previously executed task. The full JSON draft is
// a transport format; leaving a field blank is not an instruction to reset it.
export function inheritQueryConditions(task,previous) {
  const prior=previous?.task;
  if(!['SUCCESS','NO_DATA','NEEDS_INPUT'].includes(previous?.status)||task.goal!=='metric_query'||
    prior?.goal!==task.goal||prior.taskId!==task.taskId||task.bindings.length)return;
  const plan=task.calls[0]?.input.plan,old=prior.calls[0]?.input.plan;
  if(!validPlan(plan)||!validPlan(old)||old.domain&&plan.domain!==old.domain)return;
  const text=task.request,scope=literalScope(text),root='calls.0.input.plan.';
  const reset=/(?:恢复|还原|回到|改回|重置|采用|按|用)(?:系统)?默认/u.test(text);
  const resetTime=reset&&/(?:日期|时间|期间)/u.test(text);
  const clear=(dimension)=>new RegExp('(?:全部|所有|不限|去掉|取消|清除|不分)(?:的)?(?:'+dimension+')|(?:'+dimension+')(?:不限|不限制)','u').test(text);
  function retain(target,key,before,path,edited) {
    if(edited||before==null||Array.isArray(before)&&!before.length)return;
    const field=root+path;
    const sources=task.evidence.filter(e=>e.field===field||e.field.startsWith(field+'.'));
    // User edits, bound outputs and explicit references still go through
    // normal validation. Never upgrade an invalid reference into a valid one.
    if(sources.some(e=>e.source!=='default'&&(e.source!=='conversation'||e.taskId!==prior.taskId||e.field!==field)))return;
    target[key]=structuredClone(before);
    task.evidence=task.evidence.filter(e=>!sources.includes(e));
    task.evidence.push({field,source:'conversation',taskId:prior.taskId});
  }
  // Explicit scope removals and changes of grain (SKU vs category) are edits.
  // Keep the two analytical modes free to select their own metric and grouping.
  retain(plan,'metrics',old.metrics,'metrics',scope.metrics.length||!!plan.analysis&&plan.analysis.metric!==old.analysis?.metric);
  retain(plan,'dimensions',old.dimensions,'dimensions',scope.dimensions.length||!!plan.analysis||/不分组|合计|汇总到总数/.test(text));
  retain(plan,'time',old.time,'time',scope.time||resetTime);
  const entityChanged=scope.products.length||scope.lines.length||clear('商品|产品|品类|类目|产线');
  retain(plan.filters,'product',old.filters.product,'filters.product',entityChanged);
  retain(plan.filters,'product_line',old.filters.product_line,'filters.product_line',entityChanged);
  retain(plan.filters,'region',old.filters.region,'filters.region',scope.regions.length||scope.warehouses.length||clear('区域|地区')||/全国|各地区|各区域/.test(text));
  retain(plan.filters,'warehouse',old.filters.warehouse,'filters.warehouse',scope.warehouses.length||clear('仓库')||
    scope.regions.length&&plan.filters.region!==old.filters.region);
  for(const method of methodsForMetrics(plan.metrics)){
    const explicitlySelected=Object.values(method.options).some(o=>text.includes(o.label));
    retain(plan.methods,method.id,old.methods[method.id],'methods.'+method.id,explicitlySelected||reset&&(!resetTime||/成本|算法|口径/.test(text)));
  }
  if(scope.costs.length===1&&methodsForMetrics(plan.metrics).some(m=>m.id==='sales_cost')&&plan.methods.sales_cost!==scope.costs[0])
    return '本轮指定的成本口径与查询参数不一致，请确认成本口径。';
}
