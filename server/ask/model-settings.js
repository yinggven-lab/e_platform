// Used both for actual provider requests and for describing a frozen evaluation.
export const generationSettings = {
  router: {temperature:0,maxTokens:256},
  answer: {temperature:0,maxTokens:2048},
  planner: {temperature:0,maxTokens:10000},
  judge: {temperature:0,maxTokens:1200}
};

// Evidence selectors return short identifiers. On the native Flash endpoint,
// request direct JSON so reasoning cannot exhaust the response budget.
export function evidenceSelectionSettings(config,maxTokens=2048) {
  const nativeFlash=config.model==='deepseek-flash'&&/^https:\/\/api\.deepseek\.com(?:\/|$)/iu.test(config.baseURL||'');
  return {temperature:0,maxTokens,...(nativeFlash?{thinking:{type:'disabled'}}:{})};
}
