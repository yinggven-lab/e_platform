import {answerBody as publishedBody, answerSections} from '../../shared/answer-body.js';
import {displayPeriod} from '../../shared/dates.js';
import {answerProvenance} from '../../shared/answer-provenance.js';

const allPlaces = /^(?:全部地区|全部区域)$/u;
const allItems = /^(?:全部商品|全部类目)$/u;
const date = '\\d{4}-\\d{2}-\\d{2}';
const period = new RegExp('^('+date+') 至 ('+date+')$','u');
const snapshot = new RegExp('^(?:库存快照 |截至 )?('+date+')(?: 快照)?$','u');

// Each displayed result keeps its own frozen scope, including in a compound reply.
// The stored Run and evaluation continue to read the original published text.
function scopedLeads(answer) {
  const children = answerSections(answer).flatMap(s => s.answer ? scopedLeads(s.answer) : []);
  if (!answer.scope) return children;
  const {scope,methods} = answerProvenance(answer);
  const parts = scope.split(' · ').filter(Boolean);
  const window = parts.find(p => period.test(p) || snapshot.test(p));
  if (!window) return children;
  const range = window.match(period), snap = window.match(snapshot);
  const start = range?.[1] || snap[1], end = range?.[2] || start;
  const asOf = (answer.dataAsOf || answer.asOf || '').slice(0,10);
  if (!asOf || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || start > end) return children;
  const when = !snap && end === asOf && start === end.slice(0,7)+'-01'
    ? '本月' : displayPeriod({start,end},{asOf,snapshot:!!snap});
  const place = parts[parts.indexOf(window)+1] || '';
  const item = parts[parts.indexOf(window)+2] || '全部商品';
  const label = when+'，'+(allPlaces.test(place) ? '' : place)+(allItems.test(item) ? '' : item+'的');
  const dates = range ? window : '截至 '+end;
  const prefix = item+'（'+(allPlaces.test(place) ? '全部区域' : place)+'）'+dates+'，';
  return [...children, {prefix,label,methods},
    ...(answer.scope.startsWith('共用经营数据 · 库存快照 ') ? [{prefix:answer.scope+'：',label:when+'，'+(allPlaces.test(place) ? '' : place+'的'),methods:[]}] : [])];
}

export function answerBody(message) {
  const text = publishedBody(message);
  if (!text || !message.answer || !text.includes('）') && !text.includes('共用经营数据 · ')) return text;
  const leads = scopedLeads(message.answer);
  return text.replace(/[^。！？\n]+/gu,sentence => {
    const matches = leads.filter(l => sentence.startsWith(l.prefix)), [lead] = matches;
    if (!lead) return sentence;
    let result = sentence.slice(lead.prefix.length), label = lead.label;
    const method = matches.flatMap(l => l.methods).find(m => result.startsWith(m.label+'，'));
    // Two results for the same slice may compare calculation methods. The
    // selected method is then needed to distinguish the two figures.
    if (method) {
      result = result.slice(method.label.length+1);
      if (matches.some(l => !l.methods.some(m => m.label === method.label))) label = label.replace('，','，按'+method.label+'计算，');
    }
    return label+result.replace(/^本期(?=\S)/u,'');
  });
}
