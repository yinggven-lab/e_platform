import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export default function Modal({ title, onClose, children, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => { dialog.close(); trigger?.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className={`demo-dialog ${className}`} aria-label={title}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target !== ref.current) return; const r = ref.current.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose(); }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" aria-label="关闭弹窗" autoFocus onClick={onClose}><X size={20} /></button></header>
    <div className="demo-dialog-body">{children}</div>
  </dialog>;
}
