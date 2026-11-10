import Ajv from 'ajv';
import { PLANNING_CONTRACT_VERSION } from '../../shared/planning-contracts.ts';
import { metrics } from '../ask/catalog.js';
import { claimMetrics } from './comparison-claims.js';
import { operationSchema, unmatchedTaskSchema } from '../../contracts/business-operations.js';
const text = {type:'string',maxLength:1600};
const array = (items,maxItems=12) => ({type:'array',items,maxItems});
const object = properties => ({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const envelope = tasks => object({
  contractVersion:{const:PLANNING_CONTRACT_VERSION}, reasoning:text,
  understanding:object({
    action:{enum:['new_task','continue_task','answer_clarification','select_task','cancel']},confidence:{type:'number',minimum:0,maximum:1},
    risk:object({level:{enum:['low','high']},category:text,reason:text}),
    tasks:array(tasks,8),
  }),
});
const draftSchema=envelope(object({taskId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,40}$'},
      goal:{enum:['rule_consultation','metric_query','order_query','product_query','diagnosis','business_overview','safety','off_topic','unsupported'],
        description:'先判断用户实际想办的事。off_topic 是与本工作区经营无关的陈述、闲聊、创作或个人咨询，即使提到日期、商品或中奖，也不能推断经营诉求或诈骗。用 new_task，不承接上一轮，不读数据。独立业务诉求仍分别保留；问候只修饰业务问题时只做业务任务。业务相关但缺条件则澄清，工具不支持的业务范围用 unsupported 或 unresolved，绝不忽略活动等限定。只有存在索款、索取凭证、越权等具体风险时才用 safety。'},request:text,
      dependsOn:{type:'array',items:{type:'string',maxLength:40},uniqueItems:true,maxItems:8},
      bindings:array(object({field:text,taskId:{type:'string',maxLength:40},callIndex:{type:'integer',minimum:0,maximum:7},path:text,mode:{enum:['one','many']},quote:text}),30),
      calls:array(object({tool:{type:'string',maxLength:80},input:{type:'object'}}),8),skills:array({type:'string',maxLength:80},3),
      evidence:array({type:'object',additionalProperties:false,required:['field','source'],properties:{field:text,source:{enum:['user','conversation','dashboard','default','result']},quote:text,taskId:text,version:text}},60),
      unresolved:array(object({field:text,quote:text,reason:text})),
}));
const taskSchema=draftSchema.properties.understanding.properties.tasks.items;
const evidencePath=/^calls\.\d+\.input(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+$/;
taskSchema.properties.evidence.items.properties.field={...text,pattern:evidencePath.source,
  description:'使用点分的真实参数路径。期间引用 calls.N.input.plan.time；指标、编号数组引用整个字段，如 calls.N.input.plan.metrics、calls.N.input.skuCodes，不加 [0] 或 .0。'};
export function hasEvidenceField(task,field){
  const path=field.split('.');
  return evidencePath.test(field)&&
    path.reduce((v,k)=>v!=null&&!['__proto__','constructor','prototype'].includes(k)&&Object.hasOwn(v,k)?v[k]:undefined,task)!==undefined;
}
taskSchema.properties.unresolved.description='仅填写真正阻止执行的输入条件或无法满足的独立请求，例如未识别的供应商筛选。促销或采购涨价能否解释毛利下降是需要用数据回答的问题；缺少证明该原因的单据应由诊断结果说明，不填入 unresolved 或 plan.issue。只说毛利时执行器提供毛利额和毛利率的选择。';
taskSchema.properties.comparisonClaims={
  ...array(object({metric:{enum:claimMetrics},direction:{enum:['up','down','flat']},
    quote:{type:'string',minLength:1,maxLength:140},basis:{enum:['preceding_period','other']}}),6),
  description:'只记录有明确指标的涨跌，例如销量、销售额、毛利额或毛利率。单说“销售涨了”可能指箱数或金额，需并列核对，不记为销售额主张。单说“毛利”时要先确认金额还是比率。询问或推测不记为主张。每条包含同一任务范围内的指标、方向和连续原话。默认前期填 preceding_period，具体期间由服务端按整月对整月、其他日级期间对相同天数展开。用户另行指定比较基准时填 other。没有明确主张时省略。',
};
taskSchema.properties.bindings.items.properties.runId={type:'string',minLength:1,maxLength:100};
taskSchema.allOf=Object.entries({rule_consultation:['retrieve_rules'],metric_query:['query_database','analyze_operations'],order_query:['query_orders'],product_query:['query_product_supply']}).map(([goal,tools])=>({
  if:{properties:{goal:{const:goal}},required:['goal']},
  then:{properties:{skills:{type:'array',maxItems:0},calls:{type:'array',minItems:1,maxItems:1,items:{type:'object',properties:{tool:{enum:tools}}}}}}
}));
taskSchema.allOf.push({if:{properties:{goal:{const:'off_topic'}}},then:{properties:Object.fromEntries(
  ['calls','skills','bindings','dependsOn','evidence','unresolved'].map(key=>[key,{type:'array',maxItems:0}]))}});
// Tool names do not determine business domains. Reject domain/metric mismatches
// within the existing single structural-repair budget, before any data access.
taskSchema.properties.calls.items.properties.input.properties={plan:{type:'object',allOf:
  [...new Set(Object.values(metrics).map(m=>m.domain))].map(domain=>({
    if:{properties:{domain:{const:domain}},required:['domain']},then:{properties:{metrics:{type:'array',items:{enum:Object.keys(metrics).filter(id=>metrics[id].domain===domain)}}}}
  }))
}};
// The executor has its own private representation. Its tool fields are not a
// branch of the wire schema, including in an empty or restricted workspace.
export function businessSchema(operations){
  return envelope({oneOf:[...operations.map(o=>operationSchema(o.id,o.arguments)),unmatchedTaskSchema]});
}
taskSchema.properties.businessTask={type:'object'};
taskSchema.properties.boundary={enum:['unclear_goal','no_capability','off_topic']};
taskSchema.properties.supply = { type:'object' };
taskSchema.allOf.push({if:{properties:{goal:{const:'product_query'}}},then:{properties:{supply:{type:'object'}},required:['supply']}});
const ajv = new Ajv({strict:true,allErrors:true});
export const validDraft = ajv.compile(draftSchema);
