// Business operation contracts (JSON Schema, draft 7).
import { supplyLabels } from '../shared/supply-quantities.js';
import {metrics} from '../shared/metrics.js';
const text = { type: 'string', minLength: 1 };
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const list = (items, minItems = 0) => ({ type: 'array', items, minItems });
const strings = (min = 0) => ({ ...list(text, min), uniqueItems: true });
const period = object({ start: date, end: date });
const salesCost = { enum: ['actual', 'standard'] };
const quantityNames = Object.keys(supplyLabels);
const quantities = object(Object.fromEntries(quantityNames.map(key => [key, { type: 'number', minimum: 0 }])));
const supplyWarehouse=object({warehouseId:text,region:text,...quantities.properties});
const partialWarehouse=object({warehouseId:text,region:text,...Object.fromEntries(Object.entries(quantities.properties).map(([key,q])=>[key,nullable(q)]))});

const productSupply = {
  arguments: object({
    products: { ...strings(), maxItems: 20 },
    quantities: { ...list({ enum: quantityNames }, 1), uniqueItems: true },
    asOf: text, region: text, warehouse: text,
  }, ['products', 'quantities']),
  result: object({
    asOf: date, region: nullable(text), warehouseId: nullable(text),
    products: list({ oneOf: [
      object({ sku: text, status: { const: 'not_found' } }),
      object({ sku:text,name:text,unit:text,status:{const:'incomplete'},warehouses:list(partialWarehouse),missingWarehouses:strings(1) }),
      object({
        sku: text, name: text, unit: text, status: { const: 'found' },
        warehouses: list(supplyWarehouse, 1),
        totals: quantities,
      }),
    ] }, 1),
    evidenceRefs: strings(1),
  }),
};

// A claim cites exact revisions in the same response. An unresolved business
// question may survive alongside a supported definition.
const ruleConsultation = {
  arguments: object({
    topic: text,
    reference: object({ kind: { enum: ['rule', 'metric'] }, id: text }),
  }, ['topic']),
  result: {
    ...object({
      claims: list(object({ statement: text, sourceIds: strings(1) })),
      sources: list(object({
        id: text, kind: { enum: ['rule', 'metric', 'document', 'workspace_setting'] },
        locator: text, revision: text, excerpt: text,
      })),
      uncovered: strings(),
    }),
    anyOf: [
      { properties: { claims: { type: 'array', minItems: 1 }, sources: { type: 'array', minItems: 1 } } },
      { properties: { claims: { type: 'array', maxItems: 0 }, uncovered: { type: 'array', minItems: 1 } } },
    ],
  },
};

// Integer cents preserve the operands of each ratio, including a missing
// numerator. Rates use percent; the delta and ranking use percentage points.
const marginAmounts = object({
  netRevenueCents: nullable({ type: 'integer' }), grossProfitCents: nullable({ type: 'integer' }),
  marginPercent: nullable({ type: 'number' }),
});
const categoryRow = object({
  product_line: text, current: marginAmounts, previous: marginAmounts,
  deltaPoints: nullable({ type: 'number' }), unavailableReason: nullable(text),
});
categoryRow.oneOf = [
  { properties: { deltaPoints: { type: 'number' }, unavailableReason: { type: 'null' } } },
  { properties: { deltaPoints: { type: 'null' }, unavailableReason: text } },
];
const categoryMargin = {
  arguments: object({ period: text, region: text, sales_cost: salesCost }, []),
  result: object({
    scope: object({ current: period, previous: nullable(period), region: nullable(text), sales_cost: salesCost }),
    rows: list(categoryRow),
    outcome: { enum: ['decline', 'no_decline', 'no_comparable'] },
    leaders: strings(), evidenceRefs: strings(1),
  }),
};
categoryMargin.result.oneOf = [
  { properties: { outcome: { const: 'decline' }, leaders: strings(1) } },
  { properties: { outcome: { enum: ['no_decline', 'no_comparable'] }, leaders: { type: 'array', maxItems: 0 } } },
];

export const operationContracts = {
  product_supply: productSupply,
  explain_rule: ruleConsultation,
  compare_category_margin: categoryMargin,
};

const taskId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };
const sourceTask = object({ runId: text, taskId });
const conditionEvidence = { oneOf: [
  object({ field: text, source: { const: 'user' }, quote: text }),
  object({ field: text, source: { const: 'conversation' }, sourceTask }),
  object({ field: text, source: { const: 'dashboard' } }),
] };
const bindingFields=new Set(['products','region','warehouse','product','asOf','orderIds','period']);
const binding = object({
  field: text, taskId, runId: text, output: text, mode: { enum: ['one', 'many'] }, quote: text,
}, ['field', 'taskId', 'output', 'mode', 'quote']);
const common = {
  taskId, request: text, sourceTask, evidence: list(conditionEvidence),
  dependsOn: { ...list(taskId), uniqueItems: true }, bindings: list(binding),
  uncovered: strings(1),
};

const financeMetrics=['net_revenue','gross_profit','gross_margin'];
export const fulfillmentMetrics=['fulfillment','average_cycle','overdue_orders'];
export const inventoryMetrics=['shortage_skus','turnover_days','half_life_cost','slow_stock_cost'];
const scope={period:text,region:text,warehouse:text,product:text,category:text};
const select=values=>({enum:values});
const metricList=names=>({...list(select(names)),maxItems:7,uniqueItems:true});
const analysis=(names,focus,extra={})=>object({...scope,metric:select(names),focus:select(focus),...extra},['metric']);
export const liveInputs={
  lookup_orders:object({orderIds:{...strings(),maxItems:20},asOf:text},['orderIds']),
  product_supply:productSupply.arguments,
  explain_rule:ruleConsultation.arguments,
  summarize_metrics:object({...scope,metrics:metricList(Object.keys(metrics).filter(k=>metrics[k].domain!=='operations')),
    groupBy:{...list(select(['region','product','sku','warehouse','product_line','month'])),uniqueItems:true,maxItems:3},
    purpose:select(['result','performance','attribution']),sales_cost:salesCost},['metrics']),
  analyze_fulfillment:analysis(fulfillmentMetrics,['result','performance','attribution','method','orders']),
  analyze_inventory:analysis(inventoryMetrics,['result','performance','attribution','method','action','orders','loss'],{subject:select(['standard','abc','coverage','arrival','priority'])}),
  analyze_profitability:analysis(financeMetrics,['result','performance','attribution','method'],{sales_cost:salesCost,bothMarginMeasures:{type:'boolean'}}),
  diagnose_margin:object({period:text,region:text,product:text,category:text,sales_cost:salesCost},[]),
  business_overview:object({period:text,region:text,sales_cost:salesCost},[]),
};
export function operationSchema(operation,args){
    const field={enum:Object.keys(args.properties)};
    const evidence={oneOf:conditionEvidence.oneOf.map(e=>({...e,properties:{...e.properties,field}}))};
    return object({...common,operation:{const:operation},arguments:args,
      request:{...text,description:'本轮这项请求的连续原文；续问不拼接历史句子。'},
      evidence:list(evidence),bindings:field.enum.some(k=>bindingFields.has(k))?list({...binding,properties:{...binding.properties,field:{enum:field.enum.filter(k=>bindingFields.has(k))}}}):{type:'array',maxItems:0}},
    ['taskId','request','operation','arguments']);
}
export const operationTaskSchemas=Object.fromEntries(Object.entries({...liveInputs,...Object.fromEntries(Object.entries(operationContracts).map(([id,c])=>[id,c.arguments]))}).map(([id,args])=>[id,operationSchema(id,args)]));
export const unmatchedTaskSchema=object({taskId,request:text,operation:{type:'null'},issue:{enum:['unclear_goal','no_capability','off_topic']},reason:text});
export const taskDraftSchema = {
  oneOf: [
    ...Object.values(operationTaskSchemas),
    unmatchedTaskSchema,
  ],
};
