import { useEffect, useRef } from 'react';
import { X, CheckCircle2, CircleAlert, LoaderCircle } from 'lucide-react';
export default function TracePanel({ message, onClose }) {
  const ref = useRef();
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="ask-trace-dialog" onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }} aria-label="本次回答的执行过程">
    <header><div><strong>本次执行过程</strong><p>真实工具执行记录，不展示模型内部思考</p></div><button onClick={onClose} aria-label="关闭执行过程"><X size={20} /></button></header>
    <div className="ask-trace-meta">{message.meta?.provider} · {message.meta?.model || '未调用模型'} · {message.meta?.promptVersion} · {message.elapsedMs != null ? `${message.elapsedMs} ms` : '执行中'}</div>
    <ol className="ask-trace-list">{message.trace?.map(t => <li key={t.id} className={t.status}>
      <div className="trace-step-title">{t.status === 'succeeded' ? <CheckCircle2 size={17} /> : t.status === 'blocked' ? <CircleAlert size={17} /> : <LoaderCircle size={17} />}<strong>{t.title}</strong><span>{t.status === 'succeeded' ? '完成' : t.status === 'blocked' ? '已停止' : '进行中'}{t.ms != null && ` · ${t.ms} ms`}</span></div>
      {t.id === 'retrieve' ? <div className="trace-retrieval"><p>{t.detail.method}</p>{t.detail.hits.map(h => <details key={h.doc + h.index}><summary><strong>{h.section}</strong><span>{h.match} · BM25 {h.score.toFixed(3)}</span></summary><small>{h.doc} · 内容指纹 {h.hash}</small><pre>{h.excerpt}</pre></details>)}</div> : t.detail.checks ? <ul>{t.detail.checks.map(c => <li key={c.label || c}>{c.passed ? '✓ ' : ''}{c.label || c}</li>)}</ul> : <details open={['plan', 'query', 'guard'].includes(t.id)}><summary>参数与结果</summary><pre>{JSON.stringify(t.detail, null, 2)}</pre></details>}
    </li>)}</ol>
    <footer>请求 {message.meta?.requestId} · {message.meta?.semanticVersion}</footer>
  </dialog>;
}
