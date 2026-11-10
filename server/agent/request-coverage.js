import { metrics, products, warehouses } from '../ask/catalog.js';
import { parsedTime } from '../ask/plan.js';
import { businessIdentifiers, productMentions } from '../data/entities.js';
import { taskProducts } from './product-conditions.js';
import { DATA_PROFILE } from '../../shared/data-profile.js';
import { calculationMethods } from '../../shared/calculation-methods.js';
import { explicitAnswerIntent } from '../../shared/answer-presentation.js';
import { mentionedQuantities } from '../../shared/supply-quantities.js';

// These are literal obligations on the planner's output. This check never
// creates a task, infers a missing goal, chooses a tool, or fills parameters.
const metricNames = new Map(Object.entries(metrics).flatMap(([id, m]) =>
  [m.label, ...(m.aliases || [])].map(name => [name, id])));
for (const [name,id] of [['库存','on_hand'],['毛利','unspecified_margin'],['在途量','in_transit']]) metricNames.set(name,id);
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const metricPattern = new RegExp([...metricNames.keys()].sort((a,b) => b.length-a.length).map(escapeRegex).join('|'),'gu');
const period='(?:20\\d{2}(?:年|-)[\\d月日-]+|\\d{1,2}月(?:\\d{1,2}日)?|[上本去今](?:个?月|季度|周|年)(?:同期)?)';
const calendarComparison=new RegExp('同比|去年同期|上年同期|环比|(?:对比|相比于?|相较于?|较|比|超过|低于|高于|达到|达成)(?:预算|目标)(?:值)?|(?:以|用)[^，。；？]{1,30}(?:作为|作|为)(?:比较期|对比期|基期)|(?:对比|相比于?|相较于?|较|比)'+period+'|(?:与|和|跟)'+period+'(?:相?比|对比|比较)','gu');
const distinct = values => [...new Set(values)];
const sameTime = (a,b) => a && b && a.start === b.start && a.end === b.end;
const costOptions = Object.entries(calculationMethods.sales_cost.options);
const groupings = {region:/(?:按|各)(?:区域|地区)/u, warehouse:/(?:按|各)(?:仓库|仓)/u,
  product:/(?:按|各)商品(?!编码)/u, sku:/(?:按|各)(?:SKU|商品编码)/iu,
  product_line:/(?:按|各)(?:类目|品类|产品线)/u,month:/按月|各月|每月/u};
const negated=(text,at)=>/(?:不(?:要|用|想|需要|是要|是|看|查|做|算)|无需|排除|去掉)(?:再|去|按|用|查|看|分析|计算|使用|采用)?\s*$/u.test(text.slice(0,at));
function requested(text,term,code=false) {
  let at=text.indexOf(term);
  while (at>=0) {
    const end=at+term.length;
    // A warehouse code is a whole identifier: W is neither the W in an order ID nor the prefix of W2.
    const entire=!code || !/[A-Za-z0-9_]/u.test(text.charAt(at-1)) && !/[A-Za-z0-9_]/u.test(text.charAt(end));
    if (entire && !negated(text,at) && !/^\s*(?:除外|以外)/u.test(text.slice(end))) return true;
    at=text.indexOf(term,at+term.length);
  }
  return false;
}

export function namedMetrics(text) {
  return distinct([...text.matchAll(metricPattern)].filter(m=>!negated(text,m.index) && (
      // A bare inventory quantity has a catalogue metric. The noun inside
      // “库存风险/周转/覆盖” does not itself request an on-hand quantity.
      m[0]!=='库存'||/^(?:[？?]?\s*$|(?:还)?有?多少|数量|量|分布|是多少|有几|剩余)/u.test(text.slice(m.index+2)))
    ).map(m=>metricNames.get(m[0])));
}
export function literalScope(text) {
  const ids=businessIdentifiers(text);
  const mentions=productMentions(text,products);
  return {
    text, metrics:namedMetrics(text),
    business:/商品(?:与)?供给(?:查询|情况|事实|明细)?$/u.test(text)?'query_product_supply':/(?:查(?:询|看)?(?:一下)?(?:这笔|该)?订单(?:号|$)|订单(?:查询|进度|状态))/u.test(text)?'query_orders':null,
    dimensions:Object.entries(groupings).filter(([,term])=>term.test(text)).map(([id])=>id),
    regions:DATA_PROFILE.regions.filter(r=>requested(text,r)),
    warehouses:warehouses.filter(w=>requested(text,w.name)||requested(text,w.id,true)).map(w=>w.id),
    products:distinct([...ids.skuCodes,...mentions.filter(m=>m.kind==='product').map(m=>m.candidates[0].id)]),
    lines:mentions.filter(m=>m.kind==='category').map(m=>m.category),
    orders:ids.orderIds, time:parsedTime(text),
    costs:costOptions.filter(([,opt])=>requested(text,opt.label)).map(([id])=>id),
  };
}

function hasScope(s) {
  return s.business || s.time || ['metrics','dimensions','regions','warehouses','products','lines','orders','costs'].some(k=>s[k].length);
}

function stoppedFor(task,text) {
  const request=task.request?.trim();
  const related=quote=>typeof quote==='string' && quote.trim() && (quote.includes(text)||text.includes(quote.trim()));
  if (!related(request)) return false;
  if(task.goal==='off_topic')return request.replace(/[。！？!?]+$/u,'')===text.replace(/[。！？!?]+$/u,'');
  if (task.unresolved?.some(u=>u.reason?.trim() && related(u.quote))) return true;
  return task.goal==='unsupported'||task.calls?.some(c=>c.input?.plan?.issue?.trim());
}

function callCovers(scope,metric,task,call,index,subjects) {
  const args=call.input||{}, p=args.plan||{}, s=args.scope||{}, f=p.filters||{};
  const warehouse=f.warehouse||args.warehouseId;
  const region=f.region||s.region||args.region||warehouses.find(w=>w.id===warehouse)?.region;
  const root='calls.'+index+'.input.';
  const bound=field=>task.bindings?.some(b=>b.field===root+field && scope.text.includes(b.quote));
  const hasMetric=['query_database','analyze_operations'].includes(call.tool) && (p.metrics?.includes(metric)||
    metric==='unspecified_margin'&&p.metrics?.some(id=>['gross_profit','gross_margin'].includes(id))) ||
    call.tool==='query_product_supply' && ['on_hand','in_transit'].includes(metric) ||
    call.tool==='explain_margin_change' && ['sales_qty','sales_amount','net_revenue','gross_profit','gross_margin','unspecified_margin'].includes(metric);
  if (scope.business && scope.business!==call.tool) return false;
  if (metric && !hasMetric) return false;
  if (!scope.dimensions.every(d=>p.dimensions?.includes(d)||call.tool==='query_product_supply'&&['warehouse','sku','product'].includes(d))) return false;
  if (!scope.regions.every(v=>v===region||bound('plan.filters.region')||bound('region'))) return false;
  if (!scope.warehouses.every(v=>v===warehouse||bound('plan.filters.warehouse')||bound('warehouseId'))) return false;
  // A uniquely owned literal may be filled by bindTaskProducts. An already
  // different SKU, ambiguous product or cross-clause misassignment cannot.
  const ids=distinct(subjects.filter(m=>m.kind==='product').map(m=>m.candidates[0].id));
  const exact=ids.length && subjects.every(m=>m.kind==='product') && !task.bindings?.some(b=>b.field.startsWith(root)&&/product|skuCodes/.test(b.field));
  const supply=call.tool==='query_product_supply';
  const canBind=exact && (supply?!args.skuCodes?.length:ids.length===1 && (p.filters||args.scope) && !f.product && !s.product);
  if (!scope.products.every(v=>v===f.product||v===s.product||args.skuCodes?.includes(v)||canBind&&ids.includes(v))) return false;
  if (!scope.lines.every(v=>v===f.product_line||v===s.product_line||
    // bindTaskProducts validates this exact category for a metric filter, or
    // asks for a real SKU when a supply workflow only has a category.
    subjects.some(m=>m.kind==='category'&&m.category===v) && (supply && !args.skuCodes?.length || (p.filters||args.scope) && !f.product_line && !s.product_line))) return false;
  if (!scope.orders.every(v=>args.orderIds?.includes(v))) return false;
  if (!scope.costs.every(v=>v===p.methods?.sales_cost||v===s.sales_cost)) return false;
  if (!scope.time) return true;
  const actual=p.time||args.scope||{start:args.asOf,end:args.asOf};
  if (actual.start||actual.end) return sameTime(scope.time,actual);
  // A date may be intentionally left null for the existing normalizer to
  // resolve from its own user-quoted field. It cannot override a wrong date.
  const field=root+(args.plan?'plan.time':args.scope?'scope':'asOf');
  return task.evidence?.some(e=>e.source==='user' && (e.field===field||e.field===field+'.start'||e.field===field+'.end') && sameTime(scope.time,parsedTime(e.quote||'')));
}

function coordinatedScopes(clause) {
  const parts=clause.split(/以及|还有(?=哪些|什么)|[和与、]|及(?=[\p{Script=Han}\d])/u).map(s=>s.trim()).filter(Boolean);
  const scopes=parts.map(literalScope);
  if (scopes.length<2 || !scopes.every(hasScope)) return [literalScope(clause)];
  // A metric mentioned only once can be shared by coordinated scopes, e.g.
  // “华东和华南的销售额”. Each of the two regions still needs a matching call.
  const metricIds=distinct(scopes.flatMap(s=>s.metrics));
  if (metricIds.length===1) for (const s of scopes) if (!s.metrics.length && !s.orders.length && !s.business) s.metrics=metricIds;
  // A bare metric following a metric with a qualifier shares that qualifier
  // inside this conjunction, e.g. “上月华东销售额和毛利率”.
  for (let i=1;i<scopes.length;i++) {
    const s=scopes[i], previous=scopes[i-1];
    if (!s.metrics.length||!previous.metrics.length||s.time||s.business||s.orders.length||
      ['regions','warehouses','products','lines','dimensions','costs'].some(k=>s[k].length)) continue;
    for (const k of ['regions','warehouses','products','lines','time','dimensions']) s[k]=previous[k];
  }
  return scopes;
}

export function requestCoverageIssues(question,draft) {
  const u=draft?.understanding, tasks=u?.tasks;
  if (!question || !tasks?.length || ['cancel','select_task'].includes(u.action) || tasks.every(t=>t.goal==='safety')) return [];
  const clauses=question.split(/[；;。！？!?，,＋+]|同时|另外|并且|然后|接着|(?=再(?:查|看|问))/gu).map(s=>s.trim()).filter(Boolean);
  // A rule can mention a metric without requesting its current value.
  const ruleRequests=tasks.filter(t=>t.goal==='rule_consultation').map(t=>t.request);
  const valueClause=clause=>Boolean(parsedTime(clause)||businessIdentifiers(clause).orderIds.length||warehouses.some(w=>clause.includes(w.name)||clause.includes(w.region)))
    && /有多少|是多少|几[箱单]|查(?:一下|看|询)/u.test(clause) && !/定义|公式|阈值|口径|怎么(?:算|计算)/u.test(clause);
  const needsQuery=clauses.filter(clause=>!ruleRequests.some(request=>request.includes(clause))||valueClause(clause));
  const scopes=needsQuery.flatMap(coordinatedScopes);
  const issues=new Set();
  for(const t of tasks){
    if(!t.request||stoppedFor(t,t.request))continue;
    if(t.goal!=='rule_consultation'&&/\bABC\b/iu.test(t.request)&&!t.calls?.some(c=>c.input?.plan?.analysis?.subject==='abc'))
      issues.add('所问的 ABC 分类需要库存分析的 abc 主题；无法按所问范围计算时，保留限制，不可改成普通库存查询。');
    if(/(?:类目|品类|产品线)/u.test(t.request)&&/(?:毛利率|毛利额)/u.test(t.request)&&!/(?:贡献|拖累|拉动)/u.test(t.request)&&/(?:降幅|跌幅|降得|跌得|下降|下滑|涨跌幅|变化幅度).{0,4}(?:最大|最多|最明显|排名|排行|排序)|领跌/u.test(t.request))
      issues.add('当前没有逐类目两期变化排名操作，不可用整体前期或单期分组替代；请保留这项限制。');
  }
  // Check the promised output, without converting a draft to another tool
  // or inferring a comparison baseline. An explicit limitation is acceptable.
  for(const t of tasks){
    if(!['metric_query','diagnosis'].includes(t.goal)||!t.request||stoppedFor(t,t.request))continue;
    const wording=tasks.length===1 ? question : t.request;
    if(t.goal==='metric_query'&&t.calls.some(c=>c.input?.plan?.domain==='inventory')&&
      mentionedQuantities(wording).some(q=>['physical','frozen','reserved','unreserved'].includes(q))&&
      !t.calls.some(c=>c.input?.plan?.analysis)){
      issues.add('库存汇总不能交付原文所问的实物、冻结或占用数量，请选择商品供给操作或明确保留这项限制。');
    }
    const purpose=explicitAnswerIntent(wording)||(/是多少|有多少|有几(?:单|箱)|几天/u.test(wording)?'result':null);
    if(!['attribution','performance','result'].includes(purpose))continue;
    const planned=t.calls.map(c=>c.tool==='explain_margin_change'?'attribution':c.input?.plan?.analysis?.focus
      || ({query:'result',performance:'performance',attribution:'attribution'}[c.input?.plan?.intent]));
    if(!planned.includes(purpose))issues.add('原文「'+t.request+'」需要'+({result:'直接查数',performance:'评价表现或比较变化',attribution:'解释原因'}[purpose])+'。请在业务操作的 purpose（指标汇总）或 focus（经营分析）中明确该目的，或使用相应诊断操作；不能以其他目的的查询替代。');
  }
  // For an explicitly added request with no catalogue literals, preserve an
  // independently identified task/limitation. No second model or inferred
  // business route is needed to detect a clause that disappeared altogether.
  const independent=question.split(/[；;＋+]|同时|另外|并且|然后|接着/u)
    .map(s=>s.replace(/^[，,\s]+|[，,。！？!?\s]+$/gu,'')).filter(Boolean);
  for (const text of independent.length>1?independent:[]) {
    if (hasScope(literalScope(text))||!/(?:查|预测|分析|计算|比较|看|估算|哪些|多少)/u.test(text)) continue;
    if (/^(?:能否|能不能|麻烦|帮忙|请|帮我)*(?:查(?:询|一下)?|看一下|看看|问一下)$/u.test(text)) continue;
    if (!tasks.some(t=>stoppedFor(t,text)||t.request?.trim() && text.includes(t.request.trim()) && t.calls?.length)) {
      issues.add('原文另有请求「'+text+'」，请保留对应任务或明确说明该项限制。');
    }
  }
  for (const clause of needsQuery) {
    for (const match of clause.matchAll(calendarComparison)) {
      if (negated(clause,match.index)) continue;
      if (!tasks.some(t=>stoppedFor(t,clause) && (t.request?.includes(match[0])||t.unresolved?.some(v=>v.quote?.includes(match[0]))))) {
        issues.add('「'+clause+'」要求'+match[0]+'。当前工具不支持该比较口径，请保留原文并明确标记不能提供的比较，不可用普通汇总或默认前期代替。');
      }
    }
  }
  const explicit=scopes.filter(hasScope);
  if (explicit.length>1 || explicit.some(s=>s.metrics.length>1) || ruleRequests.length&&needsQuery.some(valueClause)) {
    const subjects=new Map(tasks.map(t=>[t,taskProducts(question,{...t,bindings:t.bindings||[]})]));
    for (const s of explicit) {
      if (tasks.some(t=>stoppedFor(t,s.text))) continue;
      for (const m of s.metrics.length?s.metrics:[null]) {
        if (!tasks.some(t=>t.calls?.some((c,i)=>callCovers(s,m,t,c,i,subjects.get(t))))) {
          issues.add('原文「'+s.text+'」'+(m?'中的'+(metrics[m]?.label||'毛利'):'')+'缺少匹配该范围的实际查询参数或待确认事项。请保留各项独立条件。');
        }
      }
    }
  }
  return [...issues].map(message=>({code:'REQUEST_COVERAGE',capability:'planner',severity:'error',instancePath:'/understanding/tasks',message}));
}
