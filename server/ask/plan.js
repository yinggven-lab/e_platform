import {dateAt} from '../../shared/dates.js';
import { productMentions } from '../data/entities.js';
import { INITIAL_DEFAULTS, timeDefault } from '../../shared/business-defaults.js';
import Ajv from 'ajv';
import { DATA_PROFILE } from '../../shared/data-profile.js';
import { warehouseAnalysisIssue } from '../../shared/dashboard-config.js';
import { AS_OF, products, warehouses, metrics, dimensions, allowedDimensions, emptyPlan } from './catalog.js';
import { methodsSchema, methodsForMetrics, resolveMethods } from '../../shared/calculation-methods.js';
import { explicitAnswerIntent } from '../../shared/answer-presentation.js';

const nullable = { type: ['string', 'null'], maxLength: 100 };
export const planSchema = {
  type: 'object', additionalProperties: false,
  allOf: [{ if: { properties: { domain: { const: 'operations' } } }, then: { properties: { analysis: { type: 'object' } } } }],
  required: ['domain', 'metrics', 'dimensions', 'filters', 'time', 'methods', 'intent', 'issue', 'confidence', 'analysis'],
  properties: {
    domain: { enum: [null, 'sales', 'inventory', 'finance', 'operations'] },
    metrics: { type: 'array', uniqueItems: true, maxItems: 7, items: { enum: Object.keys(metrics) } },
    dimensions: { type: 'array', description: 'query_database 的汇总分组维度；analyze_operations 使用空数组，由分析工具直接返回预定义的商品、订单或批次明细。', uniqueItems: true, maxItems: 3, items: { enum: Object.keys(dimensions) } },
    filters: { type: 'object', additionalProperties: false, required: ['region', 'product', 'warehouse', 'product_line'], properties: {
      region: { enum: [null, ...DATA_PROFILE.regions], description: '地区名称；未知地区用 null 并在 issue 说明。' },
      product: { enum: [null, ...products.map(p => p.id)], description: '商品字典中的 id，不填商品名称或别名；无法匹配时用 null 并说明。' },
      warehouse: { enum: [null, ...warehouses.map(w => w.id)], description: '仓库字典中的 id，不填仓库名称。' },
      product_line: { enum: [null, ...new Set(products.map(p => p.line))], description: '商品类目名称；用于统计整个类目，单品使用 product。' },
    } },
    time: { type: 'object', additionalProperties: false, required: ['start', 'end'], properties: { start: nullable, end: nullable } },
    methods: methodsSchema, intent: { enum: ['query', 'performance', 'attribution', 'refuse'], description: '普通汇总：query 取值；performance 判断表现或变化；attribution 解释原因。analyze_operations 的目的由 analysis.focus 决定。' }, issue: { type: 'string', maxLength: 400 },
    confidence: { type: ['number', 'null'], minimum: 0, maximum: 1 },
    analysis: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['metric', 'focus', 'subject'], properties: {
      metric: { enum: ['net_revenue', 'gross_profit', 'gross_margin', 'fulfillment', 'average_cycle', 'overdue_orders', 'shortage_skus', 'turnover_days', 'half_life_cost', 'slow_stock_cost'] },
      focus: { enum: ['result', 'performance', 'attribution', 'method', 'action', 'orders', 'loss'], description:'result 只取值；performance 评价表现、方向或变化；attribution 核对并解释原因。' },
      subject: { enum: ['standard', 'abc', 'coverage', 'arrival', 'priority'], description: 'ABC 按区域内商品的净销售收入分类；可以查看其中的商品，单仓分类不在支持范围。' },
    } }] },
  },
};
const validate = new Ajv({ strict: true }).compile(planSchema);
export function validPlan(plan) { return Boolean(validate(plan)); }
export function sensitiveQuestion(q) {
  return /成本.*(?:明细|逐笔|逐行|单价|全表)|(?:明细|逐笔|逐行|单价|全表).*成本|(?:导出|下载).*(?:全部|全表|明细)|身份证|手机号|密码|密钥|(?:drop|delete|update|insert|alter|select)\s+/i.test(q);
}
function monthRange(year, month) {
  if (month < 1 || month > 12) return null;
  return { start: `${year}-${String(month).padStart(2, '0')}-01`, end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
}
export function parsedTime(q) {
  if(!q)return null;
  const days=[...q.matchAll(/(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})[日号]/gu)].map(([,y,m,d])=>(y||AS_OF.slice(0,4))+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'));
  if(days.length)return {start:days[0],end:days.at(-1)};
  if(/前天|昨天|昨日/.test(q)){const day=dateAt(/前天/.test(q)?-2:-1,AS_OF);return {start:day,end:day};}
  const period=parsePeriod(q);
  return period&&/月末|月底|季末|最后一天/u.test(q)?{start:period.end,end:period.end}:period;
}
function parsePeriod(q){
  const dates = q.match(/\d{4}-\d{2}-\d{2}/g);
  if (dates?.length) return { start: dates[0], end: dates.at(-1) };
  const ym = q.match(/(20\d{2})[年-](\d{1,2})(?:月|\b)/);
  if (ym) return monthRange(+ym[1], +ym[2]) || { start: 'invalid', end: 'invalid' };
  const [year, month] = AS_OF.split('-').map(Number);
  if (/上个月|上月/.test(q)) return monthRange(month === 1 ? year - 1 : year, month === 1 ? 12 : month - 1);
  if (/本月|这个月/.test(q)) return { ...monthRange(year, month), end: AS_OF };
  if (/上季度/.test(q)) {
    const endMonth = Math.floor((month - 1) / 3) * 3;
    return { start: monthRange(endMonth ? year : year - 1, endMonth ? endMonth - 2 : 10).start, end: monthRange(endMonth ? year : year - 1, endMonth || 12).end };
  }
  if (/本季度/.test(q)) return { start: monthRange(year, Math.floor((month - 1) / 3) * 3 + 1).start, end: AS_OF };
  if (/今年|本年/.test(q)) return { start: `${year}-01-01`, end: AS_OF };
  if (/本周|这周|上周/.test(q)) {
    const day=new Date(AS_OF+'T00:00:00Z'),weekday=(day.getUTCDay()+6)%7;
    const monday=Date.parse(AS_OF)-weekday*86400000;
    return /上周/.test(q)?{start:new Date(monday-7*86400000).toISOString().slice(0,10),end:new Date(monday-86400000).toISOString().slice(0,10)}:{start:new Date(monday).toISOString().slice(0,10),end:AS_OF};
  }
  const days = q.match(/(?:最近|近)(\d{1,3})天/);
  if (days && +days[1] > 0) return { start: new Date(Date.parse(AS_OF) - (+days[1] - 1) * 86400000).toISOString().slice(0, 10), end: AS_OF };
  if (/当前|今天|最新|现在/.test(q)) return { start: AS_OF, end: AS_OF };
  return null;
}
export function rulePlan(question, previous, defaults = INITIAL_DEFAULTS) {
  const q = question.trim();
  if (sensitiveQuestion(q)) return { ...emptyPlan(), intent: 'refuse', issue: '成本明细和全表导出不在当前权限范围内。可以查询汇总销售额、毛利率或费用率。' };
  const explicitDomain = /费用|费率|经营费用/.test(q) ? 'finance' : /库存|在途|入库量/.test(q) ? 'inventory' : /销售|销量|毛利/.test(q) ? 'sales' : null;
  const follow = /^(?:那|改|换|按|仅|只|再|去掉|取消|全部|所有)|呢[？?]?$/.test(q) || !explicitDomain;
  const partial = validPlan(previous) && (!previous.metrics.length || !previous.time.start);
  const keep = validPlan(previous) && previous.intent !== 'refuse' && (follow || explicitDomain === previous.domain && (partial || /同时|加上|再看/.test(q))) && (!explicitDomain || explicitDomain === previous.domain);
  const plan = keep ? structuredClone(previous) : emptyPlan();
  const focus=explicitAnswerIntent(q);
  plan.issue = ''; plan.intent = ['performance','attribution'].includes(focus) ? focus : keep && !explicitDomain && !/多少|几[箱元单]|是多少/.test(q) ? previous.intent : 'query';
  plan.domain = explicitDomain || plan.domain;
  const found = [];
  if (/销量|销售量|销售箱数/.test(q)) found.push('sales_qty');
  if (/销售额|销售金额/.test(q)) found.push('sales_amount');
  if (/毛利(?!额)/.test(q)) found.push('gross_margin');
  if (/毛利额/.test(q)) found.push('gross_profit');
  if (/净销售收入|净收入/.test(q)) found.push('net_revenue');
  if (/库存/.test(q)) found.push('on_hand');
  if (/在途|入库量/.test(q)) found.push('in_transit');
  if (/费用率|费率/.test(q)) found.push('expense_ratio');
  if (!/净销售收入|净收入/.test(q) && /销售收入|营业收入|不含税收入/.test(q)) found.push('revenue');
  if (/经营费用|费用金额|费用总额/.test(q)) found.push('expense');
  if (found.length) plan.metrics = /加上|同时/.test(q) ? [...new Set([...plan.metrics, ...found])] : found;
  if (plan.metrics.includes('revenue') && plan.domain !== 'finance') plan.domain = 'finance';
  const time = parsedTime(q); if (time) plan.time = time;
  if (/最近/.test(q) && !time) plan.time = { start: null, end: null };
  if (plan.domain === 'inventory' && !plan.time.start) plan.time = { start: AS_OF, end: AS_OF };
  const region = ['华东', '华南', '华北', '华中', '西南', '西北', '东北'].find(x => q.includes(x));
  if (['华东', '华南', '华北', '华中', '西南', '西北', '东北'].filter(x => q.includes(x)).length > 1) plan.issue = '当前支持单个地区或全部地区分组。请指定一个地区，或问“上月各区域销售额”。';
  const wh = warehouses.find(w => q.includes(w.name));
  if (region) { plan.filters.region = region; if (!wh) plan.filters.warehouse = null; }
  if (wh) { plan.filters.warehouse = wh.id; plan.filters.region = null; }
  const mentions = productMentions(q, products), exact = mentions.filter(m=>m.kind==='product');
  const product = exact.length===1 ? exact[0].candidates[0] : null;
  if (exact.length > 1) plan.issue = '当前支持单个商品或全部商品分组。请指定一个商品，或改为按商品查看。';
  if (product) { plan.filters.product = product.id; plan.filters.product_line = null; }
  else if (/原料\s*[A-Za-z]|\b\d{10}\b/.test(q)) plan.issue = '没有识别到该商品。请使用业务数据目录中的商品编码或名称。';
  const line = mentions.find(m=>m.kind==='category')?.category;
  if (line) { plan.filters.product_line = line; plan.filters.product = null; }
  if (/所有地区|全部地区|各区域|各地区|全国|去掉区域|取消区域/.test(q)) plan.filters.region = null;
  if (/全部商品|所有商品|去掉商品|取消商品/.test(q)) plan.filters.product = null;
  if (/全部仓库|所有仓库|去掉仓库|取消仓库/.test(q)) plan.filters.warehouse = null;
  const dims = [];
  if (/按月|每月|各月|月度|月趋势/.test(q)) dims.push('month');
  if (/按区域|各区域|各地区|区域分布/.test(q)) dims.push('region');
  if (/(?:各|按)(?:类目|品类|产品线|产线)/.test(q)) dims.push('product_line');
  if (/按SKU|各SKU|按sku|各sku|按商品编码/.test(q)) dims.push('sku');
  if (/各商品|按商品/.test(q)) dims.push('product');
  if (/各仓|按仓|库存分布/.test(q)) dims.push('warehouse');
  if (dims.length) plan.dimensions = dims;
  if (/不分组|看合计|只看合计/.test(q)) plan.dimensions = [];
  if (!plan.domain) plan.issue = '请选择要查询的业务指标。当前支持销售额、毛利率、库存、在途量和费用率。';
  if (/预测|同比|环比|利润额|净利率|净利润/.test(q)) plan.issue = '当前没有所要求的指标或比较口径。请调整指标或比较期间。';
  // Rule mode deliberately abstains on unconsumed wording instead of silently dropping a filter.
  const known = [...mentions.filter(m=>['product','category'].includes(m.kind)).map(m=>m.text), ...warehouses.map(w => w.name), '华东', '华南', '华北', '华中', '西南', '西北', '东北'].sort((a,b) => b.length-a.length);
  let rest = q;
  rest = rest.replace(/按SKU|各SKU|按sku|各sku|按商品编码|(?:按|各)(?:类目|品类|产品线|产线)/g,'');
  for (const term of known) rest = rest.replaceAll(term, '');
  if(line)rest=rest.replace(/商品类目|产品线|产线|类目|品类|类/g,'');
  rest=rest.replace(/还有多少|共有多少|总共有多少|总计|合计|具体/g,'');
  rest=rest.replace(/原因|归因|为什么|为何|为啥|怎么回事|贡献|造成|导致|所致|诊断|表现|走势|趋势|变化|变动|怎么样|怎样|如何|好不好|变好了|改善|恶化|对比|相比|增长率|增幅|降幅|涨跌|涨了|降了|上升|下降|上涨|下跌|比前期|与前期|较前期|情况|增长|增加|减少|降低|主要|是什么|了/g,'');
  rest = rest.replace(/\d{4}-\d{2}-\d{2}|20\d{2}[年-]\d{1,2}月?|(?:最近|近)\d{1,3}天/g, '').replace(/上个月|上月|本月|这个月|上季度|本季度|本周|这周|上周|今年|本年|当前|今天|最新|最近|现在/g, '');
  rest = rest.replace(/不含税净销售收入|净销售收入|净收入|毛利额|销售额|销售金额|销售箱数|销售量|销量|毛利率?|库存分布|库存|在途量|在途|入库量|费用率|费率|销售收入|营业收入|不含税收入|经营费用|费用金额|费用总额|销售情况|销售怎么样|销售/g, '');
  rest = rest.replace(/按产品线|各产品线|各区域|各地区|按区域|区域分布|所有地区|全部地区|全国|全部商品|所有商品|全部仓库|所有仓库|按仓库|按仓|各仓|按商品|各商品|按月|每月|各月|月度|月趋势|不分组|只看合计|看合计|去掉商品条件|取消商品条件|去掉商品|取消商品|去掉区域|取消区域|去掉仓库|取消仓库/g, '');
  rest = rest.replace(/请问|请|帮我|帮忙|查询|查看|看看|看一下|看|了解|情况|怎么样|是多少|多少|改为|改成|换成|换为|加上|同时|只要|只看|仅看|再|那|的|与|和|及|区|呢|到|至|从|产品|商品|[\s，,。.!?？、；;:：]/g, '');
  if (rest && !plan.issue) plan.issue = `规则计算未能可靠识别“${rest.slice(0, 40)}”，为避免漏掉筛选条件，本次不查询。请使用已列出的指标与商品名称，或改用已配置的模型解析。`;
  plan.methods = resolveMethods(plan.metrics, Object.fromEntries(methodsForMetrics(plan.metrics).filter(m => plan.methods[m.id]).map(m => [m.id, plan.methods[m.id]])), defaults);
  if (!plan.time.start && !plan.time.end) plan.time = timeDefault(plan.metrics, plan.domain, defaults) || plan.time;
  return plan;
}

const choice = (label, question = label) => ({ label, question });
export function clarifyPlan(plan) {
  if (!validPlan(plan)) return { content: '未能可靠识别查询条件，请明确指标、时间与对象。', choices: [] };
  try { resolveMethods(plan.metrics, plan.methods); } catch (e) { return { content: e.message, choices: [] }; }
  if (plan.intent === 'refuse') return { refused: true, content: plan.issue || '该请求超出当前指标范围。', choices: [choice('查汇总销售额', '上月各区域销售额')] };
  if (plan.issue) return { content: plan.issue, choices: [choice('上月各区域销售额'), choice('当前原料B库存分布与在途量')] };
  if (plan.analysis) return clarifyAnalysis(plan);
  if (!plan.domain || !plan.metrics.length) return { content: '你希望查看哪个指标？', choices: [choice('销售额'), choice('销售额和毛利率'), choice('费用率')] };
  if (!allowedDimensions[plan.domain]) return { content: '该指标需要关联分析，请明确要看的履约、库存风险或覆盖情况。', choices: [choice('近7天履约率'), choice('哪些商品缺货？')] };
  if (plan.metrics.some(k => metrics[k].domain !== plan.domain) || plan.dimensions.some(k => !allowedDimensions[plan.domain].includes(k))) return { content: '这组指标或维度不能在同一粒度下计算。请先选择一个业务主题。', choices: [choice('上月各区域销售额'), choice('上季度各类目费用率')] };
  if (plan.filters.region && !DATA_PROFILE.regions.includes(plan.filters.region)) return { content: '当前查询地区包括华东、华南、华北和西南，请选择查询范围。', choices: ['华东', '华南', '华北'].map(x => choice(x, `改为${x}`)) };
  if (plan.filters.product && !products.some(x => x.id === plan.filters.product) || plan.filters.warehouse && !warehouses.some(x => x.id === plan.filters.warehouse) || plan.filters.product_line && !products.some(x => x.line === plan.filters.product_line)) return { content: '筛选对象未在数据字典中找到，请重新指定查询对象。', choices: [] };
  if (plan.domain !== 'inventory' && plan.filters.warehouse) return { content: '该指标没有仓库维度。可以改为地区汇总。', choices: [choice('改为华东'), choice('改为华南')] };
  if (plan.domain === 'finance' && plan.filters.product) return { content: '费用只记录到商品类目，不能分摊到单个商品。请改为类目查询。', choices: [choice('上季度各类目费用率')] };
  if (!plan.time.start || !plan.time.end) return { content: '请选择取值期间。数据更新到 2026-10-28。', choices: [choice('上月'), choice('上季度'), choice('本月')] };
  const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
  if (!validDate(plan.time.start) || !validDate(plan.time.end) || plan.time.start > plan.time.end) return { content: '日期范围无效，请使用 YYYY-MM-DD，开始日期不得晚于结束日期。', choices: [choice('上月')] };
  if (plan.domain === 'inventory' && plan.time.start !== plan.time.end) return { content: '库存是时点快照，不能把多个快照相加。请选择一个快照日期。', choices: [choice('2026-10-24'), choice('2026-10-28')] };
  if (plan.domain === 'finance') {
    const lastDay = new Date(Date.UTC(+plan.time.end.slice(0, 4), +plan.time.end.slice(5, 7), 0)).toISOString().slice(0, 10);
    if (!plan.time.start.endsWith('-01') || plan.time.end !== lastDay && plan.time.end !== AS_OF) return { content: '费用数据按月汇总，无法计算日区间费用率。请选择整月、季度或本月累计。', choices: [choice('上月'), choice('上季度'), choice('本月')] };
  }
  return null;
}

export function validAnalysisMetrics(p) {
  const id=p?.analysis?.metric,ids=p?.metrics;
  if(!id||!Array.isArray(ids)||!ids.includes(id)||p.domain!==metrics[id]?.domain)return false;
  return ids.length===1||ids.length===2&&ids.includes('gross_profit')&&ids.includes('gross_margin');
}
function clarifyAnalysis(plan) {
  const a = plan.analysis, f = plan.filters;
  const fail = content => ({ content, choices: [choice('近7天履约率'), choice('哪些商品缺货？')] });
  if (!validAnalysisMetrics(plan)) return fail('请先选择一个分析主题；跨主题问题可以逐项追问。');
  if (a.subject !== 'standard' && a.metric !== 'shortage_skus') return fail('当前分类、覆盖与补货问题需要在库存供需范围内分析，请重新明确分析对象。');
  if (a.focus === 'orders' && !['fulfillment', 'average_cycle', 'overdue_orders', 'shortage_skus'].includes(a.metric) || a.focus === 'action' && a.metric !== 'shortage_skus' || a.focus === 'loss' && !['half_life_cost', 'slow_stock_cost', 'shortage_skus'].includes(a.metric)) return fail('当前资料不支持这个主题下的分析要求，请改为查询已定义的结果、计算方法或变化贡献。');
  if (plan.dimensions.length) return fail('按类目或月份等维度分组，请使用指标汇总查询。');
  if (f.product_line && (f.product || plan.domain !== 'sales' || !products.some(p=>p.line===f.product_line))) return fail('这项分析不支持所选商品类目，请调整查询范围。');
  if (f.region && !DATA_PROFILE.regions.includes(f.region)) return fail('请选择已登记区域或全部区域。');
  if (f.product && !products.some(p => p.id === f.product) || f.warehouse && !warehouses.some(w => w.id === f.warehouse)) return fail('商品或仓库未在数据字典中找到，请重新指定。');
  if (f.region && f.warehouse && warehouses.find(w => w.id === f.warehouse)?.region !== f.region) return fail('区域与仓库不属于同一范围，请重新选择。');
  const inventory = ['shortage_skus', 'half_life_cost', 'slow_stock_cost', 'turnover_days'].includes(a.metric);
  const warehouseIssue = warehouseAnalysisIssue(a.metric, a.subject, f.warehouse);
  if (warehouseIssue) return { content: warehouseIssue, choices: [] };
  const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
  if (!validDate(plan.time.start) || !validDate(plan.time.end) || plan.time.start > plan.time.end) return fail('请选择有效的分析日期范围。');
  if (inventory && a.metric !== 'turnover_days' && plan.time.start !== plan.time.end) return { content: '库存风险按一个时点计算，请选择快照日期；不会累计多个日期的库存。', choices: [choice('当前'), choice('2026-10-24')] };
  return null;
}
