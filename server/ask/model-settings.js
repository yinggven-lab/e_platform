// Used both for actual provider requests and for describing a frozen evaluation.
export const generationSettings = {
  answer: {temperature:0,maxTokens:2048},
  planner: {temperature:0,maxTokens:10000},
  judge: {temperature:0,maxTokens:1200}
};
