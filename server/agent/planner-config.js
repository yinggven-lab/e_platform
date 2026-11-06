import { randomUUID } from 'node:crypto';
import { evidenceRequirements } from './validator.ts';

export class PlannerError extends Error {
  constructor(message,details=[],status=400){super(message);this.status=status;this.details=details;}
}
export function plannerConfiguration(store,skills,tools){
  return store.get('settings','planner')||{
    version:'initial',createdAt:null,changeNote:'初始配置',
    allowedSkills:skills.filter(s=>s.enabled&&s.availability.loadable).map(s=>s.id),
    allowedTools:tools.filter(t=>t.enabled).map(t=>t.id),mandatoryCapabilities:['risk-check'],
  };
}
export const plannerFields=['allowedSkills','allowedTools','mandatoryCapabilities'];
export function validatePlannerConfiguration(value,skills,tools){
  const errors=[],flag=(capability,message)=>errors.push({code:'INVALID_CONFIGURATION',capability,severity:'error',message});
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!plannerFields.includes(k)))throw new PlannerError('Planner 配置字段无效。');
  for(const field of plannerFields)if(!Array.isArray(value[field])||value[field].length>40||value[field].some(id=>typeof id!=='string'||id.length>80)||new Set(value[field]).size!==value[field].length)flag(field,'请提供不重复的能力标识列表：'+field);
  if(errors.length)throw new PlannerError('Planner 配置不合法。',errors);
  for(const [field,catalog]of [['allowedSkills',skills],['allowedTools',tools]])for(const id of value[field]){
    const entry=catalog.find(c=>c.id===id);
    if(!entry)flag(id,'能力不存在：'+id);
    else if(!entry.enabled||entry.availability&&!entry.availability.loadable)flag(id,'能力已停用或依赖未就绪：'+id);
  }
  if(!value.allowedTools.includes('risk-check')||!value.mandatoryCapabilities.includes('risk-check'))flag('risk-check','risk-check 必须可用并列入 mandatoryCapabilities。');
  for(const id of value.mandatoryCapabilities)if(![...value.allowedSkills,...value.allowedTools].includes(id))flag(id,'必要能力未列入 Planner 可选范围：'+id);
  for(const id of value.allowedSkills)for(const tool of new Set([...(skills.find(s=>s.id===id)?.requiredTools||[]),...(evidenceRequirements[id]||[])]))if(!value.allowedTools.includes(tool))flag(tool,id+' 依赖的工具未获 Planner 授权：'+tool);
  if(errors.length)throw new PlannerError('Planner 配置不合法。',errors);
  return Object.fromEntries(plannerFields.map(f=>[f,[...value[f]]]));
}
export function plannerCatalog(settings,skills,tools){
  const effectiveTools=tools.map(t=>({...t,enabled:t.enabled&&settings.allowedTools.includes(t.id)}));
  const effectiveSkills=skills.map(s=>({...s,enabled:s.enabled&&settings.allowedSkills.includes(s.id),availability:{...s.availability,loadable:s.availability.loadable&&settings.allowedSkills.includes(s.id)&&s.requiredTools.every(id=>effectiveTools.some(t=>t.id===id&&t.enabled))}}));
  return {skills:effectiveSkills,tools:effectiveTools};
}
export function savePlannerConfiguration(store,input,skills,tools){
  if(!input||Object.keys(input).some(k=>![...plannerFields,'expectedVersion','changeNote'].includes(k))||typeof input.expectedVersion!=='string'||typeof input.changeNote!=='string'||!input.changeNote.trim()||input.changeNote.length>300)throw new PlannerError('请提交配置版本和 1 至 300 字的 changeNote。');
  const fields=validatePlannerConfiguration(Object.fromEntries(plannerFields.map(f=>[f,input[f]])),skills,tools);
  store.db.exec('BEGIN IMMEDIATE');
  try{
    const before=plannerConfiguration(store,skills,tools);
    if(before.version!==input.expectedVersion)throw new PlannerError('Planner 已被其他页面修改，请重新加载后保存。',[],409);
    const after={...fields,version:randomUUID(),createdAt:new Date().toISOString(),changeNote:input.changeNote.trim()};
    if(!store.get('planner_versions',before.version))store.put('planner_versions',before.version,before);
    store.put('planner_versions',after.version,after);store.put('settings','planner',after);
    store.audit('更新 Planner 配置',{before:before.version,after:after.version,changeNote:after.changeNote});
    store.db.exec('COMMIT');return after;
  }catch(e){store.db.exec('ROLLBACK');throw e;}
}
