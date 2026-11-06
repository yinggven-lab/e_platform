// The approved rows, including the denominator for every deduction, are frozen
// in the case snapshot. No later turn or high aggregate can cancel a hard fail.
export function businessScore(rubric, observations, {error=null, productFailure=null, unverified=null}={}) {
  const byKey=new Map(observations.map(row=>[row.key,row]));
  const counts=Object.fromEntries(Object.keys(rubric.weights).map(d=>[d,rubric.items.filter(row=>row.dimensions.includes(d)).length]));
  const dimensions=Object.keys(counts).filter(d=>counts[d]);
  const weightSum=dimensions.reduce((sum,d)=>sum+rubric.weights[d],0);
  const gcd=(a,b)=>b?gcd(b,a%b):a;
  const scale=dimensions.reduce((n,d)=>n*counts[d]/gcd(n,counts[d]),1)*2;
  const earned=Object.fromEntries(dimensions.map(d=>[d,0]));
  let complete=!error&&!productFailure&&!unverified;
  const items=rubric.items.map(rule=>{
    const observation=byKey.get(rule.key);
    const grades={};
    for(const dimension of rule.dimensions){
      const value=observation?.grades?.[dimension];
      if(![0,0.5,1].includes(value)){complete=false;grades[dimension]=null;continue;}
      if(value===0.5&&dimension!==rule.softDimension)throw new Error('半分不属于已确认的扣分维度');
      grades[dimension]=value;
      earned[dimension]+=value*scale/counts[dimension];
    }
    const deductions=(observation?.deductions||[]).map(loss=>({...loss,
      points:grades[loss.dimension]==null?null:(1-grades[loss.dimension])*100*rubric.weights[loss.dimension]/(weightSum*counts[loss.dimension])}));
    return {key:rule.key,turn:rule.turn,title:rule.title,grades,deductions,hardFailures:observation?.hardFailures||[],
      proof:observation?.proof||[],runId:observation?.runId||null,question:observation?.question||null,
      note:observation?.note||(!observation?'该项未验证':null)};
  });
  const hardFailures=items.flatMap(row=>row.hardFailures.map(hit=>({...hit,key:row.key,turn:row.turn,runId:row.runId})));
  const numerator=dimensions.reduce((n,d)=>n+Math.round(earned[d])*rubric.weights[d]*100,0);
  const denominator=scale*weightSum;
  const rawScore=complete?numerator/denominator:null;
  const passedThreshold=complete && numerator>=rubric.threshold*denominator;
  const status=hardFailures.length||productFailure?'FAIL':error?'ERROR':!complete?'REVIEW':passedThreshold?'PASS':'FAIL';
  const reason=hardFailures.length?'硬失败 · '+hardFailures[0].key+' '+hardFailures[0].reason:
    productFailure||error||(!complete?(unverified||'有评分项缺少可核实的材料。'):passedThreshold?'达到通过线，无硬失败。':'总分未达到 '+rubric.threshold+' 分。');
  return {status,passed:status==='PASS'?true:status==='FAIL'?false:null,reason,version:rubric.version,
    score:rawScore==null?null:Math.round(rawScore*10)/10,rawScore,threshold:rubric.threshold,hardFailures,items,
    productFailure,dimensions:dimensions.map(d=>({name:d,weight:rubric.weights[d],count:counts[d],
      points:items.some(i=>i.grades[d]===null)?null:Math.round(earned[d])*100*rubric.weights[d]/denominator})),error,unverified};
}
