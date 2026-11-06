import { calculationMethods } from './calculation-methods.js';
import { recordLabels } from './metrics.js';
import { catalogTables } from './data-profile.js';

const catalogIds = new Map(Object.entries(catalogTables).map(([catalogId,table])=>[table,catalogId]));
const optionLabels = new Set(Object.values(calculationMethods).flatMap(m=>Object.values(m.options).map(o=>o.label)));

// The business workflows store the exact identifiers requested, including
// rows with no match. A match count describes a result, never its scope.
export function workflowScope(answer) {
  if(answer.source !== 'operations')return '';
  if(answer.orders?.length)return ['截至 '+answer.asOf,'订单 '+answer.orders.map(o=>o.orderId).join('、')].join(' · ');
  if(answer.products?.length){
    const place = answer.warehouseId ? answer.products.find(p=>p.warehouses?.length)?.warehouses[0].warehouse || answer.warehouseId : answer.region || '全部区域';
    return ['库存快照 '+answer.asOf,place,answer.products.map(p=>p.name || p.sku).join('、')].join(' · ');
  }
  return '';
}

export function answerProvenance(answer) {
  // Only use selections frozen with this answer. Current workspace defaults
  // must not be applied to an old query.
  const selections = new Map();
  for(const definition of answer.definitions || []){
    for(const method of definition.selectedMethods || []){
      selections.set(method.label,{label:method.label,definition:method.definition || ''});
    }
  }
  const parts = (answer.scope || '').split(' · ').filter(part=>{
    if(!optionLabels.has(part))return part && part !== '共用经营数据';
    if(!selections.has(part))selections.set(part,{label:part,definition:''});
    return false;
  });
  const tableIds = new Set([...(answer.tables || []),...(answer.queryEvidence || []).flatMap(q=>q.tables || [])]);
  const tables = [...tableIds].map(id=>({id,label:recordLabels[id] || id,catalogId:catalogIds.get(id) || null}));
  return {scope:workflowScope(answer) || parts.join(' · '),methods:[...selections.values()],warehouse:answer.warehouse || null,tables};
}
