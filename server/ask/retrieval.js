import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { metrics } from './catalog.js';
import { explainMetric, rules } from '../../shared/metrics.js';
const root = new URL('../../data/knowledge/', import.meta.url);
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const tokens = text => [...new Set([...segmenter.segment(text.toLowerCase())].filter(s => s.isWordLike).map(s => s.segment))];
export function retrieveKnowledge(question, plan, { folder = root } = {}) {
  const required = new Set((plan?.metrics || []).map(m => metrics[m]?.document).filter(Boolean));
  if (plan?.analysis) required.add('metric_operations.md');
  const chunks = readdirSync(folder).filter(f => f.endsWith('.md')).flatMap(doc => {
    const content = readFileSync(new URL(doc, folder), 'utf8');
    const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
    return content.split(/(?=^## )/m).map((text, index) => ({ doc, section: text.split('\n')[0].replace(/^#+\s*/, '').trim(), excerpt: text.trim(), hash, index }));
  });
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE VIRTUAL TABLE search USING fts5(words)');
    const put = db.prepare('INSERT INTO search(rowid,words) VALUES (?,?)');
    chunks.forEach((c, i) => put.run(i + 1, tokens(c.excerpt).join(' ')));
    const terms = tokens([question, ...(plan?.metrics || []).map(id => metrics[id].label)].join(' ')).slice(0, 80);
    const query = terms.map(t => '"' + t.replaceAll('"', '""') + '"').join(' OR ');
    const ranks = query ? db.prepare('SELECT rowid, -bm25(search) AS score FROM search WHERE search MATCH ? ORDER BY score DESC').all(query) : [];
    const scores = new Map(ranks.map(r => [r.rowid - 1, r.score]));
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
  } finally { db.close(); }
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
