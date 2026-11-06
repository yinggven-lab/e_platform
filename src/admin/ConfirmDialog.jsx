import { useEffect, useRef } from 'react';
export default function ConfirmDialog({ title, children, busy, onCancel, onConfirm, confirmLabel }) {
  const ref = useRef();
  useEffect(() => { const d = ref.current; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} className="admin-confirm" onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}><div className="admin-confirm-body"><h2>{title}</h2>{children}</div><div className="admin-actions"><button disabled={busy} onClick={onCancel}>取消</button><button className="primary" disabled={busy} onClick={onConfirm}>{busy ? '提交中…' : confirmLabel}</button></div></dialog>;
}
