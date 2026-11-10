export const ruleChunking = Object.freeze({size:400, overlap:60});
export const ruleRanking = Object.freeze({channelK:8, baseK:3, topK:4, rrfConstant:60});
export const ragLimits = Object.freeze({sizeMin:32,sizeMax:512,channelMax:32,baseMax:12,rrfMax:200});

export const heading = block => block.split('\n',1)[0].replace(/^#+\s*/, '').trim();
export function sectionText(markdown) {
  const raw=markdown.slice(markdown.indexOf('\n')+1).trim();
  if(raw.startsWith('{')) {
    try {
      const record=JSON.parse(raw);
      if(typeof record.text==='string' && raw.includes(record.text))return record.text;
    } catch { /* Ordinary document text may start with a brace. */ }
  }
  return raw;
}

// Offsets are UTF-16 positions in the original body; the editor and retriever
// use the same sentence boundaries, including for overlapping long clauses.
export function splitRuleBody(body, size=ruleChunking.size, overlap=ruleChunking.overlap) {
  if(!Number.isInteger(size)||!Number.isInteger(overlap)||overlap<0||overlap>=size)throw new RangeError('切片窗口或重叠长度无效。');
  const boundaries = [...body.matchAll(/[。！？\n]+/gu)].map(m => m.index+m[0].length);
  const safeOffset=index=>index>0&&/[\uDC00-\uDFFF]/u.test(body[index]||'')?index-1:index;
  const slices = [];
  let start=0;
  while (start<body.length) {
    const limit=safeOffset(Math.min(start+size,body.length));
    const end=limit===body.length ? limit : boundaries.findLast(i=>i>start+overlap&&i<=limit) ?? limit;
    slices.push({start,end,text:body.slice(start,end)});
    if(end===body.length)break;
    const target=end-overlap;
    const nearby=boundaries.filter(i=>i>start&&i<end&&Math.abs(i-target)<=overlap);
    const nearest=nearby.sort((a,b)=>Math.abs(a-target)-Math.abs(b-target))[0];
    const nextCharacter=start+(body.codePointAt(start)>0xffff?2:1);
    start=nearest ?? Math.max(nextCharacter,safeOffset(target));
  }
  return slices;
}
