import {useSearchParams} from 'react-router';
import {dateText,useResource} from './api.js';
import {batchTitle} from '../../shared/eval-records.js';
import {LoadError} from './Admin.jsx';
import {scoreStatuses} from '../../shared/eval-case.js';

export const percent=v=>v==null?'—':(v*100).toFixed(1)+'%';
const ms=v=>v==null?'—':Math.round(v)+' ms';
export default function BatchComparison({jobs}){
  const [params,setParams]=useSearchParams(),before=params.get('before')||'',after=params.get('after')||'';
  const path=before&&after&&before!==after?'/api/eval/batch/compare?'+new URLSearchParams({before,after}):null;
  const {data,error,reload}=useResource(path);
  const report=path&&data?.before.id===before&&data.after.id===after?data:null;
  function select(key,value){const next=new URLSearchParams(params);next.set(key,value);setParams(next);}
  return <section className="admin-card"><h2>批次对比</h2><div className="ops-filters">{[['before','基准批次',before],['after','复测批次',after]].map(([key,label,value])=>
    <label key={key}>{label}<select value={value} onChange={e=>select(key,e.target.value)}><option value="">请选择</option>{jobs.map(j=><option value={j.id} key={j.id} disabled={j.id===(key==='before'?after:before)}>
      {batchTitle(j)} · {dateText(j.createdAt||j.startedAt)} · {j.versionLabel||j.promptId}</option>)}</select></label>)}</div>
    {error&&<LoadError error={error} reload={reload}/>}
    {path&&!report&&!error&&<p>正在核对两个批次…</p>}
    {report&&<><h3>{report.label}</h3>{!report.comparable&&<p>差异项：{report.checks.filter(c=>!c.same).map(c=>c.label).join('、')}。</p>}
      <table className="admin-table"><thead><tr><th>版本</th><th>通过率</th><th>通过 / 未通过 / 待复核 / 中断未判</th><th>平均耗时</th></tr></thead>
      <tbody>{[report.before,report.after].map(r=><tr key={r.id}><td>{r.versionLabel||r.id} · {r.promptId}</td><td>{percent(r.passRate)}</td><td>{r.passed} / {r.failed} / {r.review} / {r.errors}</td><td>{ms(r.averageDurationMs)}</td></tr>)}</tbody></table>
      <p>通过率按可判定用例计算。平均耗时变化 {ms(report.averageDurationDeltaMs)}。</p>
      <details open={!report.comparable}><summary>用例、评分器及运行条件</summary>{report.checks.map(c=><div key={c.key}><strong>{c.same?'✓':'✕'} {c.label}</strong>
        <pre>{JSON.stringify(c.before)} → {JSON.stringify(c.after)}</pre></div>)}</details>
      <h3>逐例变化</h3>{report.comparable&&<p>{['已修复','新增失败','状态不变但回复改变'].map(label=>label+' '+report.changes.filter(c=>c.change===label).length+' 条').join(' · ')}</p>}
      <table className="admin-table"><thead><tr><th>用例</th><th>前后结果</th><th>变化</th></tr></thead><tbody>{report.changes.map(c=><tr key={c.caseId}>
        <td>{c.name||c.caseId}<small>{c.caseId}</small></td><td>{scoreStatuses[c.before]||'未执行'} → {scoreStatuses[c.after]||'未执行'}</td>
        <td>{c.change}<details><summary>两次实际回复</summary><p>{c.beforeReply||'无回复'}</p>{c.beforeRunId&&<a href={'/runs/'+c.beforeRunId}>基准 Run</a>}
          <p>{c.afterReply||'无回复'}</p>{c.afterRunId&&<a href={'/runs/'+c.afterRunId}>复测 Run</a>}</details></td></tr>)}</tbody></table>
    </>}</section>;
}
