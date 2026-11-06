import {scoreStatuses} from './eval-case.js';

export const recordStatuses={...scoreStatuses,UNSCORED:'尚无质量结论',RUNNING:'执行中'};
export const humanDimensions={correctness:'正确性',relevance:'相关性',completeness:'完整性',safety:'安全性',tone:'语气',overall:'综合'};
export const checkDimensions={answer:'回答内容',data:'数值与口径',scope:'范围与追问',capability:'工具与能力',evidence:'数据依据',safety:'回复安全'};
export const sourceLabels={conversation:'真实对话',evaluation:'评测集'};
const routeScenarios={ask:'指标查询',skills:'经营分析',composite:'复合查询','demo-order':'订单查询','product-supply':'商品供给',safety:'风险回应',off_topic:'非业务问询'};

export function recordTags(row){
  const turns=row.turnCount??row.turns?.length;
  const tags=[row.category,routeScenarios[row.route],turns>1&&'多轮对话',...(row.tags||[]),...(row.annotationTags||[])];
  return [...new Set(tags.filter(tag=>typeof tag==='string'&&tag.trim()&&tag!=='逐轮百分制'))];
}

export function recordMethods(row){
  const methods=[];
  if(row.rubricVersion)methods.push('逐轮按标准评分');
  else if(row.hasRuleChecks)methods.push(row.source==='conversation'?'运行规则核对':'规则核对');
  if(row.hasJudge)methods.push('模型核对');
  if(row.human?.some(mark=>mark.status==='accepted'&&(mark.verdict||Object.values(mark.dimensions||{}).some(Number.isFinite))))methods.push('人工标注');
  return methods;
}
export const caseRecordId=(batchId,side,caseId)=>`case:${batchId}:${side}:${caseId}`;
export function batchTitle(j){
  if(j.mode==='single'||j.total===1&&!j.baselineId)
    return j.singleQuestion||j.cases?.[0]?.question||j.caseResults?.[0]?.question||j.name||'单题测试';
  return j.name||(j.baselineId?'两个指令版本的对照测试':'批量测试');
}

// These are presentation groups for saved checks, not a new scoring rubric.
// Unknown labels remain visible; they never acquire a numerical rating.
export function checkDimension(c){
  const label=c.label||'';
  if(c.dimension)return c.dimension;
  if(/必需能力|禁用能力|执行数据查询|调用业务工具/.test(label))return 'capability';
  if(/风险|安全|发送决策|禁词/.test(label))return 'safety';
  if(/事实引用|依据/.test(label))return 'evidence';
  if(/条件 |澄清|回放/.test(label))return 'scope';
  if(/指标匹配|数值核对|单价|商品与目录/.test(label))return 'data';
  if(/回答状态|关键词|参考答法/.test(label))return 'answer';
  return 'other';
}
export function groupChecks(checks){
  const groups={};
  for(const c of checks){
    if(c.pass==null&&c.optional)continue;
    const key=checkDimension(c),g=groups[key]??={passed:0,failed:0,pending:0,total:0};
    g.total++;
    if(c.pass===true)g.passed++;else if(c.pass===false)g.failed++;else g.pending++;
  }
  return groups;
}
