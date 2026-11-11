import { buildDashboard, financialAnalysis, validFilters, previousPeriod } from '../analytics/dashboard.js';
import { checkAccess } from '../ask/policy.js';
import { products, metrics, AS_OF } from '../ask/catalog.js';
import { methodScope } from '../../shared/calculation-methods.js';
import { dateAt } from '../../shared/dates.js';
import { screenReply } from '../agent/risk.ts';
import { ToolError } from './errors.js';
import { repository } from '../data/repository.js';
import { marginDiagnosis } from '../analytics/diagnosis.js';
import { checks, object, diagnosisFields, retrievalOutput, warehouse } from './schemas.js';
import { resolveSemantics } from '../ask/retrieval.js';
import { businessPeriod } from '../agent/business-scope.js';
import {inventoryGapText} from '../data/inventory-coverage.js';

const string={type:'string'}, nullable={type:['string','null']};
const scopeSchema=object({start:string,end:string,region:nullable,product:nullable,product_line:nullable,sales_cost:{enum:['actual','standard']}});
const overviewScope = object({ ...scopeSchema.properties, product:{ type:'null' }, product_line:{ type:'null' } });
const evidenceOutput=object({warehouse,scope:string,headline:string,facts:{type:'array',items:string},checks,
  signals:{type:'array',items:object({id:string,time:string,status:string,value:{type:['number','null']},before:{type:['number','null']}})},
  queryEvidence:diagnosisFields.queryEvidence,tables:{type:'array',items:string},
  sources:retrievalOutput.properties.sources,definitions:retrievalOutput.properties.definitions});
const scopeExample={start:dateAt(-29,AS_OF),end:AS_OF,region:'华东',product:null,product_line:null,sales_cost:'actual'};
const riskSchema=object({level:{enum:['low','high']},category:string,reason:string});
const evidenceTool = (id,name,description,sources,scope,outputSchema=evidenceOutput) => ({id,name,description,inputSchema:object({scope}),outputSchema,dataSources:['经营看板共用仓库'],catalogIds:sources,impact:'停用后，依赖此证据的分析将阻断并标记缺失能力。',testInput:{scope:scopeExample}});
export const agentToolDefinitions=[
  evidenceTool('scan_business_signals','经营异常扫描','扫描指定期间及区域的看板指标，返回阈值状态、期间对比与期末快照。',['sales','orders','inventory'],overviewScope),
  evidenceTool('explain_margin_change','毛利变动分解','核对两期销量、销售额、毛利额和毛利率，按商品计算各款对所选指标的影响，核对成交价、促销协议、折让与出库成本。',['sales'],scopeSchema,object({warehouse,scope:string,...diagnosisFields,checks})),
  {id:'risk-check',name:'回复风险检查',description:'检查输入风险和待发布回复；返回决策，不返回凭证或原始外部数据。',inputSchema:object({question:string,reply:string,risk:riskSchema}),outputSchema:object({level:{enum:['low','high']},category:string,allowed:{type:'boolean'},reason:string,checks}),catalogIds:[],dataSources:['本地发布规则'],impact:'停用将阻断对话结果发布。',testInput:{question:'查看经营概览',reply:'正在核对数据。',risk:{level:'low',category:'none',reason:'常规问题'}}}
];
const format=(n,u='')=>n==null?'无可比数值':Number(n.toFixed(2)).toLocaleString('zh-CN',{useGrouping:false,maximumFractionDigits:2})+u;
function scopeOf(s,policy,ids){
  const f={start:s.start,end:s.end,region:s.region||'全部区域'};
  if(!validFilters(f)||s.product&&!products.some(p=>p.id===s.product)||s.product_line&&!products.some(p=>p.line===s.product_line)) throw new ToolError('INVALID_INPUT','日期、区域、类目或商品不在演示数据范围。');
  checkAccess(policy,ids,s.region,null);
  const prev=previousPeriod(f);
  return {f,description:[f.start+' 至 '+f.end,prev?'对比 '+prev.start+' 至 '+prev.end:'前期无完整覆盖',f.region,s.product_line,products.find(p=>p.id===s.product)?.name,methodScope(['gross_margin'],{sales_cost:s.sales_cost})].filter(Boolean).join(' · ')};
}
export const agentToolHandlers = {
  'risk-check':({question,reply,risk})=>screenReply(question,reply,risk),
  scan_business_signals({scope:s},{policy,database}){
    const {f,description}=scopeOf(s,policy,['gross_profit','fulfillment','shortage_skus']);
    if(s.product||s.product_line) throw new ToolError('INVALID_INPUT','综合看板扫描支持区域和期间；指定商品或类目请使用对应主题分析。');
    const source=repository(database);
    const view=buildDashboard(f,{sales_cost:s.sales_cost},source),queryEvidence=[...view.queryEvidence];
    const gaps=source.inventoryGaps(f.end,{region:f.region},queryEvidence);
    const priorGaps=view.cards.some(c=>c.time==='snapshot'&&c.before!=null) && source.inventoryGaps(dateAt(-1,f.end),{region:f.region},queryEvidence).length;
    const cards=view.cards.map(c=>{
      const currentMissing=c.value==null || c.time==='snapshot'&&gaps.length || c.id==='overdue_orders'&&!view.fulfillment.data.orders.length;
      return {...c,...(currentMissing&&{value:null,status:'unavailable'}),...(c.time==='snapshot'&&priorGaps&&{before:null})};
    });
    const {sources,definitions,checks:semanticChecks}=resolveSemantics('经营指标概况',{metrics:cards.map(c=>c.id),methods:{sales_cost:s.sales_cost}});
    const facts=cards.map(c=>{
      const m=metrics[c.id], unit=m.unit;
      const when=c.time==='period'?'本期':'期末';
      const before=c.before==null?'':(c.time==='snapshot'?'，前一天为 ':'，前一期为 ')+format(c.before,unit);
      return when+m.label+(c.value==null?'缺少可核对的数值':'为 '+format(c.value,unit)+before);
    });
    const available=cards.filter(c=>c.value!=null),missing=cards.filter(c=>c.value==null);
    const alert=available.filter(c=>c.status!=='normal');
    const headline=businessPeriod(s)+'，'+(s.region&&s.region!=='全部区域'?s.region+'的':'')+
      (available.length?available.length+' 项可核对的经营指标中有 '+alert.length+' 项触发预警或异常':'没有可核对的经营指标')+
      (alert.length?'，包括'+[...alert].sort((a,b)=>Number(b.status==='bad')-Number(a.status==='bad')).slice(0,3).map(c=>metrics[c.id].label).join('、'):'')+
      (missing.length?'。未取得可核对的'+missing.map(c=>metrics[c.id].label).join('、')+'数值':'')+
      (gaps.length?'。'+inventoryGapText(f.end,gaps):'');
    const signals=cards.map(({id,time,status,value,before})=>({id,time,status,value,before:before??null}));
    return {warehouse:source.warehouse,scope:description,headline,facts,signals,queryEvidence,tables:[...new Set(queryEvidence.flatMap(q=>q.tables))],definitions,sources,checks:[...semanticChecks,{label:'使用相同区域、期间和看板阈值',passed:true}]};
  },
  explain_margin_change({scope:s},{policy,database}){
    const {f}=scopeOf(s,policy,['sales_qty','sales_amount','net_revenue','gross_profit','gross_margin']);
    const source=repository(database),a=financialAnalysis(f,s.product,{sales_cost:s.sales_cost},s.product_line,source);
    const {scope,comparisons,findings:reasonFindings,queryEvidence}=marginDiagnosis(a,s,source);
    return {warehouse:source.warehouse,scope,comparisons,reasonFindings,queryEvidence,checks:[{label:'同范围两期指标、商品贡献及原始单据已核对',passed:true}]};
  }
};
