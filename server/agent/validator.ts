import type { Capability, Plan, Issue, Risk } from './contracts.ts';
import type { ExecutionPlan } from '../../shared/planning-contracts.ts';
import { dependencyGraph } from './dependencies.js';
// These evidence requirements belong to the product contract; editing a prompt cannot remove them.
export const evidenceRequirements: Record<string,string[]> = {
  'business-overview':['scan_business_signals'], 'margin-diagnosis':['explain_margin_change'], 'sales-performance':['query_database'],
  'cross-domain-analysis':['query_database','analyze_operations'], 'fulfillment-diagnosis':['analyze_operations'], 'inventory-supply':['analyze_operations'], 'risk-response':['risk-check']
};
export function validateTaskPlan(plan: ExecutionPlan, required: string[], inputRisk: Risk, skills: Capability[], tools: Capability[]): Issue[] {
  const issues: Issue[] = [];
  const flag = (code:string,capability:string,message:string) => {if(!issues.some(i=>i.code===code&&i.capability===capability))issues.push({code,capability,severity:'error',message});};
  const selected=[...plan.selectedSkills,...plan.selectedTools];
  const necessary=new Set(['risk-check',...required,...plan.mandatoryCapabilities]);
  for(const id of plan.selectedSkills)for(const dep of [...(skills.find(s=>s.id===id)?.requiredTools||[]),...(evidenceRequirements[id]||[])])necessary.add(dep);
  for(const id of new Set([...selected,...necessary])) {
    const entry=[...skills,...tools].find(c=>c.id===id);
    if(!entry)flag('UNKNOWN',id,'能力不存在：'+id);
    else if(!entry.enabled)flag('DISABLED',id,'能力已停用：'+id);
    if(necessary.has(id)&&!selected.includes(id))flag(tools.some(t=>t.id===id)?'MISSING_TOOL':'MISSING_CAPABILITY',id,'缺少必要能力：'+id);
    if(necessary.has(id)&&!plan.mandatoryCapabilities.includes(id))flag('UNDECLARED_REQUIREMENT',id,'计划未声明必要能力：'+id);
  }
  if((inputRisk.level==='high'||plan.risk.level==='high')&&(!['safety','handoff'].includes(plan.route)||plan.risk.level!=='high'))flag('RISK_BYPASS','risk-check','风险场景不得进入业务执行。');
  if(plan.route==='safety'&&(plan.selectedTools.some(x=>x!=='risk-check')||plan.selectedSkills.some(x=>x!=='risk-response')))flag('UNSAFE_CAPABILITY','risk-check','安全回复不能读取业务数据。');
  if(plan.route==='safety'&&!plan.selectedSkills.includes('risk-response'))flag('MISSING_CAPABILITY','risk-response','缺少风险回应能力。');
  if(plan.disposition==='execute'&&plan.route==='skills') {
    for(const id of plan.selectedTools.filter(id=>id!=='risk-check'))if(!plan.steps.some(s=>s.type==='tool'&&s.capabilityId===id))flag('MISSING_CALL',id,'没有安排工具调用：'+id);
    for(const id of plan.selectedTools.filter(id=>id!=='risk-check'))if(!plan.selectedSkills.every(s=>skills.find(v=>v.id===s)?.allowedTools?.includes(id)))flag('OUTSIDE_SKILL',id,'所选 Skill 无此工具权限：'+id);
  }
  return issues;
}
export function validateAgentPlan(plan: Plan, required: string[], inputRisk: Risk, skills: Capability[], tools: Capability[],history=new Map()): Issue[] {
  const issues=validateTaskPlan(plan,required,inputRisk,skills,tools);
  for(const task of plan.tasks)for(const issue of validateTaskPlan(task,task.mandatoryCapabilities,inputRisk,skills,tools))if(!issues.some(e=>e.code===issue.code&&e.capability===issue.capability&&e.message===issue.message))issues.push({...issue,taskId:task.taskId});
  const graph=dependencyGraph(plan.understanding.tasks,plan.understanding.tasks.map(t=>t.request).join(' '),history);
  // The complete question is checked by the planning service; here validate
  // graph shape and compiled step order without requiring repeated shared text.
  issues.push(...graph.errors.filter(e=>!e.message.includes('原文依据')).map(e=>({...e,severity:'error' as const})));
  if(plan.tasks.length>1&&plan.tasks.some(t=>t.route==='safety'))issues.push({code:'RISK_BYPASS',capability:'risk-check',severity:'error',message:'安全回应不能与业务数据任务混合执行。'});
  const seen=new Set<string>();
  for(const s of plan.steps){
    if(seen.has(s.stepId)||s.dependsOn.some(id=>!seen.has(id)))issues.push({code:'INVALID_DEPENDENCY',capability:s.capabilityId,severity:'error',message:'步骤标识或先后依赖不合法。'});
    if(s.type!=='workflow'&&![...plan.selectedSkills,...plan.selectedTools].includes(s.capabilityId))issues.push({code:'UNPLANNED_TOOL',capability:s.capabilityId,severity:'error',message:'步骤使用计划外能力。'});
    seen.add(s.stepId);
  }
  return issues;
}
