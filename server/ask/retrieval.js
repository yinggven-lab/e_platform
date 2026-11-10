import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {metrics} from './catalog.js';
import {explainMetric, rules} from '../../shared/metrics.js';
import {knowledgeRoot as root, readKnowledgeSections, rankPassages, words} from './knowledge-passages.js';

export function retrieveKnowledge(question, plan, {folder = root} = {}) {
  const required = new Set((plan?.metrics || []).map(id => metrics[id]?.document).filter(Boolean));
  if (plan?.analysis) required.add('metric_operations.md');
  const chunks = readKnowledgeSections(folder);
  const terms = words([question, ...(plan?.metrics || []).map(id => metrics[id].label)].join(' '));
  const scores = rankPassages(chunks,terms);
  const ranked = chunks.map((c, i) => ({ ...c, score: scores.get(i) || 0, match: required.has(c.doc) ? '指标关联' : '全文检索', scoreType: 'BM25 相关度（非概率）' }))
    .filter(c => c.score > 0 || c.match === '指标关联')
    .sort((a, b) => b.score - a.score || a.doc.localeCompare(b.doc) || a.index - b.index);
  // One required passage per metric, not five arbitrary sections from the first document.
  const exact = (plan?.metrics || []).map(id => {
    const m = metrics[id], candidates = ranked.filter(c => c.doc === m.document);
    return candidates.find(c => c.index>0 && c.section.includes(m.label))
      || candidates.find(c => c.index>0 && c.excerpt.includes(m.label))
      || candidates[0];
  }).filter(Boolean);
  const seen = new Set(), selected = [];
  // A common word in an unrelated metric document is not a citation for this answer.
  const selectedLabels=(plan?.metrics||[]).map(id=>metrics[id].label);
  const catalogSections=new Set([...Object.values(metrics),...Object.values(rules)].map(item=>item.label));
  const supplements=ranked.filter(c=>c.score>0 && c.index>0 && (!required.size||required.has(c.doc)) &&
    (!catalogSections.has(c.section)||selectedLabels.some(label=>c.excerpt.includes(label))||question.includes(c.section)));
  for (const c of [...exact, ...supplements.slice(0, 3)]) if (!seen.has(c.doc + ':' + c.index)) { seen.add(c.doc + ':' + c.index); selected.push(c); }
  return selected;
}

export function resolveSemantics(question, plan, options) {
  const sources = retrieveKnowledge(question, plan, options);
  const definitions = plan.metrics.map(id => explainMetric(id, plan.methods, options?.defaults));
  const required = [...new Set(plan.metrics.map(id => metrics[id]?.document).filter(Boolean))];
  const missing = required.filter(doc => !sources.some(s => s.doc === doc && s.excerpt.trim()));
  return { sources, definitions, checks: [
    { label: '每个指标都有确定的计算定义', passed: definitions.length === plan.metrics.length && definitions.every(d => d?.formula && d?.version) },
    { label: '所需指标文档均已找到', passed: plan.metrics.every(id=>metrics[id]?.document) && !missing.length, missing },
    { label: '检索片段带原文与内容指纹', passed: sources.every(s => s.hash && s.excerpt) },
  ] };
}

export function sourcesUnchanged(sources) {
  return sources.every(s=>{
    try { return createHash('sha256').update(readFileSync(new URL(s.doc,root),'utf8')).digest('hex').slice(0,12)===s.hash; }
    catch { return false; }
  });
}
