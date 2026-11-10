import {useEffect,useRef} from 'react';
import {diffChars} from 'diff';
import {heading,sectionText} from '../../shared/rag-config.js';
import {passageLocation} from './rag-inventory.js';

const settings=[
  ['ranking','channelK','每路召回'],
  ['ranking','rrfConstant','RRF 常数'],['ranking','baseK','默认选中段数'],['ranking','topK','选中段数上限'],
];
const rank=value=>value==null?'未入围':'第 '+value+' 名';
const score=value=>value==null?'—':Number(value).toFixed(4);
function ComparedText({text,peer}) {
  if(!peer||peer===text)return text;
  const parts=diffChars(peer,text,{maxEditLength:160});
  if(!parts?.some(p=>!p.added&&!p.removed&&p.value.trim().length>=3))return text;
  return parts.map((p,i)=>p.removed?null:p.added?<mark className="rag-change" key={i}>{p.value}</mark>:p.value);
}

function PreviewDetails({side,other}) {
  const {config,output}=side;
  return <details className="rag-diagnostics"><summary>查看配置差异、检索得分和引用出处</summary>
    <dl>{settings.map(([group,key,name])=><div key={key}><dt>{name}</dt><dd>{config[group][key]??'—'}{config[group][key]!==other.config[group][key]?'（有变更）':''}</dd></div>)}</dl>
    {config.documents.map(doc=>{
      const match=other.config.documents.find(d=>d.id===doc.id);
      const changed=doc.sections.filter(s=>!match?.sections.some(o=>JSON.stringify(o)===JSON.stringify(s)));
      if(doc.header===match?.header&&!changed.length)return null;
      return <details key={doc.id}><summary>{heading(doc.header)} · {match?'文档有变更':'仅此版本含有'}</summary>
        {doc.header!==match?.header&&<p>{doc.header.trim()}</p>}
        {changed.map((s,i)=><div key={i}><b>{heading(s.markdown)}</b><p>{sectionText(s.markdown)}</p>
          {[['检索别名',s.aliases],['权限组',s.groups],['关联指标',s.metrics],['关联规则',s.rules],['资料边界',s.scopeNotes]].map(([label,values])=>values.length>0&&<p key={label}>{label} · {values.join('、')}</p>)}</div>)}</details>;
    })}
    {output?.counts&&<><p>检索耗时 {output.retrievalMs} ms，关键词命中 {output.counts.keyword} 段，向量命中 {output.counts.vector} 段。</p>
      {output.candidates.map(c=><div className="rag-score" key={c.id}><b>#{c.fusedRank} {c.section}</b>
        <p>关键词{rank(c.keywordRank)} · 向量{rank(c.vectorRank)} · BM25 {score(c.bm25Score)} · 余弦距离 {score(c.cosineDistance)} · RRF {score(c.rrfScore)}{c.catalogPriority?' · 目录优先匹配':''}</p>
        <small>{c.doc} · 原文 {c.start}–{c.end} · {c.revision}</small></div>)}</>}
    {output?.evidence?.sources.map(s=><details key={s.id}><summary>{s.locator} · {s.revision}</summary><pre>{s.excerpt}</pre></details>)}
  </details>;
}

function PassageList({hits,side,other,selected}) {
  return <ol className={'rag-hits'+(selected?'':' rag-other-hits')}>{hits.map(hit=>{
    const location=passageLocation(side.inventory,hit);
    const peers=other.output?.candidates?.filter(o=>o.doc===hit.doc&&o.section===hit.section);
    const withinTopic=peers?.filter(o=>o.topic===hit.topic);
    const peer=withinTopic?.find(o=>o.text===hit.text)||withinTopic?.find(o=>o.start===hit.start)||
      (hit.topic&&withinTopic?.length===1?withinTopic[0]:undefined);
    const difference=!other.output?.counts?'':peer?peer.text!==hit.text?'两版原文不同':selected&&!peer.selected?'仅此版本选中':'':peers?.length?'同章节，召回位置不同':'仅此版本召回';
    return <li key={hit.id}>
      <div className="rag-hit-head">{location.number!=null&&<span className="rag-piece-id">片段 {location.number}</span>}
        {selected&&<span className={hit.cited?'rag-cited':'rag-not-cited'}>{hit.cited?'已被回答引用':side.output.evidence?'回答未引用':'已送入模型'}</span>}
        {difference&&<small>{difference}</small>}</div>
      <h5>{location.document} <span>›</span> {hit.section}{hit.topic&&<> <span>›</span> {hit.topic}</>}</h5>
      <p><ComparedText text={hit.text} peer={peer?.text}/></p>
    </li>;
  })}</ol>;
}

function Version({side,other}) {
  const {output,inventory}=side;
  const chosen=output?.candidates?.filter(c=>c.selected)||[],others=output?.candidates?.filter(c=>!c.selected)||[];
  const extra=output?.evidence?.sources.filter(s=>s.kind!=='document')||[];
  return <article className={'rag-version '+side.kind} aria-label={side.label}>
    <header><h3>{side.label}</h3><small>{side.description} · {inventory.total} 个片段</small></header>
    {output&&<><div className="rag-answer">
      <h4>回答</h4>
      {output.answer&&<p><ComparedText text={output.answer} peer={other.output?.answer}/></p>}
      {output.error&&<p role="status">{['RISK_BLOCK','RULE_TOO_LONG'].includes(output.error.code)?output.error.message:output.counts?'检索已完成，本次未生成回答。':'本次未取得检索结果。'}</p>}
      {output.counts&&<div className="rag-flow">召回 {output.counts.union} 段 <span>→</span> 选中 {output.counts.selected} 段{output.counts.cited!=null&&<> <span>→</span> 回答引用 {output.counts.cited} 段</>}</div>}
    </div>
    <section className="rag-evidence"><h4>选中给模型的片段{output.counts&&'（'+chosen.length+'）'}</h4>
      {chosen.length?<PassageList hits={chosen} side={side} other={other} selected/>:<p className="rag-empty">{output.counts?'没有选中片段。':'暂无检索结果。'}</p>}
      {extra.length>0&&<div className="rag-extra"><h5>回答还引用了</h5>{extra.map(s=><p key={s.id}><b>{{workspace_setting:'工作区设置',metric:'指标口径',rule:'业务规则'}[s.kind]||s.locator}</b> · {s.excerpt}</p>)}</div>}
    </section>
    <section className="rag-evidence"><h4>其他召回片段{output.counts&&'（'+others.length+'）'}</h4>
      {others.length?<PassageList hits={others} side={side} other={other}/>:<p className="rag-empty">{output.counts?'没有其他召回片段。':'暂无检索结果。'}</p>}
    </section></>}
    <PreviewDetails side={side} other={other}/>
  </article>;
}

export default function RagComparison({current,comparison,question,setQuestion,result,running,onRun,disabled}) {
  const panel=useRef(null),submitted=useRef(false);
  useEffect(()=>{
    if(result&&submitted.current){panel.current?.scrollIntoView({block:'start'});submitted.current=false;}
  },[result]);
  return <section className="admin-card rag-compare" aria-labelledby="rag-compare-title" ref={panel}>
    <div className="rag-bar"><h2 id="rag-compare-title">用一个问题对比两个版本</h2><small>预览不计入运营</small></div>
    <form className="rag-question" onSubmit={e=>{e.preventDefault();submitted.current=true;onRun();}}>
      <input aria-label="预览问题" value={question} maxLength={7900} onChange={e=>setQuestion(e.target.value)}
        placeholder="例如：给老客户留的货还能卖给别人吗？"/>
      <button className="primary" disabled={disabled||running||!question.trim()}>{running?'正在对比…':'提问并对比'}</button>
    </form>
    {running&&<p role="status" className="rag-message">正在检索原文并生成回答…</p>}
    {result&&<p className="rag-message">回答模型 {result.model}{result.identical?' · 两个版本内容相同，展示同一次试问的结果。':''}</p>}
    <div className={'rag-columns'+(result?' has-result':'')}><Version side={current} other={comparison}/><Version side={comparison} other={current}/></div>
  </section>;
}
