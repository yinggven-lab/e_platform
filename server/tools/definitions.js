import { AS_OF, emptyPlan } from '../ask/catalog.js';
import { retrievalInput, retrievalOutput, queryInput, queryOutput, analysisInput, analysisOutput } from './schemas.js';

const salesPlan = { ...emptyPlan(), domain: 'sales', metrics: ['sales_amount', 'net_revenue'], filters: { ...emptyPlan().filters, region: '华东' }, time: { start: '2026-09-01', end: '2026-09-30' } };
const supplyPlan = { ...emptyPlan(), domain: 'operations', metrics: ['shortage_skus'], filters: { ...emptyPlan().filters, region: '华东' }, time: { start: AS_OF, end: AS_OF }, analysis: { metric: 'shortage_skus', focus: 'result', subject: 'standard' } };
import { agentToolDefinitions } from './agent-tools.js';
import { businessToolDefinitions } from './business-tools.js';
import {ruleToolDefinition} from './rule-tool.js';
export const toolDefinitions = [
  ruleToolDefinition,
  ...agentToolDefinitions,
  ...businessToolDefinitions,
  { id: 'retrieve_metrics', name: '口径与依据检索', description: '按已识别指标读取口径文档，补充全文检索结果，返回公式、原文和内容指纹。',
    inputSchema: retrievalInput, outputSchema: retrievalOutput,
    dataSources: ['知识库 Markdown 文档', '共享指标定义'], catalogIds: [],
    impact: '停用后，需要口径依据的正式问数会停止查询；流程页的单次检索也会停用。',
    testInput: { question: '上月华东销售额和净销售收入', metricIds: ['sales_amount', 'net_revenue'], methods: {} } },
  { id: 'query_database', name: '指标汇总查询', description: '按指标、时间与区域执行只读参数化查询，返回分组、合计和独立数值核对结果。',
    inputSchema: queryInput, outputSchema: queryOutput,
    dataSources: ['经营数据库 · 销售与费用', '经营数据库 · 库存与补货快照'], catalogIds: ['sales', 'expenses', 'inventory', 'inbound'],
    impact: '停用后，销售额、库存量、费用率等汇总问数停止执行。运营分析与看板各自的读取流程不变。',
    testInput: { plan: salesPlan } },
  { id: 'analyze_operations', name: '运营关联分析', description: '复用看板的订单、出库、库存及销售记录，计算履约变化、供需缺口、效期风险和毛利贡献。',
    inputSchema: analysisInput, outputSchema: analysisOutput,
    dataSources: ['经营数据库 · 订单与出库', '经营数据库 · 库存与补货', '经营数据库 · 销售记录'], catalogIds: ['orders', 'shipments', 'inventory', 'inbound', 'sales'],
    impact: '停用后，履约归因、缺货风险、效期分析等关联问数停止执行。看板仍可独立查看。',
    testInput: { question: '华东哪些商品存在缺货风险？', plan: supplyPlan } },
];
