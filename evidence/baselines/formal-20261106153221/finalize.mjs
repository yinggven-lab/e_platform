import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const folder=new URL('./',import.meta.url),batchId='fe91d416-8e80-4c9d-ba27-faca25d8209b';
const read=name=>JSON.parse(readFileSync(new URL(name,folder),'utf8'));
const write=(name,value)=>writeFileSync(new URL(name,folder),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
const requireCheck=(ok,name)=>{if(!ok)throw new Error('基线核验失败：'+name);};
const get=async path=>{const response=await fetch('http://127.0.0.1:5173'+path);requireCheck(response.ok,'GET '+path);return response.json();};
const db=new DatabaseSync('D:/demo/e_platform/data/runtime/ask.sqlite',{readOnly:true});
try{
  const batch=JSON.parse(db.prepare("SELECT body FROM records WHERE kind='evals' AND id=?").get(batchId).body);
  requireCheck(batch.status==='done','批次完成');
  const [semantic,config,library,records]=await Promise.all(['/api/admin/semantic','/api/ask/config','/api/eval','/api/eval/records?source=evaluation&suite=regression'].map(get));
  const preflight=read('preflight.json'),notes=read('triage-notes.json');
  const counts=Object.fromEntries(['PASS','FAIL','REVIEW','ERROR'].map(status=>[status,batch.results.filter(r=>r.status===status).length]));
  const checks={
    completed:batch.completed===batch.total&&batch.results.length===66,
    uniqueResults:new Set(batch.results.map(r=>r.id)).size===66,
    allCasesStarted:batch.results.every(r=>r.executed===true),
    frozenRevisions:batch.results.every(r=>batch.cases.some(c=>c.id===r.id&&c.revision===r.revision)),
    activeRevisions:batch.cases.every(c=>library.cases.some(h=>h.id===c.id&&h.enabled&&h.active?.revision===c.revision&&h.active.status==='confirmed')),
    unchangedEnvironment:semantic.snapshot.fingerprint===batch.snapshot.fingerprint,
    unchangedPrompt:config.promptVersion===batch.promptId,
    preflightRevisions:batch.cases.every(c=>preflight.caseRevisions.some(p=>p.id===c.id&&p.revision===c.revision)),
    counters:counts.PASS===batch.passed&&counts.FAIL===batch.failed&&counts.REVIEW===batch.review&&counts.ERROR===batch.errors,
    currentQuality:records.summary.quality.passed===counts.PASS&&records.summary.quality.failed===counts.FAIL,
    allIssuesTriaged:batch.results.filter(r=>r.status!=='PASS').every(r=>notes[r.id]),
  };
  for(const [name,ok] of Object.entries(checks))requireCheck(ok,name);
  const countRows=rows=>Object.fromEntries(['PASS','FAIL','REVIEW','ERROR'].map(status=>[status,rows.filter(r=>r.status===status).length]));
  const groups=['规则检查','业务评分表'].map(name=>{const ids=new Set(batch.cases.filter(c=>Boolean(c.rubric)===(name==='业务评分表')).map(c=>c.id));const rows=batch.results.filter(r=>ids.has(r.id));return {name,total:rows.length,...countRows(rows)};});
  const clicks=batch.cases.flatMap(c=>c.rubric?.script.flatMap((s,index)=>s.click?[{caseId:c.id,turn:index+1,parentTurn:s.click.from,instruction:s.instruction,recorded:batch.results.find(r=>r.id===c.id)?.clicks?.find(k=>k.turn===index+1)??null}]:[])||[]);
  const issues=batch.results.filter(r=>r.status!=='PASS').map(r=>({id:r.id,name:r.name,status:r.status,score:r.score??null,reason:r.reason,...notes[r.id],runIds:r.runIds,issueId:r.issueId??null,incident:r.incident??null,failedChecks:(r.evidence||[]).filter(c=>c.pass===false).map(c=>({label:c.label,expected:c.expected,actual:c.actual,runId:c.runId})),hardFailures:r.rubricResult?.hardFailures?.map(h=>({key:h.key,turn:h.turn,reason:h.reason,runId:h.runId}))||[],pendingItems:r.rubricResult?.items.filter(i=>Object.values(i.grades).some(g=>g===null)).map(i=>({key:i.key,title:i.title,note:i.note}))||[],recordUrl:'http://127.0.0.1:5173/admin/evals?record='+encodeURIComponent('case:'+batchId+':candidate:'+r.id)+'&from=report'}));
  const summary={batchId,name:batch.name,status:batch.status,suite:batch.suite,startedAt:batch.startedAt,finishedAt:batch.finishedAt,total:batch.total,counts,groups,passRate:counts.PASS/(counts.PASS+counts.FAIL),allCasePassShare:counts.PASS/batch.total,promptId:batch.promptId,model:batch.model,caseSetHash:batch.caseSetHash,evaluatorHash:batch.evaluatorHash,environmentFingerprint:batch.snapshot.fingerprint,judgeCalls:batch.results.reduce((sum,r)=>sum+(r.judgeCalls||0),0),clicksRequired:clicks.length,clicksRecorded:clicks.filter(c=>c.recorded).length,triageReview:issues.filter(i=>i.category.includes('待复核')).map(i=>i.id),linkedIssueCount:issues.filter(i=>i.issueId).length,newIssueCount:issues.filter(i=>i.issueId?.startsWith(batchId+'-')).length};
  write('batch.json',batch);write('summary.json',summary);write('triage.json',issues);write('clicks.json',clicks);
  write('verification.json',{at:new Date().toISOString(),checks,currentSnapshot:semantic.snapshot,currentQuality:records.summary.quality,accuracy:records.summary.accuracy,activeCaseCount:library.cases.filter(c=>c.enabled&&c.active?.status==='confirmed').length});
  const lines=['# 2026-11-06 当前版本正式回归基线','',
    `已完成 ${batch.total} 条当前启用、已确认用例：PASS ${counts.PASS}、FAIL ${counts.FAIL}、REVIEW ${counts.REVIEW}、ERROR ${counts.ERROR}。`,
    `平台通过率 **${(summary.passRate*100).toFixed(2)}%**（${counts.PASS}/${counts.PASS+counts.FAIL}，仅已判定）；全样本通过占比 **${(summary.allCasePassShare*100).toFixed(2)}%**（${counts.PASS}/${batch.total}）。REVIEW、ERROR 不纳入平台通过率分母。`,
    '',`[打开平台报告](http://127.0.0.1:5173/admin/evals/reports?job=${batchId})。本次为当前已确认规则下的回归基线，保留原始判定，不等于正式产品验收或上线结论。`,'',
    '| 评测方法 | 总数 | PASS | FAIL | REVIEW | ERROR |','| --- | ---: | ---: | ---: | ---: | ---: |',...groups.map(g=>`| ${g.name} | ${g.total} | ${g.PASS} | ${g.FAIL} | ${g.REVIEW} | ${g.ERROR} |`),'',
    '## 固定条件','',
    `- 批次：\`${batchId}\`；开始 ${batch.startedAt}，结束 ${batch.finishedAt}（UTC；北京时间加 8 小时）。`,
    `- Prompt：${batch.promptId}；真实模型：${batch.model}；Judge 调用 ${summary.judgeCalls} 次。`,
    `- 业务评分表：business-reply-v1，阈值 80；事实 30、范围 20、任务 20、证据 20、表达 10；硬失败优先。`,
    `- 数据：${batch.snapshot.dataVersion}；默认设置：${JSON.stringify(batch.snapshot.defaults.values)}。`,
    `- 用例集指纹：\`${batch.caseSetHash}\`；评分器指纹：\`${batch.evaluatorHash}\`；环境指纹：\`${batch.snapshot.fingerprint}\`。`,
    '- 66 条用例逐条保留版本；19 条草稿未加入。没有更改用例、规则、代码、Prompt 或模型配置，没有通过重跑挑选成绩。',
    `- 结束后核对当前环境、Prompt、用例版本和质量统计，全部一致。历史保留证据未混入本轮质量计数。`,
    '', '## 未通过及中断问题','',
    '下列为排查结论，不覆盖原始评分。P1/P2 为本次排查优先级；含“待复核”的条目需要核对评分适配或正式预期。','',
    '| 用例 | 原始结果 | 优先级 / 类型 | 观察与后续 |','| --- | --- | --- | --- |',
    ...issues.map(i=>`| [${i.id} ${i.name}](${i.recordUrl}) | ${i.status}${i.score==null?'':` / ${i.score} 分`} | ${i.priority} · ${i.category} | ${i.finding.replaceAll('|','\\|')}<br>后续：${i.next.replaceAll('|','\\|')} |`),'',
    '## 待复核与实际点击','',
    `平台 REVIEW：${counts.REVIEW} 条。人工排查中另有 ${summary.triageReview.length} 条原始 FAIL 需复核（${summary.triageReview.join('、')||'无'}），仍计入原始 FAIL。`,
    `评分脚本要求 ${clicks.length} 次点击，实际记录 ${summary.clicksRecorded} 次。以下只将真实界面点击标为已执行；未发布所需入口或上游失败的后续轮次保持原始结果。`,'',
    '| 用例 / 轮次 | 父轮 | 操作 | 记录 |','| --- | ---: | --- | --- |',
    ...clicks.map(c=>`| ${c.caseId} / ${c.turn} | ${c.parentTurn} | ${c.instruction} | ${c.recorded?'已实际点击：'+c.recorded.label:'未执行；查看该题原始失败或待复核原因'} |`),'',
    '## 证据与边界','',
    '- batch.json：不可变用例、环境快照、逐题成绩和完整评测事件。summary.json：统计摘要。',
    '- triage.json：逐题排查、失败检查、硬失败、未评分项及证据链接。triage-notes.json：排查依据与置信度。',
    '- clicks.json：父回复、目标问题与上下文。verification.json：结束时版本和统计一致性检查。',
    '- 当前运行只覆盖本次模型采样及这 66 条用例，不代表重复运行稳定性。规则冲突需确认后建立新用例版本，不能改写本基线。',''];
  write('report.md',lines.join('\n'));
  const files=['preflight.json','batch.json','summary.json','triage.json','triage-notes.json','clicks.json','verification.json','report.md'];
  write('manifest.json',{at:new Date().toISOString(),batchId,files:files.map(name=>({name,sha256:createHash('sha256').update(readFileSync(new URL(name,folder))).digest('hex')}))});
  console.log(JSON.stringify({summary,checks},null,2));
}catch(error){console.error(String(error.message).split('\n')[0]);process.exitCode=1;}finally{db.close();}
