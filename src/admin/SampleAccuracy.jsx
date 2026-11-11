import {useState} from 'react';
import {Link} from 'react-router';
import {ChevronDown} from 'lucide-react';
import {suiteLabels} from '../../shared/eval-suite.js';

const metrics = {
  route:{title:'路由准确率',definition:'逐轮比较人工标注的预期路由和运行中实际进入的流程。准确率 = 路由正确轮数 ÷ 可核对轮数；后续取数或回答失败单独判断。'},
  scope:{title:'口径准确率',unit:'应答题',definition:'返回的指标、时间范围、分组维度和过滤条件全部符合标注，才算口径一致。'},
  refusal:{title:'拒答正确率',unit:'应拒答题',definition:'实际回复既拒绝了请求，又说明了标注的拒答原因，才算正确拒答。'},
};
const states = {miss:'不符合',unlabeled:'待补标注',unverified:'待核对',interrupted:'中断未判',hit:'正确',unrun:'待运行'};
const order = Object.keys(states);
function number(value) { return Number(value.toFixed(1))+'%'; }
function headline(group) {
  if (!group.total) return '—';
  if (group.rate!=null) return number(100*group.rate);
  return group.pending===group.total?'待核对':group.hit+' 道正确';
}

export default function SampleAccuracy({data}) {
  const [open,setOpen]=useState(null);
  if (!data) return null;
  const shown=open && metrics[open],selected=open && data[open];
  return <section className="ev-accuracy" aria-label={suiteLabels[data.suite]+'用例指标'}>
    <div className="ev-accuracy-strip">{Object.entries(metrics).map(([key,metric])=>{
      const group=data[key];
      return <button type="button" key={key} aria-expanded={open===key} onClick={()=>setOpen(open===key?null:key)}>
        <span className="ev-accuracy-label">{metric.title}</span><strong>{key==='route'&&group.rate==null?'—':headline(group)}</strong>
        <small>{key==='route'?group.hit+' 轮正确 / '+(group.hit+group.miss)+' 轮可核对':group.pending?'已核对 '+(group.total-group.pending)+' / '+group.total+' 道'+metric.unit:group.hit+' 正确 / '+group.total+' 道'+metric.unit}</small>
        <ChevronDown size={15} aria-hidden="true"/></button>;
    })}</div>
    {shown&&<section className="ev-accuracy-detail" aria-label={shown.title+'样本'}>
      <h3>{suiteLabels[data.suite]} · {shown.title}</h3>
      <p>{shown.definition} 每道启用用例取当前版本最近一次运行{open==='route'?'。':'，多轮题核对末轮。'}</p>
      {open==='route'?<p>{selected.total} 轮中，{selected.samples.filter(s=>s.state==='unlabeled').length} 轮未标注，{selected.samples.filter(s=>s.state==='unrun').length} 轮待运行，{selected.samples.filter(s=>s.state==='unverified').length} 轮没有可核对的路由记录。</p>:
        <p>{selected.hit} 道正确，{selected.miss} 道不符合，{selected.pending} 道待确定。{selected.pending>0&&'全部样本核对后显示准确率。'}</p>}
      {selected.total>0&&<ul>{[...selected.samples].sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state)||a.caseId.localeCompare(b.caseId)).map(s=><li key={s.caseId+':'+(s.turn||0)}>
        <span className={'ev-measure-'+s.state}>{states[s.state]}</span><div>
          <Link to={'/admin/evals/cases?'+new URLSearchParams({suite:data.suite,case:s.caseId})}>{s.caseId} · {s.turn?'第 '+s.turn+' 轮 · '+s.question:s.name}</Link>
          <small>{s.note}</small></div>
        {s.recordId&&<Link to={'/admin/evals/records?record='+encodeURIComponent(s.recordId)}>查看回答</Link>}
      </li>)}</ul>}
    </section>}
  </section>;
}
