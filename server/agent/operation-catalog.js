import Ajv from 'ajv';
import {liveInputs} from '../../contracts/business-operations.js';
import {metrics,allowedDimensions} from '../ask/catalog.js';
import {metricGroup} from '../ask/policy.js';
import {ruleReferences} from '../ask/rule-knowledge.js';
import {businessSchema} from './plan-schema.js';

// Only registered, executable operations enter the planner. A business
// output has a name; its concrete tool and projection are server-owned.
export const recipes={
  explain_rule:{description:'通用业务规则与指标口径咨询（定义、适用条件、数量计算方法、能否操作、权限依据）。只读取当前制度原文；具体数量或经营原因另建查询任务。topic 保留这项原话。',tools:['retrieve_rules']},
  lookup_orders:{description:'按订单号查询订单、履约和商品行；未给编号可以补问。',tools:['query_orders'],groups:['fulfillment'],outputs:{orderIds:'orders.*.orderId',products:'orders.*.rows.*.sku',warehouses:'orders.*.warehouseId',regions:'orders.*.region',asOf:'asOf'}},
  product_supply:{description:'按商品、区域或仓库、单日快照查询数量。只问库存取 onHand、可售库存取 unreserved；泛问供给取 onHand、reserved、inTransit。',tools:['query_product_supply'],groups:['inventory'],outputs:{products:'products.*.sku',warehouses:'products.*.warehouses.*.warehouseId',regions:'products.*.warehouses.*.region',asOf:'asOf'}},
  summarize_metrics:{description:'同一业务域的已登记指标汇总、分组和前期整体比较。不能按每个类目的下降幅度排名。',tools:['retrieve_metrics','query_database'],outputs:{regions:'rows.*.region',products:'rows.*.sku'}},
  analyze_fulfillment:{description:'订单履约率、平均周期、超期订单，支持结果、变化、原因和异常订单明细。',tools:['retrieve_metrics','analyze_operations'],groups:['fulfillment']},
  analyze_inventory:{description:'供给缺口、覆盖、确认来货、周转、效期和呆滞风险。ABC 仅按区域总体计算，可筛商品，不能按单仓分类；库存风险按快照，周转按期间。',tools:['retrieve_metrics','analyze_operations'],groups:['inventory']},
  analyze_profitability:{description:'查看净收入、毛利额或毛利率的表现、贡献和已有明细。',tools:['retrieve_metrics','analyze_operations'],groups:['finance']},
  diagnose_margin:{description:'分析毛利变化原因和业务假设，查核可证实的贡献；支持地区、商品或类目，不支持单仓。',tools:['retrieve_metrics','query_database','explain_margin_change'],skills:['margin-diagnosis'],groups:['finance']},
  business_overview:{description:'按期间和地区扫描经营情况，综合销售、履约与供给，查找值得关注的问题。',tools:['retrieve_metrics','query_database','scan_business_signals'],skills:['business-overview'],groups:['finance','fulfillment','inventory']},
};
const ajv=new Ajv({strict:true,allErrors:true});
const schemas=new Map();
// Server-owned proposals still go through execution validation if a capability
// is restricted or disabled. Model proposals must fit the live catalogue.
export const knownProposal=ajv.compile(businessSchema(Object.entries(liveInputs).map(([id,args])=>({id,arguments:args}))));
export function operationCatalog(skills,tools,policy,ragConfig){
  const ids=Object.keys(recipes).filter(id=>{
    const r=recipes[id];
    return ['risk-check',...r.tools].every(k=>tools.some(t=>t.id===k&&t.enabled))&&
      (r.skills||[]).every(k=>skills.some(s=>s.id===k&&s.enabled&&s.availability.loadable&&s.requiredTools.every(t=>r.tools.includes(t)||t==='risk-check')&&r.tools.every(t=>s.allowedTools.includes(t))))&&
      (r.groups||[]).every(g=>policy.groups.includes(g));
  });
  const references=ids.includes('explain_rule')?ruleReferences(policy,ragConfig):{};
  const key=JSON.stringify([ids,[...policy.groups].sort(),references]);
  if(schemas.has(key))return schemas.get(key);
  const operations=ids.flatMap(id=>{
    const r=recipes[id],args=structuredClone(liveInputs[id]),p=args.properties;
    if(id==='explain_rule'){
      if(!Object.values(references).some(values=>Object.keys(values).length))delete p.reference;
      else p.reference={oneOf:Object.entries(references).filter(([,values])=>Object.keys(values).length)
        .map(([kind,values])=>({type:'object',additionalProperties:false,required:['kind','id'],
          properties:{kind:{const:kind},id:{enum:Object.keys(values)}}}))};
    }
    if(id==='summarize_metrics'){
      p.metrics.items.enum=p.metrics.items.enum.filter(k=>policy.groups.includes(metricGroup(k)));
      if(!p.metrics.items.enum.length)return [];
      p.groupBy.items.enum=[...new Set(p.metrics.items.enum.flatMap(k=>allowedDimensions[metrics[k].domain]||[]))];
    }
    if(id==='analyze_inventory'&&!policy.groups.includes('finance'))p.subject.enum=p.subject.enum.filter(v=>v!=='abc');
    return [{id,description:r.description,arguments:args,outputs:Object.keys(r.outputs||{})}];
  });
  const schema=businessSchema(operations),check=ajv.compile(schema);
  function validate(value){
    const ok=check(value);if(ok){validate.errors=null;return true;}
    // Ajv reports every oneOf branch. Repair only the operation actually chosen.
    validate.errors=check.errors.filter(e=>{const match=e.instancePath.match(/^\/understanding\/tasks\/(\d+)/),branch=e.schemaPath.match(/\/items\/oneOf\/(\d+)\//);if(!match||!branch)return e.keyword!=='oneOf';
      const op=value.understanding.tasks[Number(match[1])]?.operation,index=op===null?operations.length:operations.findIndex(o=>o.id===op);
      return index===Number(branch[1]);});
    if(!validate.errors.length)validate.errors=[{instancePath:'/understanding/tasks',message:'请使用已开放的 operation 和对应的 arguments；无法匹配用 operation:null。'}];
    return false;
  }
  const result={operations,schema,validate,references};
  schemas.set(key,result);return result;
}
