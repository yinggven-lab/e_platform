import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, Database, FileText, X} from 'lucide-react';
import {knowledgeTitles, SEMANTIC_VERSION} from '../../shared/metrics.js';
import {DATA_PROFILE} from '../../shared/data-profile.js';
import {reasonLabels} from '../../shared/diagnostic-findings.js';
import {answerProvenance} from '../../shared/answer-provenance.js';
import {answerQueries, answerSections, dataDateText, groupReferences, parameterText, sourceName, tableNames} from './answer-display.js';
import RowResults from './RowResults.jsx';
import './evidence.css';

function entriesOf(answer, label = '', facts = []) {
  return [{answer, label, facts, provenance:answerProvenance(answer)}, ...answerSections(answer).flatMap(s =>
    entriesOf(s.answer || {scope:s.scope}, s.label || s.title, s.evidence || []))];
}
const unique = (rows, key) => [...new Map(rows.map(row => [key(row), row])).values()];
const distinct = rows => [...new Set(rows.filter(Boolean))];

function ReferenceReader({document}) {
  const current = Object.hasOwn(knowledgeTitles, document.doc);
  return <>
    <p className="evd-kicker">本次回答引用的原文</p>
    <h3>{document.docTitle||sourceName(document.doc)}</h3>
    {document.sections.map((s,i) => {
      const lines = (s.excerpt || '').split(/\r?\n/);
      if (lines[0]?.replace(/^#+\s*/, '').trim() === s.section) lines.shift();
      return <section className="evd-excerpt" key={i}><h4>{s.section}</h4>
        <p>{lines.join('\n').trim() || '这条记录没有保存该段正文。'}</p></section>;
    })}
    <footer className="evd-footnote">{document.doc}{document.hash && ' · 引用版本 ' + document.hash}</footer>
    {current && !document.snapshotOnly && <a className="evd-link" href={'/admin/data-management/knowledge?' + new URLSearchParams({item:document.doc})} target="_blank" rel="noreferrer">打开当前完整文档 <ArrowUpRight size={14}/></a>}
  </>;
}

function RuleCitations({answer,onRead}) {
  const evidence=answer.ruleEvidence;
  const sources=new Map(evidence.sources.map(source=>[source.id,source]));
  return <section><h4 className="evd-section-title">{answer.ruleCoverage==='unanswered'?'仅说明适用范围的资料':'结论与引用条款'}</h4>
    {evidence.claims.map((claim,index)=><section className="evd-definition" key={index}>
      <p>{claim.statement}</p>
      {claim.sourceIds.map(id=>{
        const source=sources.get(id);
        if(!source)return null;
        if(source.kind!=='document')return <details key={id}><summary>{source.kind==='workspace_setting'?'工作区配置':'口径目录'} · {source.locator}</summary>
          <p>{source.excerpt}</p><small>引用版本 {source.revision}</small></details>;
        const [doc,section]=source.locator.split('#');
        const location=answer.sources?.find(p=>p.id===id),docTitle=location?.docTitle||sourceName(doc);
        return <button key={id} className="evd-doc" onClick={()=>onRead({doc,docTitle,hash:source.revision,snapshotOnly:true,sections:[{section,excerpt:source.excerpt}]})}>
          <FileText size={16}/><span>{[docTitle,section,location?.topic].filter(Boolean).join(' › ')}</span><ChevronRight size={15}/></button>;
      })}
    </section>)}
  </section>;
}

function SourceOverview({entries, documents, onRead}) {
  const datasets = unique(entries.filter(e => e.provenance.tables.length || e.provenance.warehouse), e =>
    JSON.stringify([e.provenance.warehouse,e.provenance.tables,e.provenance.scope]));
  const databases = new Map();
  for (const {provenance} of datasets) {
    const key=provenance.warehouse?.file || '';
    if(!databases.has(key))databases.set(key,{warehouse:provenance.warehouse,tables:new Map()});
    for(const t of provenance.tables)databases.get(key).tables.set(t.id,t);
  }
  const sourceNotes = distinct(entries.map(e => e.provenance.scope).filter(s => /^来源[：:]/u.test(s))).map(s=>s.replace(/^来源[：:]\s*/u,''));
  const scopes = unique(entries.filter(e => e.provenance.scope && !/^来源[：:]/u.test(e.provenance.scope)), e => e.provenance.scope);
  const dates = distinct(entries.map(e => dataDateText(e.answer)));
  const confirmed = distinct(entries.flatMap(e => e.answer.clarification?.confirmed || []));
  const compare = unique(entries.filter(e => e.answer.comparisonPeriod?.start && e.answer.comparisonPeriod?.end),
    e => JSON.stringify(e.answer.comparisonPeriod));
  const historical = entries.some(e => e.answer.semanticVersion && e.answer.semanticVersion !== SEMANTIC_VERSION);
  return <>
    {[...databases].map(([file,{warehouse,tables}])=><section className="evd-source" key={file}>
      <Database size={19}/><div><h3>{warehouse?.label || '本次使用的业务记录'}</h3>
      <div className="evd-table-links">{[...tables.values()].map(t=>{
        if(!t.catalogId)return <span key={t.id}>{t.label}</span>;
        const areas=new Set(datasets.filter(e=>(e.provenance.warehouse?.file || '')===file && e.provenance.tables.some(table=>table.id===t.id))
          .map(e=>DATA_PROFILE.regions.find(region=>e.provenance.scope.split(' · ').includes(region)) || ''));
        const params=new URLSearchParams({type:t.catalogId});
        if(areas.size===1 && !areas.has('') && t.catalogId!=='products')params.set('region',[...areas][0]);
        return <a href={'/admin/data-management/catalog?'+params} key={t.id} target="_blank" rel="noreferrer" aria-label={'在数据目录查看'+t.label}>{t.label}<ArrowUpRight size={12}/></a>;
      })}</div>
      <small>{file || '这份记录保留了数据表，未保存对应库名。'}</small></div>
    </section>)}
    {entries.filter(e=>e.answer.ruleEvidence?.claims.length).map((e,i)=><RuleCitations key={i} answer={e.answer} onRead={onRead}/>)}
    {sourceNotes.map(s=><p key={s}>{s}</p>)}
    {(!databases.size && !documents.length && !sourceNotes.length && !scopes.length && !dates.length && !confirmed.length && !entries.some(e=>e.answer.ruleEvidence?.sources.length)) &&
      <p>这份回答没有保存数据来源信息。</p>}
    <dl className="evd-facts">
      {dates.length > 0 && <><dt>更新日期</dt><dd>{dates.map(d => <div key={d}>{d.replace(/^数据更新至 |^数据截至 /,'')}</div>)}</dd></>}
      {scopes.length > 0 && <><dt>查询范围</dt><dd>{scopes.map(e => <div key={e.provenance.scope}>{scopes.length > 1 && e.label && <b>{e.label}　</b>}{e.provenance.scope}</div>)}</dd></>}
      {compare.length > 0 && <><dt>对比期间</dt><dd>{compare.map(e => <div key={e.answer.comparisonPeriod.start+e.answer.comparisonPeriod.end}>{compare.length > 1 && e.label+'　'}{e.answer.comparisonPeriod.start} 至 {e.answer.comparisonPeriod.end}</div>)}</dd></>}
      {confirmed.length > 0 && <><dt>已确认条件</dt><dd>{confirmed.join(' · ')}</dd></>}
    </dl>
    {documents.length > 0 && <section><h4 className="evd-section-title">参考文档</h4>{documents.map(d =>
      <button className="evd-doc" key={d.doc+':'+d.hash} onClick={() => onRead(d)}>
        <FileText size={16}/><span>{sourceName(d.doc)}{documents.some(other=>other!==d&&other.doc===d.doc) && <small> · {d.hash || '版本未记录'}</small>}</span><ChevronRight size={15}/></button>)}</section>}
    {historical && <p className="evd-footnote">此处保留回答当时采用的口径。</p>}
  </>;
}

function MetricBasis({entries}) {
  const definitions = unique(entries.flatMap(e => e.answer.definitions || []), d => JSON.stringify([d.id,d.version,d.formula,d.values,d.notes]));
  const rules = unique(entries.flatMap(e => e.answer.rules || []), r => JSON.stringify([r.id,r.text]));
  const methods = unique(entries.flatMap(e => e.provenance.methods), m => JSON.stringify([m.label,m.definition]));
  return <>
    {methods.map(m => <section className="evd-method" key={m.label + m.definition}><small>成本口径</small><strong>{m.label}</strong>
      {methods.length > 1 && <p>{distinct(entries.filter(e=>e.provenance.methods.some(v=>v.label===m.label)).map(e=>[e.label,e.provenance.scope].filter(Boolean).join(' · '))).join('；')}</p>}
      {m.definition && <p>{m.definition}</p>}</section>)}
    {definitions.map((d,i) => <section className="evd-definition" key={i}>
      <h3>{d.label || d.name}</h3>{d.definition && <p>{d.definition}</p>}
      {distinct([d.formula,...(d.formulas || [])]).map(f => <p className="evd-formula" key={f}>{f}</p>)}
      <dl className="evd-facts">{(d.values || []).filter(v => !methods.some(m => m.label === v.label && m.definition === v.text)).map((v,j) =>
        <div key={j}><dt>{v.label}</dt><dd>{v.text}</dd></div>)}</dl>
      {(d.notes || []).map(note => <p className="evd-note" key={note}>{note}</p>)}
    </section>)}
    {rules.map((r,i) => <section className="evd-definition" key={i}><h4>{r.label}</h4><p>{r.text}</p></section>)}
  </>;
}

function QueryDetails({queries}) {
  const [index,setIndex] = useState(0);
  const {query, label, provenance} = queries[index];
  return <>
    {queries.length > 1 && <label className="evd-select">选择查询<select value={index} onChange={e => setIndex(Number(e.target.value))}>
      {queries.map((q,i) => <option key={i} value={i}>{i+1}. {q.label}</option>)}</select></label>}
    <h3>{label}</h3>
    <dl className="evd-facts">
      {provenance.warehouse && <><dt>数据库</dt><dd>{provenance.warehouse.file}</dd></>}
      {provenance.scope && <><dt>查询范围</dt><dd>{provenance.scope}</dd></>}
    </dl>
    <pre className="evd-code"><code>{query.sql}</code></pre>
    <h4 className="evd-section-title">绑定参数</h4>
    {query.parameterSets?.length ? <pre className="evd-params">{parameterText(query)}</pre> : <p>本条记录没有保存绑定参数。</p>}
  </>;
}

function SupportingFacts({entries}) {
  const findings = unique(entries.flatMap(e => e.answer.reasonFindings || []), f => JSON.stringify(f));
  const facts = unique(entries.flatMap(e => e.facts), f => JSON.stringify([f.id,f.text]));
  return <>
    {findings.map((f,i) => <section className="evd-definition" key={i}><small>{reasonLabels[f.kind]}</small><h4>{f.statement}</h4>
      {f.scope && <p>{answerProvenance({scope:f.scope}).scope}</p>}
      {(f.evidence || []).map((e,j) => <div key={j}><p>{e.text}</p><small>{[e.ref, tableNames(e.tables)].filter(Boolean).join(' · ')}</small></div>)}
      {f.verify && <p>{f.verify}</p>}
    </section>)}
    {facts.map((f,i) => <p key={i}>{f.text}</p>)}
    {entries.map(({answer,label},i) => <div key={i}>
      {answer.rowsPurpose === 'evidence' && <><h4>{label || answer.detailTitle || '数据明细'}</h4><RowResults answer={answer}/></>}
      {distinct([...(answer.detailNotes || []),...(answer.verification?.warnings || [])]).map(s => <p key={s}>{s}</p>)}
    </div>)}
  </>;
}

function EvidenceDialog({answer,onClose}) {
  const dialog = useRef(null), body = useRef(null), previousDoc = useRef(null), back = useRef(null);
  const [page,setPage] = useState('source'), [doc,setDoc] = useState(null);
  useEffect(() => { const el=dialog.current; el.showModal(); return () => el.close(); }, []);
  useEffect(() => { body.current.scrollTop=0; if(doc)back.current?.focus(); },[page,doc]);
  const entries = entriesOf(answer);
  const documents = groupReferences(entries.filter(e=>!e.answer.ruleEvidence).flatMap(e => e.answer.sources || []));
  const queries = unique(entries.flatMap(e => answerQueries(e.answer).map(query => ({
    query, provenance:e.provenance, label:distinct([e.label,query.label.replace(/\s*SQL$/i,'')]).join(' · ') || '本次查询',
  }))), q => JSON.stringify([q.query.sql,q.query.parameterSets,q.provenance.scope]));
  const hasMetrics = entries.some(e => e.provenance.methods.length || e.answer.definitions?.length || e.answer.rules?.length);
  const hasFacts = entries.some(e => e.facts.length || e.answer.reasonFindings?.length || e.answer.rowsPurpose==='evidence' || e.answer.detailNotes?.length || e.answer.verification?.warnings?.length);
  const pages = [['source','数据来源'],...(hasMetrics?[['metric','指标口径']]:[]),...(hasFacts?[['facts','结论依据']]:[]),...(queries.length?[['sql','查询 SQL']]:[])];
  return <dialog ref={dialog} className="evd-dialog" aria-label="回答依据" onCancel={e => {e.preventDefault();onClose();}}
    onClick={e => {if(e.target===dialog.current) { const rect=dialog.current.getBoundingClientRect(); if(e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom)onClose(); }}}>
    <header className="evd-header"><span><BookOpen size={19}/>回答依据</span>
      <button aria-label="关闭依据" onClick={onClose}><X size={19}/></button></header>
    {doc ? <div className="evd-nav"><button ref={back} className="evd-back" onClick={() => {setDoc(null);requestAnimationFrame(()=>previousDoc.current?.focus());}}><ArrowLeft size={15}/>返回数据来源</button></div>
      : <nav className="evd-nav" aria-label="依据内容">{pages.map(([id,title]) =>
        <button key={id} aria-pressed={id===page} onClick={() => setPage(id)}>{title}</button>)}</nav>}
    <div className="evd-content" ref={body}>
      {doc && <ReferenceReader document={doc}/>}
      <div hidden={!!doc}>
        {page==='source' && <SourceOverview entries={entries} documents={documents} onRead={d => {previousDoc.current=document.activeElement;setDoc(d);}}/>}
        {page==='metric' && <MetricBasis entries={entries}/>}
        {page==='facts' && <SupportingFacts entries={entries}/>}
        {page==='sql' && <QueryDetails queries={queries}/>}
      </div>
    </div>
  </dialog>;
}

export default function AnswerEvidence({answer}) {
  const [open,setOpen] = useState(false), trigger=useRef(null);
  function close(){ setOpen(false);requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true})); }
  return <div className="evd-entry"><button ref={trigger} className="evd-trigger" aria-haspopup="dialog" onClick={() => setOpen(true)}>
    <BookOpen size={14}/>查看依据<ChevronRight size={13}/></button>
    {open && createPortal(<EvidenceDialog answer={answer} onClose={close}/>,document.body)}
  </div>;
}
