import {heading,sectionText} from '../../shared/rag-config.js';
import {previewSlices} from './RagLibraryEditor.jsx';

export function corpusCounts(config) {
  let sections=0,chunks=0,valid=true;
  for(const d of config.documents)for(const s of d.sections){
    sections++;
    const slices=previewSlices(s,config.chunking);
    if(slices)chunks+=slices.length;else valid=false;
  }
  return {documents:config.documents.length,sections,chunks:valid?chunks:'—'};
}
const settings=[
  ['chunking','size','窗口'],['chunking','overlap','重叠'],['ranking','channelK','每路召回'],
  ['ranking','rrfConstant','RRF 常数'],['ranking','baseK','默认段数'],['ranking','topK','回答上限'],
];
function ConfigSummary({config,other,side}) {
  const counts=corpusCounts(config);
  const changes=config.documents.flatMap(d=>{
    const previous=other.documents.find(alt=>alt.id===d.id);
    const sections=d.sections.filter(s=>!previous?.sections.some(o=>JSON.stringify(o)===JSON.stringify(s)));
    if(d.header===previous?.header&&!sections.length)return [];
    const title=(!previous?(side==='left'?'移除文档 · ':'新增文档 · '):'')+heading(d.header);
    return [{id:d.id,title,header:d.header!==previous?.header?d.header:null,sections}];
  });
  return <details className="rag-config-summary"><summary>{counts.documents} 份文档 · {counts.sections} 个章节 · {counts.chunks} 个切片</summary>
    <dl>{settings.map(([group,key,name])=><div key={key} className={config[group][key]!==other[group][key]?'changed':''}><dt>{name}</dt><dd>{config[group][key]??'—'}</dd></div>)}</dl>
    {changes.map(d=><details key={d.id}><summary>{d.title}</summary>
      {d.header&&<pre>{d.header.trim()}</pre>}{d.sections.map((s,i)=><details key={i}><summary>{heading(s.markdown)}</summary>
        <pre>{sectionText(s.markdown)}</pre>{[['权限组',s.groups],['关联指标',s.metrics],['关联规则',s.rules],['检索别名',s.aliases],['资料边界',s.scopeNotes]].filter(([,v])=>v.length)
          .map(([label,v])=><p key={label}>{label} · {v.join('、')}</p>)}</details>)}</details>)}
  </details>;
}
const score=(value,digits=4)=>value==null?'—':Number(value).toFixed(digits);
const rank=value=>value==null?'—':'#'+value;
function Result({value,other}) {
  const {error,counts,candidates=[],evidence}=value;
  return <>
    {error&&<p className="rag-gap" role="status">{error.code==='RISK_BLOCK'?error.message:counts?'检索已完成，本侧未生成回复。':'本侧未取得检索结果。'}</p>}
    {counts&&<div className="rag-stats">{[['关键词',counts.keyword],['向量',counts.vector],['合并去重',counts.union],['送入回答',counts.selected],['引用片段',counts.cited??'—']].map(([label,n])=>
      <div key={label}><strong>{n}</strong><span>{label}</span></div>)}</div>}
    {value.answer&&<div className="rag-answer"><h4>回复</h4><p>{value.answer}</p></div>}
    {evidence?.uncovered?.length>0&&<p className="rag-gap">资料缺口 · {evidence.uncovered.join('、')}</p>}
    {evidence?.sources?.length>0&&<details className="rag-source"><summary>最终引用依据（{evidence.sources.length}）</summary>{evidence.sources.map(s=><details key={s.id}><summary>{s.locator} · <code>{s.revision}</code></summary><pre>{s.excerpt}</pre></details>)}</details>}
    {counts&&<><div className="rag-heading"><h4>召回明细</h4><small>检索 {value.retrievalMs} ms</small></div>
      {!candidates.length&&<p className="admin-muted">两路均无可用候选。</p>}
      {candidates.map(c=>{
        const matched=other?.candidates?.some(o=>o.doc===c.doc&&o.section===c.section&&o.start===c.start&&o.text===c.text);
        return <details className="rag-hit" key={c.id}><summary>
          <span className="rag-rank">#{c.fusedRank}</span><span><strong>{c.section}</strong><small>{c.doc}</small></span>
          <span className="rag-hit-state">{c.cited?'已引用':c.selected?'进上下文':'仅召回'}</span>
        </summary>
          <p>关键词 {rank(c.keywordRank)} · 向量 {rank(c.vectorRank)} · RRF {score(c.rrfScore)}</p>
          <p>BM25 {score(c.bm25Score)} · 余弦距离 {score(c.cosineDistance)} · 目录优先匹配 {c.catalogPriority?'是':'否'}</p>
          <p>位置 {c.start}–{c.end} · 原文版本 <code>{c.revision}</code>{other?.candidates&&!matched?' · 仅此侧命中该原文片段':''}</p><pre>{c.text}</pre>
        </details>;
      })}
    </>}
  </>;
}
export default function RagComparison({left,right,leftLabel,rightLabel,question,setQuestion,result,running,onRun,disabled}) {
  return <section className="admin-card rag-compare">
    <div className="rag-heading"><h2>问题对比预览</h2><span>独立试跑</span></div>
    <p className="admin-muted">两侧使用同一个问题、回答模型和工作区权限。试问只运行规则检索与回答，预览记录不进入运营中心。</p>
    <form className="rag-question" onSubmit={e=>{e.preventDefault();onRun();}}>
      <label>预览问题<input value={question} maxLength={7900} onChange={e=>setQuestion(e.target.value)} placeholder="例如：给老客户留的货还能卖给别人吗？"/></label>
      <button className="primary" disabled={disabled||running||!question.trim()}>{running?'正在检索并生成回复…':'运行对比预览'}</button>
    </form>
    {result&&<p className="rag-preview-note">回答模型 {result.model}{result.identical?' · 两侧配置相同，展示同一次试问结果':''}</p>}
    <div className="rag-columns">{[[leftLabel,left,right,'left'],[rightLabel,right,left,'right']].map(([label,config,other,side])=>
      <article key={side} aria-label={label} className={'rag-side '+side}>
        <h3>{label}</h3><ConfigSummary config={config} other={other} side={side}/>
        {result?<Result value={result[side]} other={result[side==='left'?'right':'left']}/>:<p className="rag-await" role="status">{running?'正在生成这次预览…':'运行试问后可查看回复、引用和召回明细。'}</p>}
      </article>)}</div>
  </section>;
}
