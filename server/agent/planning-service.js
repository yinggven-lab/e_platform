import { makePlan } from './planner.js';
import { normalizeDraft } from './normalize-plan.js';
import { validateAgentPlan } from './validator.ts';
import { plannerCatalog } from './planner-config.js';
import { dependencyGraph } from './dependencies.js';
import { requestCoverageIssues } from './request-coverage.js';

export function validateConfiguredPlan(decision,settings,skills,tools,context){
  if(decision.planningError)return [{code:decision.planningErrorCode,capability:'planner',severity:'error',message:decision.planningError}];
  decision.plan=normalizeDraft(decision,{...context,settings,skills});
  decision.required=decision.plan.mandatoryCapabilities;
  const errors=validateAgentPlan(decision.plan,decision.required,decision.inputRisk,skills,tools,context.input.historyResults);
  errors.push(...(decision.plan.validationErrors||[]));
  if (!context.input.contextIssue && decision.plan.understanding.action!=='select_task') {
    errors.push(...requestCoverageIssues(context.input.question,decision.draft));
  }
  for(const issue of dependencyGraph(decision.plan.understanding.tasks,context.input.question,context.input.historyResults).errors)if(!errors.some(e=>e.message===issue.message))errors.push(issue);
  for(const id of new Set([...decision.plan.selectedSkills,...decision.plan.selectedTools,...decision.required]))if(![...settings.allowedSkills,...settings.allowedTools].includes(id)){
    // The initial catalogue reflects availability; an explicit saved restriction
    // is an authorization decision even if that capability is also offline.
    if(settings.version==='initial'&&(tools.some(t=>t.id===id&&!t.enabled)||skills.some(s=>s.id===id&&(!s.enabled||!s.availability.loadable))))continue;
    errors.push({code:'PLANNER_NOT_ALLOWED',capability:id,severity:'error',message:'Planner 配置未授权此能力：'+id});
  }
  if(decision.plan.tasks.length>1&&decision.plan.tasks.some(t=>t.disposition==='refuse'&&t.route!=='off_topic'))errors.push({code:'ACCESS_DENIED',capability:'workspace',severity:'error',message:'组合查询包含未获工作区授权的范围，本次未发布。'});
  return errors;
}
export async function planRequest({settings,skills,tools,...options}){
  return makePlan({...options,...plannerCatalog(settings,skills,tools)});
}
