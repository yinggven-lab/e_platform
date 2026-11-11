import {catalogSource, costSettingSource, rankRuleCandidates, selectRulePassages} from '../ask/rule-knowledge.js';
import {activeRag} from '../ask/rag-settings.js';
import {ragLimits,ruleChunking} from '../../shared/rag-config.js';
import {ruleEmbedding} from '../ask/rule-embeddings.js';
import {businessDefaults} from '../ask/default-settings.js';
import {operationContracts} from '../../contracts/business-operations.js';
import {checks as checksSchema, object} from './schemas.js';
import {ToolError} from './errors.js';

const text={type:'string'};
const integer={type:'integer',minimum:0};
const rank={type:['integer','null'],minimum:1,maximum:ragLimits.channelMax};
const ref=operationContracts.explain_rule.arguments.properties.reference;
const sourceSchema=operationContracts.explain_rule.result.properties.sources.items;
export const ruleToolDefinition={
  id:'retrieve_rules',name:'业务规则与口径检索',
  description:'按工作区可见范围查找条款、指标定义和当前配置，返回本次检索的原文位置及版本。',
  dataSources:['业务规则目录','指标口径','知识库 Markdown 文档','工作区默认取值'],catalogIds:[],
  impact:'停用后无法单独咨询业务规则与指标口径。',
  inputSchema:object({question:{type:'string',minLength:1,maxLength:7900},topic:{type:'string',minLength:1,maxLength:1600},reference:ref},['question','topic']),
  outputSchema:object({
    retrieval:object({method:{const:'rrf'},model:text,revision:text,channelK:integer,baseK:integer,topK:integer,rrfConstant:integer,
      returnedK:integer,expansionReference:{type:['string','null']},
      chunking:{const:ruleChunking}}),
    passages:{type:'array',maxItems:ragLimits.baseMax+1,items:object({id:text,doc:text,docTitle:text,section:text,topic:text,index:integer,hash:text,excerpt:text,text,
      scopeNotes:{type:'array',items:text},start:integer,end:integer,bodyOffset:integer,exact:{type:'boolean'},
      catalogRefs:{type:'array',items:text},phraseHits:{type:'array',items:text},
      matchedAliases:integer,catalogPriority:{type:'boolean'},bm25Score:{type:'number'},keywordRank:rank,vectorRank:rank,
      cosineDistance:{type:['number','null']},rrfScore:{type:'number'}})},
    authorities:{type:'array',items:sourceSchema},checks:checksSchema,
  }),
  testInput:{question:'订单占用是什么意思？',topic:'订单占用',reference:{kind:'rule',id:'inventory-reservation'}},
};

export async function searchRuleKnowledge({question,topic,reference},{store,policy,rag=activeRag(store),defaults=businessDefaults(store)}) {
  const {config,indexPath}=rag;
  const ranks=await rankRuleCandidates(question,{reference,policy,topic,config,indexPath});
  const {passages,expansionReference}=selectRulePassages(ranks.hybrid,reference,config.ranking);
  const authorities=[catalogSource(reference,policy,config)].filter(Boolean);
  const query=question+' '+topic;
  if(policy.groups.includes('finance') && /毛利|成本/.test(query) && /默认|没选|未指定|不指定|当前.{0,8}口径/.test(query)){
    authorities.push(costSettingSource(defaults));
  }
  const checks=[{label:'引用位置与本次可见章节原文一致',passed:passages.every(p=>p.hash&&p.excerpt.slice(p.bodyOffset+p.start,p.bodyOffset+p.end)===p.text)}];
  if(checks.some(check=>!check.passed))throw new ToolError('CHECK_FAILED','检索片段与来源不一致。');
  return {ranks,result:{retrieval:{method:'rrf',model:ruleEmbedding.model,revision:ruleEmbedding.revision,...config.ranking,
    chunking:ruleChunking,returnedK:passages.length,expansionReference},passages,authorities,checks}};
}
export async function retrieveRules(input,context) {return (await searchRuleKnowledge(input,context)).result;}
