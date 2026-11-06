import { products } from '../ask/catalog.js';
import { productMentions } from '../data/entities.js';

const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
const slots=c=>c.tool==='query_product_supply'?['skuCodes']:record(c.input.plan?.filters)?['plan.filters.product','plan.filters.product_line']:record(c.input.scope)?['scope.product','scope.product_line']:[];
const entityField=field=>/(?:^|\.)(?:skuCodes?|product|product_line|category|商品|品类|类目)$/iu.test(field);

// Match in the whole original utterance. A model cannot truncate a quote to
// turn "香草淡奶油" into "淡奶油" or relocate a subject into a different clause.
export function taskProducts(question,task) {
  const all=productMentions(question,products),start=question.indexOf(task.request),end=start+task.request.length;
  if(start<0)return [];
  const local=all.filter(h=>h.end>start&&h.start<end);
  if(local.length||!all.length||/整体|全(?:部|品类|公司|商品)|所有(?:商品|品类)|大盘|新问题|另外|独立/.test(task.request))return local;
  const before=all.filter(h=>h.end<=start),last=before.at(-1);
  if(!last||task.bindings.length)return [];
  const between=question.slice(last.end,start);
  // A coordination continues its nearest subject; independent sentences and
  // explicitly separate requests do not acquire an earlier subject.
  if(/[；;。！？!?]|另外|另一个|独立/.test(between)&&!/(?:该|此|上述|同一)(?:商品|品类|类目|产品)|它的/.test(task.request))return [];
  if(before.length>1&&!/[，,；;。]/.test(question.slice(before.at(-2).end,last.start)))return [];
  return [{...last,shared:true}];
}

const setEvidence=(task,field,value)=>{
  task.evidence=task.evidence.filter(e=>e.field!==field);
  if(value)task.evidence.push({field,...value});
};
const productPrompt=(m,supply)=>{
  const candidates=m.candidates||[];
  const detail=m.kind==='excluded'?'当前查询不能按排除条件统计，请明确要纳入哪些商品。':
    m.kind==='qualified'?'未匹配到完全一致的登记名称，请确认商品全名或编码。':
    '对应多个商品。请选择具体商品，或输入完整名称或编码。';
  return {content:m.kind==='category'&&supply?'你想查“'+m.text+'”类目中的哪一款商品？请选择下方商品，或输入完整名称或编码。':'“'+m.text+'”'+detail,choices:m.kind==='excluded'?[]:candidates.slice(0,4).map(p=>({label:p.name+'（'+p.id+'）',question:p.id})),
    product:m.kind==='excluded'?null:{text:m.text,start:m.start,end:m.end,candidateIds:candidates.map(p=>p.id)}};
};

export function bindTaskProducts(task,mentions,resolved,question) {
  let pending=null;
  if(!mentions.length||!task.calls.some(c=>slots(c).length))return null;
  const problem=mentions.find(m=>!['product','category'].includes(m.kind));
  const categories=mentions.filter(m=>m.kind==='category'),exact=mentions.filter(m=>m.kind==='product');
  const ids=[...new Set(exact.map(m=>m.candidates[0].id))],lines=[...new Set(categories.map(m=>m.category))];
  const canonicalEvidence=(field,quote)=>{
    const existing=task.evidence.find(e=>e.field===field);
    // A fabricated quotation is still a validation error. For missing fields
    // and quotes of a neighbouring clause, use the actual matched text.
    if(!existing||existing.source==='user'&&question.includes(existing.quote)&&
      (exact.some(m=>!existing.quote.includes(m.text))||categories.some(m=>!existing.quote.includes(m.text))))setEvidence(task,field,{source:'user',quote});
  };
  for(const [i,c] of task.calls.entries()){
    const keys=slots(c),root='calls.'+i+'.input';
    if(!keys.length||task.bindings.some(b=>keys.some(k=>b.field===root+'.'+k)||b.field===root+'.scope')||keys.some(k=>resolved?.has(root+'.'+k)))continue;
    const supply=c.tool==='query_product_supply';
    if(problem||supply&&categories.length||!supply&&(ids.length>1||lines.length>1||ids.length&&lines.length)){
      // Do not quietly substitute a category for a requested SKU, or a single
      // SKU for a category. A pending plan contains no guessed product value.
      const m=problem||categories[0]||{...exact[0],kind:'ambiguous',text:exact.map(x=>x.text).join('、'),candidates:exact.flatMap(x=>x.candidates)};
      const subjects=[...new Set(mentions.map(m=>m.text))];
      pending||=subjects.length>1?{content:'本次涉及“'+subjects.join('”、“')+'”。请分别明确要查的商品或品类，以便保留每个对象的范围。',choices:[]}:productPrompt(m,supply);
      if(supply)c.input.skuCodes=[];
      else {const target=c.input.plan?.filters||c.input.scope;target.product=target.product_line=null;}
      for(const key of keys)setEvidence(task,root+'.'+key);
      continue;
    }
    const subject=exact[0]||categories[0];
    if(!subject)continue;
    if(supply){
      // Other complete but unregistered SKU codes must still get a real
      // not-found result from the workflow (not be dropped by this resolver).
      const codes=c.input.skuCodes||[];
      if(!Array.isArray(codes))continue;
      if(codes.some(id=>!ids.includes(id)))continue;
      if(!codes.length)c.input.skuCodes=ids;
      canonicalEvidence(root+'.skuCodes',question.slice(exact[0].start,exact.at(-1).end));
    }else{
      const target=c.input.plan?.filters||c.input.scope,value=ids[0]||lines[0],key=ids.length?'product':'product_line',other=ids.length?'product_line':'product';
      // Resolved catalogue granularity is authoritative. Any other product
      // cannot be allowed to replace the user's named product or category.
      if(target[key]!=null&&target[key]!==value)continue;
      target[key]=value;target[other]=null;
      if(c.input.plan){
        setEvidence(task,root+'.plan.filters.'+other);
        canonicalEvidence(root+'.plan.filters.'+key,subject.text);
      }else{
        canonicalEvidence(root+'.scope.'+key,subject.text);
      }
    }
  }
  // Remove only product slots that the dictionary has settled. Other
  // unresolved fields are still required even if the SKU is now known.
  const namedIssue=message=>{
    // The offline parser reports the exact unconsumed span in quotes. A
    // different unresolved condition (e.g. customer group) must stay pending.
    const quoted=/未能可靠识别“([^”]+)”/u.exec(message||'')?.[1];
    return quoted&&mentions.some(m=>m.text===quoted);
  };
  for(const c of task.calls)if(c.input.plan&&namedIssue(c.input.plan.issue))c.input.plan.issue='';
  const settledSlot=v=>{
    if(!entityField(v.field))return false;
    const quote=v.quote?.trim();
    if(mentions.some(m=>m.text===quote))return true;
    if(!quote||quote===task.request)return !/(?:和|与|及|、|另外|并且)/u.test(task.request);
    // A separate literal such as an unrecognised second product is never
    // discharged by resolving the first product in the same request.
    return false;
  };
  task.unresolved=task.unresolved.filter(v=>!settledSlot(v)&&!namedIssue(v.reason));
  return pending;
}

// A button (or the identical identifier typed manually) is a slot answer.
// Rebuild the task from the server's validated pending run, not model-authored
// copies of its date, warehouse, region or metrics.
export function productContinuation(input) {
  const text=input.question.trim(),matches=productMentions(text,products);
  if(matches.length!==1||matches[0].kind!=='product'||matches[0].text!==text)return [];
  const selected=matches[0].candidates[0],pending=(input.candidates?.length?input.candidates:[input.previous]).filter(c=>c?.status==='NEEDS_INPUT');
  const offered=pending.flatMap(c=>(c.clarifications||[]).filter(k=>k.product&&(!k.product.candidateIds.length||k.product.candidateIds.includes(selected.id))).map(k=>({c,m:k.product})));
  if(!offered.length||offered.some(({c,m})=>c.runId!==offered[0].c.runId||m.start!==offered[0].m.start||m.end!==offered[0].m.end))return [];
  return offered.map(({c})=>{
    const t=structuredClone(c.task);t.request=input.question;
    t.evidence=t.evidence.filter(e=>!entityField(e.field)).map(e=>e.source==='default'?e:{field:e.field,source:'conversation',taskId:t.taskId});
    for(const [i,call] of t.calls.entries()){
      const key=slots(call)[0];if(!key)continue;
      if(call.tool==='query_product_supply')call.input.skuCodes=[selected.id];
      else {const target=call.input.plan?.filters||call.input.scope;target.product=selected.id;target.product_line=null;}
      setEvidence(t,'calls.'+i+'.input.'+key,{source:'user',quote:text});
    }
    return t;
  });
}
