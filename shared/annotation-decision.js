// An empty queue entry records admission, not a human judgment.
export function hasAnnotationRecord(mark){
  return Boolean(mark&&(mark.status!=='pending'||mark.verdict||mark.annotator||mark.note||
    mark.expectedAnswer||mark.problemType||Object.keys(mark.dimensions||{}).length));
}
