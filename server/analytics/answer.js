import { namedProducts, productMentions } from '../data/entities.js';
import { buildDashboard } from './dashboard.js';
import { DEFAULT_FILTERS, validFilters, REGIONS, metricTopic, dashboardMetricPeriod } from '../../shared/dashboard-config.js';
import { products, warehouses, repository } from '../data/repository.js';
import { metrics } from '../../shared/metrics.js';
import { buildAnalysisResponse } from './responses.js';
import { resolveMethods, applicableMethods } from '../../shared/calculation-methods.js';
import { answerIntent } from '../../shared/answer-presentation.js';
import {recentDays} from '../ask/question-period.js';

export function safeDashboardContext(context) {
  if (context?.kind !== 'dashboard' || !validFilters(context.filters) || !metricTopic(context.metric)) return null;
  if (context.sku && !products.some(p => p.id === context.sku)) return null;
  if (context.category && (context.sku || metricTopic(context.metric) !== 'finance' || !products.some(p => p.category === context.category))) return null;
  if (context.warehouseId && !warehouses.some(w => w.id === context.warehouseId)) return null;
  if (context.snapshotDate && !validFilters({ start: context.snapshotDate, end: context.snapshotDate, region: context.filters.region })) return null;
  let methods;
  try { methods = resolveMethods([context.metric], context.methods); } catch { return null; }
  return { kind: 'dashboard', filters: { ...context.filters }, metric: context.metric, methods, sku: context.sku, category: context.category, warehouseId: context.warehouseId, snapshotDate: context.snapshotDate };
}
export const isAnalysisQuestion = q => /履约|逾期待|呆滞|临期|过半效期|预警|还能卖|覆盖天数|供给缺口|缺口量|卖不完|损失|缺货|补货|补齐|何时能|哪些订单|哪些客户|周转|ABC/.test(q)
  || /毛利|净销售收入|净收入/.test(q) && answerIntent(q)!=='result';
export function analysisScopeIssue(question) {
  if (namedProducts(question, products).length > 1 || REGIONS.slice(1).filter(r => question.includes(r)).length > 1) return '本次分析支持单个商品、单个区域或全部范围。请明确一个对象，或选择全部范围查看分组结果。';
  const recent=recentDays(question);
  let rest=recent?question.replace(recent.quote,''):question;
  const mentions = productMentions(question,products);
  const terms = ['净销售收入', ...mentions.filter(m=>['product','category'].includes(m.kind)).map(m=>m.text), ...warehouses.flatMap(w => [w.name, w.region]), ...Object.values(metrics).map(m => m.label)].sort((a, b) => b.length - a.length);
  for (const term of terms) rest = rest.replaceAll(term, '');
  if(mentions.some(m=>m.kind==='category'))rest=rest.replace(/类目|品类|产品线|产线|类/g,'');
  rest=rest.replace(/怎么样|怎样|表现|情况|走势|变动|增幅|降幅|好不好|改善|恶化|涨跌|具体|为啥|怎么回事|拖累|增加|减少|都/g,'');
  rest=rest.replace(/含税销售额|销售金额|销售额|销量|销售量|采购(?:涨价|价格|价)|进货价|促销|降价|涨价|上[涨升]|下降|增长|下跌|涨了|降了/gu,'');
  rest = rest.replace(/\d{4}-\d{2}-\d{2}|20\d{2}[年-]\d{1,2}月?/g, '')
    .replace(/上个月|上月|本月|这个月|上季度|本季度|当前|今天|最新|整体|全部区域|所有地区|全国|全部商品|所有商品|这款|该商品|这组|这些|本期|前期|历史/g, '')
    .replace(/预计损失|风险金额|库存风险|缺货原因|净销售收入|毛利额|毛利率|毛利|履约率|履约周期|履约|供应|供给|缺口量|缺口|缺货|补货|补齐|订单|客户|商品|产品|库存|批次|呆滞|积压|临期|过半效期|效期|风险|金额|成本|预警|周转|ABC|分类/g, '')
    .replace(/如何计算|怎么计算|怎么算|计算公式|计算|公式|口径|判断规则|判断|规则|优先级|紧急程度|紧急|缺口量|明细|变化|原因|为什么|为何|如何|怎么|哪些|什么|时候|何时|影响|贡献|归因|分析|趋势|下降|上升|突增|主要|造成|来自|导致|覆盖|恢复|平衡|预计|确认|销售|来货|还能卖|还能|可供|供应|可以|几天|天数|需要|提前|卖不完|卖完|损失|报损|调拨|如果|假如|措施|怎么办|不足|进行|是否|是不是|多少/g, '')
    .replace(/存在|查看|看看|查询|请问|请|帮我|改为|改成|换为|换成|的|是|为|到|至|从|能|有|了|呢|吗|和|与|及|在|后|前|不|由|受|还|数据|[\s，,。.!?？、；;:：]/g, '');
  return rest ? `规则分析未能可靠识别“${rest.slice(0, 40)}”。为避免遗漏条件，本次不计算；可以从指标明细发起追问，或明确商品、区域和日期。` : null;
}
export function resolveAnalysisContext(question, supplied) {
  const previous = safeDashboardContext(supplied);
  const context = previous || { kind: 'dashboard', metric: 'fulfillment', filters: { ...DEFAULT_FILTERS } };
  const q = question;
  const mentions=productMentions(q,products);
  if(mentions.length===1&&mentions[0].kind==='product'){context.sku=mentions[0].candidates[0].id;delete context.category;}
  if(mentions.length===1&&mentions[0].kind==='category'){context.category=mentions[0].category;delete context.sku;}
  if (/全部商品|整体/.test(q)) { delete context.sku; delete context.category; delete context.warehouseId; }
  else if (/哪些商品|哪些产品/.test(q)) { delete context.sku; delete context.warehouseId; }
  const region = REGIONS.slice(1).find(r => q.includes(r));
  if (region) { context.filters.region = region; delete context.warehouseId; }
  if (/全部区域|全国|所有地区/.test(q)) { context.filters.region = '全部区域'; delete context.warehouseId; }
  if (/毛利|净销售收入|净收入/.test(q)) context.metric = /毛利额/.test(q) ? 'gross_profit' : /净销售收入|净收入/.test(q) ? 'net_revenue' : 'gross_margin';
  else if (/履约周期/.test(q)) context.metric = 'average_cycle';
  else if (/履约/.test(q)) context.metric = 'fulfillment';
  else if (/逾期待/.test(q)) context.metric = 'overdue_orders';
  else if (/呆滞|积压/.test(q)) context.metric = 'slow_stock_cost';
  else if (/临期|过半效期|卖不完/.test(q)) context.metric = 'half_life_cost';
  else if (/缺货|缺口|补货|补齐|还能卖|覆盖天数|供应|ABC/.test(q)) context.metric = 'shortage_skus';
  else if (/周转/.test(q)) context.metric = 'turnover_days';
  if (/预计损失|风险金额|损失|报损/.test(q)) context.metric = 'half_life_cost';
  context.methods = applicableMethods([context.metric], context.methods);
  return context;
}

export function analysisAnswer(question, supplied, selection, database) {
  const source = repository(database);
  const context = selection ? safeDashboardContext(supplied) : resolveAnalysisContext(question, supplied);
  if (!context) throw new Error('Invalid analysis scope');
  const topic = metricTopic(context.metric);
  const asOf = dashboardMetricPeriod(context).end;
  if (topic === 'inventory' && context.metric !== 'turnover_days') context.snapshotDate = asOf;
  return buildAnalysisResponse(question, context, buildDashboard(context.filters, context.methods, source), topic, asOf, selection, source);
}
