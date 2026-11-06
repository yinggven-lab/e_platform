import {useState} from 'react';
import {Link} from 'react-router';
import {api,useAction} from './api.js';

const points=value=>value==null?'未验证':Number(value.toFixed(2))+' 分';
function Proof({items=[]}){
  const [open,setOpen]=useState(false);
  if(!items.length)return null;
  return <details className="eval-proof" onToggle={e=>setOpen(e.currentTarget.open)}><summary>查看依据（{items.length}）</summary>
    {open&&items.map((entry,i)=><div key={i}><b>{entry.label}</b><pre>{entry.text}</pre></div>)}</details>;
}
export default function RubricResult({result,test,calibration=false}){
  if(!result)return null;
  return <section className="ev-rubric"><h3>{calibration?'样例评分':'逐轮评分'}</h3>
    <div className="ev-line-title"><strong>{result.score==null?'总分待定':result.score.toFixed(1)+' / 100 分'}</strong>
      <span>通过线 {result.threshold} 分{result.hardFailures.length?' · 硬失败 '+result.hardFailures.length+' 项':result.productFailure?' · 已确认执行问题，判为未通过':result.score!=null?' · 无硬失败':''}</span></div>
    {result.productFailure&&<p>{result.productFailure}</p>}
    {result.error&&<p className="admin-muted">未完成评分的原因：{result.error}</p>}
    <dl className="ev-score-grid">{result.dimensions.map(d=><div key={d.name}><dt>{d.name} · {d.weight}%</dt><dd>{points(d.points)}</dd></div>)}</dl>
    {[...new Set(result.items.map(r=>r.turn))].map(turn=>{
      const rows=result.items.filter(r=>r.turn===turn);
      return <div key={turn} className="ev-turn"><strong>第 {turn} 轮 · {rows[0].question||test?.turns?.[turn-1]}</strong>
        {rows.map(row=>{
          const rule=test?.rubric?.items.find(r=>r.key===row.key);
          const assessed=Object.values(row.grades||{});
          const outcome=row.hardFailures.length?'直接判未通过':row.deductions.some(d=>d.points>0)?'有扣分':
            assessed.length&&assessed.every(v=>v===1)?'达到要求':'未完整评分';
          return <details key={row.key} className="ev-rubric-item"><summary><strong>{row.key}　{row.title}</strong><span>{outcome}</span></summary>
            {rule&&<p><b>本轮必答</b>　{rule.must}</p>}
            {row.hardFailures.map((h,i)=><div key={i} className="ev-rubric-hard"><b>触发硬性失败条件</b>　{h.reason}<Proof items={h.refs}/></div>)}
            {row.deductions.map(d=><div key={d.dimension}><b>{d.dimension} · {d.points==null?'待核对':'扣 '+points(d.points)}</b>　{d.reason}
              <Proof items={d.refs}/></div>)}
            {row.note&&<p>{row.note}</p>}
            {!row.deductions.length&&!row.hardFailures.length&&!row.note&&<p>{Object.values(row.grades).every(v=>v===1)?'本项未扣分':'本项未验证'}</p>}
            <details><summary>完整评分要求</summary>
              {rule&&<dl><dt>允许差异</dt><dd>{rule.allow}</dd><dt>只扣分</dt><dd>{rule.soft}</dd><dt>直接判未通过</dt><dd>{rule.hard}</dd></dl>}
              <Proof items={row.proof}/>{row.runId&&<Link to={'/runs/'+encodeURIComponent(row.runId)}>{calibration?'查看原始运行':'查看对应运行'}</Link>}
            </details>
          </details>;
        })}
      </div>;
    })}
  </section>;
}
export function Calibration({row,reload}){
  const action=useAction(),[reply,setReply]=useState(row.reply);
  const samples=row.calibrations||[];
  return <details className="ev-details"><summary>评分器校验{samples.length?' · '+samples.length+' 个对照':''}</summary>
    <p>只替换末轮正文来检查评分逻辑。样例不计入真实评测成绩。</p>
    {samples.map(sample=><details key={sample.id}><summary>{sample.result.score==null?'未出分':sample.result.score.toFixed(1)+' 分'} · {sample.result.status} · 校验样例</summary>
      {sample.referenceScore&&<p>已用当前评分器复核全部来源运行。原答复核结果：{sample.referenceScore.score==null?'总分待定':sample.referenceScore.score.toFixed(1)+' 分'} · {sample.referenceScore.status}。原批次成绩单独保存。</p>}
      <p><b>用于校验的末轮正文</b></p><p style={{whiteSpace:'pre-line'}}>{sample.after}</p>
      <RubricResult result={sample.result} test={row.test} calibration/></details>)}
    <label>校验正文<textarea rows={4} value={reply} maxLength={7900} onChange={e=>setReply(e.target.value)}/></label>
    <button disabled={action.busy||!reply.trim()||reply.trim()===row.reply} onClick={()=>action.run(async()=>{
      await api('/api/eval/records/'+encodeURIComponent(row.id)+'/calibration',{reply});reload();
    })}>{action.busy?'正在校验…':'校验这段回答'}</button>
    {action.notice&&<p role="status">{action.notice.text}</p>}
  </details>;
}
