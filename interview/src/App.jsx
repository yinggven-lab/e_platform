import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronRight, CircleHelp, LayoutDashboard, Menu, MessageSquareText, Play, Plus, RotateCcw, Sparkles } from 'lucide-react';
import ConversationHistory from '../../src/ConversationHistory.jsx';
import { MetricGuide } from '../../src/analytics/Dashboard.jsx';
import { feedbackTagOptions } from '../../shared/feedback-tags.js';
import { metricTopic } from '../../shared/dashboard-config.js';
import BusinessChat from './BusinessChat.jsx';
import Dashboard, { initialDashboardState } from './Dashboard.jsx';
import AdminDemo from './AdminDemo.jsx';
import Evidence from './Evidence.jsx';
import Modal from './Modal.jsx';
import { respond } from './demo-responses.js';
import { createSeedSessions } from './demo-seeds.js';
import { createSeedRuns, createDemoRun } from './demo-telemetry.js';

let sequence = 0;
const nextId = () => `demo-${Date.now()}-${++sequence}`;
const newSession = () => ({ id: nextId(), title: '新对话', draft: '', messages: [], context: null, workspace: 'local', updatedAt: new Date().toISOString() });
function withTurn(session, question, context) {
  const result = respond(question, session.context, context);
  const createdAt = new Date().toISOString();
  const time = new Date(createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return { ...session, draft: '', title: session.title === '新对话' ? question.slice(0, 24) : session.title, context: result.context, updatedAt: createdAt, messages: [...session.messages, { id: nextId(), role: 'user', content: question, time, createdAt }, { ...result, id: nextId(), role: 'assistant', question, time, createdAt }] };
}

function FeedbackForm({ item, onSave, onClose }) {
  const [tags, setTags] = useState(item.tags || []);
  const [comment, setComment] = useState(item.comment || '');
  return <Modal title="这条回复哪里需要改进？" onClose={onClose} className="demo-feedback-dialog"><form onSubmit={e => { e.preventDefault(); onSave(tags, comment); }}><fieldset><legend>问题标签 <small>可多选</small></legend><div className="demo-feedback-tags">{feedbackTagOptions.map(tag => <button type="button" key={tag} aria-pressed={tags.includes(tag)} onClick={() => setTags(list => list.includes(tag) ? list.filter(t => t !== tag) : [...list, tag])}>{tag}</button>)}</div></fieldset><label>补充说明 <small>选填</small><textarea rows={4} maxLength={1000} value={comment} onChange={e => setComment(e.target.value)} placeholder="说说哪里不符合预期…" /></label><footer><button type="button" onClick={onClose}>关闭</button><button type="submit" className="demo-primary">提交反馈</button></footer></form></Modal>;
}

function Guide({ onClose, onStart, onCopy, onMonitor }) {
  return <Modal title="面试演示指引" onClose={onClose} className="demo-guide"><p className="demo-guide-intro">左侧按分析、查询、澄清、拒答组织四类对话。进入一类后，点击顶部的示例按钮，就能在同一对话里演示不同问题；拒答类包含只读边界、防注入、隐私、业务无关与领奖风险。运营中心的运行监测可查看对应记录、耗时与采集事件。数据与回复已预置，可随时重置。</p><ol className="demo-route-list"><li><span>01</span><div><h3>订单是否能按时交付</h3><p>订单查询 → 输入订单号 → 查看订单明细 → 查看商品供给 → 判断缺货风险 → 展开供需依据 → 打开运营监控。</p><button className="demo-copy-code" onClick={() => onCopy('HRXC0000031230')}>HRXC0000031230 <small>复制订单号</small></button></div></li><li><span>02</span><div><h3>毛利为什么下降</h3><p>核对收入 / 成本 / 毛利公式 → 拆分销量、结构、价格与单位成本影响 → 定位商品 → 查看依据 → 运营监控 → 下钻并继续追问。</p></div></li><li><span>03</span><div><h3>哪批库存需要优先处理</h3><p>输入过半效期问题 → 批次列表 → 查看关联批次 → 打开批次详情 → 追问风险金额。</p></div></li><li><span>04</span><div><h3>回答如何进入改进流程</h3><p>回答点踩 → 运营中心 → 反馈记录 → 采纳并送标 → 人工标注 → 发布评测用例 → 预置回归报告。</p></div></li></ol><div className="demo-guide-actions"><button onClick={onMonitor}>从运营监控开始 <ArrowUpRight size={15} /></button><button className="demo-primary" onClick={onStart}>从新对话开始 <ChevronRight size={15} /></button></div><p className="demo-guide-note">本版聚焦本机工作区。预置华东业务场景，不连接模型、Coze 或真实后台；未预置的范围会明确提示。</p></Modal>;
}

export default function App() {
  const [sessions, setSessions] = useState(createSeedSessions);
  const [activeId, setActiveId] = useState('demo-analysis');
  const [runs, setRuns] = useState(() => createSeedRuns(sessions));
  const [page, setPage] = useState('chat');
  const [dashboard, setDashboard] = useState(initialDashboardState);
  const [feedbacks, setFeedbacks] = useState([]);
  const [admin, setAdmin] = useState(null);
  const [modal, setModal] = useState(null);
  const [navOpen, setNavOpen] = useState(false);
  const [toast, setToast] = useState('');
  const active = sessions.find(s => s.id === activeId) || sessions[0];
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 2800); return () => clearTimeout(timer); }, [toast]);
  function navigate(next) { setPage(next); setNavOpen(false); }
  function create() { const s = newSession(); setSessions(list => [s, ...list]); setActiveId(s.id); navigate('chat'); }
  function send(question, context) {
    const text = question.trim();
    if (!text) return;
    const next = withTurn(active, text, context);
    const message = next.messages.at(-1);
    const priorMessage = active.messages.at(-1);
    const previousRun = context === undefined && priorMessage?.answer?.kind === 'clarification' ? runs.find(run => run.id === priorMessage.runId) : undefined;
    const run = createDemoRun({ sessionId: active.id, message, question: text, previousRun, source: 'interactive' });
    message.runId = run.id;
    next.updatedAt = run.createdAt;
    for (const entry of next.messages.slice(-2)) {
      entry.createdAt = run.createdAt;
      entry.time = new Date(run.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });
    }
    setSessions(list => list.map(s => s.id === active.id ? next : s));
    setRuns(list => [run, ...list]);
    navigate('chat');
  }
  function reset() { const seeded = createSeedSessions(); setSessions(seeded); setRuns(createSeedRuns(seeded)); setActiveId(seeded[0].id); setDashboard(initialDashboardState); setFeedbacks([]); setAdmin(null); setModal(null); navigate('chat'); setToast('已恢复默认对话与运行监测样本'); }
  function open(selection) { setDashboard({ ...initialDashboardState, topic: metricTopic(selection.metric), metric: selection.metric, filters: selection.filters, methods: selection.methods || { sales_cost: 'actual' }, focus: selection.sku || null, range: selection.snapshotDate ? { start: selection.snapshotDate, end: selection.snapshotDate } : null }); navigate('overview'); }
  function feedback(message, vote) {
    const existing = feedbacks.find(f => f.messageId === message.id);
    const item = existing || { id: nextId(), messageId: message.id, question: message.question, content: message.content, answer: message.answer, scenarioId: message.scenarioId, context: message.context, tags: [], comment: '', status: 'unsubmitted' };
    const resetReview = !item.annotation && (vote === 'none' || (vote === 'down' && existing?.vote !== 'down'));
    const next = { ...item, ...(resetReview ? { status: 'unsubmitted', triageDecision: null } : {}), vote: vote === 'details' ? 'down' : vote };
    setFeedbacks(list => existing ? list.map(f => f.id === item.id ? next : f) : [...list, next]);
    if (vote === 'down' || vote === 'details') setModal({ type: 'feedback', id: item.id });
    else setToast(vote === 'none' ? '已撤回反馈' : '已记录点赞');
  }
  async function copy(text) { try { await navigator.clipboard.writeText(text); setToast('已复制示例订单号'); } catch { setToast('示例订单号：' + text); } }
  function openAdmin(value = {}) { setAdmin({ initialPage: 'ops', initialTab: 'runs', ...value }); setNavOpen(false); }
  function openConversation(run) {
    if (!sessions.some(session => session.id === run.sessionId)) { setToast('对应对话已移除，仍可在运行详情查看原问原答'); return; }
    setAdmin(null); setActiveId(run.sessionId); navigate('chat');
  }
  const activeFeedback = modal?.type === 'feedback' ? feedbacks.find(f => f.id === modal.id) : null;
  if (admin) return <><AdminDemo key={admin.initialPage + (admin.dataSelection?.section || '')} {...admin} runs={runs.map(run => ({ ...run, canOpenConversation: Boolean(run.sessionId && sessions.some(session => session.id === run.sessionId)) }))} onOpenConversation={openConversation} feedbacks={feedbacks} onFeedbacks={setFeedbacks} onBack={() => setAdmin(null)} onToast={setToast} />{toast && <div className="demo-toast" role="status">{toast}</div>}</>;
  return <div className="workbench demo-workbench">
    {navOpen && <button className="nav-backdrop" aria-label="关闭导航" onClick={() => setNavOpen(false)} />}
    <aside className={`sidebar ${navOpen ? 'is-open' : ''}`}><button className="brand" onClick={() => navigate('chat')}><span><Sparkles size={25} /></span><div><strong>知营</strong><small>企业数据问答助手</small></div></button><button className="new-conversation" onClick={create}><Plus size={17} />新建对话</button><nav aria-label="主导航"><button className={page === 'overview' ? 'active' : ''} onClick={() => navigate('overview')}><LayoutDashboard size={18} />运营监控</button><button className={page === 'chat' ? 'active' : ''} onClick={() => navigate('chat')}><MessageSquareText size={18} />智能对话<span className="live-dot" /></button></nav>
      <ConversationHistory sessions={sessions} activeId={active.id} isChat={page === 'chat'} onSelect={id => { setActiveId(id); navigate('chat'); }} onRename={(id, title) => setSessions(list => list.map(s => s.id === id ? { ...s, title, customTitle: true } : s))} onDelete={id => { setSessions(list => { const remaining = list.filter(s => s.id !== id); return remaining.length ? remaining : [newSession()]; }); if (activeId === id) setActiveId(null); }} />
      <div className="sidebar-bottom"><button className="admin-entry demo-admin-entry" onClick={() => openAdmin()}>运营中心 <span>↗</span></button><div className="profile"><span>营</span><div>企业运营空间<small>本机工作区</small></div></div></div>
    </aside><div className="workspace"><header className="topbar"><button className="mobile-nav icon-button" aria-label="打开导航" onClick={() => setNavOpen(true)}><Menu size={20} /></button><div className="breadcrumb">工作台<ChevronRight size={13} /><strong>{page === 'chat' ? '智能对话' : '运营监控'}</strong></div><div className="topbar-actions"><span className="demo-mode"><i />面试演示 · 预置数据</span><button className="demo-top-button" onClick={() => setModal({ type: 'guide' })}><Play size={13} />演示指引</button><button className="icon-button" aria-label="重置演示" title="重置演示" onClick={reset}><RotateCcw size={16} /></button><button className="icon-button" aria-label="数据与分析口径" onClick={() => setModal({ type: 'metric' })}><CircleHelp size={18} /></button></div></header><main className={`main-content ${page === 'chat' ? 'chat-main' : ''}`}>
      {page === 'chat' ? <div className="unified-chat"><BusinessChat session={active} onSend={send} onDraft={draft => setSessions(list => list.map(s => s.id === active.id ? { ...s, draft } : s))} onCreate={create} onOpen={open} onEvidence={message => setModal({ type: 'evidence', message })} onFeedback={feedback} feedbacks={feedbacks} onToast={setToast} /></div> : <Dashboard state={dashboard} onState={setDashboard} onAsk={send} />}
    </main></div>
    {modal?.type === 'evidence' && <Evidence answer={modal.message.answer} scenarioId={modal.message.scenarioId} onClose={() => setModal(null)} onDataOpen={dataSelection => openAdmin({ initialPage: 'data', dataSelection })} />}
    {modal?.type === 'metric' && <MetricGuide onClose={() => setModal(null)} />}
    {modal?.type === 'guide' && <Guide onClose={() => setModal(null)} onStart={() => { setModal(null); create(); }} onCopy={copy} onMonitor={() => { setModal(null); navigate('overview'); }} />}
    {activeFeedback && <FeedbackForm item={activeFeedback} onClose={() => setModal(null)} onSave={(tags, comment) => { setFeedbacks(list => list.map(f => f.id === activeFeedback.id ? { ...f, tags, comment } : f)); setModal(null); setToast('反馈已保存，可在运营中心的“反馈记录”查看'); }} />}
    {toast && <div className="demo-toast" role="status">{toast}</div>}
  </div>;
}
