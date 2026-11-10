export const supplyLabels = {
  physical:'实物库存', onHand:'合格库存', frozen:'冻结库存',
  reserved:'订单占用', unreserved:'未占用合格库存', inTransit:'确认在途',
};
export const supplyOverview = ['onHand','reserved','inTransit'];

// Match the longest business term first: “未占用库存” is one quantity.
const names = {
  physical:['实物现存库存','实物现存','实物库存','账面库存','实物'],
  onHand:['合格现存库存','合格现存','合格库存','现存库存','库存量','库存'],
  frozen:['冻结库存','冻结量','冻结'],
  reserved:['订单占用库存','订单占用','已占用库存','已占用','占用量','占用'],
  unreserved:['未占用合格库存','未占用库存','未占用量','未占用','可自由销售','自由可售量','自由可售','可售库存','可售量','可售'],
  inTransit:['已确认在途','确认在途','在途库存','在途量','在途'],
};
const terms = Object.entries(names).flatMap(([key,values])=>values.map(v=>[v,key]));
const keys = new Map(terms);
const pattern = new RegExp([...keys.keys()].sort((a,b)=>b.length-a.length).join('|'),'gu');
export function mentionedQuantities(text) {
  return [...new Set(quantityMentions(text).map(m=>m.key))];
}
export const quantityMentions = text => [...text.matchAll(pattern)].map(m=>({key:keys.get(m[0]),quote:m[0],at:m.index}));
