// These codes identify an invalid generated plan, not missing user input or
// an unavailable/unauthorized capability.
const codes=new Set(['INVALID_PLAN','INVALID_DEFAULTS','UNKNOWN','MISSING_TOOL','MISSING_CAPABILITY',
  'UNDECLARED_REQUIREMENT','MISSING_CALL','OUTSIDE_SKILL','INVALID_DEPENDENCY','UNPLANNED_TOOL',
  'REQUEST_COVERAGE','RISK_BYPASS','UNSAFE_CAPABILITY']);
export const isPlanningError=code=>codes.has(code);
