import { metrics, warehouses } from './catalog.js';

export const POLICY_GROUPS = { finance: '销售与经营指标', fulfillment: '订单履约指标', inventory: '库存与供应指标' };
export const POLICY_REGIONS = [...new Set(warehouses.map(w => w.region))];
export const DEFAULT_POLICY = { regions: null, groups: Object.keys(POLICY_GROUPS), version: 'workspace-default' };
export class PolicyError extends Error { constructor(message, code = 'denied') { super(message); this.status = 403; this.code = code; } }
export function workspacePolicy(store) { return store?.get('settings', 'workspace_policy') || structuredClone(DEFAULT_POLICY); }
export function validatePolicy(value) {
  if (!value || Object.keys(value).some(k => !['regions', 'groups'].includes(k)) ||
    !(value.regions === null || Array.isArray(value.regions) && value.regions.length && value.regions.every(r => POLICY_REGIONS.includes(r))) ||
    !Array.isArray(value.groups) || !value.groups.length || value.groups.some(g => !POLICY_GROUPS[g])) throw new Error('至少选择一个指标组；区域选择全部或现有区域。');
  return { regions: value.regions === null ? null : [...new Set(value.regions)], groups: [...new Set(value.groups)], version: new Date().toISOString() };
}
export function metricGroup(id) {
  if (!metrics[id]) return null;
  if (['fulfillment', 'average_cycle', 'overdue_orders'].includes(id)) return 'fulfillment';
  return ['sales', 'finance'].includes(metrics[id].domain) ? 'finance' : 'inventory';
}
export function checkAccess(policy, metricIds, region, warehouseId) {
  if (metricIds.some(id => !policy.groups.includes(metricGroup(id)))) throw new PolicyError('所需指标不在当前工作区开放范围内，请在运营后台核对访问策略。');
  const warehouseRegion = warehouseId ? warehouses.find(w => w.id === warehouseId)?.region : null;
  if (warehouseId && !warehouseRegion || region && warehouseRegion && region !== warehouseRegion) throw new PolicyError('区域与仓库范围不一致，本次未查询。');
  if (policy.regions && (!region || !policy.regions.includes(region) || warehouseRegion && !policy.regions.includes(warehouseRegion))) throw new PolicyError(`当前工作区仅开放${policy.regions.join('、')}，请选择其中一个区域查询。`, !region ? 'region-required' : 'denied');
}
export function authorizePlan(plan, policy) {
  checkAccess(policy, plan.metrics, plan.filters.region, plan.filters.warehouse);
  // ABC's detail contains sales revenue. Supply risk may use the classification internally.
  if (plan.analysis?.subject === 'abc' && !policy.groups.includes('finance')) throw new PolicyError('ABC 分类明细包含销售收入，需要同时开放销售与经营指标。');
}
