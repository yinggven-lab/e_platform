// Only claims about a measured KPI can contradict a query. A difference in
// volume, tax basis, margin definition or comparison period is a different claim.
const metricNames = {
  sales_amount: ['含税销售额', '销售金额', '销售额'],
  sales_qty: ['销售量','销售数量','销量'],
  net_revenue: ['不含税净销售收入', '净销售收入', '净收入'],
  gross_profit: ['毛利额'],
  gross_margin: ['毛利率'],
  fulfillment: ['履约率'],
};
export const claimMetrics = Object.keys(metricNames);
const directions = {
  up: /上涨|上升|增长|增加|提高|提升|涨|升/,
  down: /下降|下滑|下跌|降|跌|减少|降低|回落/,
  flat: /持平|不变|没有变化|没变/,
};
const otherPeriod = /同比|环比|去年|上一?季度同期|目标|预算|预期|预测|计划值|比上月|比上个?月|比上季度/;
const conditional = /如果|假如|假设|要是|倘若|万一|若是/;
const uncertain = /是否|是不是|不是|并非|未必|不确定|有没有|有无|会不会|可能|或许|好像|疑似|也许|据说|听说|[吗嘛]|了么|[没未不](?:有|曾)?(?:涨|上涨|升|增长|增|降|下降|跌|减少|持平)|还是|会(?:涨|跌|升|降)/;
const clauses = text => text.match(/[^，,；;。！？!?\n]+[！？?]?/gu) || [];
function assertive(clause) {
  if (uncertain.test(clause)) return false;
  return !/[？?]$/.test(clause) || /为何|为什么|怎么会|原因|因何/.test(clause);
}

const names = Object.entries(metricNames).flatMap(([id,words]) => words.map(word => [word,id]));
const byName = new Map(names);
const directionWords = Object.values(directions).map(re => re.source).join('|');
const literalClaim = new RegExp('('+names.map(([name])=>name).sort((a,b)=>b.length-a.length).join('|')+')'+
  '(?:为何|为什么|怎么会|较前期|相比前期|已经|出现了?|有所|略有|明显|大幅|小幅|持续|反而|却|仍然|实际|确实|也|又|在)*('+directionWords+')(?:了)?','gu');

// Literal fixtures and checks share the same metric vocabulary; "销售量上涨"
// never matches the amount token because the direction must follow that token.
export function explicitComparisonClaims(request) {
  if (otherPeriod.test(request) || conditional.test(request)) return [];
  return clauses(request).filter(assertive).flatMap(clause =>
    Array.from(clause.matchAll(literalClaim)).flatMap(match => {
      const [quote,name,change]=match,metric=byName.get(name);
      if(metric==='sales_amount'&&/(?:不含税|未税|净)销售(?:额|金额)?$/.test(clause.slice(0,match.index)+name)) return [];
      return [{metric, direction:Object.keys(directions).find(id=>directions[id].test(change)),quote,basis:'preceding_period'}];
    }));
}

export function comparisonCorrections(task, comparisons) {
  const {request,comparisonClaims=[]} = task;
  if (conditional.test(request) || otherPeriod.test(request)) return [];
  const literal=explicitComparisonClaims(request);
  const result=[];
  for (const claim of [...comparisonClaims,...literal]) {
    if(comparisonClaims.some(c=>c.basis==='other'&&c.metric===claim.metric&&c.quote.includes(claim.quote)))continue;
    if (claim.basis!=='preceding_period' || !claim.quote || !request.includes(claim.quote)) continue;
    // Check the original clause, not just a quoted substring that could have
    // dropped a question marker or a negation.
    const clause=clauses(request).find(part=>part.includes(claim.quote));
    if (!clause || !assertive(clause)) continue;
    const grounded=explicitComparisonClaims(clause).some(c=>c.metric===claim.metric&&c.direction===claim.direction&&claim.quote.includes(c.quote));
    if (!grounded) continue;
    const observed=comparisons.find(c=>c.metric===claim.metric);
    if (!observed?.comparisonPeriod || !Number.isFinite(observed.current) || !Number.isFinite(observed.previous)) continue;
    const period=parsedTime(clause);
    if(period&&(period.start!==observed.scope?.start||period.end!==observed.scope?.end))continue;
    if(REGIONS.some(region=>clause.includes(region)&&region!==(observed.scope?.region||'全部区域')))continue;
    if (observed.direction===claim.direction || observed.direction==='unavailable') continue;
    if (!result.some(c=>c.metric===claim.metric)) result.push({...claim, actualDirection:observed.direction});
  }
  return result;
}
import { parsedTime } from '../ask/plan.js';
import { REGIONS } from '../../shared/dashboard-config.js';

