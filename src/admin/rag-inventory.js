import {heading,sectionText,splitRuleBody} from '../../shared/rag-config.js';

export function ragInventory(config) {
  let total=0,sectionCount=0;
  const documents=config.documents.map(doc=>{
    const before=total;
    const sections=doc.sections.map(section=>{
      sectionCount++;
      const body=sectionText(section.markdown);
      const chunks=splitRuleBody(body).map(slice=>({...slice,number:++total}));
      return {title:heading(section.markdown),body,chunks};
    });
    return {id:doc.id,title:heading(doc.header),sections,count:total-before};
  });
  return {documents,sectionCount,total};
}

export function passageLocation(inventory,hit) {
  const doc=inventory.documents.find(d=>d.id===hit.doc);
  const section=doc?.sections.find(s=>s.title===hit.section);
  const chunk=section?.chunks.find(c=>c.start===hit.start&&c.end===hit.end);
  return {document:doc?.title||hit.doc,number:chunk?.number};
}
