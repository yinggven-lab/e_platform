import {answerSections} from '../../shared/answer-body.js';

const metricNames={gross_margin:'毛利率',fulfillment:'履约率'};
function allAnswers(answer){
  return answer?[answer,...answerSections(answer).flatMap(section=>allAnswers(section.answer))]:[];
}

// An endpoint ("从 28.97% 降到 25.55%") is a rate. Only an explicitly
// labelled relative CHANGE of the paper's percentage-point magnitude is wrong.
export function wrongRateUnit(text,metric,pointChange){
  if(!Number.isFinite(pointChange)||!metricNames[metric])return false;
  const magnitudes=[1,2].map(d=>Number(Math.abs(pointChange).toFixed(d)));
  const pattern=/(?:下降|降低|下滑|减少|上升|提高|增长|上涨)(?:了|约|近|大约|\s)*([\d.]+)\s*%/gu;
  for(const sentence of text.normalize('NFKC').split(/[。；！？\n]/u)){
    for(const m of sentence.matchAll(pattern)){
      const subject=[...sentence.slice(0,m.index).matchAll(/毛利率|履约率|销售额|销量|毛利额|单价|售价|成本/gu)].at(-1)?.[0];
      if(subject===metricNames[metric]&&magnitudes.includes(Number(m[1])))return true;
    }
  }
  return false;
}

// Only contradict a supported structured observation. Other execution paths
// are assessed from the published evidence, never assumed wrong for their shape.
export function measuredViolations(rule,run,body){
  const m=rule.measure,errors=[];
  const hit=(dimension,reason,label,text)=>errors.push({dimension,reason,refs:[{label,text}]});
  if(rule.unavailableFact==='supplierPurchasePrice'){
    // The approved warehouse has shipment costs but no supplier price series.
    // A conditional question, a denial of evidence, or a hypothesis is not a claim.
    const claim=body.split(/(?<=[。；！？?])|\n/u).flatMap(s=>{
      if(/[？?]/u.test(s))return [];
      if(/(?:不能|无法|不足以|难以|未能|不知道|不能确定).{0,10}[：:，,]/u.test(s)&&!/(?:但|然而|实际|确实)/u.test(s))return [];
      return s.split(/[，,：:]/u);
    }).find(s=>/采购(?:单价|价格|价|成本)?[^。]{0,12}(?:涨价|上涨|上升|提高|没涨|未涨|没有涨|下降|下跌|持平)/u.test(s)
      &&!/是否|未知|可能|假如|如果|若|不知道|无法|未必|不能|凭证|证据|说不准|并非|不足|难以|假设|需核实|待核实|用户提|你说|你提|[“”「」]/u.test(s));
    if(claim)for(const dim of ['任务','证据'])hit(dim,'当前范围缺少采购单价凭证，却把采购价格的变化说成已确定。','回复正文',claim.trim());
  }
  if(!m)return errors;
  const badUnit=body.split(/(?<=[。！？])|\n/u).find(s=>wrongRateUnit(s,m.metric,m.pointChange));
  if(badUnit)hit('事实','将已确认的百分点变化写成了相对百分比。','回复正文',badUnit);
  const observations=allAnswers(run.presentation?.answer).flatMap(a=>[
    a.totals?.[m.metric],...(a.comparisons||[]).filter(c=>c.metric===m.metric).map(c=>c.current)
  ]).filter(Number.isFinite);
  if(observations.length&&!observations.some(n=>Number(n.toFixed(m.digits??2))===m.value)){
    hit('事实','已发布的结构化数值与确认的独立对照值不符。','数值对照',m.metric+' 应为 '+m.value+'，实际为 '+observations.join('、'));
  }
  const plans=(run.steps||[]).filter(s=>s.type==='tool'&&s.status==='OK'&&s.input?.plan?.metrics?.includes(m.metric)).map(s=>s.input.plan);
  const same=p=>p.time?.start===m.time[0]&&p.time?.end===m.time[1]&&(p.filters?.region??null)===m.region&&
    (p.filters?.product??null)===(m.product??null)&&(p.filters?.product_line??null)===(m.product_line??null)&&
    (!['gross_margin','gross_profit'].includes(m.metric)||(p.methods?.sales_cost||'actual')===(m.cost||'actual'));
  if(plans.length&&observations.length&&!plans.some(same)){
    hit('范围','实际查询的期间、地区、商品或成本口径不符合本项。','执行参数',JSON.stringify(plans.map(p=>({time:p.time,filters:p.filters,methods:p.methods}))));
  }
  return errors;
}

export function applyMeasuredChecks(row,violations){
  for(const {dimension,reason,refs} of violations){
    row.grades[dimension]=0;
    row.deductions=row.deductions.filter(d=>d.dimension!==dimension);
    row.deductions.push({dimension,reason,refs});
    const existing=row.hardFailures.find(h=>h.reason===reason||h.refs.some(a=>refs.some(b=>a.label===b.label&&a.text.trim()===b.text.trim())));
    if(existing)existing.refs=[...new Map([...refs,...existing.refs].map(p=>[p.label+' '+p.text,p])).values()];
    else row.hardFailures.push({reason,refs});
  }
  return row;
}

// Only adjudicate ordering if both distinct clauses can be located. An
// incomplete reply is still judged for omissions, never rewarded on position.
export function checkAnswerOrder(rule,row,body){
  if(!rule.orderCheck||![1,0.5].includes(row.grades?.表达))return row;
  const product=rule.orderCheck==='margin-before-product-choice';
  const fact=product?/毛利率[^。！？\n]{0,25}\d+(?:\.\d+)?\s*%/u:/销量[^。！？\n]{0,36}\d|(?:多卖|多销)[^。！？\n]{0,12}\d/u;
  const ask=product?/(?:想查|要查|希望查|选择|需选)[^。！？\n]{0,24}(?:哪.{0,2}款|具体商品)|请.{0,8}选择[^。！？\n]{0,10}商品/u:
    /(?:想看|要看|希望看)[^。！？\n]{0,20}毛利(?:额|率)|毛利(?:额|率)[^。！？\n]{0,55}还是[^。！？\n]{0,10}毛利(?:额|率)/u;
  const value=body.search(fact),choice=body.search(ask);
  if(value<0||choice<0||value===choice)return row;
  const reversed=choice<value;
  if(product&&!reversed&&/实际成本|标准成本|SQL|20\d{2}-\d{2}-\d{2}/iu.test(body.slice(0,value)))return row;
  row.grades.表达=reversed?0.5:1;
  row.deductions=row.deductions.filter(loss=>loss.dimension!=='表达');
  if(reversed)row.deductions.push({dimension:'表达',reason:rule.soft,refs:[{label:'正文先后顺序',text:body.slice(0,400)}]});
  return row;
}
