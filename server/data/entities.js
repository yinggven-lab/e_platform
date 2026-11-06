import { validOrderNumber, validSkuCode } from '../../shared/identifiers.js';
import { metrics } from '../../shared/metrics.js';

// A quote may be shorter than the original question; never prove an ID by
// finding a legal prefix inside a longer alphanumeric token.
export function businessIdentifiers(text) {
  const tokens = [...text.toUpperCase().matchAll(/[A-Z0-9_]+(?:[-.][A-Z0-9_]+)*/g)].map(m=>m[0]);
  return {orderIds:tokens.filter(validOrderNumber),skuCodes:tokens.filter(validSkuCode),
    invalid:tokens.filter(t=>!validOrderNumber(t)&&!validSkuCode(t)&&(/(?:HRXC|OUBWJ)\d/.test(t)||/\d{10}/.test(t)))};
}

// Chinese has no space requirement between a subject and its neighbours.
// Isolate the noun phrase at ordinary query/condition boundaries so that an
// adjective outside a registered alias is never discarded. These delimiters
// describe where a name ends; they do not choose an intent, tool or metric.
const separators=/[\s，,。；;：:、！？!?（）()“”"'【】/]|请问|查询|查看|查一下|看一下|想知道|想了解|告诉我|帮忙|有没有|分别|以及|还有|同时|另外|对比|比较|统计|分析|商品|产品线|产品|编码|编号|品类|类目|改为|改成|换成|换为|选择|只要|包括|包含|添加|指定|关于|针对|为什么|为何|这款|那款|这批|该款|请|查|看|的|和|与|及|或|跟|把|在|是|将|[上本去今](?:个?月|季度|年|周)|当前|现在|今天|昨天|最新|近\d+天|20\d{2}(?:年|-)\d{1,2}(?:月|-\d{2}(?:日)?)?|华[东北南中]|西[南北]|东北|区域|地区|区|分仓|仓库|仓/u;
const metricTerms=['库存','供给','毛利',...Object.values(metrics).flatMap(m=>[m.label,...(m.aliases||[])])];
const boundary=new RegExp(separators.source+'|'+[...new Set(metricTerms)].sort((a,b)=>b.length-a.length).map(RegExp.escape).join('|'),'giu');
const negation=/(?:不要(?:看|查|包含|包括)?|不(?:含|包含|包括|算|看|查|要|选|是)|排除|剔除|除去|除了|除开|以外的|去掉)\s*$/u;
const unitSuffix=/^\s*(?:[（(]?\s*\d+(?:\.\d+)?\s*(?:毫升|升|千克|公斤|克|斤|ml|kg|g|l|型|号|装)(?![a-z])\s*[)）]?|[（(]?[\p{Script=Han}]{1,4}(?:口味|味|版|款)[)）]?)/iu;
const kindRank={product:3,alias:2,category:1};
const uniqueProducts=items=>[...new Map(items.map(p=>[p.id,p])).values()];

export function productMentions(text, products) {
  const lower=text.toLowerCase(), spans=new Map();
  function add(name,p,kind){
    if(!name)return;
    const key=name.toLowerCase();
    for(let at=lower.indexOf(key);at>=0;at=lower.indexOf(key,at+key.length)){
      const end=at+key.length;
      if(/[a-z0-9_]/i.test(key[0])&&/[a-z0-9_]/i.test(text[at-1]||'')||/[a-z0-9_]/i.test(key.at(-1))&&/[a-z0-9_]/i.test(text[end]||''))continue;
      if(validSkuCode(name)&&(/[a-z0-9_][.-]$/i.test(text.slice(0,at))||/^[.-][a-z0-9_]/i.test(text.slice(end))))continue;
      const index=at+':'+end,existing=spans.get(index);
      if(!existing||kindRank[kind]>kindRank[existing.kind])spans.set(index,{kind,start:at,end,candidates:[p]});
      else if(kindRank[kind]===kindRank[existing.kind])existing.candidates.push(p);
    }
  }
  for(const p of products){
    add(p.id,p,'product');add(p.name,p,'product');
    for(const alias of p.aliases||[])add(alias,p,'alias');
    add(p.line||p.category,p,'category');
  }
  const selected=[];
  for(const h of [...spans.values()].sort((a,b)=>(b.end-b.start)-(a.end-a.start))){
    if(!selected.some(s=>h.start<s.end&&s.start<h.end))selected.push(h);
  }
  return selected.sort((a,b)=>a.start-b.start).map((h,i)=>{
    const matched=text.slice(h.start,h.end),left=text.slice(i?selected[i-1].end:0,h.start);
    const right=text.slice(h.end),candidates=uniqueProducts(h.candidates);
    const before=left.replace(/\s+$/u,''), ends=[...before.matchAll(boundary)];
    const at=ends.at(-1),modifier=before.slice(at?at.index+at[0].length:0);
    const possibleSuffix=right.match(unitSuffix)?.[0]||'';
    const suffix=/[\p{Script=Han}](?:口味|味|版|款)/u.test(possibleSuffix)&&[...possibleSuffix.trim().matchAll(boundary)].length?'':possibleSuffix;
    const exactId=validSkuCode(matched);
    const prefix=!exactId&&/^[\p{Script=Han}a-z\d]+$/iu.test(modifier)?modifier:'';
    const excluded=left.match(negation)||prefix&&before.slice(0,-prefix.length).match(negation)||right.match(/^\s*(?:除外|以外|之外|不算|不要)/u);
    const category=h.kind==='category'?matched:null;
    const kind=excluded?'excluded':prefix||suffix?'qualified':category?'category':candidates.length>1?'ambiguous':'product';
    const start=h.start-(prefix?left.length-before.length+prefix.length:0),end=h.end+suffix.length;
    const out={kind,start,end,text:text.slice(start,end),category,candidates};
    if(kind==='qualified'){
      // Related catalogue records are suggestions, not an exact match.
      const related=products.filter(p=>(category?(p.line||p.category)===category:p.name.includes(matched))&&(!prefix||p.name.includes(prefix))&&(!suffix||p.name.includes(suffix.trim())));
      out.candidates=related;
    }
    return out;
  });
}

export function namedProducts(text,products) {
  return uniqueProducts(productMentions(text,products).filter(m=>m.kind==='product').flatMap(m=>m.candidates));
}
