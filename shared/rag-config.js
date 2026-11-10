import {fromMarkdown} from 'mdast-util-from-markdown';

export const ruleChunking = 'section-semantic';
export const ruleRanking = Object.freeze({channelK:8, baseK:3, topK:4, rrfConstant:60});
export const ragLimits = Object.freeze({channelMax:32,baseMax:12,rrfMax:200});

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

// A blank line may introduce a new rule, or a qualification of the preceding rule.
const continuation = /^(?:但|除非|否则|上述|前述|此时|其中|还须|同级|例外|例如|反之|不适用于|仅适用于|补充说明|注意事项|适用条件|该(?:规则|公式|条款|情形)|(?:条件|注意|说明|注)[：:])/u;
const qualifierTitle = /^(?:适用条件|适用范围|前提条件|例外|除外|限制条件|补充说明|注意事项|特殊情况)(?:$|[：:（(])/u;
const articleNumber = /(?:^|(?<=[。！？\n]))[ \t　]*第[零〇一二三四五六七八九十百千万两\d]+[条款][ \t　、，:：]+/gu;

export function splitRuleBody(body) {
  const slices = [];
  function add(first, last, topic) {
    const start = first.position.start.offset;
    const end = last.position.end.offset;
    function append(from,to) {
      slices.push({start:from,end:to,text:body.slice(from,to),...(topic && {topic})});
    }
    if (first===last && first.type==='paragraph') {
      const text=body.slice(start,end);
      const articles=[...text.matchAll(articleNumber)];
      if(articles.length>1 && articles[0].index===0) {
        let begin=start;
        for(const marker of articles.slice(1)) {
          if(continuation.test(text.slice(marker.index+marker[0].length)))continue;
          const stop=start+marker.index;
          append(begin,begin+body.slice(begin,stop).trimEnd().length);
          begin=stop;
        }
        append(begin,end);
        return;
      }
    }
    append(start,end);
  }
  function titleOf(node) {
    return node.children.map(child=>body.slice(child.position.start.offset,child.position.end.offset)).join('');
  }
  function nextSibling(blocks,index) {
    const level=blocks[index].depth;
    let end=index+1;
    while(end<blocks.length && !(blocks[end].type==='heading' && blocks[end].depth<=level))end++;
    return end;
  }
  function visit(blocks, path) {
    if (!blocks.length) return;
    const topic = path.join(' › ');
    const firstHeading = blocks.findIndex(block => block.type === 'heading');
    // A shared preamble can qualify every subordinate clause. Keep the whole
    // group together rather than indexing a child without its applicability.
    if (firstHeading > 0 || (firstHeading < 0 && topic)) {
      add(blocks[0], blocks.at(-1), topic);
      return;
    }
    if (firstHeading === 0) {
      for (let i = 0; i < blocks.length;) {
        const title = blocks[i];
        const label=titleOf(title),childPath=[...path,label];
        const ownEnd=nextSibling(blocks,i);
        let end=ownEnd;
        if(i===0 && qualifierTitle.test(label) && end<blocks.length) {
          add(title,blocks.at(-1),topic);
          return;
        }
        while(end<blocks.length && blocks[end].depth===title.depth && qualifierTitle.test(titleOf(blocks[end]))) {
          end=nextSibling(blocks,end);
        }
        if(end>ownEnd)add(blocks[i+1],blocks[end-1],childPath.join(' › '));
        else visit(blocks.slice(i+1,end),childPath);
        i = end;
      }
      return;
    }
    let first = blocks[0];
    for (let i = 1; i < blocks.length; i++) {
      const block = blocks[i], previous = blocks[i - 1];
      const content = body.slice(block.position.start.offset, block.position.end.offset);
      const prior = body.slice(previous.position.start.offset, previous.position.end.offset).trimEnd();
      // Markdown keeps soft wraps, nested lists, fenced examples and tables
      // intact. Keep introductions and dependent paragraphs with their rule.
      if (continuation.test(content.trimStart()) || /[：:]$/u.test(prior) ||
          (previous.type === 'paragraph' && ['list','code','blockquote'].includes(block.type))) continue;
      add(first, previous, topic);
      first = block;
    }
    add(first, blocks.at(-1), topic);
  }
  visit(fromMarkdown(body).children, []);
  return slices;
}
