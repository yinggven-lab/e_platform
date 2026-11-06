import {businessScope} from './business-scope.js';
import {comparisonCorrections} from './comparison-claims.js';

// Unqualified “销售” does not specify a unit. Compare both measured KPIs;
// a named KPI, on the other hand, must keep its own definition and tax basis.
export function salesMeasures(text){
  if(/(?<!不含税|未税|净)销售(?:情况|表现|方面|(?:也|却|又|仍|还|实际|有所|明显|大幅|小幅|是不是|有没有|是否|已经|比前期|较前期)*(?:涨|降|上涨|下跌|上升|下降|增加|减少|增长|下滑|回落|变好|变差|持平))/.test(text))return ['sales_qty','sales_amount'];
  const ids=[];
  if(/销量|销售(?:量|数量|箱数)/.test(text))ids.push('sales_qty');
  if(/(?<!不含税|未税|净)销售(?:额|金额)/.test(text))ids.push('sales_amount');
  return ids;
}

const labels={sales_qty:'销量',sales_amount:'含税销售额'};
const number=n=>new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(n);
const value=(c,n)=>c.metric==='sales_qty'?number(n)+' 箱':Math.abs(n)>=10000?number(n/10000)+' 万元':number(n)+' 元';
const trend={up:'增长',down:'下降',flat:'持平'};
function movement(c){
  return c.direction==='flat'?'（'+value(c,c.current)+'）':'（从 '+value(c,c.previous)+' 到 '+value(c,c.current)+'）';
}

export function salesComparisonLead(comparisons,ids,question=''){
  const sales=ids.map(id=>comparisons.find(c=>c.metric===id)).filter(Boolean);
  if(!sales.length)return '';
  const prefix=businessScope(sales[0].scope,{question});
  const directions=new Set(sales.map(c=>c.direction));
  if(directions.size===1&&directions.has('unavailable')){
    const present=sales.map(c=>labels[c.metric]+(c.current==null?'暂无数据':'为 '+value(c,c.current)));
    return prefix+present.join('，')+'；'+(sales.some(c=>c.current==null)?'没有完整的两期数据':'前期没有可比数据')+'，无法判断涨跌。';
  }
  if(sales.length===2&&!directions.has('unavailable')&&directions.has('up')&&directions.size===2){
    const rising=sales.find(c=>c.direction==='up'),other=sales.find(c=>c!==rising);
    return prefix+'涨的是'+labels[rising.metric]+movement(rising)+'，'+labels[other.metric]+(other.direction==='flat'?'持平':'却下降了')+movement(other)+'。';
  }
  const corrections=comparisonCorrections({request:question},sales);
  const lines=sales.map(c=>{
    const label=labels[c.metric];
    if(c.current==null)return label+'暂无数据';
    if(c.direction==='unavailable')return label+'为 '+value(c,c.current)+'，前期没有可比数据';
    const corrected=corrections.some(x=>x.metric===c.metric);
    return label+(corrected?'实际':'')+trend[c.direction]+movement(c);
  });
  return prefix+lines.join('，')+'。';
}
