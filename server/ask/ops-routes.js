import { businessDefaults, saveBusinessDefaults, configuredMetrics, configuredRules } from './default-settings.js';
import { readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { metrics, rules, knowledgeTitles } from '../../shared/metrics.js';
import { environment, requestKind, resultLabels } from './ops-context.js';
import { issueDetail, createIssue, updateIssue, linkIssues, relateExistingCase, issueStatuses, issueCategories } from './issues.js';
import { executeRun } from '../agent/runner.js';
import { validatePrompt } from './runtime-store.js';
import { isUserFeedback,requireReviewAccess,reviewVisible } from '../ops/reviews.js';
import { repairQueue } from '../ops/feedback-progress.js';

const inRange=(r,q)=>(!q.start||Date.parse(r.createdAt)>=Date.parse(q.start+'T00:00:00+08:00'))&&(!q.end||Date.parse(r.createdAt)<=Date.parse(q.end+'T23:59:59.999+08:00'));
const openIssue=c=>!c.parentId&&!['已解决','确认无问题','无问题','已撤回'].includes(c.status);
const scopedIssues=(store,q)=>{
  const tracked=repairQueue(store);
  return store.list('cases').filter(c=>tracked(c)&&reviewVisible(store,c)&&inRange(c,q)&&(!q.version||(c.promptVersion||(c.requestId?store.get('requests',c.requestId)?.promptVersion:store.get('evals',c.evaluationId)?.promptId))===q.version));
};
export function registerOpsRoutes(app,{store,currentConfig,activeConfig,route,database,fetchImpl,skillRegistry}) {
  function trackedIssue(id) {
    const issue=requireReviewAccess(store,store.get('cases',id));
    if(!repairQueue(store)(issue))throw new Error('这条反馈还没有人工确认的待修复问题，请在数据标注中查看。');
    return issue;
  }
  app.get('/api/admin/requests',route(req=>{
    const q=req.query;
    const range=store.list('requests').filter(r=>!r.archivedAt&&inRange(r,q)&&(!q.version||r.promptVersion===q.version));
    const feedback=store.list('feedback').filter(f=>isUserFeedback(f)&&f.vote!=='none'&&range.some(r=>r.id===f.requestId));
    const durations=range.map(r=>r.elapsedMs).filter(Number.isFinite).sort((a,b)=>a-b);
    const pending=scopedIssues(store,q).filter(openIssue);
    const counts={};for(const r of range) counts[requestKind(r)]=(counts[requestKind(r)]||0)+1;
    const filtered=range.filter(r=>(!q.kind||requestKind(r)===q.kind)&&(!q.feedback||feedback.some(f=>f.requestId===r.id&&f.vote===q.feedback))&&(!q.search||r.question.includes(q.search)||r.id===q.search||r.sessionId===q.search)).sort((a,b)=>q.sort==='duration'?(b.elapsedMs??-1)-(a.elapsedMs??-1):b.createdAt.localeCompare(a.createdAt));
    return {summary:{total:range.length,errors:counts.error||0,errorBase:range.filter(r=>requestKind(r)!=='cancelled').length,down:feedback.filter(f=>f.vote==='down').length,rated:feedback.length,pending:pending.length,p95:durations.length?durations[Math.ceil(durations.length*.95)-1]:null,timed:durations.length},counts,labels:resultLabels,versions:store.prompts().map(p=>p.id),pending:pending.slice(0,5),total:filtered.length,items:filtered.slice(Number(q.offset)||0,(Number(q.offset)||0)+50).map(({events,answer,context,plan,snapshot,...r})=>({...r,kind:requestKind({...r,answer}),content:answer?.content||r.error}))};
  }));
  app.get('/api/admin/requests/:id',route(req=>{const r=store.get('requests',req.params.id);if(!r)throw new Error('运行记录不存在。');return r;}));
  app.get('/api/admin/badcases',route(req=>{
    let issues=scopedIssues(store,req.query);
    if(req.query.feedbackId){
      const vote=requireReviewAccess(store,store.get('feedback',req.query.feedbackId));
      const selected=issues.find(c=>c.id===vote.caseId&&(!c.feedbackId||c.feedbackId===vote.id));
      issues=selected?issues.filter(c=>c.id===selected.id||c.id===selected.parentId):[];
    }
    return {items:issues.filter(c=>req.query.open!=='true'||openIssue(c)).map(c=>({...c,question:c.question||store.get('requests',c.requestId)?.question||c.caseId})),
      statuses:issueStatuses,categories:issueCategories};
  }));
  app.get('/api/admin/badcases/:id',route(req=>issueDetail(store,trackedIssue(req.params.id))));
  app.patch('/api/admin/badcases/:id/related-case',route(req=>relateExistingCase(store,trackedIssue(req.params.id),req.body||{})));
  app.post('/api/admin/badcases',route(req=>trackedIssue(createIssue(store,req.body).id)));
  app.post('/api/admin/badcases/:id',route(req=>{
    trackedIssue(req.params.id);
    return updateIssue(store,req.params.id,req.body,activeConfig(),database,skillRegistry);
  }));
  app.post('/api/admin/badcases/:id/link',route(req=>{
    for(const id of [req.params.id,req.body.childId])trackedIssue(id);
    return linkIssues(store,req.params.id,req.body.childId);
  }));
  app.get('/api/admin/semantic',route(()=>({metrics:configuredMetrics(metrics,businessDefaults(store)),rules:configuredRules(rules),defaults:businessDefaults(store),documents:readdirSync(new URL('../../data/knowledge/',import.meta.url)).filter(f=>f.endsWith('.md')).map(name=>({name,title:knowledgeTitles[name]||name,content:readFileSync(new URL('../../data/knowledge/'+name,import.meta.url),'utf8')})),snapshot:environment(currentConfig(),store,database,skillRegistry)})));
  app.post('/api/admin/semantic/defaults',route(req=>saveBusinessDefaults(store,req.body)));
  app.post('/api/admin/preview',route(async req=>{
    const {question,context}=req.body;
    if(typeof question!=='string'||!question.trim()||question.length>7900||context!=null&&(typeof context!=='object'||Array.isArray(context)))throw new Error('请输入有效的预览问题。');
    const prompt={...validatePrompt({...req.body.draft,note:'草稿预览'}),id:'草稿'},config=currentConfig(),events=[];
    const controller=new AbortController();req.res.on('close',()=>controller.abort());
    const t=performance.now(),id=randomUUID(),createdAt=new Date().toISOString();let answer,error;
    try {const run=await executeRun({question,context,source:'preview'},{store,config,prompt,database,fetchImpl,skillRegistry,record:false,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(90_000)])},(event,data)=>events.push({event,data}));answer=run.presentation?.answer;error=run.error;} catch(e){error=e.name==='AbortError'?'预览已中断或超时':e.message;}
    const result={id,createdAt,question,context,prompt,snapshot:environment(config,store,database,skillRegistry),answer,error,events,elapsedMs:Math.round(performance.now()-t)};
    store.put('previews',id,result);return result;
  }));
}
