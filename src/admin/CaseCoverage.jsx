import {businessTasks,questionForms,libraryStats} from '../../shared/case-coverage.js';
import {suiteLabels} from '../../shared/eval-suite.js';

export function CoverageFields({value,onChange}){
  const tasks=value?.tasks||[],form=value?.form||'';
  return <div className="case-classification">
    <fieldset><legend>业务任务（可多选）</legend><div className="ops-checks">{Object.entries(businessTasks).map(([id,label])=>
      <label key={id}><input type="checkbox" checked={tasks.includes(id)} onChange={e=>onChange({form,tasks:e.target.checked?[...tasks,id]:tasks.filter(t=>t!==id)})}/>{label}</label>)}</div></fieldset>
    <label>主要提问情形<select value={form} onChange={e=>onChange({tasks,form:e.target.value})}><option value="">请选择</option>
      {Object.entries(questionForms).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
  </div>;
}

export function LibraryOverview({entries,suite,loaded}){
  const stats=libraryStats(entries,suite),decided=stats.passed+stats.failed,label=suiteLabels[suite];
  const number=v=>Number(v.toFixed(1)).toLocaleString('zh-CN');
  const figures=[
    ['用例总数',stats.total,'正式 '+stats.regression+' · 草稿 '+stats.draft],
    ['已运行数',stats.ran,'当前版本 · 正式 '+stats.ranBySuite.regression+' · 草稿 '+stats.ranBySuite.draft],
    ['通过率',decided?number(100*stats.passed/decided)+'%':'—',label+' · '+stats.passed+' / '+decided+' 已判定'],
    ['平均分',stats.scored?number(stats.average)+' 分':'—',label+' · '+stats.scored+' 条有百分制成绩'],
  ];
  return <dl className="library-metrics" aria-label="评测集汇总">{figures.map(([name,value,note])=><div key={name}>
    <dt>{name}</dt><dd>{loaded?value:'—'}</dd><small>{loaded?note:'读取中'}</small>
  </div>)}</dl>;
}

export function CoverageMatrix({entries,suite,task,form,onSelect}){
  const rows=Object.entries(businessTasks),cols=Object.entries(questionForms);
  const scoped=entries.filter(e=>e.suites.includes(suite));
  const pending=scoped.filter(e=>!e.head.coverage).length;
  return <section className="admin-card case-matrix"><header><h2>覆盖矩阵</h2><small>{suiteLabels[suite]}</small></header>
    <div className="case-matrix-scroll"><table><caption className="ev-sr">业务任务与提问情形的用例覆盖</caption><thead><tr>
      <th scope="col">业务任务 / 提问情形</th>{cols.map(([id,name])=><th scope="col" key={id}>{name}</th>)}</tr></thead>
      <tbody>{rows.map(([taskId,name])=><tr key={taskId}><th scope="row">{name}</th>{cols.map(([formId,scenario])=>{
        const group=scoped.filter(({head})=>head.coverage?.tasks.includes(taskId)&&head.coverage.form===formId);
        const ran=group.filter(({head})=>head.latest?.[suite]).length,failed=group.filter(({head})=>head.latest?.[suite]?.status==='FAIL').length;
        return <td key={formId}><button type="button" className={'matrix-cell'+(failed?' has-fail':!group.length?' is-empty':'')} aria-pressed={task===taskId&&form===formId}
          aria-label={name+'，'+scenario+'，'+group.length+' 题，已运行 '+ran+'，未通过 '+failed} onClick={()=>onSelect(taskId,formId)}>
          <b>{group.length}</b>{group.length>0&&<small>已运行 {ran} · 未通过 {failed}</small>}
        </button></td>;
      })}</tr>)}</tbody></table></div>
    {pending>0&&<button className="matrix-pending" onClick={()=>onSelect('unclassified','')}>查看 {pending} 条待分类用例</button>}
  </section>;
}
