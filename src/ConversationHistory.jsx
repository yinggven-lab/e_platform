import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageSquareText, MoreHorizontal, Pencil, Trash2 } from "lucide-react";

function DeleteDialog({ session, onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="conversation-delete-dialog"
      aria-labelledby="delete-conversation-title"
      aria-describedby="delete-conversation-description"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}
      onClick={(event) => { if (event.target === ref.current) onCancel(); }}
    >
      <h2 id="delete-conversation-title">删除对话？</h2>
      <p id="delete-conversation-description">将删除「{session.title}」及其中的消息，删除后无法恢复。</p>
      <div className="conversation-dialog-actions">
        <button autoFocus onClick={onCancel}>取消</button>
        <button className="danger" onClick={onConfirm}>删除</button>
      </div>
    </dialog>
  );
}

export default function ConversationHistory({ sessions, activeId, isChat, onSelect, onRename, onDelete }) {
  const [menu, setMenu] = useState(null);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState(null);
  const menuRef = useRef(null);
  const inputRef = useRef(null);
  const triggerRef = useRef(null);
  const visible = [...sessions]
    .filter((session) => session.messages.length || session.customTitle || session.draft?.trim() || session.id === activeId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const target = sessions.find((session) => session.id === menu?.id);
  const deleteTarget = sessions.find((session) => session.id === deleting);

  function closeMenu(restoreFocus = false) {
    setMenu(null);
    if (restoreFocus) triggerRef.current?.focus();
  }
  function openMenu(event, session, atButton = false) {
    event.preventDefault();
    const trigger = event.currentTarget;
    const bounds = trigger.getBoundingClientRect();
    triggerRef.current = trigger.matches('button') ? trigger : trigger.querySelector('.history-select');
    setMenu({
      id: session.id,
      x: atButton ? bounds.right : event.clientX,
      y: atButton ? bounds.bottom : event.clientY,
    });
  }
  function handleTriggerKey(event, session) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      openMenu(event, session, true);
    }
  }
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const element = menuRef.current;
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - bounds.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - bounds.height - 8))}px`;
    element.querySelector('button')?.focus();
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const dismissOutside = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenu(null);
    };
    const dismiss = () => setMenu(null);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('scroll', dismissOutside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('scroll', dismissOutside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [menu]);
  useLayoutEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  function saveName() {
    if (editing && name.trim()) onRename(editing, name);
    setEditing(null);
  }
  function handleMenuKey(event) {
    const items = [...menuRef.current.querySelectorAll('[role="menuitem"]')];
    const index = items.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = items.length - 1;
    if (next !== undefined) { event.preventDefault(); items[next].focus(); }
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      closeMenu(true);
    }
  }
  function cancelDelete() {
    setDeleting(null);
    triggerRef.current?.focus();
  }

  return (
    <>
      <div className="history-label">对话记录 <span>{visible.filter((session) => session.messages.length || session.customTitle || session.draft?.trim()).length}</span></div>
      <div className="conversation-history" aria-label="对话记录">
        {visible.map((session) => (
          <div
            key={session.id}
            className={`history-row ${isChat && session.id === activeId ? 'active' : ''}`}
            data-conversation-id={session.id}
            onContextMenu={editing === session.id ? undefined : (event) => openMenu(event, session)}
          >
            {editing === session.id ? (
              <form className="history-rename" onSubmit={(event) => { event.preventDefault(); saveName(); }}>
                <MessageSquareText size={14} />
                <input
                  ref={inputRef}
                  aria-label="对话名称"
                  value={name}
                  maxLength={80}
                  onChange={(event) => setName(event.target.value)}
                  onBlur={saveName}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') { event.preventDefault(); setEditing(null); triggerRef.current?.focus(); }
                    if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
                  }}
                />
              </form>
            ) : (
              <>
                <button
                  className="history-select"
                  title={session.title}
                  aria-current={isChat && session.id === activeId ? 'page' : undefined}
                  aria-haspopup="menu"
                  onClick={() => onSelect(session.id)}
                  onKeyDown={(event) => handleTriggerKey(event, session)}
                >
                  <MessageSquareText size={14} />
                  <span>{session.title}</span>
                  {session.busy && <i className="busy-dot" />}
                </button>
                <button
                  className="history-more"
                  aria-label={`更多操作：${session.title}`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.id === session.id}
                  onClick={(event) => openMenu(event, session, true)}
                  onKeyDown={(event) => handleTriggerKey(event, session)}
                ><MoreHorizontal size={16} /></button>
              </>
            )}
          </div>
        ))}
      </div>
      {target && createPortal(
        <div ref={menuRef} className="conversation-context-menu" role="menu" aria-label="对话操作" style={{ left: menu.x, top: menu.y }} onKeyDown={handleMenuKey}>
          <button role="menuitem" onClick={() => { setEditing(target.id); setName(target.title); closeMenu(); }}><Pencil size={14} />重命名</button>
          <button role="menuitem" className="danger" onClick={() => { setDeleting(target.id); closeMenu(); }}><Trash2 size={14} />删除</button>
        </div>, document.body
      )}
      {deleteTarget && <DeleteDialog session={deleteTarget} onCancel={cancelDelete} onConfirm={() => { onDelete(deleteTarget.id); setDeleting(null); }} />}
    </>
  );
}
