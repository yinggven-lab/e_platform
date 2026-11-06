import { INITIAL_DEFAULTS } from './business-defaults.js';
// One catalog for interpretation, calculation, dashboard defaults and explanations.
export const calculationMethods = {
  sales_cost: {
    id: 'sales_cost', label: '成本口径', metricIds: ['gross_margin', 'gross_profit'], defaultOption: INITIAL_DEFAULTS.salesCost,
    options: {
      actual: { label: '实际成本', definition: '取已发货商品对应的出库批次成本，按实际发货数量计入；缺少记录时不换用其他成本。' },
      standard: { label: '标准成本', definition: '取同一销售范围对应的商品标准成本，按实际发货数量计入。' },
    },
  },
};

export const methodsSchema = {
  type: 'object', additionalProperties: false,
  properties: Object.fromEntries(Object.values(calculationMethods).map(m => [m.id, { enum: Object.keys(m.options) }])),
};

export function methodsForMetrics(metricIds, defaults = INITIAL_DEFAULTS) {
  return Object.values(calculationMethods).filter(m => m.metricIds.some(id => metricIds.includes(id))).map(m => ({ ...m, defaultOption: m.id === 'sales_cost' ? defaults.salesCost : m.defaultOption }));
}

export function resolveMethods(metricIds, selected = {}, defaults = INITIAL_DEFAULTS) {
  const applicable = methodsForMetrics(metricIds, defaults);
  for (const [id, option] of Object.entries(selected)) {
    if (!applicable.some(m => m.id === id) || !Object.hasOwn(calculationMethods[id].options, option)) throw new Error('统计口径不适用于本次指标或尚未支持。');
  }
  return Object.fromEntries(applicable.map(m => [m.id, selected[m.id] ?? m.defaultOption]));
}

export function methodDescriptions(metricIds, selected = {}, defaults = INITIAL_DEFAULTS) {
  const resolved = resolveMethods(metricIds, selected, defaults);
  return methodsForMetrics(metricIds, defaults).map(m => ({ id: m.id, label: m.label, optionId: resolved[m.id], ...m.options[resolved[m.id]] }));
}

export function applicableMethods(metricIds, selected = {}, defaults = INITIAL_DEFAULTS) {
  return resolveMethods(metricIds, Object.fromEntries(methodsForMetrics(metricIds).filter(m => selected[m.id]).map(m => [m.id, selected[m.id]])), defaults);
}

export function methodScope(metricIds, selected = {}) {
  return methodDescriptions(metricIds, selected).map(m => m.label).join(' · ');
}
