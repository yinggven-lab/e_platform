import {Link,useSearchParams} from 'react-router';
import {Activity,CircleX,Clock,CircleCheck,ChevronRight,Search,Inbox} from 'lucide-react';
import {recordStatuses,recordTags,sourceLabels} from '../../shared/eval-records.js';
import {suiteLabels} from '../../shared/eval-suite.js';
import {dateText,useResource} from './api.js';
import {LoadError} from './Admin.jsx';
import {RecordSource,RecordStatus} from './RecordScores.jsx';
import {AdminActions} from './AdminLayout.jsx';
import SampleAccuracy from './SampleAccuracy.jsx';

function Overview({summary,status,select}){
  const count=v=>v==null?'—':v.toLocaleString('zh-CN');
  const by=summary?.byStatus,quality=summary?.quality,base=quality?quality.passed+quality.failed:0;
  const qualityLabel=quality?.scope==='conversation'?'已判定对话':'当前版本'+(suiteLabels[quality?.scope]||'正式回归');
  const cards=[
    {label:'未通过',value:count(by?.FAIL),hint:'已确认的产品问题',icon:CircleX,filter:'FAIL'},
    {label:'待复核',value:count(by?.REVIEW),hint:'还需人工判断',icon:Clock,filter:'REVIEW'},
  ];
  return <div className="ev-metrics" aria-label="评测概况"><div className="ev-metric ev-metric-all">
    <span>评测数量<Activity size={16}/></span><strong>{count(summary?.evaluationCount)}</strong><small>已执行的用例次数 · 不含真实会话</small>
  </div>{cards.map(({label,value,hint,icon:Icon,filter})=>
    <button key={label} className={'ev-metric ev-metric-'+(filter||'all')} aria-pressed={status===filter} onClick={()=>select(filter)}>
      <span>{label}<Icon size={16}/></span><strong>{value}</strong><small>{hint}</small></button>)}
    <div className="ev-metric ev-metric-PASS">
      <span>{qualityLabel}通过率<CircleCheck size={16}/></span>
      <strong>{base?(100*quality.passed/base).toFixed(1).replace(/\.0$/,'')+'%':'—'}</strong>
      <small>{quality?quality.passed+' 通过 / '+base+' 已判定':'只统计已判定的回答'}</small>
    </div></div>;
}
function RecordCard({row,to}){
  const tags=recordTags(row);
  const issues=row.blockingItems||[];
  const problem=issues.length
    ? '必答项未通过 · '+issues.map(item=>'第 '+item.turn+' 轮「'+item.title+'」').join('、')
    : row.reason;
  return <article className={'ev-card ev-row-'+row.status}>
    <div className="ev-card-top"><div className="ev-badges"><RecordStatus status={row.status}/><RecordSource source={row.source}/>
      {tags.map(tag=><span className="ev-scene-tag" key={tag}>{tag}</span>)}
      {row.vote==='down'&&<span className="ev-feedback-tag">用户点踩</span>}</div><time>{dateText(row.at)}</time></div>
    <div className="ev-card-heading"><h3><Link to={to}>{row.question}</Link></h3>
      <Link className="ev-view" to={to} aria-label={'查看：'+row.question}>查看<ChevronRight size={14}/></Link></div>
    {['FAIL','ERROR','REVIEW'].includes(row.status)&&problem&&<p className="ev-reason">{problem}</p>}
  </article>;
}
export default function EvalWorkbench(){
  const [params,setParams]=useSearchParams();
  const source=params.get('source')||'',status=params.get('status')||'',q=params.get('q')||'';
  const suite=params.get('suite')||'';
  const query=new URLSearchParams([...params].filter(([k])=>['source','suite','status','q','page'].includes(k)));
  const {data,error,reload}=useResource('/api/eval/records?'+query);
  function update(key,value){
    const next=new URLSearchParams(query);if(key!=='page')next.delete('page');
    if(value)next.set(key,value);else next.delete(key);
    if(key==='source')next.delete('suite');
    if(key==='suite'&&value)next.set('source','evaluation');
    setParams(next);
  }
  const clear=()=>setParams({});
  return <div className="ev-board">
    <Overview summary={data?.summary} status={status} select={value=>update('status',value)}/>
    <SampleAccuracy key={suite+source} data={data?.summary?.accuracy}/>
    <AdminActions label="问答记录操作"><button onClick={reload}>刷新</button></AdminActions>
    <section className="ev-feed"><div className="ev-feed-header"><div className="ev-feed-title"><h2>问答记录 <span>{data?data.total.toLocaleString('zh-CN'):'—'}</span></h2><small>未通过优先</small></div></div>
      <div className="ev-toolbar"><div className="ev-source-tabs" aria-label="按来源筛选">{[['','全部来源'],...Object.entries(sourceLabels)].map(([k,v])=>
        <button key={v} aria-pressed={source===k} onClick={()=>update('source',k)}>{v} <b>{data?(k?data.summary.bySource[k]:Object.values(data.summary.bySource).reduce((a,b)=>a+b,0)):'—'}</b></button>)}</div>
        <div className="ev-filter-row">{source!=='conversation'&&<label><span className="ev-sr">评测范围</span>
          <select aria-label="评测范围" value={suite} onChange={e=>update('suite',e.target.value)}><option value="">全部评测范围</option>
            {Object.entries(suiteLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
          <label><span className="ev-sr">筛选评测结果</span>
          <select aria-label="筛选评测结果" value={status} onChange={e=>update('status',e.target.value)}><option value="">全部结果</option>
            {Object.entries(recordStatuses).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          <form key={q} onSubmit={e=>{e.preventDefault();update('q',new FormData(e.currentTarget).get('query').trim());}} className="ev-search"><Search size={15}/>
            <input name="query" aria-label="搜索记录" type="search" placeholder="搜索问题、场景或用例" defaultValue={q} maxLength={250}/>
            <button type="submit">搜索</button></form>
          {(source||status||q)&&<button className="ev-clear" onClick={clear}>清除筛选</button>}
        </div></div>
      {error?<LoadError error={error} reload={reload}/>:!data?<p className="admin-empty" role="status">正在读取问答记录…</p>:
        !data.items.length?<div className="ev-empty"><Inbox size={24}/><h3>没有符合条件的记录</h3><p>可以换个关键词，或查看全部来源。</p>
          <button onClick={clear}>查看全部记录</button></div>:<>
          <div className="ev-records">{data.items.map(row=>{
            const next=new URLSearchParams(query);next.set('record',row.id);
            return <RecordCard key={row.id} row={row} to={'?'+next}/>;
          })}</div><div className="ev-pager"><span>第 {data.page} / {data.pages} 页 · 共 {data.total} 条</span>
            <button disabled={data.page<=1} onClick={()=>update('page',String(data.page-1))}>上一页</button>
            <button disabled={data.page>=data.pages} onClick={()=>update('page',String(data.page+1))}>下一页</button></div></>}
    </section></div>;
}
