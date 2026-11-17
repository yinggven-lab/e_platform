import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {AlertCircle,ChevronDown,Clock3,GitBranch,Layers3,ListChecks,PanelRightClose,PanelRightOpen,ScanLine,ShieldCheck,Waypoints,Workflow,Wrench} from 'lucide-react';
import {useResource} from '../admin/api.js';
import {runNoticeText} from '../../shared/run-notices.js';
import './orchestration.css';

const compact=typeof window==='undefined'?null:window.matchMedia('(max-width: 980px)');
const subscribe=cb=>{compact.addEventListener('change',cb);return ()=>compact.removeEventListener('change',cb);};
export const useCompactOrchestration=()=>useSyncExternalStore(subscribe,()=>compact.matches,()=>false);

export function questionTurns(messages){
  const turns=[];
  for(const m of messages){
    if(m.role==='user')turns.push({id:m.id,question:m.content,runId:m.runId,connectionNotice:m.connectionNotice});
    else if(m.runId&&turns.length&&!turns.at(-1).runId)turns.at(-1).runId=m.runId;
  }
  return turns;
}
const statuses={RUNNING:'进行中',SUCCESS:'已完成',PARTIAL:'部分完成',NEEDS_INPUT:'待补充',EMPTY:'查询为空',NO_DATA:'无可用数据',DEGRADED:'未完整回答',ERROR:'运行失败',HANDOFF:'已转人工'};
const kinds={route:[GitBranch,'路由'],planner:[Layers3,'Planner'],tool:[Wrench,'Tool'],skill:[Waypoints,'Skill'],workflow:[ListChecks,'流程'],publish:[ShieldCheck,'发布'],check:[ScanLine,'检查'],outcome:[AlertCircle,'任务']};
const states={running:'进行中',done:'已完成',failed:'失败',limited:'未完整执行',stopped:'已中断'};
const duration=ms=>ms==null?'':ms<1?'<1 ms':ms<1000?Math.round(ms)+' ms':ms<60000?Number((ms/1000).toFixed(1))+' 秒':Math.floor(ms/60000)+' 分 '+Math.floor(ms%60000/1000)+' 秒';
const since=(at,now)=>at&&Number.isFinite(Date.parse(at))?Math.max(0,now-Date.parse(at)):null;

export function PanelToggle({open,onClick,buttonRef}){
  const Icon=open?PanelRightClose:PanelRightOpen,label=open?'收起编排侧栏':'展开编排侧栏';
  return <button ref={buttonRef} type="button" className="orch-toggle" aria-label={label} title={label} aria-expanded={open} aria-controls="chat-orchestration" onClick={onClick}><Icon size={16}/></button>;
}

function ReplayTime({replay,measured}){
  const [tick,setTick]=useState(()=>performance.now());
  useEffect(()=>{
    const id=setInterval(()=>setTick(performance.now()),100);
    return ()=>clearInterval(id);
  },[]);
  const elapsed=Math.min(replay.span??Infinity,Math.max(0,tick-replay.start));
  const seconds=ms=>(ms/1000).toFixed(1);
  return <span title={measured==null?'本节点的演示用时':'本步实测耗时：'+duration(measured)}>
    演示 {seconds(elapsed)}{replay.span!=null&&' / '+seconds(replay.span)} 秒</span>;
}

function Timeline({view,now,interrupted}){
  const [expanded,setExpanded]=useState(null);
  return <ol className="orch-timeline" aria-label="本轮业务步骤">{view.nodes.map((n,i)=>{
    const [Icon,label]=kinds[n.kind],open=expanded===n.id,current=n.state==='running';
    const elapsed=current&&now!=null?(n.durationMs||0)+(since(n.startedAt,now)||0):n.durationMs;
    const stateText=current&&interrupted?'中断前进行中':states[n.state];
    const detail=n.note||(n.capability?'本轮实际调用的'+(n.kind==='tool'?'工具。':'业务 Skill。'):n.kind==='route'?(n.destination?'处理路径：'+n.destination:'正在判断这轮问题的处理方式。'):'本轮实际执行的业务步骤。');
    return <li key={n.id} className={'orch-step '+n.state+' orch-'+n.kind}>
      {n.group&&view.nodes[i-1]?.group!==n.group&&<div className="orch-group">{n.group}</div>}
      <button type="button" className="orch-step-button" onClick={()=>setExpanded(open?null:n.id)} aria-expanded={open} aria-label={n.title+'，'+stateText+'，'+(open?'收起':'展开详情')}>
        <span className="orch-marker"><Icon size={14} aria-hidden="true"/></span>
        <span className="orch-step-body"><strong>{n.title}</strong>
          {n.destination&&<span className="orch-destination">{n.destination}</span>}
          {n.sections?.length>0&&<span className="orch-source-preview">{n.sections[0]}{n.sections.length>1&&' 等 '+n.sections.length+' 段'}</span>}
          <span className="orch-step-meta"><span className="orch-kind">{label}</span>
            {n.replay&&!interrupted?<ReplayTime replay={n.replay} measured={n.durationMs}/>:elapsed!=null&&<span title="本步实测耗时">{duration(elapsed)}</span>}
            {['running','failed','stopped'].includes(n.state)&&<b>{stateText}</b>}
          </span></span>
        <ChevronDown className="orch-chevron" size={13} aria-hidden="true"/>
      </button>
      {open?<div className="orch-detail"><p>{detail}</p>{n.sections?.length>0&&<ul>{n.sections.map(label=><li key={label}>{label}</li>)}</ul>}{n.capability&&<code>{n.capability}</code>}
        <button type="button" onClick={()=>setExpanded(null)}>收起</button></div>
        :n.state==='failed'&&<p className="orch-inline-error">{detail}</p>}
    </li>;
  })}</ol>;
}

function Contents({turn,sessionId,stream,busy,latest,onLatest}){
  const working=busy&&stream?.turnId===turn?.id;
  const path=turn?.runId&&!working?'/api/conversations/'+encodeURIComponent(sessionId)+'/runs/'+encodeURIComponent(turn.runId)+'/orchestration':null;
  const {data,error,reload}=useResource(path);
  const view=data?.id&&data.id===turn?.runId?data:stream?.turnId===turn?.id?stream?.view:null;
  const [tick,setNow]=useState(Date.now);
  const interruption=stream?.turnId===turn?.id&&stream?.interruption||runNoticeText[turn?.connectionNotice];
  const lost=view?.status==='RUNNING'&&!working&&!!interruption;
  const playing=working&&stream?.playing;
  const now=playing?null:lost?(stream?.turnId===turn?.id?stream.interruptedAt:null):Math.max(tick,stream?.receivedAt||0);
  useEffect(()=>{
    if(view?.status!=='RUNNING'||lost||playing)return;
    const timer=setInterval(()=>setNow(Date.now()),350);
    return ()=>clearInterval(timer);
  },[view?.status,lost,playing]);
  useEffect(()=>{
    if(!path||error||data?.status!=='RUNNING')return;
    const id=setTimeout(reload,1800);return ()=>clearTimeout(id);
  },[path,data,error,reload]);
  const empty=(title,text,action)=><div className="orch-empty"><span><Workflow size={23}/></span><strong>{title}</strong><p>{text}</p>{action}</div>;
  if(!turn)return empty('等待提问','发送问题后，可以在这里看到处理路径和每一步的耗时。');
  const history=!latest&&<div className="orch-history"><span>正在看之前的提问</span><button type="button" onClick={onLatest}>回到最新一轮</button></div>;
  if(error)return <>{history}{empty('无法读取这轮编排',error,<button type="button" onClick={reload}>重新读取</button>)}</>;
  if(!view){
    return <>{history}{empty(working?'正在接收问题':interruption?'连接中断':path?'正在读取编排':'没有运行记录',
      working?'收到第一个步骤后会自动显示。':interruption||(!path?'这条提问没有可查看的运行记录。':''))}</>;
  }
  const running=view.status==='RUNNING',failed=view.nodes.find(n=>n.state==='failed');
  const current=view.nodes.findLast(n=>n.state==='running');
  const top=lost?'连接中断':playing?'演示回放中':statuses[view.status]||'已结束';
  const total=running?(now==null?null:since(view.startedAt,now)):view.durationMs;
  const calls=[['tool','Tool'],['skill','Skill']].flatMap(([kind,label])=>{
    const count=view.nodes.filter(n=>n.kind===kind).length;return count?[label+' '+count+' 次']:[];
  }).join(' · ');
  const outcome=({NEEDS_INPUT:'等你补充查询条件。',EMPTY:'未查询到符合条件的记录。',NO_DATA:'查询范围内缺少数据。',PARTIAL:'部分任务已完成，其他任务见下方。'})[view.status];
  return <>{history}<div className="orch-summary">
    <div><span className={'orch-status '+(lost||view.status==='ERROR'?'error':running?'active':['NEEDS_INPUT','DEGRADED','PARTIAL','NO_DATA'].includes(view.status)?'limited':'complete')}><i/>{top}</span>
      {total!=null&&<span className="orch-elapsed"><Clock3 size={12}/>{duration(total)}</span>}</div>
    <p role="status">{lost?'显示中断前最后收到的步骤。':running&&current?'当前步骤：'+current.title:failed?'卡在：'+failed.title:running?'正在衔接下一步':outcome||calls||view.route||'本轮处理记录'}</p>
    {!latest&&<small>{turn.question}</small>}
  </div>
  {view.nodes.length?<Timeline view={view} now={now} interrupted={lost}/>:!running&&empty('没有步骤明细','这次运行没有留下可展示的业务步骤。')}
  </>;
}

export default function OrchestrationPanel({compactView,onClose,...props}){
  const dialog=useRef(null);
  useEffect(()=>{
    if(!compactView)return;
    const el=dialog.current;el.showModal();return ()=>el.close();
  },[compactView]);
  const body=<><header className="orch-heading"><h2><Workflow size={17}/>本次编排</h2><PanelToggle open onClick={onClose}/></header>
    <div className="orch-scroll"><Contents key={props.turn?.id||'empty'} {...props}/></div></>;
  return compactView?<dialog ref={dialog} id="chat-orchestration" className="orch-panel orch-drawer" aria-label="本次编排"
    onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===e.currentTarget&&e.clientX<e.currentTarget.getBoundingClientRect().left)onClose();}}>{body}</dialog>
    :<aside id="chat-orchestration" className="orch-panel" aria-label="本次编排">{body}</aside>;
}
