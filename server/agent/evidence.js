import { promptMessages,skillInput,skillPromptContext } from '../../shared/prompt-templates.js';
import { metrics } from '../ask/catalog.js';
import { scopeText } from '../ask/query.js';
import { jsonModel } from '../ask/provider.js';
import { screenReply } from './risk.ts';
import { diagnosticReply, relevantFindings } from './diagnostic-reply.js';
import { scopedConclusion } from './business-scope.js';
import { presentBusinessQuery } from '../ask/query-comparison.js';

const number=n=>typeof n==='number'?String(Number(n.toFixed(2))):String(n??'无数值');
export function collectFacts(tool,o,input,scope,all,task){
  const factScope=o.scope||(input.plan?scopeText(input.plan):[scope.start,scope.end,scope.region||'全部区域',scope.product_line,scope.product].filter(Boolean).join(' · '));
  const p=input.plan;
  const periodScope=p?{start:p.time.start,end:p.time.end,...p.filters,sales_cost:p.methods.sales_cost}:input.scope||scope;
  const add=(text,kind='data',extra={})=>{
    if(!all.some(f=>f.kind===kind&&f.text===text&&f.scope===(extra.scope||factScope)))all.push({id:'F'+(all.length+1),tool,kind,text,scope:factScope,periodScope,...extra});
  };
  const queryAnswer=tool==='query_database'?presentBusinessQuery(o,p,task?.request||''):null;
  if(o.kind==='no_data' || queryAnswer?.kind==='no_data' || o.comparisons?.every(c=>c.current==null)){
    const text=o.content||queryAnswer?.content||'没有取得可用于本期对比的销售和毛利数据，无法判断变化或原因。';
    add(text,'headline',{missing:true});
    return;
  }
  if(queryAnswer && p.metrics.some(id=>o.totals[id]==null)){
    add(queryAnswer.content,'headline',{missing:true,comparisonPeriod:o.comparisonPeriod});
    return;
  }
  const brief=task&&diagnosticReply(task,o);
  if(o.comparisons)add(brief,'comparison',{comparisons:o.comparisons,businessBrief:true,diagnosis:true});
  for(const f of relevantFindings(task||{},o))add(f.statement,f.kind,{scope:f.scope,finding:f});
  if(o.comparisons)return;
  if(tool==='query_database'&&['performance','attribution'].includes(p?.intent)){
    add(presentBusinessQuery(o,p,task?.request||'').content,'headline',{comparisonPeriod:o.comparisonPeriod});
    return;
  }
  if(o.facts){if(o.headline)add(o.headline,'headline',{businessBrief:true});for(const f of o.facts)add(f);return;}
  if(o.definitions&&tool==='retrieve_metrics'){for(const m of o.definitions)add(m.label+'：'+m.formula,'definition');return;}
  if(o.content)add(brief||o.content,brief||o.intent==='attribution'?'headline':'data',{businessBrief:!!brief,diagnosis:!!brief&&o.intent==='attribution'});
  // Group rows may quote the same operational causes. They stay in the
  // drill-down; a diagnosis publishes causes only through their bound evidence.
  if(o.reasonFindings?.length)return;
  if(o.totals){for(const [id,n] of Object.entries(o.totals))add((metrics[id]?.label||id)+(n==null?'暂无数据':'为 '+number(n)+(metrics[id]?.unit||'')),'data',{metric:id,periodScope});}
  if(o.rowsPurpose!=='evidence'&&o.rows?.length&&(input.plan?.dimensions?.length||tool==='analyze_operations')){
    for(const row of o.rows.slice(0,12))add(o.columns.map(c=>c.label+' '+number(row[c.key])+(row[c.key]==null?'':c.unit||'')).join('；'));
  }
  if(!o.content&&!o.rows?.length&&tool!=='retrieve_metrics')add('此范围未返回明细行。');
}
// The model selects evidence, never supplies public statements or citations.
// All comparisons, finding classifications and document links come from the tool.
export function evidenceSelectionIssue(value,facts) {
  if (value===undefined) return 'invalid_json';
  if (!value || typeof value!=='object' || Array.isArray(value)) return 'invalid_shape';
  if (!Object.keys(value).length) return 'missing_ids';
  if (Object.keys(value).length!==1 || !Array.isArray(value.summaryIds)) return 'invalid_shape';
  const ids=value.summaryIds;
  if (!ids.length) return 'missing_ids';
  if (ids.length>3) return 'too_many_ids';
  if (new Set(ids).size!==ids.length) return 'duplicate_ids';
  if (ids.some(id=>!facts.some(f=>f.id===id))) return 'unknown_id';
  if (ids.some(id=>!facts.some(f=>f.id===id && ['data','comparison','headline'].includes(f.kind)))) return 'ineligible_id';
  return null;
}
export const grounded=(value,facts)=>evidenceSelectionIssue(value,facts)===null;
export async function runSkill({loaded,question,plan,facts,prior,config,signal,fetchImpl,prompt}){
  const {skill,modelSettings}=loaded;
  if(config.provider!=='openai-compatible')throw Object.assign(new Error('Skill 需要真实模型连接，本次未生成经营结论。'),{code:'MODEL_UNAVAILABLE'});
  const safety=skill.id==='risk-response';
  const input=skillInput({id:skill.id,question,scope:plan.scope,facts,prior,risk:plan.risk});
  const messages=promptMessages('skill',prompt,{input,skill:skillPromptContext(skill)});
  let lastSafetyDraft,lastEvidenceIssue;
  const result=await jsonModel({config:{...config,model:modelSettings.model},temperature:modelSettings.temperature,maxTokens:modelSettings.maxTokens,fetchImpl,signal,
    messages,
    validate:safety?v=>{if(typeof v?.reply!=='string'||!v.reply.trim()||v.reply.length>1400)return false;lastSafetyDraft=v;return screenReply(question,v.reply,plan.risk).allowed;}:v=>{
      lastEvidenceIssue=evidenceSelectionIssue(v,facts);return lastEvidenceIssue===null;
    }});
  // An unapproved draft is private; the independently registered final gate alone can release it.
  if(!result&&safety&&lastSafetyDraft)return lastSafetyDraft;
  if(!result && safety)throw Object.assign(new Error('安全回复 JSON 无效，未发布。'),{code:'INVALID_REPLY'});
  if(!result)throw Object.assign(new Error('Skill 输出或事实引用两次未通过校验，未发布未经核实的结论。'),{code:'INVALID_REPLY',evidenceIssue:lastEvidenceIssue});
  return result;
}
export function skillSummaryFacts(v,facts){
  const fixed=facts.filter(f=>f.kind==='headline'||f.kind==='comparison');
  const selected=v.summaryIds.map(id=>facts.find(f=>f.id===id));
  const diagnoses=facts.filter(f=>f.diagnosis);
  if(diagnoses.length){
    const sameScope=(a,b)=>a&&b&&['start','end','region','warehouse','product_line','product'].every(k=>(a[k]||null)===(b[k]||null))
      && (!a.sales_cost||!b.sales_cost||a.sales_cost===b.sales_cost);
    // The explanation already interprets measurements for its own population.
    // Auxiliary queries remain in the evidence, even when the model selects them.
    return [...new Set([...diagnoses,...[...fixed,...selected].filter(f=>f.missing||!diagnoses.some(d=>sameScope(d.periodScope,f.periodScope)))])];
  }
  return [...new Set([...fixed,...selected])];
}
export function skillReply(v,facts,question=''){
  const rows=skillSummaryFacts(v,facts);
  return rows.map((f,i)=>{
    const text=f.text.replace(/[；。]+$/,'')+'。';
    if(f.businessBrief||i>0&&rows[i-1].scope===f.scope)return text;
    return scopedConclusion(f.periodScope,text,{question,metricIds:f.metric?[f.metric]:[],comparisonPeriod:f.comparisonPeriod});
  }).join(' ');
}
