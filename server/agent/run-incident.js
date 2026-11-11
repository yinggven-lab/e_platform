import {stepStage} from '../../shared/eval-case.js';
import {isPlanningError} from './planning-errors.js';

// Classify evidence recorded by the running product. An exception message, a
// blocked release or a high-risk question alone does not prove a bad answer.
const productFaults=new Set(['INVALID_ROUTE','INVALID_PLAN','INVALID_INPUT','INVALID_OUTPUT','MISSING_EXECUTION','INVALID_REPLY']);
const terminal=step=>step.status==='ERROR'||step.status==='BLOCKED';

export function runIncident(run){
  if(!run||run.status==='RUNNING'||run.status==='SUCCESS'&&!run.error)return null;
  const steps=run.steps||[],failed=steps.filter(terminal);
  const issue=(origin,step,reason,stage=stepStage(step))=>({origin,stage,runId:run.id??null,stepId:step?.stepId??null,reason});
  // The planner can record a service exception and return a safe empty plan.
  // Do not blame validation of that substitute for an upstream outage.
  const planner=steps.find(s=>s.type==='planner'&&s.output?.error);
  if(planner)return issue(productFaults.has(planner.output.errorCode)?'agent':'runtime',planner,planner.output.error);

  const validator=failed.find(s=>s.type==='validator');
  const invalid=(validator?.output?.errors||run.validationErrors||[]).find(v=>isPlanningError(v.code)||v.code==='PLANNER_NOT_ALLOWED');
  const brokenStep=failed.find(s=>productFaults.has(s.errorCode)||(s.evidenceIssue&&s.errorCode!=='JSON_PARSE_FAILED'));
  if(validator&&invalid)return issue('agent',validator,invalid.message);
  if(brokenStep)return issue('agent',brokenStep,brokenStep.error||run.error);
  const brokenTask=run.tasks?.find(t=>t.status==='ERROR'&&productFaults.has(t.errorCode));
  if(brokenTask)return issue('agent',null,brokenTask.error);
  if(productFaults.has(run.errorCode))return issue('agent',null,run.error,run.errorCode==='INVALID_REPLY'?'reply':null);
  if(!run.error&&run.status!=='ERROR'&&!failed.length)return null;

  const guard=steps.find(s=>s.name==='risk-check'&&s.output?.allowed===false);
  if((guard||run.riskResult?.checks?.some(c=>c.passed===false))&&run.riskResult?.allowed===false&&
     !failed.some(s=>s.name!=='risk-check'))return issue('guard',guard,run.riskResult.reason||'候选回复被风控拦截。','risk');
  // A fallback was released, but the trace does not attribute the problem.
  // Keep it available for review; do not infer a product bug from prose.
  if(run.error&&!run.errorCode&&run.riskResult?.allowed===true&&!failed.some(s=>s.errorCode)&&
    steps.some(s=>['tool','skill','workflow'].includes(s.type)&&s.name!=='risk-check'))
    return issue('unattributed',failed[0],run.error);
  return issue('runtime',failed[0],run.error||failed[0]?.error||'运行中断，没有足够依据判定回答质量。');
}
