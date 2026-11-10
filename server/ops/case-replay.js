import {isDeepStrictEqual} from 'node:util';
import {safeDashboardContext} from '../analytics/answer.js';
import {localContinuation} from '../agent/conversation-state.js';
import {workspacePolicy} from '../ask/policy.js';
import {findRequestRunId,reviewVisible} from './reviews.js';

const fail=message=>{throw Object.assign(new Error(message),{code:'CASE_REPLAY'});};
const invalidScript=message=>{throw Object.assign(new Error(message),{code:'EVAL_REPLAY_INPUT'});};
const goal=t=>t.plan?.draft?.goal;
function selectTask(run,id){
  const choices=(run.tasks||[]).filter(t=>!id||t.taskId===id);
  if(choices.length!==1||!choices[0].request)fail('无法唯一定位原回复中选中的任务。');
  return choices[0];
}
function selector(task){return {taskRequest:task.request,taskId:task.taskId,...(goal(task)?{goal:goal(task)}:{})};}
function matchTask(run,action){
  const matches=(run?.tasks||[]).filter(t=>t.request===action.taskRequest&&(!action.goal||goal(t)===action.goal));
  if(matches.length===1)return matches[0];
  const exact=matches.filter(t=>t.taskId===action.taskId);
  if(exact.length!==1)fail('重跑的父轮没有唯一对应的原任务，无法继续这次追问。');
  return exact[0];
}
const choicesOf=run=>run.presentation?.answer?.choices||[];
function matchingChoice(choices,question){
  return choices.filter(c=>c.label===question||question.length>=2&&c.label?.includes(question));
}
function offer(run,task,direction){
  const shown=(run.presentation?.answer?.suggestions||[]).filter(s=>s.direction===direction&&s.context?.runId===run.id&&s.context?.taskId===task.taskId&&s.context?.followUp===direction);
  if(shown.length!==1)fail('父轮没有发布对应的追问建议，不能改用手输问题。');
  const bindings=(task.followUps||[]).filter(a=>a.direction===direction&&a.task.request===shown[0].question);
  if(bindings.length!==1)fail('追问建议缺少唯一的执行绑定。');
  // Compare business arguments rather than the surface wording of a new suggestion.
  const bound=bindings[0].task;
  if(!bound.operation||!bound.arguments)fail('这条历史追问使用已移除的规划契约，请重新确认范围。');
  const target={operation:bound.operation,arguments:bound.arguments};
  return {question:shown[0].question,target};
}
function dashboard(context,reject=fail){
  const safe=safeDashboardContext(context);
  if(!safe)reject('原看板范围无效，不能以默认范围代替。');
  return safe;
}
function wholeRun(store,id){
  const row=store.db.prepare("SELECT rowid AS seq,body FROM records WHERE kind='agent_runs' AND id=?").get(id);
  return row&&{run:JSON.parse(row.body),seq:row.seq};
}
// Reconstruct only turns on which this user reply depended. The exported case
// contains relative turn numbers; historical Run IDs are never replay inputs.
export function annotationCaseSource(store,annotation){
  const policy=workspacePolicy(store).version;
  if(annotation.policyVersion&&annotation.policyVersion!==policy)throw Object.assign(new Error('无法查看其他访问范围的来源标注。'),{status:403});
  const first=annotation.runId&&wholeRun(store,annotation.runId),source={question:annotation.question,turns:[annotation.question],workspace:first?.run.workspace||annotation.workspace||'local',actions:[]};
  try{
    if(source.workspace==='coze')fail('Coze 工作区使用独立工作流，不能在本机经营库回放。');
    if(!first){
      // A published standalone query is a source in its own right. Absent
      // context, a dangling Run ID or a child query never proves independence.
      const request=!annotation.runId&&annotation.requestId&&store.get('requests',annotation.requestId);
      if(request && request.context===null && request.question===annotation.question &&
        request.answer?.requestId===request.id && request.answer.content===annotation.answer &&
        !findRequestRunId(store,request.id) && reviewVisible(store,{requestId:request.id}))return source;
      fail('缺少能核实原始输入和上下文的运行记录。');
    }
    if(first.run.question!==annotation.question)fail('该标注属于子查询，不能把工具问句当作用户的原问题。');
    const selected=new Map(),visiting=new Set(),dependencies=new Map();
    function visit(entry){
      const {run,seq}=entry;
      if(visiting.has(run.id))fail('原 Run 的上下文引用形成循环。');
      if(selected.has(run.id))return;
      if(run.policyVersion!==policy||run.conversationId!==first.run.conversationId||(run.workspace||'local')!==source.workspace)
        fail('历史上下文不属于本次会话或当前访问范围。');
      if(!run.question||run.status==='RUNNING')fail('原问答尚未完整保存。');
      if(selected.size>=8)fail('原问题依赖超过八轮；不能截掉前置条件制作回归用例。');
      selected.set(run.id,entry);visiting.add(run.id);
      const req=run.request,ctx=req?.context;
      if(!req||!Array.isArray(req.taskRefs))fail('原 Run 缺少请求上下文记录，不能确认是否为独立查询。');
      function parent(ref){
        const entry=ref?.runId&&wholeRun(store,ref.runId);
        if(!entry||entry.seq>=seq)fail('找不到可核对的历史父轮。');
        visit(entry);
        return {parentId:entry.run.id,...selector(selectTask(entry.run,ref.taskId))};
      }
      if(ctx?.kind==='dashboard')dependencies.set(run.id,{context:dashboard(ctx)});
      else if(ctx?.kind==='agent'){
        const ref=parent(ctx),p=selected.get(ref.parentId).run,t=selectTask(p,ctx.taskId);
        if(ctx.followUp){
          const bound=offer(p,t,ctx.followUp);
          if(bound.question!==req.question||run.question!==req.question)fail('原问题与实际发布的追问建议不匹配。');
          dependencies.set(run.id,{...ref,direction:ctx.followUp,offeredQuestion:bound.question,target:bound.target});
        }else if(run.question!==req.question){
          // A typed branch selection is resolved by the previous turn's prompt.
          const prev=store.db.prepare("SELECT id FROM records WHERE kind='agent_runs' AND rowid<? AND json_extract(body,'$.conversationId')=? ORDER BY rowid DESC LIMIT 1").get(seq,run.conversationId);
          const choiceRun=prev&&wholeRun(store,prev.id);
          if(!choiceRun)fail('缺少引导用户选择分支的原回复。');
          visit(choiceRun);
          const choices=matchingChoice(choicesOf(choiceRun.run),run.question);
          if(choices.length!==1||choices[0].context?.runId!==p.id||choices[0].context?.taskId!==t.taskId||choices[0].question!==req.question)
            fail('无法核对当时用户选择的分支。');
          dependencies.set(run.id,{...ref,selectionId:choiceRun.run.id});
        }else {
          const choice=(t.presentation?.answer?.choices||[]).some(c=>c.question===run.question);
          dependencies.set(run.id,{...ref,...(choice?{choice:true}:{})});
        }
      }else if(ctx)fail('原操作的上下文类型不支持回放。');
      else{
        const bindings=(run.tasks||[]).flatMap(t=>(t.plan?.draft?.bindings||[]).filter(b=>b.runId));
        // Include the context the planner actually saw, even if it mistakenly
        // classified a follow-up as a new question. That mistake is itself a regression target.
        const refs=[...req.taskRefs,...bindings];
        const parents=new Map();
        for(const ref of refs){const p=parent(ref);parents.set(p.parentId+':'+p.taskId,p);}
        if(parents.size)dependencies.set(run.id,{implicit:[...parents.values()]});
        else if(['continue_task','answer_clarification','select_task'].includes(run.plan?.understanding?.action))
          fail('原追问缺少可验证的父轮。');
      }
      visiting.delete(run.id);
    }
    visit(first);
    const entries=[...selected.values()].sort((a,b)=>a.seq-b.seq),index=new Map(entries.map((e,i)=>[e.run.id,i+1]));
    const relative=({parentId,...rest})=>({fromTurn:index.get(parentId),...rest});
    source.turns=entries.map(e=>e.run.question);
    for(const {run} of entries){
      const def=dependencies.get(run.id),turn=index.get(run.id);
      if(!def)continue;
      if(def.context&&turn===1){source.context=def.context;continue;}
      if(def.implicit){source.actions.push({turn,implicit:def.implicit.map(relative)});continue;}
      if(def.context){source.actions.push({turn,context:def.context});continue;}
      const {selectionId,...ref}=def;
      source.actions.push({turn,...relative(ref),...(selectionId?{selectionTurn:index.get(selectionId)}:{})});
    }
  }catch(error){
    if(error.code!=='CASE_REPLAY')throw error;
    source.replayError=error.message;
  }
  return source;
}
export function replayTurn(item,turn,priorRuns){
  if(item.replayError)invalidScript(item.replayError);
  if(item.workspace==='coze')invalidScript('不能在本机回放 Coze 工作流。');
  const question=(item.turns||[item.question])[turn-1],a=(item.actions||[]).find(s=>s.turn===turn);
  if(!question||turn!==priorRuns.length+1)invalidScript('评测轮次不完整。');
  if(!a){
    if(turn===1&&item.context)return {question,context:dashboard(item.context,invalidScript)};
    return {question};
  }
  if(a.context)return {question,context:dashboard(a.context,invalidScript)};
  for(const ref of a.implicit||[a])if(!Number.isInteger(ref.fromTurn)||!priorRuns[ref.fromTurn-1])invalidScript('回放脚本没有可用的父轮。');
  if(a.implicit){
    const state={refs:[]};
    for(const run of priorRuns)Object.assign(state,localContinuation(state,run));
    for(const ref of a.implicit){
      const parent=priorRuns[ref.fromTurn-1],task=matchTask(parent,ref);
      if(!state.refs.some(r=>r.runId===parent.id&&r.taskId===task.taskId))fail('原追问依赖的任务在重跑会话中已不可用。');
    }
    return {question};
  }
  const parent=priorRuns[a.fromTurn-1],task=matchTask(parent,a);
  if(a.selectionTurn){
    if(a.selectionTurn!==turn-1)invalidScript('原选择动作不再紧接分支提示。');
    const choices=matchingChoice(choicesOf(priorRuns[a.selectionTurn-1]),question);
    if(choices.length!==1||choices[0].context?.runId!==parent.id||choices[0].context?.taskId!==task.taskId)fail('重跑中没有用户当时选择的分支。');
    return {question};
  }
  const context={kind:'agent',runId:parent.id,taskId:task.taskId};
  if(a.direction){
    const fresh=offer(parent,task,a.direction);
    if(!isDeepStrictEqual(fresh.target,a.target))fail('重跑时该追问的查询目标或范围已改变。');
    return {question:fresh.question,context:{...context,followUp:a.direction}};
  }
  if(a.choice&&!(task.presentation?.answer?.choices||[]).some(c=>c.question===question))fail('原回复中的选择项已不再提供。');
  return {question,context};
}
