export const reasonLabels={confirmed:'已证实的原因',contribution:'可核算的贡献',hypothesis:'待核实'};
export function findingText(f){
  return reasonLabels[f.kind]+'：'+f.statement+(f.verify?' 核实方法：'+f.verify:'');
}
export function evidenceText(f){
  return [f.scope,...f.evidence.map(e=>e.ref+' · '+e.text+'（'+e.tables.join('、')+'）')].join('\n');
}
