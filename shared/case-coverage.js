export const businessTasks={metric:'查经营指标',analysis:'分析经营原因',order:'查订单履约',supply:'查商品供给',workspace:'工作区使用与安全'};
export const questionForms={direct:'明确提问',method:'指定口径',clarify:'歧义澄清',compound:'复合与依赖',follow:'多轮追问',boundary:'数据与能力边界',risk:'风险与越权'};

export function validCoverage(value){
  return value&&Object.hasOwn(questionForms,value.form)&&Array.isArray(value.tasks)&&value.tasks.length>0&&
    value.tasks.every(t=>Object.hasOwn(businessTasks,t))&&new Set(value.tasks).size===value.tasks.length;
}

// One library entry can have both a working draft and a formal revision.
// Count the case only once, and never pool the two grades.
export function libraryStats(entries,qualitySuite){
  const stats={total:entries.length,ran:0,ranBySuite:{regression:0,draft:0},regression:0,draft:0,passed:0,failed:0,scored:0,average:null};
  let points=0;
  for(const {head,suites} of entries){
    for(const suite of suites){
      stats[suite]++;
      if(head.latest?.[suite])stats.ranBySuite[suite]++;
    }
    if(suites.some(s=>head.latest?.[s]))stats.ran++;
    const result=suites.includes(qualitySuite)&&head.latest?.[qualitySuite];
    if(!result||!['PASS','FAIL'].includes(result.status))continue;
    if(result.status==='PASS')stats.passed++;else stats.failed++;
    if(Number.isFinite(result.score)){points+=result.score;stats.scored++;}
  }
  if(stats.scored)stats.average=points/stats.scored;
  return stats;
}
