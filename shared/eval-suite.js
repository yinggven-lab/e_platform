export const suiteLabels = {
  regression:'正式回归', draft:'草稿试跑', mixed:'历史混合批次', unknown:'历史批次（范围未记录）',
};

export const isRunnableSuite = suite => suite === 'regression' || suite === 'draft';

export function suiteCase(head,suite) {
  if (!head?.enabled || !isRunnableSuite(suite)) return null;
  const version = suite === 'draft' ? head.draft : head.active;
  return version && !version.needsReview ? version : null;
}

export function reportSuite(job) {
  if (isRunnableSuite(job?.suite)) return job.suite;
  const statuses = job?.caseStatuses ?? job?.cases?.map(c => c.status);
  if (!statuses?.length || statuses.some(s => s !== 'confirmed' && s !== 'draft')) return 'unknown';
  if (statuses.every(s => s === 'confirmed')) return 'regression';
  if (statuses.every(s => s === 'draft')) return 'draft';
  return 'mixed';
}
