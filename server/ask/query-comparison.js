import {previousPeriod} from '../../shared/dashboard-config.js';
import {presentQueryResult} from '../../shared/answer-presentation.js';
import {metricComparison} from '../analytics/diagnosis.js';
import {comparisonCorrections} from '../agent/comparison-claims.js';
import {applicableMethods} from '../../shared/calculation-methods.js';
import {namedMetrics} from '../agent/request-coverage.js';
import {salesMeasures} from '../agent/sales-premise.js';

export function presentBusinessQuery(result,plan,question) {
  let correctPremise=false;
  if(plan.intent==='attribution'&&result.comparisonPeriod){
    const scope={...plan.time,...plan.filters};
    const observed=plan.metrics.map(id=>metricComparison(id,result.totals[id],result.previousTotals[id],scope,result.comparisonPeriod));
    correctPremise=comparisonCorrections({request:question},observed).length>0;
  }
  const named=new Set([...namedMetrics(question),...salesMeasures(question)]);
  const requested=plan.metrics.filter(id=>named.has(id)||named.has('unspecified_margin')&&['gross_profit','gross_margin'].includes(id));
  return presentQueryResult(result,plan,{correctPremise,summaryMetrics:requested.length?requested:plan.metrics});
}

// Read the same metrics, filters and methods for the comparison. Only the
// totals are needed. Keep each query's actual SQL/parameters with the answer.
export function readQueryComparison(plan,result,read) {
  const prior = previousPeriod(plan.time, plan.domain === 'finance' ? 'month' : 'day');
  const comparisonPeriod = prior && { start: prior.start, end: prior.end };
  const comparison={comparisonPeriod,previousTotals:{},queryEvidence:[...(result.queryEvidence||[])]};
  if(!comparisonPeriod || !result.rows.length)return comparison;
  function totals(time,metrics,label) {
    const data=read({...plan,time,metrics,methods:applicableMethods(metrics,plan.methods),dimensions:[],intent:'query'});
    if(data.queryEvidence)comparison.queryEvidence.push(...data.queryEvidence);
    comparison.queryEvidence.push({label,tables:data.tables,sql:data.sql,parameterSets:[data.params]});
    return data.totals;
  }
  const explainSales=plan.intent==='attribution' && plan.metrics.includes('sales_amount');
  const priorMetrics=explainSales ? [...new Set([...plan.metrics,'sales_qty'])] : plan.metrics;
  comparison.previousTotals=totals(comparisonPeriod,priorMetrics,'前期合计');
  if(explainSales && result.totals.sales_amount!=null && comparison.previousTotals.sales_amount!=null) {
    const currentQty=result.totals.sales_qty ?? totals(plan.time,['sales_qty'],'本期销量').sales_qty;
    const priorQty=comparison.previousTotals.sales_qty;
    if(currentQty>0 && priorQty>0){
      const priorPrice=comparison.previousTotals.sales_amount/priorQty;
      const currentPrice=result.totals.sales_amount/currentQty;
      comparison.salesEffects={currentQty,priorQty,currentPrice,priorPrice,
        volume:(currentQty-priorQty)*priorPrice,priceMix:(currentPrice-priorPrice)*currentQty};
    }
  }
  return comparison;
}
