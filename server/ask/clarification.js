import { AS_OF, metrics, products, warehouses } from './catalog.js';
import { clarifyPlan, validPlan } from './plan.js';
import { methodScope } from '../../shared/calculation-methods.js';

const choice = (label, question = label) => ({ label, question });
export function confirmedConditions(plan) {
  if (!validPlan(plan)) return [];
  return [plan.metrics.map(id => metrics[id].label).join('、'),
    plan.time.start && plan.time.end ? `${plan.time.start} 至 ${plan.time.end}` : null,
    plan.filters.region, products.find(p => p.id === plan.filters.product)?.name || (plan.filters.product_line && plan.filters.product_line+'类目'),
    warehouses.find(w => w.id === plan.filters.warehouse)?.name,
    methodScope(plan.metrics, plan.methods)].filter(Boolean);
}
export function clarifyQuery(plan) {
  const result = clarifyPlan(plan);
  if (!result || result.refused || !validPlan(plan)) return result;
  const missing = [];
  if (!plan.metrics.length) missing.push('指标');
  if (!plan.time.start || !plan.time.end) missing.push('时间');
  let choices = result.choices, content = result.content;
  if (!plan.issue && missing.length) {
    if (missing[0] === '指标') content = '你想查看哪个指标？请先选择，已提供的条件会继续保留。';
    else if (missing[0] === '时间') content = `要查看哪个取值期间？数据更新到 ${AS_OF}。`;
  }
  if (plan.issue) {
    choices = [];
    // Ask only for a missing condition. Never substitute an unrelated complete question.
    if (missing.includes('指标')) choices = Object.entries(metrics).filter(([,m]) => m.domain === plan.domain && ['sales_amount','net_revenue','gross_margin','expense_ratio','on_hand','in_transit'].includes(m.id)).slice(0,4).map(([,m]) => choice(m.label, m.label));
    else if (missing.includes('时间')) choices = (plan.domain === 'inventory' ? ['当前'] : ['上月','本月','上季度']).map(v => choice(v));
  }
  if (!plan.issue && !plan.metrics.length) choices = (plan.domain === 'finance' ? ['费用率','经营费用'] : plan.domain === 'inventory' ? ['合格现存库存','确认待入库量'] : ['销售额','净销售收入','毛利率']).map(v => choice(v));
  return { ...result, content, choices, clarification: { missing, confirmed: confirmedConditions(plan), requested: missing[0] || '查询条件', dataDate: AS_OF } };
}
