export function repairLink(issueId) {
  const params = new URLSearchParams({tab:'repairs'});
  if (issueId) params.set('issue',issueId);
  return '/ops?' + params;
}

export function feedbackLink(feedbackId,runId) {
  const params = new URLSearchParams({tab:'feedback'});
  if (runId) params.set('runId',runId);
  if (feedbackId) params.set('feedbackId',feedbackId);
  return '/ops?' + params;
}
