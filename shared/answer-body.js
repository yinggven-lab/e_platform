// The chat, copied text and feedback snapshot all use the published reply.
export function answerBody(message) {
  if (message.error) return '这次查询暂未完成，请稍后重试。';
  const text = message.answer?.summaryContent || message.content || message.answer?.content || '';
  const [lead, ...remaining] = text.split('\n');
  return remaining.length && lead.trim() === message.answer?.scope ? remaining.join('\n').trimStart() : text;
}
export const answerSections = answer => [...(answer.details || []), ...(answer.sections || [])];
export function answerQueries(answer) {
  return [
    ...(answer.sql ? [{label:'查询 SQL', sql:answer.sql, parameterSets:[answer.params || []]}] : []),
    ...(answer.totalQuery?.sql ? [{label:'合计 SQL', sql:answer.totalQuery.sql, parameterSets:[answer.totalQuery.params || []]}] : []),
    ...(answer.queryEvidence || []).filter(q => q.sql).map(q => ({...q, label:q.label + ' SQL'})),
  ];
}
