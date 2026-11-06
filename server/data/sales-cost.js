import { calculationMethods } from '../../shared/calculation-methods.js';

// Storage columns retain their source names; business meaning is defined centrally.
const columns = { actual: 'financial_cost_cents', standard: 'business_cost_cents' };
export function salesCostColumn(methods = {}) {
  const selected = methods.sales_cost ?? calculationMethods.sales_cost.defaultOption;
  if (!Object.hasOwn(columns, selected)) throw new Error('不支持的销售成本取值。');
  return columns[selected];
}
