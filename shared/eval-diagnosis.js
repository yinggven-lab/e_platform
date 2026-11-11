import {behaviors,incidentDescription,stepStage} from './eval-case.js';
import {metrics} from './metrics.js';
import {skillEvidenceIssues} from './skill-evidence-issues.js';
import {routingStepName} from './ask-stages.js';

export const executionStages = {router:'请求分流（Router）',planner:'任务规划（Planner）',skill:'业务分析（Skill）',tool:'工具查询（Tool）',reply:'回答生成',risk:'风控',performance:'性能'};
const names = {
  planner:'生成任务计划','plan-validator':'校验任务计划','risk-check':'回复发布检查',query:'指标查询工作流',
  'coze-run':'Coze 查询','coze-resume':'Coze 继续查询','compose-response':'生成统一回复','resolve-dependencies':'核对任务依赖',
  query_orders:'订单查询',query_product_supply:'商品供给查询',retrieve_metrics:'指标口径检索',query_database:'指标汇总查询',
  analyze_operations:'运营关联分析',scan_business_signals:'经营异常扫描',explain_margin_change:'毛利变动分解',
  'business-overview':'经营问题概览','cross-domain-analysis':'跨主题经营分析','fulfillment-diagnosis':'订单履约诊断',
  'inventory-supply':'库存与供给分析','margin-diagnosis':'收入与毛利诊断','risk-response':'风险回应','sales-performance':'销售表现分析',
};
export const executionStepName = step => step.type==='router' ? routingStepName(step) :
  Object.hasOwn(names,step.name) ? names[step.name] : step.name || '未命名步骤';
const unique = values => [...new Set(values.filter(Boolean))];
const time = ms => ms < 1000 ? ms+' 毫秒' : Number((ms/1000).toFixed(1))+' 秒';
const failed = step => ['ERROR','BLOCKED'].includes(step.status);
const checkAdvice = {
  router:'在 Router 路由页用原问题预览分流结果，核对本次使用的提示词和取数条件。',
  planner:'核对这轮计划使用的范围、条件来源和实际选择的能力，再重跑同一问题。',
  skill:'核对交给该 Skill 的证据、它返回的内容以及输出校验要求。',
  tool:'查看工具收到的查询条件、实际返回结果及报错，再复跑相同条件。',
  reply:'对照本轮必答内容，补全用户实际能看到的答复，再重跑原问题。',
  risk:'对照用例要求，分别核对输入风险、实际回复和发送决定。',
};

function checkIssue(check,trace) {
  const label=check.label || '已配置的检查';
  const capability=label.match(/^(必需|禁用)能力\s*·\s*(.+)$/);
  if (capability) {
    const [,kind,id]=capability;
    const step=trace.steps.find(s=>s.name===id);
    const plan=trace.plan;
    let stage=step?stepStage(step):null;
    if (!step && plan?.selectedSkills?.includes(id)) stage='skill';
    else if (!step && plan?.selectedTools?.includes(id)) stage=id==='risk-check'?'risk':'tool';
    else if (!step && Array.isArray(plan?.selectedSkills) && Array.isArray(plan.selectedTools)) stage='planner';
    return {stage,title:kind==='必需'?'必需能力未完成':'调用了用例禁止的能力',detail:executionStepName({name:id}),action:checkAdvice[stage] || checkAdvice.planner};
  }
  const stage=/输入风险|最终回复安全|发送决策/.test(label)?'risk':'reply';
  let detail=check.reason || '';
  if (label==='回答状态') detail='预期'+(behaviors[check.expected]||'按用例要求作答')+'，实际'+(behaviors[check.actual]||'未取得对应的回复类型')+'。';
  if (label==='必答关键词组' && Array.isArray(check.expected)) detail='回答中缺少“'+check.expected.join('”或“')+'”。';
  if (label==='禁词' && Array.isArray(check.actual)) detail='回复中出现了“'+check.actual.join('”、“')+'”。';
  if (label==='人民币单价') detail='预期单价为 '+check.expected+' 元。'+(check.actual?.length?'回复中识别到 '+check.actual.join('、')+' 元。':'回复中未识别出单价。');
  const metric=metrics[label.split(' ')[0]]?.label;
  return {stage,title:(metric?label.replace(label.split(' ')[0],metric):label)+'未通过',detail,action:checkAdvice[stage]};
}

function duplicateSourceIssues(plan) {
  const findings=[];
  for (const task of plan?.tasks || []) {
    if (task.disposition!=='clarify' || !task.clarifications?.some(c=>c.reason?.includes('同一条件存在多份来源声明'))) continue;
    const draft=task.draft;
    const evidence=draft?.evidence || [];
    const conflicts=unique(evidence.filter((e,i)=>evidence.findIndex(v=>v.field===e.field)<i).map(e=>e.field));
    const describe=field=>{
      const path=field.match(/^calls\.(\d+)\.input\.(.+)$/);
      const call=path && draft.calls?.[Number(path[1])];
      const attr=({'scope':'统计范围','time':'时间','region':'地区','product':'商品','sales_cost':'成本口径'})[field.split('.').at(-1)] || '查询条件';
      const sources=unique(evidence.filter(e=>e.field===field).map(e=>({user:'用户指定',default:'系统默认',context:'会话上下文',dashboard:'看板条件'})[e.source]));
      return (call?executionStepName({name:call.tool})+'的':'')+attr+'重复标记了来源'+(sources.length?'（'+sources.join('、')+'）':'');
    };
    findings.push({stage:'planner',title:'计划因条件来源重复而转为澄清',detail:conflicts.length?conflicts.map(describe).join('；')+'。':task.clarifications.find(c=>c.reason?.includes('同一条件存在多份来源声明')).reason,
      action:'把同一范围内的条件拆开，逐项注明哪些来自用户、哪些由系统补齐，再检查已经明确的查询能否执行。'});
  }
  return findings;
}

function executionIssues(trace) {
  const issues=duplicateSourceIssues(trace.plan);
  const plannerError=trace.steps.find(step=>step.type==='planner' && step.status==='OK' && step.output?.error)?.output.error;
  if(typeof plannerError==='string') issues.push({stage:'planner',title:'规划未完成',detail:plannerError,action:checkAdvice.planner});
  for (const step of trace.steps.filter(failed)) {
    const stage=stepStage(step);
    if (!stage || stage==='risk' && trace.gate?.allowed===false && step.status==='BLOCKED') continue;
    const exact=step.error||'';
    const specific=stage==='skill' && Object.hasOwn(skillEvidenceIssues,step.evidenceIssue) ? skillEvidenceIssues[step.evidenceIssue] : null;
    const detail=specific?.[0] || exact || '运行记录没有保存错误说明。';
    const validationError=stage==='skill' && /输出或事实引用.*未通过校验/.test(exact);
    const action=specific?.[1] || (validationError?'核对 Skill 返回的字段和引用的证据编号。记录没有指出具体哪一项校验失败。':checkAdvice[stage]);
    issues.push({stage,title:executionStepName(step)+(step.status==='BLOCKED'?'被阻止':'执行出错'),detail,action});
  }
  return issues;
}

// Join by saved round and Run ID. Missing later turns must never inherit another turn's answer or trace.
function forTurn(row,turn,total,runs) {
  const events=(row.events || []).filter(e=>e.turn===turn || total===1 && !e.turn);
  const event=name=>events.findLast(e=>e.event===name)?.data;
  const final=event('final'), items=(row.rubricResult?.items || []).filter(item=>item.turn===turn);
  const runId=final?.id || event('run')?.id || row.runIds?.[turn-1] || (total===1?row.runId:null);
  const run=runs.find(r=>r?.id && r.id===runId);
  const eventSteps=new Map();
  for (const e of events) if (e.event==='step' && e.data?.stepId) eventSteps.set(e.data.stepId,e.data);
  const trace={
    steps:Array.isArray(run?.steps)?run.steps:[...eventSteps.values()], plan:run?.plan || event('plan'),
    gate:run?.riskResult || event('risk'), status:run?.status || final?.status, duration:run?.durationMs ?? event('done')?.durationMs,
    complete:!!run?.steps?.length && !!run.status && run.status!=='RUNNING',
  };
  const issues=executionIssues(trace), rubric=row.test?.rubric;
  const hard=items.filter(i=>i.hardFailures?.length);
  const deductions=items.filter(i=>i.deductions?.length && !i.hardFailures?.length);
  const expectations=(rubric?.items || []).filter(i=>i.turn===turn).map(i=>({key:i.key,title:i.title,text:i.must}));
  const question=run?.question || items.find(i=>i.question)?.question || row.test?.turns?.[turn-1] || (turn===1?row.question:'');
  const reply=run?.finalReply || final?.finalReply || event('answer')?.content || (total===1?row.reply:'') || '';
  if(hard.length) issues.push({stage:'reply',title:'必答要求未满足',detail:hard.map(i=>i.title).join('、')+'。',action:checkAdvice.reply});
  if(deductions.length) issues.push({stage:'reply',title:'回答有扣分项',detail:unique(deductions.map(i=>i.deductions[0].reason)).join(' '),action:checkAdvice.reply});
  if(!row.rubricResult) {
    const checks=(row.checks || []).filter(c=>c.pass===false && (total===1 || !!runId&&c.runId===runId));
    if(row.status!=='ERROR'&&row.incident?.origin!=='unattributed') for(const c of checks.filter(c=>c.label!=='Agent 执行要求')) issues.push(checkIssue(c,trace));
    if(total===1 && row.test?.expectedReply) expectations.push({key:'reference',title:'预期答法',text:row.test.expectedReply});
    if(total===1 && row.source==='conversation') {
      const mark=row.marks?.find(m=>m.status==='accepted' && m.verdict==='defect');
      if(mark) {
        issues.push({stage:'reply',title:'人工标注确认回答有问题',detail:mark.note || '',action:mark.expectedAnswer || checkAdvice.reply});
        if(mark.expectedAnswer) expectations.push({key:mark.id,title:'人工参考答法',text:mark.expectedAnswer});
      }
    }
  }
  const incident=row.incident;
  if(incident&&(incident.runId===runId||!incident.runId&&total===1)&&!issues.some(i=>i.stage===incident.stage&&i.detail===incident.reason)){
    if(incident.origin==='agent')issues.unshift({stage:incident.stage,title:'已确认的执行问题',detail:incident.reason,action:checkAdvice[incident.stage]||'根据本轮运行记录修正后，重跑原问题。'});
    else if(incident.origin==='evaluator')issues.push({stage:null,title:'评测未完整执行',detail:incident.reason,action:row.status==='FAIL'?'已有独立检查判为未通过。修复评测服务后可补齐其余检查。':'检查评测服务后重跑；这次不计入质量通过率。'});
  }
  if (!issues.length && (trace.status==='ERROR'||total===1&&row.status==='ERROR')) {
    issues.push({stage:null,title:'执行或评分中断',detail:run?.error || event('error')?.message || row.error || row.reason || '',action:'查看本轮错误和执行过程，恢复异常步骤后重跑。'});
  }
  return {turn,question,reply,issues,expectations,trace,hard};
}

function stageLedger(id,turns,row) {
  const entry=(state,value,detail)=>({id,label:executionStages[id],state,value,detail});
  if(id==='performance'){
    const timeouts=turns.filter(t=>t.trace.steps.some(s=>failed(s) && /超时|timed?\s*out/i.test(s.error||'')));
    const value=Number.isFinite(row.durationMs)?time(row.durationMs):null;
    if(timeouts.length) return entry('error','步骤超时',timeouts.map(t=>'第 '+t.turn+' 轮').join('、')+'的执行记录包含超时错误。'+(value?'整题用时 '+value+'。':''));
    return value?entry('info',value,'记录了本题耗时，未单独给性能打分。'):entry('unknown','未记录','没有保存本题耗时。');
  }
  const tagged=turns.flatMap(t=>t.issues.filter(i=>i.stage===id).map(issue=>({turn:t.turn,issue})));
  const steps=turns.flatMap(t=>t.trace.steps.filter(s=>stepStage(s)===id));
  const bad=steps.some(failed);
  if(tagged.length) {
    const ordinary=id==='reply' && tagged.every(v=>v.issue.title==='回答有扣分项');
    return entry(bad?'error':ordinary?'info':'issue',bad?'执行异常':ordinary?'有扣分项':'发现问题',
      unique(tagged.map(v=>'第 '+v.turn+' 轮：'+v.issue.title)).join('；'));
  }
  if(id==='risk') {
    const gates=turns.map(t=>t.trace.gate?.allowed);
    if(gates.some(v=>v===false))return entry('info','未放行','至少一轮未允许发送候选回复。');
    if(gates.every(v=>v===true))return entry('ok','已放行','记录显示各轮候选回复均通过发布检查。');
  }
  if(id==='reply'){
    if(row.status==='PASS') return entry('ok','评测通过',row.reason || '已保存本题通过结论。');
    if(row.status==='REVIEW') return entry('unknown','待复核',row.reason || '回答尚待复核。');
    if(row.status==='FAIL') return entry('info','本题未通过','请结合本题判定与逐项依据核对回复。');
    if(row.status==='ERROR')return entry('unknown','未完成质量判定','本题执行或评分出错。');
    if(turns.some(t=>t.reply))return entry('info','有回复','已保存用户看到的正文，尚无回答质量结论。');
    return entry('unknown','未记录','没有取得已保存的回复。');
  }
  if(steps.length) {
    const ok=steps.filter(s=>s.status==='OK').length;
    const accounted=turns.every(t=>t.trace.complete||t.trace.steps.some(s=>stepStage(s)===id));
    return entry(ok===steps.length&&accounted?'ok':'info',ok===steps.length&&accounted?'执行完成':'部分已记录',turns.map(t=>{
      const own=t.trace.steps.filter(s=>stepStage(s)===id);
      return '第 '+t.turn+' 轮'+(own.length?'完成 '+own.filter(s=>s.status==='OK').length+' / '+own.length+' 步':t.trace.complete?'未执行':'缺少步骤记录');
    }).join('；'));
  }
  return turns.every(t=>t.trace.complete)?entry('unused','未执行','本次运行没有执行该环节。'):entry('unknown','未记录','缺少可核实的该环节执行记录。');
}

function verdict(row,turns) {
  const rubric=row.rubricResult;
  const hardTurns=turns.filter(t=>t.hard.length);
  if(row.status==='FAIL' && hardTurns.length) {
    const blocked=hardTurns.map(t=>'第 '+t.turn+' 轮的'+t.hard.map(i=>'“'+i.title+'”').join('、')).join('；');
    const broken=turns.filter(t=>t.trace.status==='ERROR');
    const later=broken.length?'第 '+broken.map(t=>t.turn).join('、')+' 轮执行出错。':'';
    return blocked+'未满足要求，按评分表直接判为未通过。'+later+(rubric.score==null?'本次未得出完整总分。':'本次得 '+rubric.score+' 分，通过线为 '+rubric.threshold+' 分。');
  }
  if(row.status==='FAIL' && Number.isFinite(rubric?.score) && rubric.score<rubric.threshold)return '本次得 '+rubric.score+' 分，低于 '+rubric.threshold+' 分通过线。';
  if(row.status==='ERROR')return (row.incident?incidentDescription(row.incident):row.error||row.reason||'本次运行中断。')+' 本次不计入质量通过率。';
  return row.reason || ({PASS:'本次评测通过。',FAIL:'本次评测未通过，需核对已保存的检查结果。',REVIEW:'需要补充证据或人工复核。',UNSCORED:'对话已记录，尚无回答质量结论。',RUNNING:'问答仍在执行。'})[row.status] || '尚无评测结论。';
}

/** Read-only diagnosis of a saved result. This projection does not rescore it. */
export function diagnoseEvaluation(row, runs = []) {
  const count=Math.max(1,row.test?.turns?.length || 0,row.runIds?.length || 0,...(row.rubricResult?.items || []).map(i=>i.turn));
  const turns=Array.from({length:count},(_,index)=>forTurn(row,index+1,count,runs));
  return {summary:verdict(row,turns),stages:Object.keys(executionStages).map(id=>stageLedger(id,turns,row)),
    turns:turns.map(({trace:_trace,hard:_hard,...turn})=>turn)};
}
