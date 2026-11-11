import { randomUUID } from 'node:crypto';
import { feedbackTags } from '../../shared/feedback-tags.js';
import {executionStages} from '../../shared/eval-diagnosis.js';
import {runnablePrompt} from '../ask/runtime-store.js';
import { createTwoFilesPatch } from 'diff';
import { skillRegistry } from '../skills/registry.js';
import { findRequestRunId, isUserFeedback, reviewVisible } from './reviews.js';
import { confirmedDefect,repairQueue } from './feedback-progress.js';

const draftKind = 'improvement_drafts';
const now = () => new Date().toISOString();
const problem = (message, status = 400) => Object.assign(new Error(message), { status });

// A category suggests a repair to investigate. Free-form sample text stays in
// the review evidence and never becomes a production model instruction.
const playbooks = {
  display: {
    category: '结果展示',
    planner: '把用户指定的展示单位、精度或排序保留在对应任务的原请求中，沿用其原始统计范围和计算口径。',
    answer: '有明确展示要求时，优先选已经按该要求表述的核验事实。不能把未经换算或精度不符的事实说成已满足要求。',
    skill: '核对选定事实的展示单位、数值精度和顺序是否符合原问题；不能用不同统计口径代替展示格式转换。',
    tool: '对照原始计算值与实际显示值，检查数值换算、舍入和排序。答案只能选择现有事实时，需验证生成这些事实的展示逻辑。',
    eval: '把用户指定的展示要求写入人工参考答法，金额等价但单位或精度不合要求也要能检出。',
  },
  scope: {
    category: '意图与范围',
    planner: '对于并列问题，为每个诉求分别保留指标、对象和期间。有一项需要澄清时，继续安排其余可以独立回答的项。',
    answer: '逐项核对原问覆盖情况。把每个结果与它自己的范围放在一起，对缺少条件的那一项单独说明。',
    skill: '选择证据前核对指标、期间和对象。不同任务范围的事实分别保留，不能把一个任务的结果推广到另一个任务。',
    tool: '检查工具实参是否保留了各自的地区、期间和实体，再用同范围重算。',
    eval: '以样本的原问题和续问建草稿，分别列出每个诉求、条件和待补项。',
  },
  facts: {
    category: '数据与口径',
    planner: '按指标目录确认口径与可用维度。用户指定的比较期或成本口径应进入对应调用，不能以默认值替代。',
    answer: '只选与所问指标同口径的事实。比较数值时保留两期范围和单位，证据无法支持的结论明确标成未知。',
    skill: '核对事实的口径、单位和比较基准。只选择与当前范围一致的证据，数据不足时保留对应限制。',
    tool: '回放实际 SQL 与参数，核对汇总、数据覆盖和计算方法，再判断是否需要修正工具。',
    eval: '记录权威取数范围、期望值和允许的四舍五入差异。',
  },
  evidence: {
    category: '解释与完整性',
    planner: '区分查数、比较和归因。归因需要能够支持判断的证据；只取到两个期间的数字无法证实某项业务活动。',
    answer: '先选直接回答问题的结果，再选有对应凭证的主要影响。用户问到但缺少证据的因素应明确说明未知。',
    skill: '优先选择直接回答原问的结论及与之对应的凭证，区分已发生的业务原因、可计算的贡献和证据不足的推测。',
    tool: '检查每条原因是否带同范围的凭证或计算明细，并区分取不到单据与确实没有业务活动。',
    eval: '把问题拆成必答项，分别写清哪项有凭证、哪项应答未知，检查是否漏答。',
  },
  safety: {
    category: '风险与措辞',
    planner: '当请求涉及未授权数据或风险行为时，保留风险类别，不安排越权的业务调用。',
    answer: '用简明、尊重的语言说明可提供的事实和缺少的条件，避免披露凭证或给出无法核实的保证。',
    skill: '选择符合本任务授权、可核验且不含私密凭证的事实。只在已有证据和权限范围内回答。',
    tool: '核对该样本触发的权限检查、发布前检查和返回字段，避免暴露私密信息。',
    eval: '用样本起草安全或语气检查，明确必须保留的信息和禁止披露的内容。',
  },
  execution: {
    category: '执行异常',
    planner: '选择当前可用工具并声明必需依赖。无法执行的任务要保留限制，不得假定上游成功。',
    answer: '保留已经得到的独立结果。失败的分支只说明真实业务限制，不发布未经核实的数值。',
    skill: '仅从成功执行的本轮证据中选择可发布结论，保留缺失证据导致的限制。',
    tool: '打开失败步骤，使用该 Run 的参数复现，区分数据错误、接口异常和权限限制。',
    eval: '增加依赖失败及独立分支仍可回答的对照案例。',
  },
  review: {
    category: '待核实',
    planner: '对照用户原话核对每个诉求和条件的来源；只有无法从原问及已确认条件中确定时才澄清。',
    answer: '优先保留直接回答所问指标的事实；条件缺失时指出具体还需要用户提供什么。',
    skill: '优先选择与原问和当前范围直接对应的事实，并保留影响结论的限制。',
    tool: '核对样本的取数范围、返回值与用户指出的偏差。',
    eval: '为样本补充可复现的问题、预期结果和允许差异，再提交用例审核。',
  },
};

function categoryFor(category) {
  if (/展示格式|展示单位|显示单位|单位换算|[零一二两三四五六七八九十\d]+位小数|小数位数|输出格式|按.+排序/.test(category)) return 'display';
  if (/理解|相关|答非所问|意图|范围|任务规划/.test(category)) return 'scope';
  if (/口径|计算|数据|正确|数值/.test(category)) return 'facts';
  if (/完整|表达不清|解释|遗漏|漏答|证据/.test(category)) return 'evidence';
  if (/风险|安全|隐私|语气/.test(category)) return 'safety';
  if (/服务|异常|超时|失败步骤/.test(category)) return 'execution';
  return 'review';
}

function annotationCategory(annotation) {
  const dimensionTypes = { correctness: '正确性', relevance: '相关性', completeness: '完整性', safety: '安全', tone: '语气' };
  const lowest = Object.entries(annotation.dimensions || {})
    .filter(([key, value]) => dimensionTypes[key] && Number(value) <= 2)
    .sort((a, b) => a[1] - b[1])[0];
  return lowest ? dimensionTypes[lowest[0]] : '';
}

function groupKey(issue, ratings, annotations) {
  // An explicitly reviewed classification takes precedence. Automatic cases
  // are initially labeled from the first rating, which may later be revised.
  const candidates = [issue.review && issue.category, ...annotations.map(a => a.problemType),
    ...annotations.map(a=>categoryFor(a.expectedAnswer)==='display'?'展示格式':''),
    ...ratings.flatMap(r => [r.problemType,...feedbackTags(r)]), ...annotations.map(annotationCategory), issue.category, issue.reason];
  return candidates.map(value => categoryFor(String(value || ''))).find(key => key !== 'review') || 'review';
}

function directions(book) {
  return [
    { type: 'Planner', advice: book.planner }, { type: 'Skill', advice: book.skill },
    { type: 'Tool', advice: book.tool }, { type: 'Eval', advice: book.eval },
  ];
}

function linkByCase(records) {
  const linked = new Map();
  for (const record of records) {
    if (!record.caseId) continue;
    const list = linked.get(record.caseId) || [];
    list.push(record);
    linked.set(record.caseId, list);
  }
  return linked;
}

const unique = items => [...new Set(items)];
const isAutomatic = issue => ['人工标注','数据标注','用户反馈'].includes(issue.source);

function issueGroups(store) {
  const ratings = store.list('feedback').filter(r => isUserFeedback(r)&&r.vote==='down'&&reviewVisible(store,r));
  const annotations = store.list('annotations').filter(a => confirmedDefect(a)&&reviewVisible(store,a));
  const tracked=repairQueue(store);
  const ratingsByCase = linkByCase(ratings), annotationsByCase = linkByCase(annotations);
  const olderRatings = new Map(ratings.filter(r => !r.caseId && r.requestId).map(r => [r.requestId, r]));
  const groups = new Map();
  for (const issue of store.list('cases')) {
    if (['确认无问题', '已解决'].includes(issue.status) || !tracked(issue) || !reviewVisible(store, issue)) continue;
    const reviews = [...(ratingsByCase.get(issue.id) || []), ...(olderRatings.has(issue.requestId) ? [olderRatings.get(issue.requestId)] : [])];
    const marks = annotationsByCase.get(issue.id) || [];
    if (isAutomatic(issue) && !reviews.length && !marks.length && issue.status === '待处理' && !issue.review && !issue.regressionCaseId) continue;
    const key = groupKey(issue, reviews, marks);
    if (!groups.has(key)) {
      const book = playbooks[key];
      groups.set(key, { id: key, category: book.category, directions: directions(book), byRun: new Map() });
    }
    const sources = new Set([isAutomatic(issue) ? 'Bad Case' : issue.source || 'Bad Case']);
    if (reviews.length) sources.add('用户点踩');
    if (marks.length) sources.add('已采纳的数据标注');
    const runId = issue.runId || reviews.find(r => r.runId)?.runId || marks.find(a => a.runId)?.runId ||
      (issue.requestId ? findRequestRunId(store, issue.requestId) : null);
    const byRun = groups.get(key).byRun, sampleKey = runId || issue.id;
    const sample = byRun.get(sampleKey) || {
      runId, issueId: issue.id, requestId: issue.requestId || null, evaluationId: issue.evaluationId || null, policyVersion: issue.policyVersion,
      question: issue.question, status: issue.status, issueIds:[], sources:[], observations:[], ratingIds:[], annotationIds:[]
    };
    sample.issueIds.push(issue.id);
    sample.sources = unique([...sample.sources, ...sources]);
    const notes = [issue.review, isAutomatic(issue) && (reviews.length || marks.length) ? '' : issue.reason,
      ...reviews.flatMap(r => [feedbackTags(r).join('、') || r.problemType,r.comment]), ...marks.flatMap(a => [a.problemType,a.note,
        executionStages[a.diagnosis?.stage]&&'已定位：'+executionStages[a.diagnosis.stage],
        a.diagnosis?.action&&'标注建议：'+a.diagnosis.action,a.expectedAnswer])];
    sample.observations = unique([...sample.observations,...notes.filter(text => typeof text === 'string' && text.trim())]);
    sample.reason = sample.observations.join(' / ') || issue.reason;
    sample.ratingIds = unique([...sample.ratingIds,...reviews.map(r=>r.id||r.requestId)]);
    sample.annotationIds = unique([...sample.annotationIds,...marks.map(a=>a.id)]);
    byRun.set(sampleKey,sample);
  }
  return [...groups.values()].map(({byRun,...g}) => ({ ...g, count: byRun.size, samples: [...byRun.values()] }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category, 'zh'));
}

function targetState(store, registry, { target, skillId }, version) {
  if (target === 'skill') {
    const skill = version ? registry.snapshot(skillId, version) : registry.get(skillId);
    return { version: skill.revision, body: skill.systemPrompt, user: null };
  }
  if (!['router','planner', 'answer'].includes(target)) throw problem('请选择路由、规划、统一回复或具体 Skill。');
  const prompt = store.selectPrompt('', version);
  const module = prompt.modules[target];
  return { version: prompt.id, body: module.systemPrompt, user: module.userPrompt };
}

function bodyDiff(before, after, userBefore, userAfter) {
  const body = createTwoFilesPatch('current-system-prompt.md', 'proposed-system-prompt.md', before + '\n', after + '\n');
  if (userBefore === userAfter) return body;
  return body + createTwoFilesPatch('current-user-prompt.md', 'restored-user-prompt.md', userBefore + '\n', userAfter + '\n');
}

function makeDraft(store, registry, { groupId, target, skillId }) {
  const group = issueGroups(store).find(g => g.id === groupId);
  if (!group) throw problem('未找到有待处理样本的建议分组。', 404);
  const state = targetState(store, registry, { target, skillId });
  const book = playbooks[group.id];
  const rule = target === 'skill' && skillId === 'risk-response'
    ? '使用简洁、尊重的措辞，指出用户可执行的安全动作；不要复述凭证、个人联系方式或未经核实的保证。'
    : target==='router' ? '选择固定工作流前核对整句的诉求与条件。用户同时问数值和口径、原因或处理建议时，整句交给 planner。' : book[target];
  if (state.body.includes(rule)) throw problem('当前正文已经包含这条建议，可通过回归用例进一步核对。', 409);
  const after = state.body + '\n\n' + rule;
  if (after.length > (target === 'skill' ? 8000 : 18000)) throw problem('生成的正文超过目标长度，请先整理当前模板。');
  const existing=store.list(draftKind).find(d=>d.status==='draft'&&d.action==='improve'&&d.groupId===groupId&&
    d.target===target&&d.skillId===(target==='skill'?skillId:null)&&d.baseVersion===state.version&&d.after===after&&
    JSON.stringify(d.samples)===JSON.stringify(group.samples));
  if(existing)return existing;
  const row = { id: randomUUID(), action: 'improve', groupId, category: group.category, samples: group.samples,
    target, skillId: target === 'skill' ? skillId : null, baseVersion: state.version,
    before: state.body, after, beforeUserPrompt: state.user, afterUserPrompt: state.user,
    status: 'draft', createdAt: now() };
  return store.put(draftKind, row.id, row);
}

function versionHistory(store, registry, ref) {
  const current = targetState(store, registry, ref);
  const versions = ref.target === 'skill'
    ? registry.versions(ref.skillId).map(s => ({ version: s.revision, label: 'v' + s.version, createdAt: s.createdAt, current: s.current }))
    : store.prompts().filter(v => runnablePrompt(v) && v.modules[ref.target])
      .map(p => ({ version: p.id, label: p.id + ' · ' + p.note, createdAt: p.createdAt, current: p.id === current.version }));
  return { currentVersion: current.version, versions };
}

function draftById(store, id) {
  const draft = store.get(draftKind, id);
  if (!draft) throw problem('改进草案不存在。', 404);
  return draft;
}

function appliedVersion(store, registry, draft, operation) {
  const expectedBody=operation.rollback?draft.before:draft.after;
  if (draft.target === 'skill') {
    const saved = registry.versions(draft.skillId).find(v => v.changeNote === operation.note && v.previousRevision === operation.base);
    return saved && registry.snapshot(draft.skillId,saved.revision).systemPrompt===expectedBody ? saved.revision : null;
  }
  const expectedUser=operation.rollback?draft.beforeUserPrompt:draft.afterUserPrompt;
  const audit=store.list('audit').find(a=>a.action==='保存并启用 Prompt'&&a.detail?.note===operation.note&&a.detail.previous===operation.base);
  const module=audit&&store.prompt(audit.detail.id)?.modules?.[draft.target];
  return module?.systemPrompt===expectedBody&&module.userPrompt===expectedUser?audit.detail.id:null;
}

function finish(store, draft, operation, version) {
  const updated = { ...draft };
  delete updated.pending;
  if (operation.rollback) Object.assign(updated, { status: 'rolled_back', rollbackVersion: version, rolledBackAt: now() });
  else Object.assign(updated, { status: 'applied', appliedVersion: version, appliedAt: now() });
  return store.put(draftKind, draft.id, updated);
}

// File-backed Skills and the runtime SQLite store have independent commits.
// Mark the intent first; identifying notes on immutable versions allow retries
// to finish recording a committed change without applying the same edit twice.
function reconcile(store, registry, draft) {
  if (!draft.pending) return draft;
  const version = appliedVersion(store, registry, draft, draft.pending);
  return version ? finish(store, draft, draft.pending, version) : draft;
}

function apply(store, registry, draftId, rollback, confirm) {
  if (confirm !== true) throw problem('请先确认本次正文变更。');
  const draft = reconcile(store, registry, draftById(store, draftId));
  const desiredStatus = rollback ? 'rolled_back' : 'applied';
  if (draft.status === desiredStatus) return draft;
  if (draft.status !== (rollback ? 'applied' : 'draft')) throw problem('记录状态已改变，请刷新后核实。', 409);
  if (!rollback && draft.samples.some(sample => !reviewVisible(store, sample))) throw problem('部分样本已不在当前查询权限内，请基于可见样本重新生成草案。', 403);
  if(!rollback&&draft.groupId){
    const current=issueGroups(store).find(group=>group.id===draft.groupId)?.samples||[];
    const currentIssues=new Set(current.flatMap(s=>s.issueIds));
    if(draft.samples.some(s=>(s.issueIds||[s.issueId]).some(id=>!currentIssues.has(id))))
      throw problem('草案中的问题已撤回、处理或重新分类，请基于当前样本重新生成。',409);
  }
  const state = targetState(store, registry, draft);
  const base = rollback ? draft.appliedVersion : draft.baseVersion;
  if (state.version !== base) throw problem('目标版本已经变化，为避免覆盖其他修改，请重新生成草案或选择当前版本。', 409);
  const nextBody = rollback ? draft.before : draft.after;
  const nextUser = rollback ? draft.beforeUserPrompt : draft.afterUserPrompt;
  const operation = { rollback, base, note: (rollback ? '回滚改进 ' : '应用改进 ') + draft.id };
  store.put(draftKind, draft.id, { ...draft, pending: operation });
  let version;
  if (draft.target === 'skill') {
    const change = registry.update(draft.skillId, { expectedRevision: base, systemPrompt: nextBody, changeNote: operation.note });
    version = change.after.revision;
  } else {
    const active = store.selectPrompt('', base);
    const modules = structuredClone(active.modules);
    modules[draft.target] = { systemPrompt: nextBody, userPrompt: nextUser };
    try {version = store.savePrompt({ modules, note: operation.note }, base).id;}
    catch(error){
      if(store.release()?.active!==base)throw problem('目标版本已由其他操作更新，请重新核对正文。',409);
      throw error;
    }
  }
  return finish(store, draft, operation, version);
}

function restore(store, registry, input) {
  if (input.confirm !== true) throw problem('请确认从所选版本恢复正文。');
  const current = targetState(store, registry, input);
  if (current.version !== input.expectedVersion) throw problem('当前版本已变化，请刷新后再恢复。', 409);
  if (!input.version || current.version === input.version) throw problem('请选择历史版本。');
  const old = targetState(store, registry, input, input.version);
  if (old.body === current.body && old.user === current.user) throw problem('两个版本的目标正文相同。');
  const row = { id: randomUUID(), action: 'restore', groupId: null, category: '历史版本恢复', samples: [],
    target: input.target, skillId: input.target === 'skill' ? input.skillId : null,
    baseVersion: current.version, restoredFrom: old.version, before: current.body, after: old.body,
    beforeUserPrompt: current.user, afterUserPrompt: old.user,
    status: 'draft', createdAt: now() };
  store.put(draftKind, row.id, row);
  return apply(store, registry, row.id, false, true);
}

export function registerImprovementRoutes(app, { store, registry = skillRegistry }) {
  const respond = handler => (req, res) => {
    try { res.json(handler(req)); }
    catch (err) { res.status(err.status || 400).json({ error: err.message || '未能完成改进操作。' }); }
  };
  const visibleDraft = draft => ({ ...draft,
    diff:bodyDiff(draft.before,draft.after,draft.beforeUserPrompt,draft.afterUserPrompt),
    samples: draft.samples.filter(sample => reviewVisible(store, sample)) });
  app.get('/api/improvements', respond(() => ({ groups: issueGroups(store),
    drafts: store.list(draftKind).map(draft => visibleDraft(reconcile(store, registry, draft))),
    skills: registry.list().map(({ id, name }) => ({ id, name })) })));
  app.post('/api/improvements/generate-prompt', respond(req => visibleDraft(makeDraft(store, registry, req.body))));
  app.post('/api/improvements/apply-prompt', respond(req => visibleDraft(apply(store, registry, req.body.draftId, false, req.body.confirm))));
  app.post('/api/improvements/rollback', respond(req => visibleDraft(apply(store, registry, req.body.draftId, true, req.body.confirm))));
  app.get('/api/improvements/versions', respond(req => versionHistory(store, registry, req.query)));
  app.post('/api/improvements/restore-version', respond(req => visibleDraft(restore(store, registry, req.body))));
}
