import {AS_OF,dateAt,dayCount,displayPeriod,wholeMonthCount} from '../../shared/dates.js';
import {metrics,products,warehouses} from '../ask/catalog.js';
import {parsedTime} from '../ask/plan.js';
import {questionDate} from '../ask/question-period.js';

// Describe the executed window, never the browser clock. Use a relative name
// from the question only if it denotes exactly those dates.
export function businessPeriod(scope,{question='',asOf=AS_OF,metricIds=[]}={}) {
  const {start,end}=scope;
  if(!start||!end)return '';
  const snapshot=metricIds.length>0&&metricIds.every(id=>['时点','期末'].includes(metrics[id]?.timeMode));
  const absolute=/\d{4}[-年]|\d{1,2}月\d{1,2}日/.test(question);
  if(!snapshot&&start!==end&&!absolute&&asOf===AS_OF){
    for(const [word,label] of [['上个月','上月'],['上月','上月'],['本月','本月'],['这个月','本月'],['上季度','上季度'],['本季度','本季度'],['上周','上周'],['这周','本周'],['本周','本周'],['今年','今年'],['本年','今年']]){
      if(!question.includes(word))continue;
      const period=parsedTime(word);
      if(period.start===start&&period.end===end)return label;
    }
  }
  // A window ending at the last import may be weeks behind the question.
  if(!snapshot&&!absolute&&start!==end&&end===asOf&&end!==questionDate())
    return displayPeriod(scope,{asOf:questionDate(),absolute:true});
  return displayPeriod(scope,{asOf,absolute,snapshot});
}

// Keep the exact date bounds, cost method and defaults in answer.scope.
// In prose name only the region, warehouse, category or product actually selected.
export function businessScope(scope,options={}) {
  if(!scope)return '';
  const when=businessPeriod(scope,options);
  const place=warehouses.find(w=>w.id===scope.warehouse)?.name||
    (scope.region&&scope.region!=='全部区域'?scope.region:/全国|(?:所有|全部)(?:地区|区域)/u.test(options.question||'')?'所有地区':'');
  const item=products.find(p=>p.id===scope.product)?.name||(scope.product_line?scope.product_line+'类目':'');
  return (when?when+'，':'')+place+(item?item+'的':'');
}

// "前 7 天" is only valid for the immediately preceding seven dates.
export function scopedConclusion(scope,content,options={}) {
  if(!scope?.start||!scope?.end)return content;
  const before=options.comparisonPeriod;
  let text=content.replace(/^(?:本期|截至期末|所选期间|该范围)(?:内)?/u,'');
  if(before?.start&&before.end===dateAt(-1,scope.start)){
    const months = wholeMonthCount(scope);
    if (months && wholeMonthCount(before) === months) {
      text = text.replaceAll('较前期', '比' + displayPeriod(before, {absolute:true}));
    } else if (dayCount(before) === dayCount(scope)) {
      text = text.replaceAll('较前期', '比前 '+dayCount(scope)+' 天');
    }
  }
  return businessScope(scope,options)+text;
}
