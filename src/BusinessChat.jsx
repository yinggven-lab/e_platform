import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  BarChart3,
  Check,
  Copy,
  Package,
  Plus,
  RefreshCw,
  Sparkles,
  Truck,
  UserRound,
  Workflow,
} from "lucide-react";
import OrderCard from "./OrderCard";
const loadAnswer=()=>import('./ask/AnswerCard.jsx');
const AnswerCard=lazy(loadAnswer);
import { answerBody, copyableAnswer } from "./ask/answer-display.js";
import Feedback from './ask/Feedback.jsx';
import ReplyActions from './agent/ReplyActions.jsx';
import {demoQuestions} from '../shared/demo-questions.js';
import {AS_OF} from '../shared/dates.js';
import {acknowledgeDisplay,awaitsDisplay} from './agent/delivery.js';
import OrchestrationPanel,{PanelToggle,questionTurns,useCompactOrchestration} from './agent/OrchestrationPanel.jsx';

function ReplyText({ content }) {
  return <div className="business-conclusion">{content.split(/\n\n+/).map((paragraph, index) => {
    const lines = paragraph.split('\n');
    if (lines.every(line => line.startsWith('• '))) {
      return <ul key={index}>{lines.map((line, i) => <li key={i}>{line.slice(2)}</li>)}</ul>;
    }
    return <p key={index}>{paragraph}</p>;
  })}</div>;
}

function ExampleSwitcher({examples,previousQuestion,busy,onAsk}) {
  const [offset,setOffset]=useState(0);
  const start=examples.findIndex(example=>example.question===previousQuestion)+1;
  const example=examples[(start+offset)%examples.length];
  return <div className="example-switcher" role="group" aria-label="示例问题">
    <div className="example-pick" aria-live="polite" aria-atomic="true">
      <button type="button" disabled={busy} onClick={()=>onAsk(example.question,null)}>
        <small>{example.label}</small><span>{example.question}</span><span aria-hidden="true">↗</span>
      </button>
    </div>
    {examples.length>1&&<button type="button" className="example-next" onClick={()=>setOffset(n=>(n+1)%examples.length)}>
      <RefreshCw size={13} aria-hidden="true"/>换个问题
    </button>}
  </div>;
}

// Older saved conversations keep their analysis under message.analysis.
function messageAnswer(message) {
  if (message.answer || !message.analysis) return message.answer;
  const { asOf, context, links, suggestions, evidence = [] } = message.analysis;
  return { kind:'analysis', asOf, context, operation:{ asOf, links }, suggestions,
    details:evidence.length ? [{ label:'查询记录', evidence:evidence.map((e,i) => ({id:String(i),text:e.label + '：' + e.value})) }] : [],
  };
}

function Message({ message, onOpen, onAsk, busy, active, onInspect, inspected, sessionId, onRetry }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const timer = useRef();
  const bubbleRef = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const assistant = message.role === "assistant";
  const answer = messageAnswer(message);
  const content = assistant ? answerBody({ ...message, answer }) : message.content;
  useEffect(()=>{
    if(!active || !awaitsDisplay(message.runId) || message.kind || !(content||message.cards?.length))return;
    const visible=()=>{if(document.visibilityState==='visible')void acknowledgeDisplay(message.runId);};
    visible();document.addEventListener('visibilitychange',visible);
    return ()=>document.removeEventListener('visibilitychange',visible);
  },[active,message.runId,message.kind,message.cards,content]);
  if (assistant && message.streaming && !message.content && !message.answer && !message.cards?.length && !message.analysis) return null;
  return (
    <article
      className={`message ${assistant ? "assistant" : "user"}`}
      aria-label={assistant ? "助手回复" : "你的消息"}
      data-message-id={message.id}
    >
      <span
        className={assistant ? "assistant-mark message-avatar" : "user-avatar"}
      >
        {assistant ? <Sparkles size={19} /> : <UserRound size={18} />}
      </span>
      <div className="message-body">
        <div className="message-meta">
          <span>{assistant ? "知营" : "你"}</span>
          <time>
            {message.createdAt
              ? new Date(message.createdAt).toLocaleString("zh-CN", {
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : ""}
          </time>
          {!assistant&&onInspect&&<button type="button" className={'orch-inspect'+(inspected?' selected':'')} onClick={onInspect}
            aria-label="查看这轮编排" aria-pressed={inspected} title="查看这轮编排"><Workflow size={13}/><span>编排</span></button>}
        </div>
        <div className="message-bubble" ref={bubbleRef}>
          {content && (assistant ? <ReplyText content={content}/> : <p>{content}</p>)}
          {message.source === 'ask' && !message.answer && message.streaming && <div className="ask-skeleton"><span /><span /><span /></div>}
          {message.cards?.map((card) => (
            <OrderCard key={card.orderNo} card={card} />
          ))}
          {answer && <Suspense fallback={<p role="status">正在显示查询明细…</p>}><AnswerCard answer={answer} onAsk={onAsk} onOpen={onOpen} disabled={busy}/></Suspense>}
          {assistant&&message.runId&&answer?.actions?.length>0&&<ReplyActions sessionId={sessionId} runId={message.runId} actions={answer.actions} busy={busy} onRetry={onRetry}/>}
        </div>
        {assistant && !message.kind && !message.streaming && (content || message.cards?.length > 0) && (
          <div className="message-tools" role="group" aria-label="回复操作">
            <button type="button"
              className="reply-icon"
              onClick={async () => {
                try {
                  setCopyError('');
                  await navigator.clipboard.writeText(copyableAnswer({ ...message, content, answer }) || bubbleRef.current.innerText);
                  setCopied(true);
                  clearTimeout(timer.current);
                  timer.current = setTimeout(() => setCopied(false), 1500);
                } catch {
                  setCopied(false);
                  setCopyError('复制失败，请重新点击复制。');
                }
              }}
              aria-label={copied ? '已复制' : '复制回复'}
              title={copied ? '已复制' : '复制回复'}
            >
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </button>
            {(message.runId || answer?.requestId) &&
              <Feedback key={message.runId||answer.requestId} runId={message.runId} requestId={answer?.requestId}/>}
            {copied && <span className="sr-only" role="status">已复制回复</span>}
            {copyError && <span className="reply-action-error" role="alert">{copyError}</span>}
          </div>
        )}
      </div>
    </article>
  );
}
export default function BusinessChat({ chat, active, onOpen }) {
  const { active: session, send, choose } = chat;
  const busy=session.busy||!chat.ready;
  // Download charts alongside the query, instead of blocking the first screen.
  useEffect(()=>{if(session.busy)void loadAnswer();},[session.busy]);
  // The durable answer is already saved if the visitor reloads mid-replay.
  const replayRun=session.busy&&chat.activeStream?.playing?chat.activeStream.view.id:null;
  const compactView=useCompactOrchestration(),[panelPreference,setPanelPreference]=useState(null),[selection,setSelection]=useState(null);
  const turns=useMemo(()=>questionTurns(session.messages),[session.messages]);
  const latest=turns.at(-1);
  const selected=(selection?.latest===latest?.id&&turns.find(t=>t.id===selection?.id))||latest;
  const showPanel=panelPreference??!compactView;
  const openButton=useRef(null);
  function closePanel(){setPanelPreference(false);requestAnimationFrame(()=>openButton.current?.focus());}
  function inspect(id){setSelection({latest:latest?.id,id});setPanelPreference(true);}
  const coze=session.workspace==='coze';
  const examples = coze
    ? [{label:'订单进度',question:'查询订单 HRXC994885983 的发货进度'}, {label:'商品供给',question:'查询商品 0104139900 的供给情况'}]
    : Object.values(demoQuestions);
  const previousExample=turns.findLast(turn=>examples.some(example=>example.question===turn.question));
  const listRef = useRef(),
    inputRef = useRef();
  useEffect(() => {
    if (active && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
      const last = session.messages.at(-1);
      if (!session.busy && (last?.source === 'agent' || last?.source === 'ask' && last.answer)) {
        const node = listRef.current.querySelector(`[data-message-id="${last.id}"]`);
        if (node && node.offsetHeight > listRef.current.clientHeight - 30) listRef.current.scrollTop += node.getBoundingClientRect().top - listRef.current.getBoundingClientRect().top - 14;
      }
    }
  }, [active, session.id, session.messages, session.busy]);
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active, session.id]);
  const placeholder = coze?'输入订单号或商品编码，查询 Coze 工作流中的数据':'输入订单号、商品编码，或问：上月华东销售额是多少？';
  const ask = (q, context) => send(q, { context });
  return (
    <section className="chat-panel ask-workspace orch-workspace" aria-label="统一业务与分析对话">
      <div className="orch-chat-column">
      <div className="chat-heading">
        <div className="chat-heading-title">
          <Sparkles size={18} />
          <span>{session.title}</span>
        </div>
        <div className="orch-heading-actions"><button className="new-chat-button" onClick={chat.create}>
          <Plus size={14} />
          新对话
        </button>
          {(!showPanel||compactView)&&<PanelToggle open={false} buttonRef={openButton} onClick={()=>setPanelPreference(true)}/>}
        </div>
      </div>
      <div
        className="message-list"
        ref={listRef}
        role="log"
        aria-label="聊天记录"
        aria-live="polite"
        aria-relevant="additions"
        tabIndex={0}
      >
        {!session.messages.length && (
          <div className="chat-welcome">
            <span className="welcome-spark">
              <Sparkles size={30} />
            </span>
            <h2>{coze?'用 Coze 查询订单和商品':'把业务问题，变成有依据的答案'}</h2>
            <p>{coze?'查看订单进度、商品库存和预计来货。这里使用 Coze 工作流自己的数据。':'说清你想看的数据，结论、明细和统计口径一起交给你。'}</p>
            <div className={'welcome-options'+(coze?' coze-options':'')}>
              <button disabled={busy} onClick={() => choose("demo-order")}>
                <Truck size={20} />
                <strong>订单查询</strong>
                <span>{coze?'按订单号查看履约进度':'与看板、问数共用一套数据'}</span>
              </button>
              <button disabled={busy} onClick={() => choose("product-supply")}>
                <Package size={20} />
                <strong>商品与供给</strong>
                <span>{coze?'按商品编码查看供给情况':'库存、占用和确认来货共用事实'}</span>
              </button>
              {!coze && <button
                disabled={busy}
                onClick={() => ask("有什么值得我关注的经营问题", null)}
              >
                <BarChart3 size={20} />
                <strong>经营分析</strong>
                <span>先看异常，再查原因</span>
              </button>}
            </div>
            {examples.length > 0 && <div className="ask-examples">
              <span>从一个问题开始</span>
              {examples.map(({label,question}) => <button key={question} disabled={busy} onClick={() => ask(question, null)}>
                <small>{label}</small><strong>{question}</strong><span aria-hidden="true">↗</span>
              </button>)}
            </div>}
            <span className="welcome-note">
              {coze?'与本机工作区分别保存对话':'虚构经营数据 · 数据截至 '+AS_OF}
            </span>
          </div>
        )}
        {session.messages.filter(m=>!(replayRun&&m.role==='assistant'&&m.runId===replayRun)).map((message) => (
          <Message
            key={message.id}
            message={message}
            sessionId={session.id}
            onRetry={chat.retry}
            active={active}
            onOpen={onOpen}
            onAsk={ask}
            onInspect={message.role==='user'?()=>inspect(message.id):undefined}
            inspected={showPanel&&selected?.id===message.id}
            busy={busy}
          />
        ))}
        {session.busy && (
          <div className="message assistant typing-message">
            <span className="assistant-mark message-avatar">
              <Sparkles size={19} />
            </span>
            <div className="typing-bubble" role="status">
              <span className="typing-dots">
                <i />
                <i />
                <i />
              </span>
              正在查询…
            </div>
          </div>
        )}
      </div>
      <div className="composer-area">
        {(!coze||!session.messages.length)&&<div className="quick-questions">
          <span className="quick-label">快捷入口</span>
          {[
            { id: "demo-order", text: "订单查询", Icon: Truck },
            { id: "product-supply", text: "商品与供给", Icon: Package },
            { id: "analysis", text: "经营分析", Icon: BarChart3 },
          ].filter(item=>!coze||item.id!=='analysis').map(({ id, text, Icon }) => (
            <button
              key={id}
              className="question-button"
              disabled={busy}
              onClick={() => {
                choose(id);
                inputRef.current?.focus();
              }}
            >
              <Icon size={14} />
              {text}
            </button>
          ))}
        </div>}
        {!coze&&turns.length>0&&examples.length>0&&<ExampleSwitcher key={previousExample?.id||session.id}
          examples={examples} previousQuestion={previousExample?.question} busy={busy} onAsk={ask}/>}
        {coze&&<div className="analysis-scope">数据来源：Coze 云端工作流</div>}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(session.draft);
          }}
        >
          <label className="sr-only" htmlFor="message-input">
              {coze?'输入订单号、商品编码或补充条件':'输入订单号、商品编码或分析问题'}
          </label>
          <textarea
            id="message-input"
            ref={inputRef}
            value={session.draft}
            onChange={(e) => chat.draft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                send(session.draft);
              }
            }}
            placeholder={placeholder}
            maxLength={7900}
            rows={1}
          />
          <div className="composer-bottom">
            <span className="composer-capability">
              <span />
              {coze?'Coze 订单与商品查询':'订单、商品与经营分析 · 共用数据'}
            </span>
            <div className="send-controls">
              <span className="keyboard-hint">
                Enter 发送 · Shift + Enter 换行
              </span>
              <button
                type="submit"
                className="send-button"
                disabled={!session.draft.trim() || busy}
                aria-label="发送消息"
              >
                <ArrowUp size={20} />
              </button>
            </div>
          </div>
        </form>
      </div>
      </div>
      {showPanel&&active&&<OrchestrationPanel compactView={compactView} onClose={closePanel} turn={selected} latest={selected?.id===latest?.id}
        onLatest={()=>setSelection(null)} sessionId={session.id} stream={chat.activeStream} busy={session.busy}/>}
    </section>
  );
}
