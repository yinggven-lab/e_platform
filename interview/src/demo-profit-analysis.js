// 只计算预置销售事实，不判断采购、促销等尚无单据支持的业务因果。
// 两个参数均来自对应期间 getDashboardData(...).finance.groups。
const sum = (rows, getter) => rows.reduce((value, row) => value + getter(row), 0);
const close = (a, b) => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));
const totals = rows => {
  const revenue = sum(rows, row => row.net_revenue), profit = sum(rows, row => row.gross_profit);
  return { revenue, cost: revenue - profit, profit, quantity: sum(rows, row => row.qty), margin: revenue > 0 ? profit / revenue * 100 : null };
};
const stateAt = (products, quantity, price, cost) => {
  const revenue = sum(products, product => quantity(product) * price(product));
  const totalCost = sum(products, product => quantity(product) * cost(product));
  return { revenue, cost: totalCost, profit: revenue - totalCost, margin: revenue > 0 ? (revenue - totalCost) / revenue * 100 : null };
};

export function analyzeProfit(currentGroups, previousGroups = []) {
  const current = totals(currentGroups.map(group => group.current));
  const previous = previousGroups.length ? totals(previousGroups.map(group => group.current)) : null;
  const previousBySku = new Map(previousGroups.map(group => [group.sku, group.current]));
  const comparable = current.revenue > 0 && previous?.revenue > 0 && currentGroups.length === previousGroups.length && currentGroups.every(group => group.current.qty > 0 && previousBySku.get(group.sku)?.qty > 0);
  if (!comparable) return { current, previous, comparable: false, products: [], factors: [], bridge: [], checks: [] };
  const products = currentGroups.map(group => {
    const c = group.current, p = previousBySku.get(group.sku);
    const unitPrice = c.net_revenue / c.qty, previousUnitPrice = p.net_revenue / p.qty;
    const unitCost = (c.net_revenue - c.gross_profit) / c.qty, previousUnitCost = (p.net_revenue - p.gross_profit) / p.qty;
    return { sku: group.sku, name: group.name, current: c, previous: p, quantity: c.qty, previousQuantity: p.qty, unitPrice, previousUnitPrice, unitCost, previousUnitCost, priceEffect: c.qty * (unitPrice - previousUnitPrice), costEffect: -c.qty * (unitCost - previousUnitCost), quantityEffect: (c.qty - p.qty) * (previousUnitPrice - previousUnitCost) };
  });
  const ratio = current.quantity / previous.quantity;
  const bridge = [
    { id: 'base', label: '前期', ...stateAt(products, p => p.previousQuantity, p => p.previousUnitPrice, p => p.previousUnitCost) },
    { id: 'volume', label: '只替换总销量', ...stateAt(products, p => p.previousQuantity * ratio, p => p.previousUnitPrice, p => p.previousUnitCost) },
    { id: 'mix', label: '再替换商品销量结构', ...stateAt(products, p => p.quantity, p => p.previousUnitPrice, p => p.previousUnitCost) },
    { id: 'price', label: '再替换净成交均价', ...stateAt(products, p => p.quantity, p => p.unitPrice, p => p.previousUnitCost) },
    { id: 'cost', label: '最后替换单位成本', ...stateAt(products, p => p.quantity, p => p.unitPrice, p => p.unitCost) },
  ];
  const labels = { volume: '总销量变化', mix: '商品销量结构', price: '净成交均价变化', cost: '单位成本变化' };
  const basis = { volume: '按前期商品销量占比同比例增减总箱数，价格与单位成本不变。', mix: '保持本期总箱数，将商品销量占比替换为本期，仍用前期价格与单位成本。', price: '保持本期销量与前期单位成本，替换为本期净成交均价。', cost: '保持本期销量与本期净成交均价，替换为本期单位成本。' };
  const factors = bridge.slice(1).map((after, index) => {
    const before = bridge[index];
    return { id: after.id, label: labels[after.id], amount: after.profit - before.profit, points: after.margin - before.margin, revenueChange: after.revenue - before.revenue, costChange: after.cost - before.cost, basis: basis[after.id], before, after };
  });
  const delta = { revenue: current.revenue - previous.revenue, cost: current.cost - previous.cost, profit: current.profit - previous.profit, margin: current.margin - previous.margin, quantity: current.quantity - previous.quantity };
  const growth = { revenue: delta.revenue / previous.revenue * 100, cost: previous.cost ? delta.cost / previous.cost * 100 : null, profit: previous.profit ? delta.profit / previous.profit * 100 : null, quantity: previous.quantity ? delta.quantity / previous.quantity * 100 : null };
  const checks = [
    { name: '收入减成本等于毛利额', passed: close(current.revenue - current.cost, current.profit) && close(previous.revenue - previous.cost, previous.profit) },
    { name: '顺序拆分金额合计等于毛利额差值', passed: close(sum(factors, factor => factor.amount), delta.profit) },
    { name: '逐步重算比率的百分点合计等于毛利率差值', passed: close(sum(factors, factor => factor.points), delta.margin) },
    { name: '商品成本影响合计等于整体成本因素', passed: close(sum(products, product => product.costEffect), factors.find(factor => factor.id === 'cost').amount) },
    { name: '桥接终点等于本期事实', passed: close(bridge.at(-1).revenue, current.revenue) && close(bridge.at(-1).profit, current.profit) },
  ];
  if (checks.some(check => !check.passed)) throw new Error('利润顺序分解与预置事实未核平。');
  return { current, previous, comparable: true, delta, growth, products, factors, bridge, checks };
}
