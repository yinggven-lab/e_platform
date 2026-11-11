import Ajv from 'ajv';
import {operationContracts} from '../../contracts/business-operations.js';
import {supplyLabels} from '../../shared/supply-quantities.js';
import {ToolError} from '../tools/errors.js';
import {warehouses} from '../ask/catalog.js';

const valid=new Ajv({strict:true}).compile(operationContracts.product_supply.result);
const keys=Object.keys(supplyLabels);
const amounts=row=>Object.fromEntries(keys.map(k=>[k,row[k]]));
export function supplyResult(facts,input,warehouseCatalog=warehouses) {
  const reject=()=>{throw new ToolError('CHECK_FAILED','商品供给结果与查询范围或数量核对不一致。');};
  if(facts.asOf!==input.asOf||facts.region!==input.region||facts.warehouseId!==input.warehouseId||
    !Array.isArray(facts.products)||facts.products.length!==input.skuCodes.length||!facts.queryEvidence?.length||
    facts.queryEvidence.some(e=>!e.sql?.trim()||!e.parameterSets?.length)||
    !facts.checks?.length||facts.checks.some(c=>!c.passed))reject();
  const scope=warehouseCatalog.filter(w=>(!input.region||w.region===input.region)&&(!input.warehouseId||w.id===input.warehouseId));
  const products=facts.products.map((p,i)=>{
    if(p.sku!==input.skuCodes[i]||!facts.queryEvidence.some(e=>e.tables.includes('dim_product')&&e.parameterSets.some(([sku,day])=>sku===p.sku&&day===input.asOf)))reject();
    if(p.status==='not_found')return {sku:p.sku,status:p.status};
    const missing=p.status==='incomplete'?p.missingWarehouses:[];
    if(!Array.isArray(missing)||!Array.isArray(p.warehouses)||missing.some(id=>!scope.some(w=>w.id===id)))reject();
    const rows=p.warehouses.map(w=>({warehouseId:w.warehouseId,region:w.region,...amounts(w)}));
    if(new Set(rows.map(w=>w.warehouseId)).size!==rows.length||scope.some(s=>!missing.includes(s.id)&&!rows.some(w=>w.warehouseId===s.id))||
      rows.some(w=>!scope.some(s=>s.id===w.warehouseId&&s.region===w.region)||!missing.includes(w.warehouseId)&&keys.some(k=>w[k]==null)||
        w.reserved!=null&&(w.reserved>w.onHand||w.unreserved==null||Math.abs(w.onHand-w.reserved-w.unreserved)>1e-8)||
        w.onHand>w.physical-w.frozen))reject();
    if(p.status==='incomplete')return {sku:p.sku,name:p.name,unit:p.unit,status:p.status,warehouses:rows,missingWarehouses:missing};
    if(!p.totals||keys.some(k=>Math.abs(p.totals[k]-rows.reduce((n,w)=>n+w[k],0))>1e-8))reject();
    return {sku:p.sku,status:p.status,name:p.name,unit:p.unit,warehouses:rows,totals:amounts(p.totals)};
  });
  const result={asOf:facts.asOf,region:facts.region,warehouseId:facts.warehouseId,products,
    evidenceRefs:facts.queryEvidence.map((_,i)=>'#/queryEvidence/'+i)};
  if(!valid(result))reject();
  return result;
}
