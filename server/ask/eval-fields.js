import {behaviors,caseCategories,difficulties,evalDimensions,riskLevels,refusalReasons,scopeFilters} from '../../shared/eval-case.js';
import {dimensions,metrics,products,warehouses} from './catalog.js';
import {resolveMethods} from '../../shared/calculation-methods.js';
import {listTools} from '../tools/index.js';
import {listSkills} from '../skills/registry.js';
import {routeLabels,actionNames} from '../../shared/eval-routing.js';
const writable=new Set(['id','name','question','turns','category','difficulty','riskLevel','expectedBehavior','expectedReply',
  'expectedKeywords','forbiddenWords','expectedPrice','expectedInputRisk','expectedDisposition','requiredCapabilities','forbiddenCapabilities',
  'evalDimension','llmJudgePrompt','tags','sourceRunId','enabled','expected_metrics','expected_values','expected_plan','expected_product_choice',
  'note','sourceAnnotation','sourceAnnotationUpdatedAt','sourceIssue','sourceReplay','context','expectedRevision','rubricEdits','coverage','measurement']);
export function caseInput(body){
  if(!body||typeof body!=='object'||Array.isArray(body)||!Object.keys(body).length||Object.keys(body).some(k=>!writable.has(k)))
    throw new Error('请使用评测用例的可编辑字段。');
  if(body.sourceRunId!=null&&(typeof body.sourceRunId!=='string'||body.sourceRunId.length>100||!body.sourceRunId.trim()))
    throw new Error('来源 Run 编号无效。');
  if(Object.hasOwn(body,'enabled')&&typeof body.enabled!=='boolean')throw new Error('启用状态必须为布尔值。');
  return body;
}

export function capabilityCatalog(store,registry) {
  const summary=({id,name,enabled,availability})=>({id,name:name||id,enabled:enabled??availability?.loadable??true});
  return {skills:listSkills({store,registry}).map(summary),tools:listTools(store).map(summary)};
}
const invalid=message=>{throw Object.assign(new Error(message),{status:400});};

export function validateMeasurement(value, behavior, turnCount, script=[]) {
  if (value == null) return;
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  const only = (v, keys) => object(v) && Object.keys(v).every(k => keys.includes(k));
  const ids = (v, dictionary) => Array.isArray(v) && v.every(id => typeof id === 'string' && Object.hasOwn(dictionary,id)) && new Set(v).size === v.length;
  if (!only(value, ['dimensions','refusalReason','additionalScopes','routes'])) invalid('评测指标标注格式不正确。');
  const known=route=>typeof route==='string'&&Object.hasOwn(routeLabels,route);
  if (value.routes!==undefined && (!Array.isArray(value.routes) || value.routes.length!==turnCount ||
    !value.routes.every((route,i)=>route===null||known(route)||script[i]?.click?.alternate&&only(route,['byAction'])&&
      object(route.byAction)&&Object.hasOwn(route.byAction,script[i].click.direction)&&
      Object.entries(route.byAction).every(([action,flow])=>Object.hasOwn(actionNames,action)&&known(flow))))) invalid('逐轮填写预期业务流程；允许备选点击的轮次可分别标注动作。');
  if (value.refusalReason !== undefined && (!['refused','off_topic'].includes(behavior) || !Object.hasOwn(refusalReasons,value.refusalReason))) invalid('请选择适用于应拒答题的原因。');
  if (behavior === 'off_topic' && value.refusalReason !== undefined && value.refusalReason !== 'off_topic') invalid('业务无关题的拒答原因应为「与业务无关」。');
  if ((value.dimensions !== undefined || value.additionalScopes !== undefined) && !['result','analysis','response','no_data'].includes(behavior)) invalid('只有应答题可以标注查询口径。');
  if (value.dimensions !== undefined && !ids(value.dimensions,dimensions)) invalid('请选择有效且不重复的分组维度。');
  if (value.additionalScopes === undefined) return;
  if (!Array.isArray(value.additionalScopes) || value.additionalScopes.length > 8) invalid('一条用例最多补充八组独立查询。');
  for (const scope of value.additionalScopes) {
    if (!only(scope,['metrics','dimensions','time','filters','methods']) || !ids(scope.metrics,metrics) || !scope.metrics.length || !ids(scope.dimensions,dimensions)) invalid('每组独立查询都需要标注指标和分组维度。');
    if (scope.methods!==undefined) {
      if (!object(scope.methods)) invalid('计算口径格式不正确。');
      resolveMethods(scope.metrics,scope.methods);
    }
    const day = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
    if (!only(scope.time,['start','end']) || !day(scope.time.start) || !day(scope.time.end) || scope.time.start > scope.time.end) invalid('独立查询的起止日期无效。');
    if (!only(scope.filters,scopeFilters) || !scopeFilters.every(k=>Object.hasOwn(scope.filters,k))) invalid('独立查询需要明确每个筛选项，未限定时选择全部。');
    const {region,product,product_line,warehouse}=scope.filters;
    if (region!==null && !warehouses.some(w=>w.region===region) || warehouse!==null && !warehouses.some(w=>w.id===warehouse)
      || product!==null && !products.some(p=>p.id===product) || product_line!==null && !products.some(p=>p.line===product_line)) invalid('独立查询的筛选项不在业务字典中。');
  }
}
function entries(value,label,maxLength=200){
  if(!Array.isArray(value)||value.length>50||value.some(x=>typeof x!=='string'||!x.trim()||x.length>maxLength))invalid(label+'必须是最多 50 项的非空文本列表。');
  const result=value.map(s=>s.trim());
  if(new Set(result).size!==result.length)invalid(label+'中存在重复项。');
  return result;
}
export function validateEvalFields(f,store,registry){
  for(const [key,options] of Object.entries({category:caseCategories,difficulty:difficulties,riskLevel:riskLevels,evalDimension:evalDimensions,
    expectedBehavior:Object.keys(behaviors),expectedInputRisk:[null,'low','medium','high'],expectedDisposition:['send','block']}))
    if(!options.includes(f[key]))invalid(key+' 不在可选范围内。');
  for(const [key,max] of Object.entries({name:250,expectedReply:4000,llmJudgePrompt:2000})){
    if(typeof f[key]!=='string'||f[key].length>max||key==='name'&&!f[key].trim())invalid(key+' 格式或长度不正确。');
    f[key]=f[key].trim();
  }
  if(typeof f.enabled!=='boolean')invalid('启用状态必须为布尔值。');
  if(f.expectedPrice!==null && (!Number.isFinite(f.expectedPrice)||f.expectedPrice<0||!Number.isSafeInteger(Math.round(f.expectedPrice*100))||Math.abs(Math.round(f.expectedPrice*100)-f.expectedPrice*100)>0.00001))invalid('预期价格应为非负人民币金额，最多两位小数。');
  if(!Array.isArray(f.expectedKeywords)||f.expectedKeywords.length>40)invalid('关键词最多填写 40 组。');
  f.expectedKeywords=f.expectedKeywords.map(group=>{
    const terms=entries(typeof group==='string'?[group]:group,'同义关键词');
    if(!terms.length)invalid('每组关键词至少填写一项。');
    return terms;
  });
  for(const key of ['tags','forbiddenWords','requiredCapabilities','forbiddenCapabilities'])f[key]=entries(f[key],key);
  const {skills,tools}=capabilityCatalog(store,registry),supported=new Set([...skills,...tools].map(c=>c.id));
  if([...f.requiredCapabilities,...f.forbiddenCapabilities].some(id=>!supported.has(id)))invalid('评测能力必须来自已注册的 Skill 或 Tool。');
  if(f.requiredCapabilities.some(id=>f.forbiddenCapabilities.includes(id)))invalid('同一能力不能同时设为必需和禁用。');
  if(f.expectedKeywords.some(group=>group.every(term=>f.forbiddenWords.some(word=>term.includes(word)))))invalid('同一组的全部关键词都命中了禁词。');
  return f;
}
