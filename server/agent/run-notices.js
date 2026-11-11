import {runNoticeText} from '../../shared/run-notices.js';
import {accessReply} from '../../shared/query-outcomes.js';

export function technicalNotice(error) {
  const code=error.errorCode??error.code;
  if(Object.hasOwn(runNoticeText,code))return code;
  if(error instanceof SyntaxError)return 'JSON_PARSE_FAILED';
  if(typeof code==='string'&&code.startsWith('ERR_SQLITE'))return 'SQL_QUERY_FAILED';
  if(error.name==='TimeoutError'||code==='STEP_TIMEOUT')return 'TIMEOUT';
  if(error.name==='AbortError'||code==='CANCELLED')return 'DISCONNECTED';
  if(['CHECK_FAILED','INVALID_OUTPUT','INVALID_REPLY'].includes(code))return 'INVALID_RESULT';
  return 'SERVICE_FAILED';
}

// A deliberate access or capability boundary is a business response. A
// thrown service error cannot be substituted for "no data" or a refusal.
export const accessDenied=e=>e.code==='ACCESS_DENIED'||e.status===403||e.issues?.some(i=>i.code==='ACCESS_DENIED');
export function businessFailure(error) {
  const issues=error.issues||[];
  if(error.code==='RISK_BLOCK')return '这次回答未通过安全检查，无法显示。';
  if(accessDenied(error))return accessReply;
  if(['SKILL_DISABLED','TOOL_DISABLED'].includes(error.code)||issues.length&&issues.every(i=>['DISABLED','PLANNER_NOT_ALLOWED'].includes(i.code)))
    return '这项查询所需的能力暂未开放。';
  return null;
}
