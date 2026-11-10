export const PLANNING_CONTRACT_VERSION = 'planning-v6' as const;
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
export type SupplyQuantity = 'physical'|'onHand'|'frozen'|'reserved'|'unreserved'|'inTransit';
type SourceTask = {runId:string;taskId:string};
export type ProductSupplyTask = {
  taskId:string;request:string;operation:'product_supply';
  arguments:{products:string[];quantities:SupplyQuantity[];region?:string;warehouse?:string;asOf?:string};
  sourceTask?:SourceTask;uncovered?:string[];dependsOn?:string[];
  evidence?:({field:string}&({source:'user';quote:string}|{source:'conversation';sourceTask:SourceTask}|{source:'dashboard'}))[];
  bindings?:{field:string;taskId:string;runId?:string;output:string;mode:'one'|'many';quote:string}[];
};
export type TaskDraft = {
  businessTask?:BusinessTask;boundary?:'unclear_goal'|'no_capability'|'off_topic';
  taskId:string; goal:'rule_consultation'|'metric_query'|'order_query'|'product_query'|'diagnosis'|'business_overview'|'safety'|'off_topic'|'unsupported';
  request:string; calls:ToolCall[]; skills:string[]; dependsOn:string[]; bindings:ResultBinding[];
  evidence:ConditionEvidence[]; unresolved:{field:string;quote:string;reason:string}[];
  comparisonClaims?:{metric:'sales_amount'|'sales_qty'|'net_revenue'|'gross_profit'|'gross_margin'|'fulfillment';direction:'up'|'down'|'flat';quote:string;basis:'preceding_period'|'other'}[];
};
export type Understanding = {
  action:'new_task'|'continue_task'|'answer_clarification'|'select_task'|'cancel'; confidence:number;
  tasks:TaskDraft[]; risk:RiskAssessment;
};
export type PlanDraft = {contractVersion:typeof PLANNING_CONTRACT_VERSION;understanding:Understanding;reasoning:string};
type ScopeArgs={period?:string;region?:string;warehouse?:string;product?:string;category?:string};
type BusinessArgs={
  explain_rule:{topic:string;reference?:{kind:'metric'|'rule';id:string}};
  lookup_orders:{orderIds:string[];asOf?:string};
  summarize_metrics:ScopeArgs & {metrics:string[];groupBy?:string[];purpose?:'result'|'performance'|'attribution';sales_cost?:'actual'|'standard'};
  analyze_fulfillment:ScopeArgs & {metric:string;focus?:string};
  analyze_inventory:ScopeArgs & {metric:string;focus?:string;subject?:string};
  analyze_profitability:ScopeArgs & {metric:string;focus?:string;sales_cost?:'actual'|'standard';bothMarginMeasures?:boolean};
  diagnose_margin:Omit<ScopeArgs,'warehouse'> & {sales_cost?:'actual'|'standard'};
  business_overview:Pick<ScopeArgs,'period'|'region'> & {sales_cost?:'actual'|'standard'};
};
type OperationTask<K extends keyof BusinessArgs> = Omit<ProductSupplyTask,'operation'|'arguments'> & {operation:K;arguments:BusinessArgs[K]};
export type BusinessTask=ProductSupplyTask | {[K in keyof BusinessArgs]:OperationTask<K>}[keyof BusinessArgs] |
  {taskId:string;request:string;operation:null;issue:'unclear_goal'|'no_capability'|'off_topic';reason:string};
export type PlannerProposal = Omit<PlanDraft,'understanding'> & {understanding:Omit<Understanding,'tasks'> & {tasks:BusinessTask[]}};
export type DefaultsSnapshot = {contractVersion:'business-defaults-v1';version:string;updatedAt:string|null;values:{salesDays:number;fulfillmentDays:number;turnoverDays:number;salesCost:'actual'|'standard'}};
export type Clarification = {taskId:string;fields:string[];reason:string;question:string;choices:{label:string;question:string}[]};
export type PlannedStep = {stepId:string;taskId:string;type:'workflow'|'tool'|'skill';capabilityId:string;dependsOn:string[];input:Record<string,any>};
export type ExecutionPlan = {
  disposition:'execute'|'clarify'|'cancel'|'refuse'|'handoff'|'no_data';
  route:'rule-consultation'|'ask'|'demo-order'|'product-supply'|'skills'|'safety'|'off_topic'|'handoff'|'cancel'|'composite';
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
