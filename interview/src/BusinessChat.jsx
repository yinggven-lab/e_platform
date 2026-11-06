import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BarChart3, Check, Copy, Package, Plus, Sparkles, ThumbsDown, ThumbsUp, Truck, UserRound } from 'lucide-react';
import RowResults from '../../src/ask/RowResults.jsx';
import SupplyRiskCard from '../../src/ask/SupplyRiskCard.jsx';
import { EvidenceButton } from './Evidence.jsx';

const shortcuts = [
  { label: '订单查询', question: '查询订单', Icon: Truck, description: '查看订单进度、待发数量与履约风险' },
  { label: '商品与供给', question: '查询商品供给', Icon: Package, description: '核对库存、订单占用与确认来货' },
  { label: '经营分析', question: '有什么值得我关注的经营问题', Icon: BarChart3, description: '先看异常，再查原因和影响' },
];
const examples = ['本月华东毛利率为什么下降？', '查询订单 HRXC0000031230', '华东仓有哪些过半效期库存？'];

function ReplyText({ content }) {
  return <div className="business-conclusion">{content.split(/\n\n+/).map((p, i) => {
    const lines = p.split('\n');
    if (lines.every(line => line.startsWith('• '))) return <ul key={i}>{lines.map((line, j) => <li key={j}>{line.slice(2)}</li>)}</ul>;
    return <p key={i}>{p}</p>;
  })}</div>;
}

function Result({ answer, onOpen, onSend }) {
  return <>
    {answer.riskCards?.map(card => <SupplyRiskCard key={card.sku + '-' + card.warehouse} card={card} />)}
    {answer.rowsPurpose !== 'evidence' && <RowResults answer={answer} />}
    {!!answer.operation?.links?.length && <div className="answer-links">{answer.operation.links.filter(l => l.selection.kind === 'dashboard').map(link => <button key={link.label} onClick={() => onOpen(link.selection)}>{link.label} ↗</button>)}</div>}
    {!!answer.choices?.length && <div className="ask-choices">{answer.choices.map(choice => <button key={choice.label} onClick={() => onSend(choice.question, choice.context || answer.context)}>{choice.label}</button>)}</div>}
    {answer.details?.filter(d => d.answer).map((d, i) => <Result key={i} answer={d.answer} onOpen={onOpen} onSend={onSend} />)}
  </>;
}

function Message({ message, questions, feedback, onOpen, onSend, onEvidence, onFeedback, onToast }) {
  const [copied, setCopied] = useState(false);
  const assistant = message.role === 'assistant';
  const answer = message.answer;
  const suggestions = (answer?.suggestions || []).filter(s => s.context?.followUp && !questions.includes(s.question));
  async function copy() {
    try { await navigator.clipboard.writeText(message.content); setCopied(true); onToast('已复制回复'); }
    catch { onToast('浏览器未开放剪贴板，请选择回复文字复制。'); }
  }
  const hasEvidence = answer && !['clarification', 'no_data', 'refusal', 'off_topic'].includes(answer.kind) && (answer.scope || answer.definitions?.length || answer.tables?.length || answer.rows?.length);
  return <article className={`message ${assistant ? 'assistant' : 'user'}`} aria-label={assistant ? '助手回复' : '你的消息'} data-message-id={message.id}>
    <span className={assistant ? 'assistant-mark message-avatar' : 'user-avatar'}>{assistant ? <Sparkles size={19} /> : <UserRound size={18} />}</span>
    <div className="message-body"><div className="message-meta"><span>{assistant ? '知营' : '你'}</span><time>{message.time}</time></div><div className="message-bubble">
      {assistant ? <ReplyText content={message.content} /> : <p>{message.content}</p>}
      {answer && <div className="ask-answer"><Result answer={answer} onOpen={onOpen} onSend={onSend} />
        {hasEvidence && <EvidenceButton onClick={() => onEvidence(message)} />}
        {suggestions.length > 0 && <div className="message-followups" role="group" aria-label="继续了解">{suggestions.map((s, i) => <button key={s.direction || i} title={s.question} onClick={() => onSend(s.question, s.context)}>{s.label}</button>)}</div>}
      </div>}
    </div>{assistant && !message.clarification && <div className="message-tools" role="group" aria-label="回复操作">
      <button className="reply-icon" aria-label={copied ? '已复制' : '复制回复'} title="复制回复" onClick={copy}>{copied ? <Check size={16} /> : <Copy size={16} />}</button>
      <button className="reply-icon" aria-label={feedback?.vote === 'up' ? '撤回点赞' : '点赞'} title="点赞" aria-pressed={feedback?.vote === 'up'} onClick={() => onFeedback(message, feedback?.vote === 'up' ? 'none' : 'up')}><ThumbsUp size={16} /></button>
      <button className="reply-icon" aria-label={feedback?.vote === 'down' ? '撤回点踩' : '点踩'} title={feedback?.vote === 'down' ? '撤回点踩' : '点踩'} aria-pressed={feedback?.vote === 'down'} aria-haspopup={feedback?.vote === 'down' ? undefined : 'dialog'} onClick={() => onFeedback(message, feedback?.vote === 'down' ? 'none' : 'down')}><ThumbsDown size={16} /></button>
      {feedback?.vote === 'down' && <button className="demo-inline-link demo-feedback-edit" onClick={() => onFeedback(message, 'details')}>补充反馈</button>}
    </div>}</div>
  </article>;
}

export default function BusinessChat({ session, onSend, onDraft, onCreate, onOpen, onEvidence, onFeedback, feedbacks, onToast }) {
  const list = useRef(null), input = useRef(null);
  const questions = session.messages.filter(m => m.role === 'user').map(m => m.content);
  const latestQuestion = questions.at(-1);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const newest = el.querySelector('[data-message-id="' + session.messages.at(-1)?.id + '"]');
    if (newest) el.scrollTop += newest.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
    else el.scrollTop = 0;
  }, [session.id, session.messages.length]);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, [session.id]);
  const submit = () => { if (session.draft.trim()) onSend(session.draft); };
  return <section className="chat-panel ask-workspace" aria-label="统一业务与分析对话">
    <div className="chat-heading"><div className="chat-heading-title"><Sparkles size={18} /><span>{session.title}</span></div><button className="new-chat-button" onClick={onCreate}><Plus size={14} />新对话</button></div>
    {session.examples?.length > 0 && <section className="demo-example-bar" aria-label="本类演示问题"><div className="demo-example-caption"><span>试试不同问题</span><small>点击后在当前对话中演示</small></div><div className="demo-example-buttons" role="group" aria-label="选择演示问题">{session.examples.map(example => <button key={example.question} type="button" title={example.question} aria-pressed={latestQuestion === example.question} onClick={() => onSend(example.question, null)}>{example.label}</button>)}</div></section>}
    <div className="message-list" ref={list} role="log" aria-label="聊天记录" aria-live="polite" aria-relevant="additions" tabIndex={0}>
      {!session.messages.length && <div className="chat-welcome"><span className="welcome-spark"><Sparkles size={31} /></span><div className="demo-welcome-eyebrow">知营 · 企业数据问答助手</div><h2>把业务问题，变成有依据的答案</h2><p>说清你想看的数据，结论、明细和统计口径一起交给你。</p><div className="welcome-options">{shortcuts.map(({ label, question, Icon, description }) => <button key={label} onClick={() => onSend(question, null)}><span className="demo-welcome-icon"><Icon size={22} /></span><strong>{label}</strong><span>{description}</span></button>)}</div><div className="ask-examples"><span>从一个问题开始</span>{examples.map(q => <button key={q} onClick={() => onSend(q, null)}>{q}<span>↗</span></button>)}</div><span className="welcome-note">统一查询订单、商品与经营指标</span></div>}
      {session.messages.map(m => <Message key={m.id} message={m} questions={questions} feedback={feedbacks.find(f => f.messageId === m.id)} onOpen={onOpen} onSend={onSend} onEvidence={onEvidence} onFeedback={onFeedback} onToast={onToast} />)}
    </div>
    <div className="composer-area"><div className="quick-questions"><span className="quick-label">快捷入口</span>{shortcuts.map(({ label, question, Icon }) => <button key={label} className="question-button" onClick={() => { onSend(question, null); input.current?.focus(); }}><Icon size={14} />{label}</button>)}</div><form className="composer" onSubmit={e => { e.preventDefault(); submit(); }}><label className="sr-only" htmlFor="message-input">输入订单号、商品编码或分析问题</label><textarea id="message-input" ref={input} rows={1} maxLength={7900} value={session.draft} onChange={e => onDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); } }} placeholder="输入订单号、商品编码，或问：本月华东毛利率为什么下降？" /><div className="composer-bottom"><span className="composer-capability"><span />订单、商品与经营分析 · 共用数据</span><div className="send-controls"><span className="keyboard-hint">Enter 发送 · Shift + Enter 换行</span><button className="send-button" type="submit" disabled={!session.draft.trim()} aria-label="发送消息"><ArrowUp size={19} /></button></div></div></form></div>
  </section>;
}
