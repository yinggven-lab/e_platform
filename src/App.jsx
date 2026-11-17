import { lazy, Suspense, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { hostedWorkspace, workspaceLabel } from './hosted.js';
import {
  ChevronRight,
  CircleHelp,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Plus,
  Sparkles,
  ArrowLeftRight,
  Settings2,
} from "lucide-react";
import BusinessChat from "./BusinessChat";
import ConversationHistory from "./ConversationHistory";
import useConversations from "./useConversations";
import {initialDashboardState} from './analytics/state.js';
import { metricTopic, validFilters } from "../shared/dashboard-config.js";
import {readResource} from './admin/api.js';
import "./business-chat.css";

const Admin = lazy(() => import('./admin/Admin.jsx'));
const Dashboard=lazy(()=>import('./analytics/Dashboard.jsx'));
const MetricGuide=lazy(()=>import('./analytics/Dashboard.jsx').then(module=>({default:module.MetricGuide})));

export default function App({workspaceId,initialDraft='',connectionError,onReconnect}) {
  const location = useLocation(), routerNavigate = useNavigate();
  const isAdmin = /^\/runs(?:\/|$)/.test(location.pathname) || location.pathname.startsWith('/admin') || ['/ops','/skills','/tools','/planner'].includes(location.pathname);
  const [page, setPage] = useState("chat");
  const [dashboard, setDashboard] = useState(initialDashboardState);
  const [guide, setGuide] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [openError,setOpenError]=useState('');
  const chat = useConversations(workspaceId,initialDraft);
  const coze = chat.active.workspace==='coze';
  const workspaceName=workspaceLabel(chat.active.workspace);
  const switchLabel=hostedWorkspace?'此工作区未连接 Coze':'切换到'+(coze?'本机工作区':'Coze 查询');
  function navigate(target) {
    if (location.pathname !== '/') routerNavigate('/');
    setPage(target);
    setNavOpen(false);
  }
  async function open(selection) {
    if (selection.kind === 'dashboard' && validFilters(selection.filters) && metricTopic(selection.metric)) {
      let selectedRegion;
      try{
        if(selection.warehouseId)selectedRegion=(await readResource('/api/data/catalog')).warehouses.find(w=>w.id===selection.warehouseId)?.region;
        setOpenError('');
      }catch(error){setOpenError(error.message);return;}
      setDashboard({ filters: selectedRegion ? { ...selection.filters, region: selectedRegion } : selection.filters, topic: metricTopic(selection.metric), metric: selection.metric, focus: selection.sku || null, methods: selection.methods || {}, range: selection.snapshotDate ? { start: selection.snapshotDate, end: selection.snapshotDate } : null });
    }
    navigate("overview");
  }
  function ask(question, context) {
    if (coze || chat.active.busy) chat.startExample(question, context);
    else chat.send(question, { context });
    navigate("chat");
  }
  const isChat = page === "chat" && !isAdmin;
  if (!isAdmin && location.pathname !== '/') return <Navigate to="/" replace />;
  return (
    <><div className="workbench" hidden={isAdmin}>
      {navOpen && (
        <button
          className="nav-backdrop"
          aria-label="关闭导航"
          onClick={() => setNavOpen(false)}
        />
      )}
      <aside className={`sidebar ${navOpen ? "is-open" : ""}`}>
        <button className="brand" onClick={() => navigate("chat")}>
          <span>
            <Sparkles size={25} />
          </span>
          <div>
            <strong>知营</strong>
            <small>企业数据问答助手</small>
          </div>
        </button>
        <button
          className="new-conversation"
          onClick={() => {
            chat.create();
            navigate("chat");
          }}
        >
          <Plus size={17} />
          新建对话
        </button>
        <nav aria-label="主导航">
          {!coze && <button
            className={page === "overview" ? "active" : ""}
            onClick={() => navigate("overview")}
          >
            <LayoutDashboard size={18} />
            运营监控
          </button>}
          <button
            className={page === "chat" ? "active" : ""}
            onClick={() => navigate("chat")}
          >
            <MessageSquareText size={18} />
            智能对话
            <span className="live-dot" />
          </button>
        </nav>
        <ConversationHistory
          sessions={chat.state.sessions.filter(s=>s.workspace===chat.active.workspace)}
          activeId={chat.active.id}
          isChat={page === "chat"}
          onSelect={(id) => { chat.select(id); navigate("chat"); }}
          onRename={chat.rename}
          onDelete={chat.remove}
        />
        <div className="sidebar-bottom">
          <button type="button" className="profile" aria-label={workspaceName+'，'+switchLabel} title={switchLabel}
            disabled={hostedWorkspace}
            onClick={()=>{chat.switchWorkspace();setGuide(false);navigate('chat');}}>
            <span>{coze?'C':'营'}</span>
            <div>
              企业运营空间<small>{workspaceName}</small>
            </div>
            <ArrowLeftRight size={15} aria-hidden="true"/>
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <button
            className="mobile-nav icon-button"
            aria-label="打开导航"
            onClick={() => setNavOpen(true)}
          >
            <Menu size={20} />
          </button>
          <div className="breadcrumb">
            工作台
            <ChevronRight size={13} />
            <strong>
              {isChat ? "智能对话" : "运营监控"}
            </strong>
          </div>
          <div className="topbar-actions">
            {!coze && <Link className="admin-entry-link" to="/ops"><Settings2 size={15}/>运营后台</Link>}
            <span className="online-dot" />
            <span>{workspaceName}</span>
            {!coze && <button
              className="icon-button"
              aria-label="数据与分析口径"
              onClick={() => setGuide(true)}
            >
              <CircleHelp size={18} />
            </button>}
          </div>
        </header>
        {hostedWorkspace&&!workspaceId&&<div className="workspace-connection" role={connectionError?'alert':'status'}>
          {connectionError||'正在连接工作区，可以先输入问题。'}
          {connectionError&&<button type="button" onClick={onReconnect}>重试连接</button>}
        </div>}
        <main className={`main-content ${isChat ? "chat-main" : ""}`}>
          {!isChat && !isAdmin && <Suspense fallback={<p role="status">正在打开运营监控…</p>}><Dashboard state={dashboard} onState={setDashboard} onAsk={ask} /></Suspense>}
          <div className="unified-chat" hidden={!isChat}>
            {!isAdmin&&<BusinessChat chat={chat} active={isChat} onOpen={open} />}
          </div>
        </main>
      </div>
      {(chat.saveError||openError) && (
        <div className="storage-warning" role="alert">
          {chat.saveError||openError}
        </div>
      )}
      {chat.notice && <div key={chat.notice.id} className="query-toast" role="alert">{chat.notice.text}</div>}
      {guide && <Suspense fallback={null}><MetricGuide onClose={() => setGuide(false)} /></Suspense>}
    </div>{isAdmin && <Suspense fallback={<p role="status">正在打开运营中心…</p>}><Admin /></Suspense>}</>
  );
}
