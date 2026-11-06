import {metrics} from '../../shared/metrics.js';
import {answerBody} from '../../shared/answer-body.js';

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const amount = '([+−-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)';
function matchesDisplay(raw, multiplier, expected) {
  const digits = raw.split('.')[1]?.length || 0;
  const value = Number(raw.replaceAll(',','').replace('−','-'));
  // Use the precision and unit actually printed. Rounding must not turn a nonzero total into zero.
  return (value!==0 || expected===0) && value===Number((expected/multiplier).toFixed(Math.min(digits,12)));
}

function statedValues(text,metric,singleMetric) {
  const names=[metric.label,...(metric.aliases||[])].sort((a,b)=>b.length-a.length).map(escape);
  const unit=metric.unit==='元'?'万元|元':escape(metric.unit);
  const quantity=amount+'\\s*('+unit+')(?![/／])';
  const predicate='(?:\\s|是|为|约|总计|合计|共计|达到|达|共|:)*';
  const normalized=text.normalize('NFKC');
  const pattern=new RegExp('(?:'+names.join('|')+')'+predicate+quantity,'gu');
  const matches=[...normalized.matchAll(pattern)].filter(m=>{
    const before=normalized.slice(0,m.index);
    if(/(?:前期|上期|对比期|去年同期|不含税)的?$/u.test(before))return false;
    return !(m[0].startsWith('含税') && before.endsWith('不'));
  });
  if(!matches.length && singleMetric){
    const only=normalized.trim().match(new RegExp('^'+predicate+quantity+'[。.!！]?$','u'));
    if(only)matches.push(only);
  }
  return matches.map(m=>({text:m[0],raw:m[1],multiplier:m[2]==='万元'?10000:1}));
}

export function fixedValueChecks(item,answer,reply) {
  const entries=Object.entries(item.expected_values||{}), checks=[];
  for(const [key,expected] of entries){
    const metric=metrics[key], total=answer?.totals?.[key];
    const name=metric?.label||key;
    checks.push({label:name+'数值核对',pass:Number.isFinite(total)&&Math.abs(total-expected)<0.0001,
      expected,actual:total??null,dimension:'data'});
    if(!item.fixedValueBaseline||!metric)continue;
    const body=answerBody({answer,content:reply});
    const mentions=statedValues(body,metric,entries.length===1);
    // RowResults only renders a total card when there are rows, columns and hideTotals is false.
    const visibleCard=answer?.rowsPurpose!=='evidence' && !answer?.hideTotals && !!answer?.rows?.length &&
      answer?.columns?.some(column=>column.type==='number'&&column.key===key&&column.unit===metric.unit);
    const correct=mentions.every(m=>matchesDisplay(m.raw,m.multiplier,expected));
    const ambiguous=/\d/.test(body)&&[name,...(metric.aliases||[])].some(label=>body.includes(label));
    const pass=mentions.length?correct:ambiguous?null:visibleCard?checks.at(-1).pass:false;
    checks.push({label:name+'答复核对',dimension:'answer',pass,expected:expected+' '+metric.unit,
      actual:mentions.length?mentions.map(m=>m.text).join('；'):ambiguous||!visibleCard?body:total+' '+metric.unit,
      reason:pass===true?'已在可见结果中核对指标、数值和单位。':pass===null?'未能确认正文中哪个数值对应本期指标。':'答复未给出符合基准的指标值和单位。'});
  }
  return checks;
}
