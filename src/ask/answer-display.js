import { knowledgeTitles, recordLabels } from '../../shared/metrics.js';
import { reasonLabels, evidenceText } from '../../shared/diagnostic-findings.js';
import { answerSections, answerQueries } from '../../shared/answer-body.js';
import { answerBody } from './chat-body.js';
import { answerProvenance } from '../../shared/answer-provenance.js';
export { answerBody, answerSections, answerQueries };

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
export const formatValue = value => value == null ? '暂无法计算' : number.format(value);
export const sourceName = doc => Object.hasOwn(knowledgeTitles, doc) ? knowledgeTitles[doc] : doc;
export const tableNames = tables => (tables || []).map(table => recordLabels[table] || table).join('、');
// A reference identifies the document revision used by the answer. Section
// matches are locations inside that document, not additional data sources.
const documentKey = source => JSON.stringify([source.doc, source.hash || null]);
export function groupReferences(sources = []) {
  const documents = new Map();
  for (const s of sources) {
    if (!s?.doc) continue;
    const key = documentKey(s);
    if (!documents.has(key)) documents.set(key, {doc:s.doc, hash:s.hash || null, sections:[]});
    const {sections} = documents.get(key);
    const index = sections.findIndex(p => p.section === s.section && (p.index == null || s.index == null || p.index === s.index)
      && (s.hash || !p.excerpt || !s.excerpt || p.excerpt === s.excerpt));
    if (index < 0) sections.push(s);
    else if ((s.excerpt || '').length > (sections[index].excerpt || '').length) sections[index] = s;
  }
  return [...documents.values()];
}
export const dataDateText = answer => {
  const date = answer.dataAsOf || answer.asOf;
  return date ? (answer.dataAsOf ? '数据更新至 ' : '数据截至 ') + date.slice(0, 10) : '';
};
export const parameterText = query => (query.parameterSets || []).map(params => JSON.stringify(params)).join('\n');

export function comparisonText(answer) {
  const { start, end } = answer.comparisonPeriod || {};
  return start && end ? `对比期间：${start} 至 ${end}` : '';
}

export function hasEvidence(a) {
  if(a.kind==='rule')return Boolean(a.ruleEvidence?.sources.length);
  return a.scope || a.warehouse || a.definitions?.length || a.rules?.length || a.tables?.length || a.sources?.length ||
    answerQueries(a).length || a.reasonFindings?.length || a.detailNotes?.length || answerSections(a).length ||
    a.rowsPurpose === 'evidence' || a.verification?.warnings?.length || a.comparisonPeriod || a.clarification?.confirmed?.length ||
    (!['clarification','refused'].includes(a.kind) && dataDateText(a));
}

function evidenceTextForAnswer(answer, references) {
  const {scope,methods,warehouse,tables} = answerProvenance(answer);
  const ids = groupReferences(answer.sources || []).map(doc => references.get(documentKey(doc))).filter(Boolean);
  return [
    dataDateText(answer),
    scope && '查询范围：' + scope,
    answer.clarification?.confirmed?.length && '已保留条件：' + answer.clarification.confirmed.join(' · '),
    comparisonText(answer),
    warehouse && '数据库：' + warehouse.label + '（' + warehouse.file + '）',
    tables.length && '所用数据：' + tables.map(t => t.label).join('、'),
    ...methods.map(m => '计算口径：' + m.label + (m.definition ? '。' + m.definition : '')),
    ...(answer.reasonFindings || []).map(f => [reasonLabels[f.kind] + '：' + f.statement, evidenceText(f), f.verify && '如何核实：' + f.verify].filter(Boolean).join('\n')),
    ...(answer.definitions || []).map(d => [d.label || d.name, d.formula, ...(d.formulas || []),
      ...(d.values || []).filter(v => !methods.some(m => m.label === v.label && m.definition === v.text)).map(v => v.label + '：' + v.text),
      ...(d.notes || [])].filter(Boolean).join('\n')),
    ...(answer.rules || []).map(rule => rule.label + '：' + rule.text),
    ...(answer.detailNotes || []),
    ids.length && '口径文档：' + ids.map(id => '[' + id + ']').join('、'),
    ...answerQueries(answer).map(q => [q.label,q.sql,'绑定参数（每行一次执行，按占位符顺序）',parameterText(q)].join('\n')),
    ...(answer.verification?.warnings || []),
    ...answerSections(answer).map(detail => [detail.label || detail.title, detail.answer ? evidenceTextForAnswer(detail.answer,references) : detail.scope, ...(detail.evidence || []).map(f => f.text)].filter(Boolean).join('\n')),
  ].filter(Boolean).join('\n');
}

function citedSources(answer) {
  return [...answer.sources || [], ...answerSections(answer).flatMap(s => s.answer ? citedSources(s.answer) : [])];
}
function documentReference(doc, index) {
  const names = [...new Set(doc.sections.map(s => s.section).filter(Boolean))];
  const route = '/admin/data-management/knowledge?' + new URLSearchParams({item:doc.doc});
  const current = Object.hasOwn(knowledgeTitles,doc.doc);
  return [
    '[' + (index+1) + '] ' + sourceName(doc.doc) + (names.length ? '（' + names.join('、') + '）' : ''),
    '文档：' + doc.doc + (doc.hash ? ' · 本次引用版本 ' + doc.hash : ''),
    current && '查看当前完整文档：' + (globalThis.location?.origin || '') + route,
    // A document without a resolvable link is still verifiable from its saved excerpt.
    ...(!current ? doc.sections.map(s => s.excerpt).filter(Boolean) : []),
  ].filter(Boolean).join('\n');
}
function resultText(answer, evidence) {
  return [
    ...(!evidence ? answer.riskCards || [] : []).map(c => `${c.name} · ${c.warehouse} · ${c.risk.level} · ${c.risk.label}\n当前合格库存：${c.stock} 箱；${c.risk.type === 'order' ? '订单' : '预计'}缺口：${c.gap.quantity} 箱（${c.gap.date}）；${c.risk.reason}`),
    ...((answer.rowsPurpose === 'evidence') === evidence ? answer.rows || [] : []).map(row => (answer.columns || []).map(c => `${c.label}：${c.type === 'number' ? formatValue(row[c.key]) + (row[c.key] != null && c.unit ? ' ' + c.unit : '') : row[c.key]}`).join('；')),
    ...answerSections(answer).filter(d => d.answer).map(detail => {
      const rows = resultText(detail.answer, evidence);
      return rows && [detail.label || detail.title, rows].filter(Boolean).join('\n');
    }),
  ].filter(Boolean).join('\n');
}
export function copyableAnswer(message) {
  const answer = message.answer;
  if (!answer) return answerBody(message);
  const docs = groupReferences(citedSources(answer));
  const references = new Map(docs.map((doc,i) => [documentKey(doc),i+1]));
  const evidence = hasEvidence(answer) && [evidenceTextForAnswer(answer,references), resultText(answer, true),
    docs.length && '引用资料\n' + docs.map(documentReference).join('\n\n')].filter(Boolean).join('\n');
  return [answerBody(message),resultText(answer, false),evidence && '查询依据\n' + evidence].filter(Boolean).join('\n\n');
}
