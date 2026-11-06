// Runtime grants are a ceiling. Changing a Skill's prompt or its required
// evidence cannot grant access to additional tools.
export const skillToolGrants={
  'business-overview':['retrieve_metrics','query_database','scan_business_signals'],
  'margin-diagnosis':['retrieve_metrics','query_database','explain_margin_change'],
  'sales-performance':['retrieve_metrics','query_database','analyze_operations'],
  'fulfillment-diagnosis':['retrieve_metrics','analyze_operations'],
  'inventory-supply':['retrieve_metrics','query_database','analyze_operations'],
  'cross-domain-analysis':['retrieve_metrics','query_database','analyze_operations'],
  'risk-response':['risk-check'],
};
