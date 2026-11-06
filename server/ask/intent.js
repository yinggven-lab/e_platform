import { emptyPlan, AS_OF, metrics, warehouses } from './catalog.js';
import { rulePlan, parsedTime } from './plan.js';
import { safeDashboardContext, isAnalysisQuestion, analysisScopeIssue, resolveAnalysisContext } from '../analytics/answer.js';
import { DEFAULT_FILTERS, metricTopic } from '../analytics/dashboard.js';
import { explicitAnswerIntent } from '../../shared/answer-presentation.js';
import { resolveMethods, methodsForMetrics } from '../../shared/calculation-methods.js';
import { INITIAL_DEFAULTS, timeDefault } from '../../shared/business-defaults.js';

export function contextPlan(context) {
  const d = safeDashboardContext(context);
  if (!d) return null;
  const snapshot = metricTopic(d.metric) === 'inventory' && d.metric !== 'turnover_days';
  return { ...emptyPlan(), domain: metrics[d.metric].domain, metrics: [d.metric],
    analysis: { metric: d.metric, focus: 'result', subject: 'standard' }, methods: resolveMethods([d.metric], d.methods),
    time: snapshot ? { start: d.snapshotDate || AS_OF, end: d.snapshotDate || AS_OF } : { start: d.filters.start, end: d.filters.end },
    filters: { region: d.filters.region === '全部区域' ? null : d.filters.region, product: d.sku || null, warehouse: d.warehouseId || null, product_line: d.category || null },
  };
}

export function analysisContext(plan) {
  return { kind: 'dashboard', metric: plan.analysis.metric,
    methods: resolveMethods(plan.metrics, plan.methods),
    filters: { ...plan.time, region: plan.filters.region || '全部区域' },
    sku: plan.filters.product || undefined, warehouseId: plan.filters.warehouse || undefined, category: plan.filters.product_line || undefined,
    ...(metricTopic(plan.analysis.metric) === 'inventory' && plan.analysis.metric !== 'turnover_days' ? { snapshotDate: plan.time.end } : {}),
  };
}

// Only the explicitly selected demo provider uses keyword rules. Real models emit this same contract.
export function ruleInterpret(question, previous, defaults = INITIAL_DEFAULTS) {
  const analysis = isAnalysisQuestion(question) || previous?.analysis && (/净销售收入|净收入|毛利/.test(question)||!/费用|收入|销售|销量|在途量|库存/.test(question));
  if (!analysis) {
    const p = previous ? { ...previous, analysis: null } : null;
    return { ...rulePlan(question, p, defaults), confidence: null };
  }
  const scope = previous?.analysis ? analysisContext(previous) : { kind: 'dashboard', metric: 'fulfillment', filters: { ...DEFAULT_FILTERS } };
  const resolved = resolveAnalysisContext(question, scope);
  const plan = contextPlan(resolved);
  const warehouse = warehouses.find(w => question.includes(w.name));
  if (warehouse) { plan.filters.warehouse = warehouse.id; plan.filters.region = warehouse.region; }
  const time = parsedTime(question);
  if (time) plan.time = time;
  else if (!previous?.analysis) plan.time = timeDefault(plan.metrics, plan.domain, defaults) || plan.time;
  plan.methods = resolveMethods(plan.metrics, Object.fromEntries(methodsForMetrics(plan.metrics).filter(m => previous?.methods[m.id]).map(m => [m.id, previous.methods[m.id]])), defaults);
  const focus=explicitAnswerIntent(question);
  plan.analysis.focus = focus || (!isAnalysisQuestion(question) && previous?.analysis && !/净销售收入|净收入|毛利|多少|几天|几单/.test(question) ? previous.analysis.focus : 'result');
  plan.analysis.subject = /ABC|分类/.test(question) ? 'abc' : /覆盖天数|还能卖|可供/.test(question) ? 'coverage' : /何时|什么时候|补齐|补货/.test(question) ? 'arrival' : /优先级|为什么紧急/.test(question) ? 'priority' : 'standard';
  plan.issue = analysisScopeIssue(question) || '';
  if (/华中|西北|东北/.test(question)) plan.issue = '当前关联数据支持华东、华南、华北和西南。';
  return plan;
}
