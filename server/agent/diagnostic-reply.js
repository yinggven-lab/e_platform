import {businessScope,scopedConclusion} from './business-scope.js';
import {comparisonCorrections} from './comparison-claims.js';
import {salesMeasures,salesComparisonLead} from './sales-premise.js';

const number=n=>new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(n);
const money=n=>Math.abs(n)>=10000?number(n/10000)+' 万元':number(n)+' 元';
const measures={sales_qty:'销量',sales_amount:'含税销售额',gross_profit:'毛利额',gross_margin:'毛利率'};
const trend={up:'上升',down:'下降',flat:'持平'};
function value(metric,n){
  if(metric==='gross_margin')return number(n)+'%';
  if(metric==='sales_qty')return number(n)+' 箱';
  return money(n);
}
function result(c,correction){
  const label=measures[c.metric];
  if(c.current==null)return label+'暂无数据';
  const current=label+'为 '+value(c.metric,c.current);
  if(c.delta==null)return current+'，前期没有可比数据';
  if(c.direction==='flat')return current+'，与前期持平';
  const change=c.metric==='gross_margin'?number(Math.abs(c.delta))+' 个百分点':value(c.metric,Math.abs(c.delta));
  return current+'，比前期'+(correction?'实际':'')+trend[c.direction]+' '+change;
}

function requestedMargins(task,context){
  const question=task.marginQuestion||task.request||'';
  const focus=task.marginFocus||(question.includes('毛利额')&&question.includes('毛利率')?'both':
    question.includes('毛利率')?'gross_margin':question.includes('毛利额')?'gross_profit':context?.metric);
  return focus==='both'?['gross_profit','gross_margin']:[focus].filter(Boolean);
}
export function relevantFindings(task,o){
  const findings=o.reasonFindings||[];
  if(!o.comparisons?.length)return findings;
  const requested=requestedMargins(task,o.context);
  const joint=requested.length===2&&findings.find(f=>f.metric==='both'&&f.kind==='contribution');
  const selected=findings.filter(f=>!f.metric||f===joint||requested.includes(f.metric)&&(!joint||f.subject==='products'));
  // When a cause already cites the same promotion agreements, one reference
  // per agreement in the selected metric's explanation is enough.
  const cited=selected.some(f=>f.kind==='contribution'&&f.subject==='promotion');
  return selected.filter(f=>!(cited&&f.kind==='confirmed'&&f.subject==='promotion'));
}
function marginReply(task,o){
  const currentQuestion=task.request||'',original=task.marginQuestion||currentQuestion;
  const comparisons=o.comparisons,findings=o.reasonFindings||[];
  const metrics=requestedMargins(task,o.context);
  // A bare “毛利降了” can be checked against a metric only once the user chooses it.
  const clarified=metrics.length===1?original.replace(/毛利(?!额|率|金额|总额)/gu,measures[metrics[0]]):original;
  const corrections=comparisonCorrections({request:clarified,comparisonClaims:task.comparisonClaims},comparisons);
  const blocks=[];
  const sales=task.salesPremiseShown?[]:salesMeasures(currentQuestion);
  if(sales.length){
    blocks.push(salesComparisonLead(comparisons,sales,original));
  }
  const measured=metrics.map(id=>comparisons.find(c=>c.metric===id)).filter(Boolean);
  const joint=measured.length===2&&findings.find(f=>f.metric==='both'&&f.kind==='contribution');
  const causes=joint?[joint]:measured.map(c=>findings.find(f=>f.kind==='contribution'&&f.metric===c.metric&&f.subject!=='products')).filter(Boolean);
  if(measured.length){
    const headline=businessScope(measured[0].scope,{question:original})+measured.map(c=>result(c,corrections.some(p=>p.metric===c.metric))+'。').join('');
    const main=causes.map(f=>(causes.length>1?'从'+measures[f.metric]+'看，':'')+f.statement).join('');
    const unknown=measured.some(c=>c.delta==null)?'没有完整的两期数据，暂时不知道变化的原因。':'';
    blocks.push(headline,main+unknown);
    for(const c of measured){
      const product=findings.find(f=>f.metric===c.metric&&f.subject==='products');
      if(product)blocks.push(product.statement);
    }
  }
  const direct=[];
  if(!causes.some(f=>f.subject==='promotion')&&/促销|调价|降价|价格协议/.test(original)){
    const promotion=findings.find(f=>f.kind==='confirmed'&&f.subject==='promotion');
    direct.push(promotion?.statement||'现有成交记录不足以判断是否因为促销降价。');
  }
  if(causes.length || /采购|进价|进货价/.test(original)){
    const cost=findings.find(f=>f.subject==='purchase_cost');
    if(cost)direct.push(cost.statement);
    else if(/采购|进价|进货价/.test(original))direct.push('没有采购单价数据，暂时不知道采购价有没有涨。');
  }
  if(direct.length)blocks.push(direct.join(''));
  return blocks.filter(Boolean).join('\n\n');
}
// Compose the user-facing conclusion from verified metrics and findings only.
// References, method, dates and all remaining findings stay in the evidence card.
export function diagnosticReply(task,o){
  if(o.kind==='no_data')return null;
  const fs=o.reasonFindings||[];
  if(o.comparisons?.length)return marginReply(task,o);
  if(!fs.length)return null;
  // Deadline records explain specific missed orders; a contribution to the
  // rate is a different question. Keep the documented scope in each sentence.
  const confirmed=fs.filter(f=>f.kind==='confirmed').slice(0,2);
  const contribution=fs.find(f=>f.kind==='contribution');
  const unknown=fs.find(f=>f.kind==='hypothesis');
  const context=o.context,s=context?.filters&&{...context.filters,product:context.sku,product_line:context.category,warehouse:context.warehouseId};
  const measured=scopedConclusion(s,o.content||'',{question:task.request,metricIds:[context?.metric],comparisonPeriod:o.comparisonPeriod});
  // The contribution explains the measured change. A deadline record explains
  // individual late orders and must not be promoted to a cause of a regional trend.
  const known=contribution?.statement||confirmed.shift()?.statement;
  const detail=[...confirmed.map(f=>f.statement),unknown?.statement].filter(Boolean).join('');
  if(!known)return [measured,detail].filter(Boolean).join('\n\n');
  return [measured,known,detail].filter(Boolean).join('\n\n');
}
