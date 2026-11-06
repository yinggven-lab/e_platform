export function mergeQueryEvidence(...groups) {
  const statements = new Map();
  for (const q of groups.filter(Boolean).flat()) {
    if (!statements.has(q.sql)) statements.set(q.sql, {...q, parameterSets:[], seen:new Set()});
    const entry = statements.get(q.sql);
    for (const params of q.parameterSets) {
      const key = JSON.stringify(params);
      if (entry.seen.has(key)) continue;
      entry.seen.add(key);
      entry.parameterSets.push(params);
    }
  }
  return [...statements.values()].map(({seen, ...entry}) => entry);
}
