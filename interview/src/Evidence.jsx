import { useState } from 'react';
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, Database, FileText } from 'lucide-react';
import RowResults from '../../src/ask/RowResults.jsx';
import { answerQueries } from '../../shared/answer-body.js';
import { recordLabels, knowledgeTitles } from '../../shared/metrics.js';
import Modal from './Modal.jsx';

const sourceLabels = { ...recordLabels, receipts: '收货批次资料' };

export default function Evidence({ answer, scenarioId, onClose, onDataOpen }) {
  const [page, setPage] = useState('source');
  const [doc, setDoc] = useState(null);
  const queries = answerQueries(answer);
  const [queryIndex, setQueryIndex] = useState(0);
  const definitions = answer.definitions || [];
  const facts = answer.detailNotes || [];
  const sources = answer.sources || [];
  const pages = [['source', '数据来源'], ...(definitions.length || answer.rules?.length ? [['metric', '指标口径']] : []), ...(answer.rows?.length || facts.length ? [['facts', '结论依据']] : []), ...(queries.length ? [['sql', '查询 SQL']] : [])];
  const openData = section => { onClose(); onDataOpen({ section, scenarioId, answer }); };
  return <Modal title="回答依据" onClose={onClose} className="demo-evidence">
    {doc ? <button className="evd-back" onClick={() => setDoc(null)}><ArrowLeft size={15} />返回数据来源</button> : <nav className="evd-nav" aria-label="依据内容">{pages.map(([id, title]) => <button key={id} aria-pressed={page === id} onClick={() => setPage(id)}>{title}</button>)}</nav>}
    <div className="demo-evidence-body">
      {doc ? <><p className="evd-kicker">本次回答引用的原文</p><h3>{knowledgeTitles[doc.doc] || doc.title || doc.doc}</h3><section className="evd-excerpt"><h4>{doc.section}</h4><p>{doc.excerpt || doc.detail}</p></section><button className="demo-inline-link" onClick={() => openData('knowledge')}>查看关联文档 <ArrowUpRight size={14} /></button></> : <>
        {page === 'source' && <><section className="evd-source"><Database size={22} /><div><h3>同源业务记录</h3><div className="evd-table-links">{(answer.tables || []).map(t => <button key={t} onClick={() => openData('catalog')}>{sourceLabels[t] || t}<ArrowUpRight size={12} /></button>)}</div><small>预置业务快照 · 面试演示</small></div></section><dl className="evd-facts"><dt>更新日期</dt><dd>{(answer.dataAsOf || answer.asOf || '2026-10-28').slice(0, 10)}</dd><dt>查询范围</dt><dd>{typeof answer.scope === 'string' ? answer.scope : '华东 · 2026-10-28'}</dd>{answer.comparisonPeriod && <><dt>对比期间</dt><dd>{answer.comparisonPeriod.start} 至 {answer.comparisonPeriod.end}</dd></>}</dl>{sources.length > 0 && <><h4 className="evd-section-title">参考文档</h4>{sources.map((s, i) => <button key={i} className="evd-doc" onClick={() => setDoc(s)}><FileText size={16} /><span>{knowledgeTitles[s.doc] || s.title || s.doc}</span><ChevronRight size={15} /></button>)}</>}</>}
        {page === 'metric' && <>{definitions.map((d, i) => <section className="evd-definition" key={i}><h3>{d.label || d.name}</h3><p>{d.definition}</p><p className="evd-formula">{d.formula}</p><dl className="evd-facts">{d.values?.map((v, j) => <div key={j}><dt>{v.label}</dt><dd>{v.text}</dd></div>)}</dl>{d.notes?.map(n => <p className="evd-note" key={n}>{n}</p>)}</section>)}{answer.rules?.map((r, i) => <section key={i} className="evd-definition"><h4>{r.label}</h4><p>{r.text}</p></section>)}</>}
        {page === 'facts' && <>{facts.map((f, i) => <p className="demo-fact" key={i}>{typeof f === 'string' ? f : f.text}</p>)}{answer.rows?.length > 0 && <RowResults answer={answer} />}</>}
        {page === 'sql' && <>{queries.length > 1 && <label className="evd-select">选择查询<select value={queryIndex} onChange={e => setQueryIndex(Number(e.target.value))}>{queries.map((q, i) => <option key={i} value={i}>{q.label}</option>)}</select></label>}<h3>{queries[queryIndex].label}</h3><pre className="evd-code"><code>{queries[queryIndex].sql}</code></pre><h4 className="evd-section-title">绑定参数</h4><pre className="evd-params">{(queries[queryIndex].parameterSets || []).map(p => JSON.stringify(p)).join('\n')}</pre><p className="evd-footnote">本页展示预置查询依据，演示时不连接数据库。</p></>}
      </>}
    </div>
  </Modal>;
}

export function EvidenceButton({ onClick }) {
  return <div className="evd-entry"><button className="evd-trigger" aria-haspopup="dialog" onClick={onClick}><BookOpen size={14} />查看依据<ChevronRight size={13} /></button></div>;
}
