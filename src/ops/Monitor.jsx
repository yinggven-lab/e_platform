import {useEffect,useState} from 'react';
import {Info, X} from 'lucide-react';
import {AdminActions} from '../admin/AdminLayout.jsx';
import {LoadError} from '../admin/Admin.jsx';
import {dateText,useResource} from '../admin/api.js';
import {statusLabel} from '../agent/Trace.jsx';
import RunDialog from '../agent/RunDialog.jsx';
import {workspaceLabel} from '../hosted.js';
import {requestLabels} from '../../shared/query-outcomes.js';

const riskLabel={high:'高风险',medium:'中风险',low:'低风险',unknown:'未知'};
const pct=n=>n==null?'—':Number(n.toFixed(2))+'%';
const elapsed=n=>n==null?'—':(n/1000).toFixed(2)+' 秒';
const resultStatuses=['RUNNING','SUCCESS','PARTIAL','NEEDS_INPUT','DEGRADED','ERROR','HANDOFF'];
function Indicators({summary:s,observed:o}){
  const metrics=[
    ['运行成功率',{count:s.successes,total:s.finished,percent:s.successRate},'次运行','成功结束的运行占全部已结束运行的比例。'],
    ['SQL 执行成功率',o.sql,'次执行','按经营库实际执行的查询计数，正常返回零行也算成功。'],
    ['会话完成率',o.completion,'次问询','同一业务问题的多轮澄清合计一次。所有部分均已答复、页面确认收到，即为完成；答完离开也算完成。闲聊和纯安全回应不计入。'],
    ['交付中断率',o.interruption,'次交付','超时、断连、服务重启或异常导致回答未送达，计为中断。主动取消和未确认送达单独记录。'],
    ['澄清流失率',o.clarification,'次澄清','用户收到澄清后，30 分钟内没有继续这项问询。只统计观察期已满的澄清问询。'],
  ];
  return <section className="monitor-indicators" aria-label="运行指标">
    <div className="monitor-summary">
      <dl>{[['运行总数',s.total+' 次'],['平均耗时',elapsed(s.avgDurationMs)],['人工接管率',pct(s.handoffRate)]].map(([name,value])=>
        <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <button type="button" className="monitor-info" popoverTarget="monitor-help" aria-label="查看统计说明" title="查看统计说明"><Info size={16}/></button>
    </div>
    <dl className="monitor-rates">{metrics.map(([label,m,unit])=><div key={label}>
      <dt>{label}</dt><dd><strong>{pct(m.percent)}</strong><small>{m.total?m.count+' / '+m.total+' '+unit:'暂无样本'}</small></dd>
    </div>)}</dl>
    <aside id="monitor-help" className="monitor-help" popover="auto" aria-labelledby="monitor-help-title">
      <header><h2 id="monitor-help-title">统计说明</h2><button type="button" className="monitor-info" popoverTarget="monitor-help" popoverTargetAction="hide" aria-label="关闭说明"><X size={16}/></button></header>
      <dl>{metrics.map(([label,,,description])=><div key={label}><dt>{label}</dt><dd>{description}</dd></div>)}</dl>
      <p>日期按运行或问询开始时间筛选。新增指标从启用采集时开始统计。</p>
      <p>已送达 {o.deliveries.displayed} · 超时 {o.deliveries.timeout} · 断连 {o.deliveries.disconnected} · 服务重启 {o.deliveries.restarted} · 服务异常 {o.deliveries.serverError} · 主动取消 {o.deliveries.cancelled} · 未确认送达 {o.deliveries.unknown}</p>
    </aside>
  </section>;
}

export default function Monitor(){
  const [page,setPage]=useState(1),[range,setRange]=useState({start:'',end:''});
  const [status,setStatus]=useState(''),[runId,setRunId]=useState(null);
  const query=new URLSearchParams({...range,page:String(page),status});
  const r=useResource('/api/ops/monitor?'+query);
  const reload=r.reload;
  useEffect(()=>{
    const refresh=setInterval(()=>{if(document.visibilityState==='visible')reload();},60000);
    return ()=>clearInterval(refresh);
  },[reload]);
  const change=(key,value)=>{setPage(1);setRange({...range,[key]:value});};
  const data=r.data,s=data?.summary,o=data?.observed;
  return <div className="ops-monitor">
    <section className="monitor-period" aria-label="监测日期">
      <label>开始日期<input type="date" value={range.start} max={range.end||undefined} onChange={e=>change('start',e.target.value)}/></label>
      <label>结束日期<input type="date" value={range.end} min={range.start||undefined} onChange={e=>change('end',e.target.value)}/></label>
      <button onClick={r.reload}>刷新</button>
    </section>
    {r.error?<LoadError error={r.error} reload={r.reload}/>:!s?<p role="status">正在读取运行监测…</p>:<div className="monitor-sheet">
      <Indicators summary={s} observed={o}/>
      <section className="monitor-section">
        <div className="admin-section-title"><h2>问询记录</h2><select aria-label="筛选问询结果" value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}>
          <option value="">全部结果</option><option value="pending-support">待处理申请</option>{resultStatuses.map(value=><option key={value} value={value}>{statusLabel(value)}</option>)}</select></div>
        {data.runs.length?<div className="ops-scroll"><table className="admin-table"><thead><tr>{['问题 / 时间','结果','风险','耗时','操作'].map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>{data.runs.map(v=><tr key={v.id}>
            <td><button type="button" className="monitor-open" aria-haspopup="dialog" onClick={()=>setRunId(v.id)}>{v.question}</button><small>{dateText(v.createdAt)} · {workspaceLabel(v.workspace)}</small></td>
            <td>{statusLabel(v.status)}{v.supportKind&&<small>{requestLabels[v.supportKind]} · {v.handoff?'已接手':'待处理'}</small>}{v.handoff&&!v.supportKind&&<small>人工接管</small>}</td><td>{riskLabel[v.riskLevel]||v.riskLevel||'未知'}</td><td>{elapsed(v.durationMs)}</td>
            <td><button type="button" onClick={()=>setRunId(v.id)} aria-haspopup="dialog">查看</button></td></tr>)}</tbody></table></div>:<p className="admin-muted">当前筛选下没有记录。</p>}
      </section>
      <div className="monitor-section monitor-diagnostics">
        <section><h2>失败步骤</h2>{data.failedSteps.length?<ul className="ops-items">{data.failedSteps.map(v=><li key={v.type+v.name}><span>{v.name} <small>{v.count} 次</small></span><button type="button" className="monitor-open" aria-haspopup="dialog" onClick={()=>setRunId(v.runId)}>查看</button></li>)}</ul>:<p className="admin-muted">此期间没有失败步骤。</p>}</section>
        <section><h2>风险等级分布</h2>{data.riskDistribution.length?<ul className="ops-items">{data.riskDistribution.map(v=><li key={v.level}><span>{riskLabel[v.level]||v.level}</span><strong>{v.count} 次</strong></li>)}</ul>:<p className="admin-muted">此期间没有风险记录。</p>}</section>
      </div>
      <AdminActions label="运营监测翻页"><button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button><span>第 {page} 页 · {data.total} 条</span><button disabled={page*data.pageSize>=data.total} onClick={()=>setPage(page+1)}>下一页</button></AdminActions>
    </div>}
    {runId&&<RunDialog key={runId} id={runId} onClose={()=>{setRunId(null);reload();}}/>}
  </div>;
}
