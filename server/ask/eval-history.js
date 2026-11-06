import {batchState,batchStats,resultStatus} from './batch-report.js';
import {isRunnableSuite,reportSuite} from '../../shared/eval-suite.js';
import {DEFAULT_POLICY,workspacePolicy} from './policy.js';

export const caseResultKey=(suite,id,revision)=>JSON.stringify([suite,id,revision]);

// The list never deserializes each run's Trace or the frozen prompts.
export function batchSummaries(store,latest){
  return store.db.prepare(`SELECT e.id,
    json_extract(e.body,'$.name') name,json_extract(e.body,'$.versionLabel') versionLabel,
    json_extract(e.body,'$.createdAt') createdAt,json_extract(e.body,'$.currentIndex') currentIndex,
    json_extract(e.body,'$.promptId') promptId,json_extract(e.body,'$.baselineId') baselineId,
    json_extract(e.body,'$.mode') mode,json_extract(e.body,'$.suite') suite,json_extract(e.body,'$.model') model,json_extract(e.body,'$.provider') provider,
    json_extract(e.body,'$.status') status,json_extract(e.body,'$.total') total,json_extract(e.body,'$.completed') completed,
    json_extract(e.body,'$.startedAt') startedAt,json_extract(e.body,'$.finishedAt') finishedAt,json_extract(e.body,'$.setVersion') setVersion,
    (SELECT json_group_array(json_object('id',json_extract(c.value,'$.id'),'revision',json_extract(c.value,'$.revision'))) FROM json_each(e.body,'$.cases') c) caseRefs,
    (SELECT json_group_array(DISTINCT json_extract(c.value,'$.status')) FROM json_each(e.body,'$.cases') c) statuses,
    (SELECT json_group_array(json_object('id',json_extract(r.value,'$.id'),'question',json_extract(r.value,'$.question'),
      'status',json_extract(r.value,'$.status'),'pass',json_extract(r.value,'$.pass'),'unverified',json_extract(r.value,'$.unverified'),
      'error',json_extract(r.value,'$.error'),'revision',json_extract(r.value,'$.revision'),'score',json_extract(r.value,'$.score'),
      'executed',coalesce(json_extract(r.value,'$.executed'),json_extract(r.value,'$.runId') IS NOT NULL OR json_array_length(r.value,'$.runIds')>0))) FROM json_each(e.body,'$.results') r) outcomes,
    (SELECT COUNT(*) FROM json_each(e.body,'$.baselineResults') r WHERE json_extract(r.value,'$.pass')=1) baselinePassed
    FROM records e WHERE e.kind='evals' AND COALESCE(json_extract(e.body,'$.snapshot.policy.version'),?)=? ORDER BY e.rowid DESC`)
    .all(DEFAULT_POLICY.version,workspacePolicy(store).version).map(({caseRefs,statuses,outcomes,...row})=>{
      const results=JSON.parse(outcomes).map(r=>({...r,pass:r.pass==null?null:!!r.pass})),refs=JSON.parse(caseRefs),caseIds=refs.map(c=>c.id);
      const suite=reportSuite({...row,caseStatuses:JSON.parse(statuses)});
      if(latest&&isRunnableSuite(suite))for(const r of results){
        if(!r.executed)continue;
        const snapshot=refs.find(c=>c.id===r.id);
        if(!snapshot?.revision || r.revision && r.revision!==snapshot.revision)continue;
        const revision=snapshot.revision;
        const key=caseResultKey(suite,r.id,revision);
        if(revision&&!latest.has(key))latest.set(key,{status:resultStatus(r),score:r.score,batchId:row.id,batchStatus:batchState(row.status)});
      }
      const {passed,failed,review,errors}=batchStats({total:row.total,results});
      return {...row,suite,status:batchState(row.status),caseIds:caseIds.length?caseIds:results.map(r=>r.id),
        passed,failed,review,errors,singleQuestion:row.total===1?results[0]?.question:null};
    });
}
