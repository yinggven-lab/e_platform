export const PLANNING_CONTRACT_VERSION = 'planning-v4' as const;
export type FieldSource = 'user' | 'conversation' | 'dashboard' | 'default' | 'result';
export type QueryPlan = {
  domain: 'sales' | 'finance' | 'inventory' | 'operations' | null;
  metrics: string[]; dimensions: string[];
  filters: { region: string | null; product: string | null; warehouse: string | null; product_line: string | null };
  time: { start: string | null; end: string | null }; methods: Record<string,string>;
  intent: 'query' | 'performance' | 'attribution' | 'refuse'; issue: string; confidence: number | null;
  analysis: null | { metric: string; focus: 'result'|'performance'|'attribution'|'method'|'action'|'orders'|'loss'; subject: 'standard'|'abc'|'coverage'|'arrival'|'priority' };
};
export type RiskAssessment = { level:'low'|'high'; category:string; reason:string };
export type ConditionEvidence = { field:string; source:FieldSource; quote?:string; taskId?:string; version?:string };
export type ToolCall = { tool:string; input:Record<string,any> };
export type ResultBinding = {field:string;runId?:string;taskId:string;callIndex:number;path:string;mode:'one'|'many';quote:string};
export type TaskDraft = {
  taskId:string; goal:'metric_query'|'order_query'|'product_query'|'diagnosis'|'business_overview'|'safety'|'off_topic'|'unsupported';
  request:string; calls:ToolCall[]; skills:string[]; dependsOn:string[]; bindings:ResultBinding[];
  evidence:ConditionEvidence[]; unresolved:{field:string;quote:string;reason:string}[];
  comparisonClaims?:{metric:'sales_amount'|'sales_qty'|'net_revenue'|'gross_profit'|'gross_margin'|'fulfillment';direction:'up'|'down'|'flat';quote:string;basis:'preceding_period'|'other'}[];
};
export type Understanding = {
  action:'new_task'|'continue_task'|'answer_clarification'|'select_task'|'cancel'; confidence:number;
  tasks:TaskDraft[]; risk:RiskAssessment;
};
export type PlanDraft = {contractVersion:typeof PLANNING_CONTRACT_VERSION;understanding:Understanding;reasoning:string};
export type DefaultsSnapshot = {contractVersion:'business-defaults-v1';version:string;updatedAt:string|null;values:{salesDays:number;fulfillmentDays:number;turnoverDays:number;salesCost:'actual'|'standard'}};
export type Clarification = {taskId:string;fields:string[];reason:string;question:string;choices:{label:string;question:string}[]};
export type PlannedStep = {stepId:string;taskId:string;type:'workflow'|'tool'|'skill';capabilityId:string;dependsOn:string[];input:Record<string,any>};
export type ExecutionPlan = {
  disposition:'execute'|'clarify'|'cancel'|'refuse'|'handoff'|'no_data';
  route:'ask'|'demo-order'|'product-supply'|'skills'|'safety'|'off_topic'|'handoff'|'cancel'|'composite';
  risk:RiskAssessment; selectedSkills:string[]; selectedTools:string[]; mandatoryCapabilities:string[];
  steps:PlannedStep[]; clarifications:Clarification[]; response?:{kind:string;content:string;choices?:{label:string;question:string}[]};
  defaults:DefaultsSnapshot; policyVersion:string;
};
export type TaskPlan = ExecutionPlan & {taskId:string;request:string;draft:TaskDraft;dependsOn:string[];deferred:boolean;
  marginFocus?:'gross_profit'|'gross_margin'|'both'|null;marginQuestion?:string;salesPremiseShown?:boolean;
  scope:{start:string;end:string;region:string|null;product:string|null;product_line:string|null;sales_cost:string};
};
export type Plan = PlanDraft & ExecutionPlan & {tasks:TaskPlan[];order:string[]};
// Persistent multi-task conversation lifecycle remains separate from this per-run DAG.
