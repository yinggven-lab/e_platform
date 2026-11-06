export const feedbackTagOptions = ['口径错误', '数据缺失', '答非所问', '解释不清', '其他'];
export const feedbackReviewStates = {unsubmitted:'未送标', queued:'待标注', completed:'已标注', recheck:'待复核'};

export function feedbackTags(feedback) {
  return feedback?.tags ?? (feedback?.reason ? [feedback.reason] : []);
}
