import { lazy, Suspense, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { publicDemo } from './public-demo.js';
import {
  ChevronRight,
  CircleHelp,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Plus,
  Sparkles,
  ArrowLeftRight,
  BookOpen,
} from "lucide-react";
import BusinessChat from "./BusinessChat";
import ConversationHistory from "./ConversationHistory";
import useConversations from "./useConversations";
import Dashboard, { initialDashboardState, MetricGuide } from "./analytics/Dashboard";
import { metricTopic, validFilters } from "../shared/dashboard-config.js";
import { useResource } from './admin/api.js';
import DemoGuide from './demo/DemoGuide.jsx';
import { demoQuestions } from '../shared/demo-questions.js';
import { liveTasks } from './demo/tasks.js';
import "./business-chat.css";

const Admin = publicDemo ? null : lazy(() => import('./admin/Admin.jsx'));

export default function App() {
  const catalog=useResource('/api/data/catalog');
  const location = useLocation(), routerNavigate = useNavigate();
  const isAdmin = /^\/runs(?:\/|$)/.test(location.pathname) || location.pathname.startsWith('/admin') || ['/ops','/skills','/tools','/planner'].includes(location.pathname);
  const [page, setPage] = useState("chat");
  const [dashboard, setDashboard] = useState(initialDashboardState);
  const [guide, setGuide] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [lastDemo, setLastDemo] = useState('');
  const chat = useConversations(publicDemo);
  const coze = chat.active.workspace==='coze';
  const workspaceName=publicDemo?'演示工作区':coze?'Coze 查询':'本机工作区';
  const switchLabel='切换到'+(coze?'本机工作区':'Coze 查询');
  function navigate(target) {
    if (location.pathname !== '/') routerNavigate('/');
    setPage(target);
    setNavOpen(false);
  }
  function open(selection) {
    if (selection.kind === 'dashboard' && validFilters(selection.filters) && metricTopic(selection.metric)) {
      const selectedRegion = catalog.data?.warehouses.find(w => w.id === selection.warehouseId)?.region;
      setDashboard({ filters: selectedRegion ? { ...selection.filters, region: selectedRegion } : selection.filters, topic: metricTopic(selection.metric), metric: selection.metric, focus: selection.sku || null, methods: selection.methods || {}, range: selection.snapshotDate ? { start: selection.snapshotDate, end: selection.snapshotDate } : null });
    }
    navigate("overview");
  }
  function ask(question, context) {
    if ((lastDemo==='dashboard' && context===null) || coze || chat.active.busy) chat.startExample(question, context);
    else chat.send(question, { context });
    navigate("chat");
  }
  if (location.pathname === '/demo') return <DemoGuide hash={location.hash}
    onHome={()=>navigate('chat')} onStart={id=>{
      setLastDemo(id);
      if(id==='dashboard'){
        setDashboard({...initialDashboardState,topic:'fulfillment',metric:'overdue_orders',filters:{...initialDashboardState.filters,region:'华东'}});
        navigate('overview');
      } else {
        chat.startExample(demoQuestions[id].question);
        navigate('chat');
      }
    }} />;
  const isChat = page === "chat" && !isAdmin;
  const demoIndex=liveTasks.findIndex(t=>t.id===lastDemo);
  const demoTask=liveTasks[demoIndex];
  const guided=demoTask && (lastDemo==='dashboard' ? page==='overview' && dashboard.metric==='overdue_orders'
    : isChat && chat.active.messages[0]?.content===demoTask.question);
  if (publicDemo && location.pathname !== '/') return <Navigate to="/" replace />;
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
        {!publicDemo && <div className="sidebar-bottom">
          {!coze && (
            <Link className="admin-entry" to="/ops">运营中心 <span>↗</span></Link>
          )}
          <button type="button" className="profile" aria-label={workspaceName+'，'+switchLabel} title={switchLabel}
            onClick={()=>{chat.switchWorkspace();setGuide(false);navigate('chat');}}>
            <span>{coze?'C':'营'}</span>
            <div>
              企业运营空间<small>{workspaceName}</small>
            </div>
            <ArrowLeftRight size={15} aria-hidden="true"/>
          </button>
        </div>}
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
            {!coze && <Link className="demo-return" to={'/demo'+(lastDemo?'#'+lastDemo:'')}><BookOpen size={15}/>演示任务</Link>}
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
        {guided && <aside className="dg-hint" aria-label="当前演示任务"><b>演示 0{demoIndex+1}</b><span>{demoTask.steps[1]}</span><Link to={'/demo#'+(liveTasks[demoIndex+1]?.id||'trace')}>下一项 →</Link></aside>}
        <main className={`main-content ${isChat ? "chat-main" : ""}`}>
          {!isChat && !isAdmin && <Dashboard state={dashboard} onState={setDashboard} onAsk={ask} />}
          <div className="unified-chat" hidden={!isChat}>
            <BusinessChat chat={chat} active={isChat} onOpen={open} />
          </div>
        </main>
      </div>
      {chat.saveError && (
        <div className="storage-warning" role="alert">
          {chat.saveError}
        </div>
      )}
      {chat.notice && <div key={chat.notice.id} className="query-toast" role="alert">{chat.notice.text}</div>}
      {guide && <MetricGuide onClose={() => setGuide(false)} />}
    </div>{isAdmin && Admin && <Suspense fallback={<p role="status">正在打开运营中心…</p>}><Admin /></Suspense>}</>
  );
}
