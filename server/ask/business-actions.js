import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {openWarehouse} from '../data/database.js';
import {compileProposal} from '../agent/business-tasks.js';
import {queryDatabase} from './query.js';

const waiters=new WeakMap();
const metrics=t=>(t?.calls||[]).flatMap(c=>c.input?.plan?.metrics||[]);
function candidates(parent,rule){
  const answer=parent.presentation?.answer||{};
  if(rule.sku)return (answer.choices||[]).filter(c=>c.question===rule.sku)
    .map(c=>({label:c.label,question:c.question,context:c.context||answer.context}));
  const offers=(answer.suggestions||[]).flatMap(s=>{
    const task=parent.tasks?.find(t=>t.taskId===s.context?.taskId);
    const bound=task?.followUps?.find(f=>f.direction===s.direction&&f.task.request===s.question);
    const valid=s.context?.runId===parent.id&&s.context.followUp===s.direction&&bound&&
      (!rule.parentMetric||metrics(task.plan.draft).includes(rule.parentMetric))&&
      (!rule.targetMetric||(bound.task.arguments?.metrics||[bound.task.arguments?.metric]).includes(rule.targetMetric));
    if(!valid)return [];
    const previous={runId:parent.id,task:task.plan.draft},input={question:s.question,previous,candidates:[previous],followUp:bound};
    const target=compileProposal({understanding:{action:'continue_task',tasks:[bound.task]}},input).understanding.tasks[0].calls;
    return [{...s,target}];
  });
  const preferred=offers.filter(o=>o.direction===rule.direction);
  return preferred.length||!rule.alternate?preferred:offers;
}

// A published button can be verified on the server, but only its real UI
// callback may advance the script. Noninteractive runs leave that turn ungraded.
export async function rubricClick({store,job,item,index,parent,controller,interactive,save}){
  const step=item.rubric.script[index],turn=index+1;
  if(!parent)return {unverified:'没有可核对的父轮回复。'};
  const offers=candidates(parent,step.click);
  if(!offers.length)return {hard:true,reason:'指定父回复没有发布所需的可执行按钮。',parentId:parent.id,
    actual:(parent.presentation?.answer?.suggestions||[]).concat(parent.presentation?.answer?.choices||[]).map(s=>s.label).join('、')||'无选项'};
  if(!interactive)return {unverified:'该轮要求从指定回复实际点击。无人操作的批次不能替代点击。'};
  const id=randomUUID(),instruction=step.instruction;
  job.pendingAction={id,caseId:item.id,turn,parentTurn:step.click.from,parentId:parent.id,instruction,
    answer:parent.presentation.answer,body:parent.finalReply,labels:offers.map(o=>o.label)};
  save();
  const book=waiters.get(store)||new Map();
  waiters.set(store,book);
  try{
    return await new Promise(resolve=>{
      const abort=()=>finish({unverified:'实际点击已停止。'});
      const timer=setTimeout(()=>finish({unverified:'等待实际点击超时，该轮未验证。'}),120000);
      function finish(value){clearTimeout(timer);controller.signal.removeEventListener('abort',abort);book.delete(job.id);resolve(value);}
      book.set(job.id,{id,offers,finish});
      controller.signal.addEventListener('abort',abort,{once:true});
      if(controller.signal.aborted)abort();
    });
  }finally{delete job.pendingAction;save();}
}

export function acceptRubricClick(store,jobId,body){
  const pending=waiters.get(store)?.get(jobId);
  if(!pending||pending.id!==body?.actionId)throw Object.assign(new Error('这次点击已结束或不属于当前轮。'),{status:409});
  const chosen=pending.offers.find(o=>o.question===body.question&&isDeepStrictEqual(o.context,body.context));
  if(!chosen)throw Object.assign(new Error('请点击指定父回复中与当前测试目标一致的选项。'),{status:400});
  pending.finish({question:chosen.question,context:chosen.context,label:chosen.label,
    ...(chosen.target?{direction:chosen.direction,target:chosen.target}:{})});
  return {ok:true};
}

// For an allowed alternative drill-down, recompute the target of the PARENT
// button against the pinned warehouse. A returned string isn't a numerical oracle.
export function checkAlternate(rubric,step,action,database){
  if(!step.click.alternate||action.direction===step.click.direction)return null;
  const scope=rubric.items.find(r=>r.turn===step.click.from&&r.measure?.metric===step.click.parentMetric)?.measure;
  const plans=(action.target||[]).filter(c=>c.tool==='query_database').map(c=>c.input.plan);
  if(!scope||plans.length!==1||!['sales','inventory','finance'].includes(plans[0]?.domain))
    return {review:'该替代方向没有可独立复算的查询目标。'};
  const p=plans[0];
  if(p.time?.start!==scope.time[0]||p.time.end!==scope.time[1]||(p.filters.region??null)!==scope.region)
    return {hard:'实际点击目标丢失了指定父分支的期间或地区。',target:{time:p.time,region:p.filters.region}};
  const db=openWarehouse(database);
  try{
    const r=queryDatabase(db,p);
    if(!r.validation?.every(check=>check.passed))return {review:'替代方向的独立汇总核对未通过。'};
    return {target:{time:p.time,filters:p.filters,metrics:p.metrics,dimensions:p.dimensions,methods:p.methods},
      totals:r.totals,rows:r.rows.slice(0,30),rowCount:r.rows.length};
  }finally{db.close();}
}
