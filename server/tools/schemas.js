import { planSchema } from '../ask/plan.js';
import { metrics } from '../ask/catalog.js';
import { methodsSchema } from '../../shared/calculation-methods.js';

const text = { type: 'string' };
const strings = { type: 'array', items: text };
const record = { type: 'object' };
const records = { type: 'array', items: record };
export const object = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
export const warehouse = object({label:text,file:text});
export const checks = { type: 'array', items: { type: 'object', required: ['label', 'passed'], properties: { label: text, passed: { type: 'boolean' } } } };
const columns = { type: 'array', items: object({ key: text, label: text, unit: text, type: { enum: ['text', 'number'] } }) };
export const retrievalInput = object({
  question: { type: 'string', minLength: 1, maxLength: 7900 },
  metricIds: { type: 'array', minItems: 1, maxItems: 7, uniqueItems: true, items: { enum: Object.keys(metrics) } },
  methods: methodsSchema,
});
export const retrievalOutput = object({
  sources: { type: 'array', items: object({ doc: text, section: text, excerpt: text, hash: text, index: { type: 'integer', minimum: 0 }, score: { type: 'number' }, match: text, scoreType: text }) },
  definitions: { type: 'array', items: { type: 'object', required: ['id', 'label', 'formula', 'version'], properties: { id: text, label: text, formula: text, version: text } } },
  checks,
});
export const queryInput = object({ plan: { ...planSchema, properties: { ...planSchema.properties, domain: { enum: ['sales', 'inventory', 'finance'] }, analysis: { type: 'null' } } } });
const scalar = { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] };
const sqlParams = { type: 'array', items: scalar };
export const findingSchema=object({kind:{enum:['confirmed','contribution','hypothesis']},scope:text,statement:text,metric:{enum:['gross_profit','gross_margin','both']},subject:{enum:['products','promotion','purchase_cost']},
  evidence:{type:'array',minItems:1,items:object({tables:{...strings,minItems:1},ref:text,text})},verify:text},['kind','scope','statement','evidence']);
export const diagnosisFields={
  comparisons:{type:'array',minItems:4,maxItems:4,items:object({metric:{enum:['sales_qty','sales_amount','gross_profit','gross_margin']},scope:record,comparisonPeriod:{type:['object','null']},current:{type:['number','null']},previous:{type:['number','null']},unit:text,delta:{type:['number','null']},changeUnit:text,direction:{enum:['up','down','flat','unavailable']},text})},
  reasonFindings:{type:'array',items:findingSchema},
  queryEvidence:{type:'array',items:object({label:text,tables:strings,sql:text,parameterSets:{type:'array',items:sqlParams,minItems:1}})},
};
export const queryOutput = object({
  sql: text, params: sqlParams, columns, tables: strings,
  rows: { type: 'array', maxItems: 500, items: { type: 'object', additionalProperties: scalar } },
  totals: { type: 'object', additionalProperties: { type: ['number', 'null'] } },
  sourceRows: { type: 'integer', minimum: 0 }, truncated: { type: 'boolean' },
  totalQuery: { anyOf: [{ type: 'null' }, object({ sql: text, params: sqlParams })] },
  validation: checks, fingerprint: text,
});
Object.assign(queryOutput.properties,{
  warehouse,
  missingData:text,
  comparableMetrics:strings,
  comparisonPeriod:{anyOf:[{type:'null'},object({start:text,end:text})]},
  previousTotals:queryOutput.properties.totals,queryEvidence:diagnosisFields.queryEvidence,
  salesEffects:object(Object.fromEntries(['currentQty','priorQty','currentPrice','priorPrice','volume','priceMix'].map(k=>[k,{type:'number'}]))),
});
export const analysisInput = object({
  question: { type: 'string', minLength: 1, maxLength: 7900 },
  plan: { ...planSchema, properties: { ...planSchema.properties, analysis: planSchema.properties.analysis.anyOf[1] } },
});
// Analysis cards vary by metric; validate the shared contract and each published table column.
export const analysisOutput = { type: 'object', required: ['kind', 'content', 'scope', 'columns', 'rows', 'definitions', 'rules', 'validation'], properties: {
  kind: { enum: ['analysis', 'no_data'] }, content: text, scope: text, columns, rows: records,
  definitions: records, rules: records, validation: checks, riskCards: records,...diagnosisFields,
  context: record, truncated: { type: 'boolean' },
} };
