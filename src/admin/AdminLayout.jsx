import { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { ArrowLeft, Sparkles } from 'lucide-react';

// All administration routes share one navigation and one action surface.
export const adminPages = [
  ['/ops', '运营中心'],
  ['/admin/pipeline', '流程与审核'],
  ['/admin/evals', '评测中心'],
  ['/admin/config/prompts', '配置中心'],
  ['/admin/model', '模型连接'],
  ['/admin/data-management/catalog', '数据管理'],
];
const ActionTarget = createContext(undefined);

export function AdminActions({ children, label = '页面操作', notice }) {
  const context = useContext(ActionTarget);
  if (context === undefined) throw new Error('AdminActions must be inside AdminLayout');
  const {target,feedback}=context;
  return <>
    {target&&createPortal(<section className="admin-action-group" aria-label={label}><div className="admin-actions">{children}</div></section>,target)}
    {feedback&&notice&&createPortal(<div className={'admin-notice' + (notice.error?' error':'')} role={notice.error?'alert':'status'}>{notice.text}</div>,feedback)}
  </>;
}

export default function AdminLayout({ children }) {
  const [target, setTarget] = useState(null), [feedback,setFeedback] = useState(null);
  const { pathname } = useLocation(), navigate = useNavigate();
  const sectionPath = pathname.startsWith('/admin/config/')||['/skills','/tools','/planner'].includes(pathname) ? '/admin/config/prompts'
    : pathname.startsWith('/admin/data-management/') ? '/admin/data-management/catalog'
    : pathname.startsWith('/admin/evals') ? '/admin/evals'
    : /^\/runs(?:\/|$)/.test(pathname) ? '/ops' : pathname;
  const current = adminPages.find(([path]) => path === sectionPath)
    || adminPages[0];
  return <div className="admin-shell">
    <aside className="admin-nav">
      <Link to="/" className="admin-brand"><Sparkles size={26}/><span>知营<small>运营后台</small></span></Link>
      <nav aria-label="运营后台导航">{adminPages.map(([path, title]) =>
        <NavLink end={path !== '/runs'} key={path} to={path} className={({ isActive }) => isActive || path === sectionPath ? 'active' : undefined}>{title}</NavLink>
      )}</nav>
      <Link className="admin-back" to="/"><ArrowLeft size={16}/>返回工作台</Link>
    </aside>
    <div className="admin-workspace">
      <header className="admin-mobile-nav">
        <label>后台页面<select aria-label="后台页面" value={current[0]} onChange={e => navigate(e.target.value)}>{adminPages.map(([path, title]) => <option value={path} key={path}>{title}</option>)}</select></label>
        <Link to="/"><ArrowLeft size={15}/>工作台</Link>
      </header>
      <ActionTarget.Provider value={{target,feedback}}>
        <div className="admin-action-feedback" ref={setFeedback}/>
        <main className="admin-main" key={sectionPath} id="admin-content" tabIndex={-1}>{children}</main>
        <footer className="admin-action-bar" aria-label="固定操作栏">
          <div className="admin-action-target" ref={setTarget}/>
        </footer>
      </ActionTarget.Provider>
    </div>
  </div>;
}
