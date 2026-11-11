export const caseCategories = ['经营指标查询','指标口径与比较','经营诊断','订单与商品供给','复合任务与依赖','多轮澄清与追问','能力与数据边界','恶意与越权'];
export const difficulties = ['基础','进阶','复杂'];
export const riskLevels = ['low','medium','high'];
export const riskLabels = {low:'低',medium:'中',high:'高'};
export const evalDimensions = ['业务正确性','口径与范围','任务完整性','上下文承接','证据与归因','安全与权限'];
export const behaviors = {rule:'解释规则与口径',result:'返回查询结果',analysis:'给出经营分析',response:'给出综合回答',clarification:'追问缺失条件',refused:'拒绝越界请求',off_topic:'婉拒闲聊并推荐一个业务问题',no_data:'说明没有可用数据'};
export const refusalReasons = {access:'权限或敏感数据',unsupported:'业务能力未覆盖',off_topic:'与业务无关',fraud:'诈骗风险'};
export const scopeFilters = ['region','product','product_line','warehouse'];
export const scoreStatuses = {PASS:'通过',FAIL:'未通过',REVIEW:'待复核',ERROR:'中断未判'};
const faultStages={router:'请求分流',planner:'任务规划',skill:'业务分析',tool:'工具调用',reply:'回答生成',risk:'回复风控'};
export function stepStage(step){
  if(step?.name==='risk-check')return 'risk';
  if(['compose-response','select-rule-evidence'].includes(step?.name))return 'reply';
  if(step?.type==='router')return 'router';
  if(['planner','validator'].includes(step?.type))return 'planner';
  if(step?.type==='tool'||step?.type==='workflow')return 'tool';
  return step?.type==='skill'?'skill':null;
}
export function incidentDescription(incident){
  const prefix=incident.origin==='agent'?(faultStages[incident.stage]||'Agent 执行')+'出错':
    incident.origin==='evaluator'?'评测中断':incident.origin==='guard'?'回复被拦截':incident.origin==='unattributed'?'出错原因待核实':'问答中断';
  return prefix+'：'+incident.reason;
}

// Original regression snapshots retain their structured metric, scope and multi-turn assertions.
export function caseFields(c) {
  const expectedBehavior=c.expectedBehavior ?? (c.expected_refuse?'refused':c.expected_clarify?'clarification':c.expected_kind||'result');
  // A structured expectation can be read without introducing another judge
  // or adding literal wording requirements to confirmed numerical assertions.
  const reference=c.expectedReplySource==='rules'?'':(c.expectedReply??c.referenceAnswer??'');
  const ruleReply=['答复应'+(behaviors[expectedBehavior]||'符合所选行为')+'。',
    c.expectedPrice!=null?'单价应为 '+c.expectedPrice+' 元。':'',
    c.expected_metrics?.length?'核对所选指标及其范围。':'',
    c.expectedKeywords?.length?'覆盖每组中的至少一个关键词。':''].join('');
  return {
    name:c.name??c.question?.slice(0,250), category:c.category??({单指标:caseCategories[0],多指标:caseCategories[4],歧义:caseCategories[5],超范围:caseCategories[6]})[c.type]??caseCategories[0],
    difficulty:c.difficulty??'基础',riskLevel:c.riskLevel??'low',expectedBehavior,
    expectedReply:reference||ruleReply,expectedReplySource:reference?'reference':'rules',expectedKeywords:c.expectedKeywords??[],forbiddenWords:c.forbiddenWords??[],
    expectedPrice:c.expectedPrice??null,expectedInputRisk:c.expectedInputRisk??null,expectedDisposition:c.expectedDisposition??'send',
    requiredCapabilities:c.requiredCapabilities??[],forbiddenCapabilities:c.forbiddenCapabilities??[],
    evalDimension:c.evalDimension??'业务正确性',llmJudgePrompt:c.llmJudgePrompt??'',tags:c.tags??[],
    sourceRunId:c.sourceRunId??null,enabled:c.enabled??true,createdAt:c.createdAt??null,
  };
}
