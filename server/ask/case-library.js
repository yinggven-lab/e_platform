import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { metrics, products, warehouses } from './catalog.js';
import { digest } from './ops-context.js';
import { resolveMethods } from '../../shared/calculation-methods.js';
import { requireReviewAccess,reviewVisible } from '../ops/reviews.js';
import {annotationCaseSource} from '../ops/case-replay.js';
import {annotationVerdict} from '../ops/feedback-progress.js';
import {caseFields} from '../../shared/eval-case.js';
import {validateEvalFields,validateMeasurement} from './eval-fields.js';
import {captureFixedValueBaseline} from './fixed-value-baseline.js';
import {workspacePolicy} from './policy.js';
import {isRunnableSuite,suiteCase,suiteLabels} from '../../shared/eval-suite.js';
import {validCoverage} from '../../shared/case-coverage.js';

export function evaluationCases() {
  const existing=readFileSync(new URL('../../data/eval/eval_set.jsonl', import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const {cases,references,...policy}=JSON.parse(readFileSync(new URL('../../data/eval/business-rubric.json',import.meta.url),'utf8'));
  return [...existing,...cases.map(({id,name,category,turns,items,scope})=>{
    const script=turns.map(turn=>turn.question||turn.instruction);
    const reference=references.filter(([label])=>{
      const ids=label.match(/R\d\d/g)||[];
      return ids.includes(id)||(label.includes('～')&&id>=ids[0]&&id<=ids[1]);
    }).map(([,note])=>note).join('\n');
    return {id,name,category,turns:script,question:script[0],status:'confirmed',difficulty:'复杂',is_demo:true,
      createdAt:policy.confirmedAt,tags:['逐轮百分制'],note:'经确认的逐轮评分标准，按实际答复、业务证据及点击记录核对。',
      rubric:{...policy,scope:{...policy.scope,...scope},script:turns,reference,items}};
  })];
}
// Filing a case in the matrix does not change its input or scoring contract.
const seedCoverage=JSON.parse(readFileSync(new URL('../../data/eval/coverage.json',import.meta.url),'utf8'));
export function caseLibrary(store) {
  const seeds = evaluationCases().map(c => {
    // Workbench measurement labels describe the original answer. Only the test
    // contract identifies a seed revision; batches still freeze the entire case.
    const {measurement,...contract}=c;
    return {...contract,...caseFields(c),...(measurement?{measurement}:{}),revision:'seed-'+digest(contract),note:c.note||'原探索基线',status:c.status||'confirmed'};
  });
  const heads = store.list('case_heads');
  const versions=store.list('case_versions').filter(c=>
    (!c.sourceAnnotation||reviewVisible(store,store.get('annotations',c.sourceAnnotation)))&&
    (!c.sourceIssue||reviewVisible(store,store.get('cases',c.sourceIssue)))&&
    (!c.sourceRunId||reviewVisible(store,{runId:c.sourceRunId}))).map(c=>({...c,...caseFields(c)}));
  return [...seeds.map(c => heads.find(h => h.id === c.id) || {id:c.id}), ...heads.filter(h => !seeds.some(c => c.id === h.id))].filter(h=>!h.deleted).map(h => {
    const seed=seeds.find(c=>c.id===h.id),history=versions.filter(v=>v.id===h.id);
    const active=history.find(v=>v.revision===h.active)||(!h.active&&seed?.status==='confirmed'?seed:null);
    const draft=history.find(v=>v.revision===h.draft)||(!h.draft&&!h.active&&seed?.status==='draft'?seed:null);
    function checked(version) {
      if(!version?.sourceAnnotation)return version;
      const source=store.get('annotations',version.sourceAnnotation);
      return annotationVerdict(source)&&source.updatedAt===version.sourceAnnotationUpdatedAt ? version : {...version,needsReview:true};
    }
    return {id:h.id,coverage:h.coverage??seedCoverage[h.id]??null,enabled:h.enabled??true,seed,active:active?checked({...active,status:'confirmed'}):null,draft:checked(draft),versions:history};
  }).filter(h=>h.active||h.draft);
}
export function activeCases(store, ids) {
  const all = caseLibrary(store).map(head=>suiteCase(head,'regression')).filter(Boolean);
  if (ids != null && (!Array.isArray(ids) || !ids.length || ids.some(id => !all.some(c => c.id === id)))) throw new Error('请选择已经确认的评测案例。');
  return ids ? all.filter(c => ids.includes(c.id)) : all;
}
export function batchCases(store,ids,suite='regression'){
  if(!isRunnableSuite(suite))throw Object.assign(new Error('请选择正式回归或草稿试跑。'),{status:400,code:'INVALID_SUITE'});
  if(ids!==undefined&&(!Array.isArray(ids)||!ids.length))throw Object.assign(new Error('caseIds 必须是非空数组。'),{status:400,code:'INVALID_CASE_IDS'});
  const byId=new Map(caseLibrary(store).map(h=>suiteCase(h,suite)).filter(Boolean).map(c=>[c.id,c]));
  const selected=ids??[...byId.keys()];
  const invalidIds=selected.filter(id=>typeof id!=='string'||!byId.has(id));
  if(invalidIds.length)throw Object.assign(new Error(suiteLabels[suite]+'无法使用以下用例，请核对用例版本及启用状态：'+invalidIds.join('、')),
    {status:400,code:'INVALID_CASE_IDS',invalidIds:[...new Set(invalidIds)]});
  if(new Set(selected).size!==selected.length)throw Object.assign(new Error('caseIds 不能重复。'),{status:400,code:'DUPLICATE_CASE_IDS'});
  return selected.map(id=>byId.get(id));
}
export const caseSetHash = cases => digest([...cases].sort((a,b)=>a.id.localeCompare(b.id)));
function editCase(store, work) {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const result=work();
    store.db.exec('COMMIT');
    return result;
  } catch(error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}
export function saveCase(store,value,registry,database) {
  return editCase(store,()=>writeCase(store,value,registry,database));
}
function writeCase(store,value,registry,database){
  const {coverage,...input}=value;
  if(coverage===undefined)return saveDraft(store,input,registry,database);
  if(!validCoverage(coverage))throw Object.assign(new Error('请选择业务任务和提问情形。'),{status:400});
  const filingOnly=input.id&&Object.keys(input).every(k=>['id','expectedRevision'].includes(k));
  let result;
  if(filingOnly){
    const current=caseLibrary(store).find(c=>c.id===input.id);
    if(!current)throw Object.assign(new Error('用例不存在。'),{status:404});
    result=current.draft||current.active;
    if(result.revision!==input.expectedRevision)throw Object.assign(new Error('用例已更新，请刷新。'),{status:409});
  }else{
    if(!input.id&&!input.category){
      const formCategories={compound:'复合任务与依赖',method:'指标口径与比较',follow:'多轮澄清与追问',clarify:'多轮澄清与追问',boundary:'能力与数据边界',risk:'恶意与越权'};
      const taskCategories={metric:'经营指标查询',analysis:'经营诊断',supply:'订单与商品供给',order:'订单与商品供给',workspace:'能力与数据边界'};
      input.category=formCategories[coverage.form]??taskCategories[coverage.tasks[0]];
    }
    result=saveDraft(store,input,registry,database);
  }
  const head=store.get('case_heads',result.id)||{id:result.id};
  store.put('case_heads',head.id,{...head,coverage:{tasks:coverage.tasks,form:coverage.form}});
  return {...result,coverage};
}

// Saving the reviewed specification and admitting it to formal regression are one transaction.
export function publishAnnotationCase(store,annotationId,value,registry,database){
  return editCase(store,()=>{
    const mark=requireReviewAccess(store,store.get('annotations',annotationId));
    if(!annotationVerdict(mark)||mark.recheck||!mark.expectedAnswer?.trim())throw new Error('请先完成当前标注或复核，再发布用例。');
    if(value.sourceAnnotation!==annotationId || value.sourceAnnotationUpdatedAt!==mark.updatedAt)
      throw new Error('来源标注已变化，请重新核对发布预览。');
    const own=caseLibrary(store).find(head=>{
      const v=head.draft||head.active;
      return v.sourceAnnotation===annotationId && !v.copiedFrom;
    });
    if(value.id && value.id!==own?.id)throw new Error('请选择这条标注对应的原用例。');
    if(own?.active?.sourceAnnotationUpdatedAt===mark.updatedAt && !own.draft)return own.active;
    if(!own?.coverage && !validCoverage(value.coverage))
      throw new Error('请选择业务任务和提问情形。');
    if(own && value.expectedRevision!==(own.draft||own.active).revision)throw new Error('用例已变化，请重新打开发布预览。');
    const draft=writeCase(store,value,registry,database);
    return confirmDraft(store,draft.revision);
  });
}

function reviseRubric(store,prior,value){
  if(value.expectedRevision!==prior.revision)throw Object.assign(new Error('用例版本已变化，请刷新。'),{status:409});
  if(Object.keys(value).some(k=>!['id','name','note','rubricEdits','expectedRevision','measurement'].includes(k)))
    throw new Error('请在逐轮评分表中修订本条用例。');
  const edits=value.rubricEdits,keys=['must','allow','soft','hard','proof'];
  if(!Array.isArray(edits)||edits.length!==prior.rubric.items.length||
    !edits.every((r,i)=>r?.key===prior.rubric.items[i].key&&Object.keys(r).every(k=>k==='key'||keys.includes(k))&&
      keys.every(k=>typeof r[k]==='string'&&r[k].trim()&&r[k].length<=1500)))throw new Error('每个评分项都需要完整的条件与核验依据。');
  const name=value.name?.trim(),note=value.note?.trim();
  validateMeasurement(value.measurement,prior.expectedBehavior,prior.turns.length,prior.rubric.script);
  if(!name||name.length>250||!note||note.length>1000)throw new Error('填写用例名称和这次修订的说明。');
  const saved={...prior,name,note,...(value.measurement!==undefined?{measurement:value.measurement}:{}),status:'draft',revision:randomUUID(),rubric:{...prior.rubric,
    items:prior.rubric.items.map((r,i)=>({...r,...edits[i]}))}};
  store.put('case_versions',saved.revision,saved);
  const head=store.get('case_heads',prior.id)||{id:prior.id};
  store.put('case_heads',prior.id,{...head,draft:saved.revision});
  store.audit('保存逐轮评分草稿',{id:prior.id,revision:saved.revision});
  return saved;
}
function issueRequiresAnnotation(issue){
  return Boolean(issue.feedbackId || ['用户反馈','数据标注','人工标注'].includes(issue.source) ||
    !issue.evaluationId && (issue.runId || issue.requestId));
}
function annotationForIssue(mark,issue){
  if(!mark)return false;
  if(issue.feedbackId)return mark.feedbackId===issue.feedbackId && mark.caseId===issue.id;
  return mark.caseId===issue.id || (issue.requestId ? mark.requestId===issue.requestId : issue.runId && mark.runId===issue.runId);
}
function saveDraft(store,value,registry,database) {
  const library=caseLibrary(store);
  const head=value.id?library.find(c=>c.id===value.id):value.sourceAnnotation&&library.find(c=>
    !(c.draft||c.active)?.copiedFrom&&(c.draft||c.active)?.sourceAnnotation===value.sourceAnnotation);
  if(value.id&&!head)throw Object.assign(new Error('案例不存在。'),{status:404});
  const prior=head?.draft||head?.active;
  if(value.id && value.sourceAnnotation && value.sourceAnnotation!==prior?.sourceAnnotation)
    throw new Error('已有用例不能改挂到另一条来源标注。');
  if(prior?.rubric)return reviseRubric(store,prior,value);
  if(value.rubricEdits)throw new Error('这条用例没有逐轮评分表。');
  if(value.expectedRevision&&prior?.revision!==value.expectedRevision)throw Object.assign(new Error('案例已更新，请刷新后重试。'),{status:409});
  if(prior?.sourceRunId&&value.sourceRunId!==undefined&&value.sourceRunId!==prior.sourceRunId)throw new Error('不可更换用例的来源 Run。');
  const enabled=value.enabled??head?.enabled??true;
  const turns=value.turns??(value.question!==undefined?[value.question,...(prior?.turns||[]).slice(1)]:prior?.turns||[prior?.question]);
  value={...prior,...value,expectedReplySource:Object.hasOwn(value,'expectedReply')?'reference':prior?.expectedReplySource,expectedBehavior:value.expectedBehavior??value.expectedKind??prior?.expectedBehavior,
    expected_metrics:value.expected_metrics??prior?.expected_metrics??[],turns,enabled};
  if (!Array.isArray(turns) || !turns.length || turns.length > 8 || turns.some(q => typeof q !== 'string' || !q.trim() || q.length > 7900)) throw new Error('填写 1 至 8 轮完整问题，每轮不超过 7900 字。');
  if(!value.expectedBehavior)throw new Error('请选择预期行为。');
  const fields=validateEvalFields(caseFields({...value,question:turns[0].trim()}),store,registry);
  validateMeasurement(value.measurement,fields.expectedBehavior,turns.length);
  if (!Array.isArray(value.expected_metrics) || value.expected_metrics.some(m => !metrics[m])) throw new Error('请使用已有指标。');
  const p = value.expected_plan || {}, allowed = ['region','product','warehouse','product_line','start','end','methods'];
  if (typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k => !allowed.includes(k)) || Object.entries(p).some(([k,v]) => k !== 'methods' && v !== null && typeof v !== 'string')) throw new Error('预期条件格式不正确。');
  for(const day of [p.start,p.end].filter(v=>v!=null)){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)throw new Error('预期期间须填写有效日期。');
  }
  if(p.start&&p.end&&p.start>p.end)throw new Error('预期开始日期不能晚于结束日期。');
  if(p.region&&!warehouses.some(w=>w.region===p.region))throw new Error('区域不在当前字典中。');
  if(p.product_line&&!products.some(v=>v.line===p.product_line))throw new Error('类目不在当前字典中。');
  if (p.product && !products.some(v=>v.id===p.product) || p.warehouse && !warehouses.some(v=>v.id===p.warehouse)) throw new Error('预期商品或仓库不在字典中。');
  if (p.methods !== undefined) {
    if (!p.methods || typeof p.methods !== 'object' || Array.isArray(p.methods)) throw new Error('预期统计口径格式不正确。');
    resolveMethods(value.expected_metrics, p.methods);
  }
  const values = value.expected_values || {};
  const productChoice = value.expected_product_choice;
  if (productChoice != null && (typeof productChoice !== 'string' || !productChoice.trim() || fields.expectedBehavior !== 'clarification' || turns.length !== 2 || !turns[1].includes(productChoice))) {
    throw new Error('商品候选预期需对应两轮澄清，且候选关键词来自第二轮提问。');
  }
  if (Object.keys(values).some(k => !metrics[k]) || Object.values(values).some(v => typeof v !== 'number' || !Number.isFinite(v))) throw new Error('预期数值应使用指标和有限数字。');
  if (value.note!=null&&(typeof value.note!=='string'||value.note.length>1000))throw new Error('预期依据应为 1000 字以内的文本。');
  const id=head?.id||'C-'+randomUUID().slice(0,8),revision=randomUUID();
  const sourceAnnotation=head?.draft?.sourceAnnotation||head?.active?.sourceAnnotation||value.sourceAnnotation;
  if(sourceAnnotation&&value.sourceAnnotation&&sourceAnnotation!==value.sourceAnnotation)throw new Error('已有草稿不能改为另一条标注。');
  const source=sourceAnnotation&&requireReviewAccess(store,store.get('annotations',sourceAnnotation));
  if(fields.sourceRunId && !source)throw new Error('请先完成这次对话的数据标注，再从标注发布用例。');
  if(source?.recheck)throw new Error('请先完成这条标注的复核。');
  if(source&&!annotationVerdict(source))throw new Error('只有已接受且明确判定回答质量的标注能转为评测草稿。');
  if(source&&value.sourceAnnotationUpdatedAt&&value.sourceAnnotationUpdatedAt!==source.updatedAt)
    throw new Error('来源标注已变化，请刷新后核对预期答法。');
  const sourceIssue=prior?.copiedFrom?null:source?.caseId||prior?.sourceIssue||value.sourceIssue||null;
  if(value.sourceIssue&&sourceIssue!==value.sourceIssue)throw new Error('修复记录与来源标注不一致。');
  if(sourceIssue){
    const issue=requireReviewAccess(store,store.get('cases',sourceIssue));
    if(issueRequiresAnnotation(issue) && !annotationForIssue(source,issue))throw new Error('请先完成该点踩的数据标注，再从已采纳的标注拟定用例。');
  }
  const saved = { ...fields,id,revision,question:turns[0].trim(),turns:turns.map(q=>q.trim()),expected_metrics:value.expected_metrics,expected_plan:p,
    expected_values:values,context:value.context||null,is_demo:true,note:(value.note||'').trim(),status:'draft',sourceIssue,createdAt:prior?.createdAt||new Date().toISOString() };
  if(Object.keys(values).length||saved.expectedPrice!=null){
    const amountsUnchanged=prior?.fixedValueBaseline&&prior.expectedPrice===saved.expectedPrice&&
      Object.keys(values).length===Object.keys(prior.expected_values||{}).length&&
      Object.entries(values).every(([id,amount])=>prior.expected_values?.[id]===amount);
    saved.fixedValueBaseline=amountsUnchanged?prior.fixedValueBaseline:captureFixedValueBaseline(database,workspacePolicy(store));
  }
  if(prior?.copiedFrom)saved.copiedFrom=prior.copiedFrom;
  if(value.measurement&&Object.keys(value.measurement).length)saved.measurement=value.measurement;
  if (productChoice) saved.expected_product_choice = productChoice;
  if(source){
    if(prior?.sourceRunId && prior.sourceRunId!==source.runId)throw new Error('不可更换用例的来源 Run。');
    saved.sourceAnnotation=source.id;
    saved.sourceRunId=source.runId;
    saved.sourceAnnotationUpdatedAt=source.updatedAt;
    saved.sourceVerdict=source.verdict;
    if(source.feedbackId)saved.sourceFeedback=source.feedbackId;
    saved.expectedReply=source.expectedAnswer;
    saved.expectedReplySource='reference';
    const original=annotationCaseSource(store,source);
    if(original.workspace==='coze')throw new Error('该样本来自 Coze，不能用本机数据和 Prompt 评测。');
    saved.workspace=original.workspace;
    saved.referenceAnswer=source.expectedAnswer;
    saved.sourceReplay=value.sourceReplay||head?.draft?.sourceReplay||head?.active?.sourceReplay||'original';
    if(saved.sourceReplay==='original'){
      if(original.replayError)throw new Error(original.replayError+' 请改写为可独立复现的问题。');
      if(JSON.stringify(saved.turns)!==JSON.stringify(original.turns))throw new Error('原样回放需要保留原轮次与输入；请明确选择改写。');
      saved.actions=original.actions;saved.context=original.context||null;
    }else if(saved.sourceReplay==='rewritten'){
      if(saved.turns.length!==1||original.replayError&&saved.question===source.question)
        throw new Error('请提供一条可独立复现的改写问题。');
      saved.actions=[];saved.context=null;
    }else throw new Error('请选择原样回放或改写问题。');
    if(prior && Object.keys(saved).every(key=>['revision','createdAt','status'].includes(key)||
      JSON.stringify(prior[key])===JSON.stringify(saved[key]))) {
      if(head.draft)return prior;
      throw new Error('这份预期已作为 '+head.id+' 生效。');
    }
  }
  store.put('case_versions', revision, saved);
  store.put('case_heads', id, { ...(store.get('case_heads', id) || { id }),enabled:fields.enabled,draft:revision });
  store.audit('保存案例草稿', { id, revision }); return saved;
}
export function confirmCase(store, revision) {
  return editCase(store,()=>confirmDraft(store,revision));
}
function confirmDraft(store, revision) {
  const entry=caseLibrary(store).find(h=>h.draft?.revision===revision);
  if(!entry)throw new Error('只能确认当前案例草稿。');
  const c=entry.draft,head=store.get('case_heads',c.id)||{id:c.id};
  if(c.sourceRunId && !c.sourceAnnotation)throw new Error('请先完成这次对话的数据标注。');
  if(c.sourceAnnotation){
    const source=requireReviewAccess(store,store.get('annotations',c.sourceAnnotation));
    if(source.recheck||!annotationVerdict(source)||source.updatedAt!==c.sourceAnnotationUpdatedAt)throw new Error('来源标注已变化或缺少明确的人工判定，请核对后重新保存草稿。');
  }
  if(c.sourceIssue){
    const issue=requireReviewAccess(store,store.get('cases',c.sourceIssue));
    if(issueRequiresAnnotation(issue) && !annotationForIssue(store.get('annotations',c.sourceAnnotation),issue))
      throw new Error('请先完成这条反馈的数据标注。');
  }
  if(!c.note&&c.expectedReplySource!=='reference'&&!c.expectedKeywords?.length&&!c.llmJudgePrompt&&c.expectedPrice==null&&!c.requiredCapabilities?.length&&!c.forbiddenCapabilities?.length&&!c.expected_metrics?.length&&!c.forbiddenWords?.length)
    throw new Error('请补充具体预期或核对依据，再确认用例。');
  const published={...c,status:'confirmed'};
  store.put('case_versions',revision,published);
  store.put('case_heads', c.id, { ...head,active:revision,draft:null });
  if (c.sourceIssue) {
    const issue = store.get('cases', c.sourceIssue);
    if (issue) store.put('cases', issue.id, { ...issue, regressionCaseId: c.id, history: [...(issue.history || []), { at: new Date().toISOString(), action: '确认回归案例', detail: c.id + ' · ' + revision }] });
  }
  store.audit('确认探索案例', { id: c.id, revision }); return published;
}

export function manageCase(store,id,action,enabled,expectedRevision) {
  return editCase(store,()=>{
    const item=caseLibrary(store).find(h=>h.id===id);
    if(!item)throw Object.assign(new Error('案例不存在。'),{status:404});
    const current=item.draft||item.active;
    if(expectedRevision&&current.revision!==expectedRevision)throw Object.assign(new Error('案例已更新，请刷新后重试。'),{status:409});
    const head=store.get('case_heads',id)||{id};
    if(action==='copy'){
      const copy={...current,id:'C-'+randomUUID().slice(0,8),revision:randomUUID(),copiedFrom:id,sourceIssue:null,
        name:(current.name.slice(0,240)+' · 副本'),status:'draft',createdAt:new Date().toISOString()};
      store.put('case_versions',copy.revision,copy);
      store.put('case_heads',copy.id,{id:copy.id,enabled:true,draft:copy.revision,coverage:item.coverage});
      store.audit('复制评测用例',{id,copyId:copy.id});return copy;
    }
    if(action==='delete')store.put('case_heads',id,{...head,enabled:false,deleted:true});
    else if(action==='enabled'&&typeof enabled==='boolean')store.put('case_heads',id,{...head,enabled});
    else throw new Error('评测集操作无效。');
    store.audit(action==='delete'?'删除评测用例':enabled?'启用评测用例':'停用评测用例',{id});
    return {id,enabled:action==='delete'?false:enabled,deleted:action==='delete'};
  });
}
