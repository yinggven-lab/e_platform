import {executionStepName} from '../../shared/eval-diagnosis.js';
import {runNoticeText} from '../../shared/run-notices.js';
import {toolDefinitions} from '../tools/definitions.js';
import {technicalNotice} from './run-notices.js';
import {isScopeOnly} from './rule-answer.js';
import {metrics,rules} from '../../shared/metrics.js';
import {defaultFields} from '../../shared/business-defaults.js';

// This is the only view of the trace sent to business chat. Never include
// prompts, proposed arguments, tool results, candidate replies or exceptions.
const toolNames=new Map(toolDefinitions.map(t=>[t.id,t.name]));
const routes={order:'订单查询 · 固定流程',supply:'商品供给 · 固定流程',metric:'指标取数 · 固定流程',rule:'规则咨询 · 固定流程',planner:'Planner · 任务规划',system:'系统处理'};
const destinations={ask:'指标查询','demo-order':'订单进度','product-supply':'商品供给','rule-consultation':'规则咨询',skills:'经营分析',safety:'安全回应',off_topic:'业务范围说明',handoff:'人工处理',cancel:'结束查询',composite:'组合查询'};
const taskNames={lookup_orders:'订单进度',product_supply:'商品供给',summarize_metrics:'指标取数',explain_rule:'规则咨询',analyze_fulfillment:'订单履约',analyze_inventory:'库存分析',analyze_profitability:'盈利分析',diagnose_margin:'毛利诊断',business_overview:'经营概览'};
const stops={
  NO_DATA:['缺少数据','查询范围内没有足够的数据，不能据此判定结果为零。'],
  NEEDS_INPUT:['待补充条件','需要补充信息，才能继续这项查询。'],
  BLOCKED:['未执行','这项任务需要的条件或能力不可用。'],
  PARTIAL:['部分完成','只取得了部分所需依据。'],
  DEGRADED:['依据不足','现有依据不足以完整回答这项问题。'],
  ERROR:['执行失败','这项任务未能完成。'],
};
const failed=s=>s?.status==='ERROR'||s?.status==='BLOCKED';
function authorityName(source){
  if(source.kind==='workspace_setting'&&Object.hasOwn(defaultFields,source.locator))return '工作区配置 › '+defaultFields[source.locator].label;
  if(source.kind==='metric'&&Object.hasOwn(metrics,source.locator))return '指标口径 › '+metrics[source.locator].label;
  if(source.kind==='rule'&&Object.hasOwn(rules,source.locator))return '规则目录 › '+rules[source.locator].label;
}
function problem(code){
  if(['RISK_BLOCK','ACCESS_DENIED'].includes(code))return code==='RISK_BLOCK'?'回复未通过发布检查。':'当前工作区没有这项查询的权限。';
  if(['TOOL_DISABLED','SKILL_DISABLED','BLOCKED','MISSING_EXECUTION'].includes(code))return '本次查询需要的能力未能执行。';
  return runNoticeText[technicalNotice({code})];
}

export function chatOrchestration(run,documentTitle=()=>null){
  const steps=run.steps||[],tasks=run.plan?.tasks||[],states=run.tasks||[];
  const live=run.status==='RUNNING',nodes=[];
  const labelFor=t=>taskNames[t?.draft?.businessTask?.operation]||destinations[t?.route]||'业务任务';
  const group=id=>{const i=tasks.findIndex(t=>t.taskId===id);return tasks.length>1&&i>=0?'任务 '+(i+1)+' · '+labelFor(tasks[i]):undefined;};
  function node(s,kind,title,extra={}){
    const state=s.status==='RUNNING'?(live?'running':'stopped'):failed(s)?'failed':'done';
    return {id:s.stepId,kind,title,state,group:group(s.taskId),startedAt:s.startedAt,
      durationMs:state==='running'||state==='stopped'?null:s.durationMs,
      ...(state==='failed'&&{note:problem(s.errorCode||run.errorCode)}),...extra};
  }
  const publicSteps=(list)=>{
    const nameOf=p=>[p.docTitle||documentTitle(p)||p.doc,p.section,p.topic].filter(Boolean).join(' › ');
    const showSources=live||Boolean(run.riskResult?.allowed)&&!run.presentation?.answer?.actions?.includes('access');
    for(const s of list){
      if(s.type==='router'){
        const destination=s.output?.source==='direct'&&s.output.route==='order'?'订单进度 · 单号直查':routes[s.output?.route];
        nodes.push(node(s,'route','请求分流',{destination,...(s.output?.source==='direct'&&{note:'按问题中的订单号直接查询进度。'})}));
      }else if(s.type==='entry'){
        nodes.push(node(s,'route','请求分流',{destination:destinations[run.plan?.route],note:'按本轮的安全要求或已选操作处理。'}));
      }else if(s.type==='planner'){
        nodes.push(node(s,'planner','规划处理步骤',{note:failed(s)?problem(s.errorCode||run.errorCode):tasks.length?'安排的任务：'+tasks.map(labelFor).join('、')+'。':'根据问题决定如何处理。'}));
      }else if(s.type==='tool'&&s.name!=='risk-check'||s.type==='skill'){
        const hits=showSources&&s.status==='OK'&&(s.name==='retrieve_rules'?s.output?.passages:s.name==='retrieve_metrics'?s.output?.sources:null);
        const sections=Array.isArray(hits)?[...new Set([...hits.map(nameOf),...(s.output.authorities||[]).map(authorityName).filter(Boolean)])]:null;
        nodes.push(node(s,s.type,s.displayName||toolNames.get(s.name)||executionStepName(s),{capability:s.name,
          ...(sections&&{sections,note:sections.length?'本次检索返回的资料。':'本次检索没有返回相关章节。'})}));
      }else if(s.name==='select-rule-evidence'||s.name==='coze-run'||s.name==='coze-resume'){
        const evidence=showSources&&s.name==='select-rule-evidence'&&s.output?.claims?s.output:null;
        const hits=list.find(t=>t.name==='retrieve_rules')?.output?.passages||[];
        const cited=evidence?hits.filter(p=>evidence.sources.some(source=>source.id===p.id)):[];
        const boundary=new Set(cited.filter(isScopeOnly).map(p=>p.id));
        const answered=evidence?.claims.some(c=>c.sourceIds.some(id=>!boundary.has(id)));
        nodes.push(node(s,'workflow',s.name==='select-rule-evidence'?'核对规则依据':'Coze 云端查询',evidence?{
          sections:[...new Set([...cited.map(nameOf),...evidence.sources.map(authorityName).filter(Boolean)])],note:!answered?'未找到能直接回答所问事项的条文。':evidence.uncovered.length?'部分问题有条文依据，其余未找到对应规则。':'回复依据以下已核对的条文或配置。',
        }:{}));
      }else if(failed(s)&&s.type==='validator'){
        nodes.push(node(s,'check',s.name==='resolve-dependencies'?'衔接前项结果':'确认执行条件'));
      }else if(failed(s)&&s.name==='query'&&!list.some(t=>t!==s&&failed(t)&&t.type==='tool'&&t.taskId===s.taskId)){
        nodes.push(node(s,'workflow','执行指标查询'));
      }
    }
  };
  publicSteps(steps.filter(s=>!s.taskId));
  const taskIds=[...new Set([...states.map(t=>t.taskId),...steps.map(s=>s.taskId).filter(Boolean)])];
  for(const id of taskIds){
    const own=steps.filter(s=>s.taskId===id);
    publicSteps(own);
    const t=states.find(x=>x.taskId===id),a=t?.presentation?.answer;
    const stop=a?.ruleCoverage==='unanswered'?['未找到对应规定','没有可直接回答问题的条文，可申请人工核实。']:a?.actions?.includes('access')?['权限不足','需要向工作区管理员申请权限。']:a?.emptyResult?['查询为空','未查询到符合条件的记录。']:stops[t?.status];
    if(stop&&!own.some(failed)){
      const dependent=t.status==='BLOCKED'&&(t.plan?.dependsOn||t.dependsOn||[]).some(dep=>states.some(r=>r.taskId===dep&&r.status!=='SUCCESS'));
      nodes.push({id:'outcome:'+id,kind:'outcome',title:dependent?'等待上游结果':stop[0],state:t.status==='ERROR'?'failed':'limited',
        group:group(id),note:dependent?'前置任务没有返回可用结果，这一步没有执行。':stop[1]});
    }
  }
  const publish=steps.filter(s=>s.name==='compose-response'||s.name==='risk-check');
  if(publish.length){
    const blocked=publish.find(s=>failed(s)||s.name==='risk-check'&&s.output?.allowed===false);
    const active=publish.find(s=>s.status==='RUNNING');
    const current=blocked||active||publish.at(-1);
    const ms=publish.filter(s=>s.status!=='RUNNING').reduce((n,s)=>n+s.durationMs,0);
    nodes.push(node(current,'publish','整理并发布回复',{id:'publish',group:undefined,
      state:blocked?'failed':live?'running':run.finalReply?'done':'stopped',startedAt:active?.startedAt,durationMs:ms,
      note:blocked?problem(blocked.output?.allowed===false?'RISK_BLOCK':blocked.errorCode||run.errorCode):'整理本轮结果，并检查回复能否发布。'}));
  }
  if(!live&&(run.error||run.status==='ERROR')&&!nodes.some(n=>n.state==='failed')){
    nodes.push({id:'interrupted',kind:'outcome',state:'failed',title:!steps.length?'启动查询':publish.length?'完成回复':'执行中断',note:problem(run.errorCode)});
  }
  const route=nodes.find(n=>n.kind==='route')?.destination||(steps.some(s=>s.type==='planner')?routes.planner:run.workspace==='coze'?'Coze 云端工作流':null);
  const status=run.status==='SUCCESS'&&states.length&&states.every(t=>t.status==='NO_DATA')?
    (states.every(t=>t.presentation?.answer?.emptyResult)?'EMPTY':'NO_DATA'):run.status;
  return {id:run.id,mode:run.provider==='mock'?'rules':'live',status,route,startedAt:run.createdAt,durationMs:live?null:run.durationMs,nodes};
}
