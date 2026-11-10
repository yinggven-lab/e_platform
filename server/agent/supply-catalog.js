import { pinyin } from 'pinyin-pro';
import { products, warehouses } from '../ask/catalog.js';
import { productMentions } from '../data/entities.js';
import { validSkuCode } from '../../shared/identifiers.js';
export { parsedTime as supplyDate } from '../ask/plan.js';

export const canonical = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const sound = value => pinyin(canonical(value),{toneType:'none',type:'array'}).join('/');
const aliases = p => [p.name,p.id,...p.aliases];
const regions = [...new Set(warehouses.map(w=>w.region))];
const productChoice = p => ({label:p.name+'（'+p.id+'）',question:p.id});
const options = names => names.map(name=>({label:name,question:name}));
const issue = (field,content,choices=[]) => ({kind:'clarify',field,content,choices});

export function resolveProduct(raw,index) {
  const field='products.'+index;
  if(!raw)return {issue:issue(field,'想查哪款商品？可以提供商品名称或编码。')};
  if(validSkuCode(raw))return {value:raw};
  const key=canonical(raw);
  const exact=products.filter(p=>aliases(p).some(a=>canonical(a)===key));
  if(exact.length===1)return {value:exact[0].id};
  const category=products.filter(p=>canonical(p.line)===key);
  const mention=productMentions(raw,products).find(m=>m.text===raw);
  const possible=exact.length?exact:category.length?category:mention?.candidates||[];
  if(possible.length){
    const reason=category.length?'是一个类目，请选择具体商品。':'有相近的商品，请确认你指的是哪一款。';
    return {issue:issue(field,'“'+raw+'”'+reason,possible.slice(0,6).map(productChoice))};
  }
  const pronunciation=sound(raw);
  const similar=products.filter(p=>aliases(p).some(a=>sound(a)===pronunciation));
  const reason=similar.length?'没有匹配到登记名称，只找到读音相近的商品。请确认商品后再查询。':'在商品目录中没有匹配项，请核对名称或提供商品编码。';
  return {issue:issue(field,'“'+raw+'”'+reason,similar.slice(0,6).map(productChoice))};
}

export function resolvePlace(field,raw,policy,region) {
  if(!raw)return {};
  const isRegion=field==='region';
  if(isRegion?/^(?:全部区域|所有区域|全国|所有地区|全部地区)$/u.test(raw):/^(?:全部仓库|所有仓库|各仓库|各仓|所有仓)$/u.test(raw))return {value:null};
  const norm=s=>canonical(s).replace(isRegion?/(地区|区域|区)$/:/(仓库)$/u,isRegion?'':'仓');
  const list=isRegion?regions.map(name=>({id:name,name,region:name})):warehouses;
  const exact=list.find(v=>norm(v.name)===norm(raw)||canonical(v.id)===canonical(raw));
  if(exact)return {value:exact.id};
  const visible=list.filter(v=>(!policy.regions||policy.regions.includes(v.region))&&(!region||isRegion||region===v.region));
  const similar=visible.filter(v=>sound(norm(v.name))===sound(norm(raw)));
  const label=isRegion?'区域':'仓库';
  return {issue:issue(field,'没有找到“'+raw+'”这个'+label+'。'+(similar.length?'你想查的是'+similar.map(v=>v.name).join('、')+'吗？':'请选择或输入登记的'+label+'。'),options((similar.length?similar:visible).map(v=>v.name)))};
}

// Surface literals are checked against the proposed task. A mismatch can
// produce a candidate, never an automatic correction.
export function placeMentions(text) {
  let rest=text;
  for(const p of productMentions(text,products).filter(p=>p.kind==='product'))rest=rest.replaceAll(p.text,' ');
  const names=warehouses.filter(w=>rest.includes(w.name));
  for(const w of names)rest=rest.replaceAll(w.name,' ');
  const prefix=/^.*(?:帮我|查询|查一下|只看|只查|看看|查看|改为|改成|截至|所在|在|查|看|的)/u;
  const generic=/^(?:全部|所有|各|按|各个|每个|该|本|其他|哪些|分|分布到各|按不同)$/u;
  for(const match of rest.matchAll(/([\p{Script=Han}]{1,12}?)(仓库|仓)(?!储|库|位)/gu)){
    const name=match[1].replace(prefix,'');
    if(!name||generic.test(name))continue;
    const literal=name+match[2];names.push({name:literal});
    rest=rest.replace(literal,' ');
  }
  const found=[...new Set([...rest.matchAll(/华[东南北中]|西[南北]|东北/gu)].map(m=>m[0]))];
  const marked=[...rest.matchAll(/([\p{Script=Han}]{1,10}?)(?:地区|区域)/gu)]
    .map(m=>m[1].replace(prefix,'')).filter(s=>s&&!generic.test(s));
  return {warehouses:names,regions:[...new Set([...found,...marked.filter(s=>!found.some(v=>s.includes(v)))])]};
}

// A registered alphanumeric alias can also be typed with spaces ("原料 B").
// Keep the raw span in offline proposals just as the online Planner does.
const spacedAliases=[...new Set(products.flatMap(aliases).filter(v=>/[a-z]/iu.test(v)))].map(v=>
  new RegExp([...v].map(RegExp.escape).join('\\s*'),'giu'));
export function spacedProductNames(text) {
  return [...new Set(spacedAliases.flatMap(re=>[...text.matchAll(re)].map(m=>m[0]).filter(s=>/\s/u.test(s))))];
}
