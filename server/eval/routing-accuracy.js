import {routeLabels} from '../../shared/eval-routing.js';

// Only the recorded dispatch counts. The later business plan and the router's
// initial proposal do not prove which workflow actually accepted this turn.
function destination(run,policy) {
  if (run?.source !== 'evaluation' || run.policyVersion !== policy) return null;
  const step = run.steps?.find(s=>s.type==='router' || s.type==='entry' && s.name==='request-entry');
  if (step?.status !== 'OK') return null;
  if (step.type==='entry') return 'system';
  return Object.hasOwn(routeLabels,step.output?.route) ? step.output.route : null;
}

export function assessRoutes(item,row,store,policy) {
  const turns = item.turns?.length ? item.turns : [item.question];
  const ids = row?.runIds?.length ? row.runIds : turns.length===1 && row?.runId ? [row.runId] : [];
  return turns.map((question,i)=>{
    const label = item.measurement?.routes?.[i] ?? null;
    const runId = ids[i];
    const run=label&&runId?store.get('agent_runs',runId):null;
    const click=item.rubric?.script?.[i]?.click;
    const context=run?.request?.context;
    const signed=click?.alternate&&context?.kind==='agent'&&context.runId===ids[click.from-1]?context.followUp:null;
    const expected=label?.byAction?label.byAction[runId?signed:click?.direction]??null:label;
    const actual = run ? destination(run,policy) : null;
    const unrun = !row || row.executed===false || (ids.length>0 && i>=ids.length);
    const state = !label ? 'unlabeled' : unrun ? 'unrun' :
      !expected||!actual ? 'unverified' : actual===expected ? 'hit' : 'miss';
    const note = state==='unlabeled' ? '尚未标注本轮的预期路由。' :
      !expected?'没有可核对的父轮点击或该备选动作的预期流程。':
      '预期：'+routeLabels[expected]+'；'+(actual?'实际：'+routeLabels[actual]+'。':state==='unrun'?'本轮尚未执行。':'没有可核对的路由记录。');
    return {turn:i+1,question,expected,actual,state,note};
  });
}

export function routeCounts(samples) {
  const hit=samples.filter(s=>s.state==='hit').length,miss=samples.filter(s=>s.state==='miss').length;
  const decided=hit+miss,total=samples.length;
  return {hit,miss,total,pending:total-decided,rate:decided?hit/decided:null};
}
