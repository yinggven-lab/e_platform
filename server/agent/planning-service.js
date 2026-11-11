import { inputRisk, makePlan } from './planner.js';
import { classifyQuestion, directOrderTask, routerInput } from './fixed-workflows.js';
import { normalizeDraft } from './normalize-plan.js';
import { validateAgentPlan } from './validator.ts';
import { plannerCatalog } from './planner-config.js';
import { dependencyGraph } from './dependencies.js';
import { businessProposal,compileProposal } from './business-tasks.js';
import { requestCoverageIssues } from './request-coverage.js';
import { confirmedSupply } from './product-supply.js';
import { taskWorkflow } from './query-workflows.js';

export function validateConfiguredPlan(decision,settings,skills,tools,context){
  if(decision.planningError)return [{code:decision.planningErrorCode,capability:'planner',severity:'error',message:decision.planningError}];
  decision.plan=normalizeDraft(decision,{...context,settings,skills,fixedClarification:decision.fixedClarification});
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
  if(decision.plan.tasks.length>1&&decision.plan.tasks.some(t=>t.response?.actions?.includes('access')))errors.push({code:'ACCESS_DENIED',capability:'workspace',severity:'error',message:'组合查询包含未获工作区授权的范围，本次未发布。'});
  return errors;
}
export async function routeRequest({settings,skills,tools,...options},signal,observe){
  const allowed=plannerCatalog(settings,skills,tools);
  const {input}=options;
  const risk=inputRisk(input.question);
  const compile=(tasks,action,pending,additional=[])=>{
    const proposal=businessProposal(tasks,risk,action);
    const draft=compileProposal(proposal,input,options.policy,options.ragConfig);
    const clarifications=pending?[pending,...additional]:[];
    for(const slot of clarifications)draft.understanding.tasks[0].unresolved.push({field:'fixed.'+slot.field,quote:input.question,reason:slot.question});
    return {proposal,draft,inputRisk:risk,...(pending&&{fixedClarification:clarifications})};
  };
  let decision,routing;
  if(risk.level!=='low' || input.contextIssue ||
     !allowed.tools.some(t=>t.id==='risk-check'&&t.enabled)){
    routing={source:'system',route:'system'};
  }else if(input.followUp){
    const {task,action,direction}=input.followUp,route=taskWorkflow(task,direction);
    routing={source:'bound',route,operation:task.operation,arguments:task.arguments};
    if(route!=='planner')decision=compile([task],action||'continue_task');
  }else if(input.context?.supplyField){
    const tasks=confirmedSupply(input);
    if(tasks?.length){
      decision=compile(tasks,'answer_clarification');
      routing={source:'bound',route:'supply',operation:'product_supply',arguments:tasks[0].arguments};
    }else{
      input.contextIssue='这个选项已失效，请从当前回答重新选择。';
      routing={source:'system',route:'system'};
    }
  }else{
    const order=directOrderTask(input);
    if(order){
      decision=compile([order],order.sourceTask?'answer_clarification':'new_task');
      routing={source:'direct',route:'order',operation:order.operation,arguments:order.arguments};
    }else{
      // An explicit topic change opens a fresh task even if both questions
      // mention the same metric. A reference to a previous result still needs it.
      const newTopic=!input.context&&/(?:另起|独立的?新问题|换个话题|单独(?:查询|查|问)|^另(?:外)?(?:查|查询|看|问))/u.test(input.question)&&
        !/(?:沿用|接着|相同|同样|原来[的那]|刚才|前面|上轮|上述|这(?:笔|款|批)|该(?:订单|商品)|它的)/u.test(input.question);
      const currentInput=newTopic?{...input,previous:null,candidates:[]}:input;
      const data=routerInput(currentInput,options.policy);
      const classify=async deadline=>{
        const result=await classifyQuestion({...options,input:currentInput},data,deadline);
        if(result.selection)return {routing:result.routing,decision:compile([],'select_task')};
        if(result.boundary){
          const cancel=result.boundary==='cancel';
          const task={taskId:'t1',request:input.question,operation:null,issue:result.boundary==='off_topic'?'off_topic':'unclear_goal',
            reason:'想查订单、商品供给、经营指标，还是咨询业务规则？'};
          return {routing:result.routing,decision:compile(cancel?[]:[task],cancel?'cancel':'new_task')};
        }
        if(!result.task&&!result.tasks)return result;
        const compiled=compile(result.tasks||[result.task],result.action||'new_task',result.pending,result.additional);
        const [gap]=requestCoverageIssues(input.question,compiled.draft);
        if(gap)return {routing:{source:result.routing.source,promptVersion:result.routing.promptVersion,
          route:'planner',proposed:result.routing.route,proposal:result.routing.proposal,reason:gap.message}};
        return {routing:result.routing,decision:compiled};
      };
      ({decision,routing}=await (observe?observe(data,classify):classify(signal)));
    }
  }
  return {routing,fixedWorkflow:routing.route!=='planner'&&routing.operation||null,
    decide:deadline=>decision||makePlan({...options,...allowed,signal:deadline})};
}
