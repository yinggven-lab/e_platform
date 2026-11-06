import {executionStepName} from '../../shared/eval-diagnosis.js';
import {reviewVisible} from './reviews.js';

// Only steps owned by the reply under review. In particular, a child query
// cannot cite a different task merely because both occurred in the same Run.
export function annotationTrace(store,mark){
  const run=mark.runId&&reviewVisible(store,{runId:mark.runId})&&store.get('agent_runs',mark.runId);
  if(run&&mark.question===run.question&&(!mark.requestId||run.presentation?.answer?.requestId===mark.requestId)){
    return (run.steps||[]).filter(s=>s.stepId).map(s=>({id:s.stepId,label:executionStepName(s),status:s.status,
      input:s.input,output:s.output,error:s.error}));
  }
  const request=mark.requestId&&reviewVisible(store,{requestId:mark.requestId})&&store.get('requests',mark.requestId);
  if(!request||request.question!==mark.question)return [];
  const steps=new Map();
  for(const event of request.events||[]){
    if(!['trace','step'].includes(event.event))continue;
    const s=event.data,id=s?.stepId||s?.id;
    if(!id)continue;
    steps.set(id,{id,label:s.title||executionStepName(s),status:s.status,
      input:s.input??s.detail?.input,output:s.output??s.detail?.output??s.detail,error:s.error});
  }
  return [...steps.values()];
}
