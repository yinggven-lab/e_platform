import {useState} from 'react';
import {Link,useSearchParams} from 'react-router';
import {repairLink} from './links.js';
import ConfirmDialog from '../admin/ConfirmDialog.jsx';
import {LoadError} from '../admin/Admin.jsx';
import {api,dateText,useAction,useResource} from '../admin/api.js';

const targets={router:'Router 路由',planner:'Planner 规划',answer:'统一回复',skill:'Skill 正文'};
const states={draft:'待确认草案',applied:'已应用',rolled_back:'已回滚'};
const versionOf=v=>v==null?'—':String(v);

function TargetFields({target,onTarget,skills,skillId,onSkill}){
  return <div className="ops-review-fields"><label>改进对象<select value={target} onChange={e=>onTarget(e.target.value)}>{Object.entries(targets).map(([k,v])=><option value={k} key={k} disabled={k==='skill'&&!skills.length}>{v}</option>)}</select></label>
    {target==='skill'&&<label>目标 Skill<select value={skillId} onChange={e=>onSkill(e.target.value)}><option value="">选择具体 Skill</option>{skills.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
  </div>;
}
export function Diff({draft}){
  return <div className="ops-diff"><p className="admin-muted">基于 {targets[draft.target]}{draft.skillId?' · '+draft.skillId:''} / {versionOf(draft.baseVersion)}</p>
    <pre aria-label="正文差异">{draft.diff}</pre>
    <details><summary>查看完整修改前后正文</summary><div className="admin-diff"><div><h3>修改前</h3><pre>{draft.before}</pre></div><div><h3>修改后</h3><pre>{draft.after}</pre></div></div></details>
  </div>;
}

function DraftRecord({draft,onConfirm}){
  return <article className="ops-draft">
    <div className="ops-record-title"><strong>{draft.category||targets[draft.target]} · {targets[draft.target]}{draft.skillId?' / '+draft.skillId:''}</strong><span className="admin-tag">{states[draft.status]||draft.status}</span></div>
    <p className="admin-muted">{dateText(draft.createdAt)} · 基线 {versionOf(draft.baseVersion)}{draft.appliedVersion?' · 已应用 '+draft.appliedVersion:''}{draft.rollbackVersion?' · 回滚版本 '+draft.rollbackVersion:''}</p>
    {draft.samples?.length>0&&<details><summary>关联样本（{draft.samples.length}）</summary><ul className="ops-samples">{draft.samples.map(s=><li key={s.issueId}>{s.question}<div className="ops-links">{s.runId&&<Link to={'/runs/'+encodeURIComponent(s.runId)}>样本 Run</Link>}{s.issueId&&<Link to={repairLink(s.issueId)}>跟踪处理</Link>}</div></li>)}</ul></details>}
    <details open={draft.status==='draft'||undefined}><summary>预览正文差异</summary><Diff draft={draft}/></details>
    {draft.status==='draft'&&<button className="primary" onClick={()=>onConfirm({kind:'apply',draft})}>审阅并应用</button>}
    {draft.status==='applied'&&<button onClick={()=>onConfirm({kind:'rollback',draft})}>回滚这次改进</button>}
  </article>;
}
function VersionList({target,skillId,onConfirm}){
  const query=new URLSearchParams({target,...(target==='skill'?{skillId}:{})});
  const r=useResource('/api/improvements/versions?'+query),[selected,setSelected]=useState('');
  if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
  if(!r.data)return <p role="status">正在读取历史版本…</p>;
  const versions=r.data.versions.filter(v=>!v.current);
  const version=versions.find(v=>v.version===selected);
  return <><p className="admin-muted">当前版本 {versionOf(r.data.currentVersion)}</p>
    {versions.length?<div className="ops-run-picker"><label>历史版本<select value={version?.version||''} onChange={e=>setSelected(e.target.value)}>
      <option value="">选择要恢复的版本</option>{versions.map(v=><option key={v.version} value={v.version}>{v.label||v.version}{v.createdAt?' · '+dateText(v.createdAt):''}</option>)}</select></label>
      <button disabled={!version} onClick={()=>onConfirm({kind:'restore',target,skillId,label:version.label||version.version,version:version.version,expectedVersion:r.data.currentVersion})}>恢复历史正文</button>
    </div>:<p className="admin-muted">当前对象没有可恢复的历史版本。</p>}
  </>;
}
function Restore({skills,onConfirm}){
  const [target,setTarget]=useState('planner'),[skillId,setSkillId]=useState('');
  return <section className="admin-card"><h2>版本回滚</h2><p className="admin-muted">选择历史版本，恢复该对象的正文并保存为新版本。</p>
    <TargetFields target={target} onTarget={setTarget} skills={skills} skillId={skillId} onSkill={setSkillId}/>
    {(target!=='skill'||skillId)&&<VersionList key={target+skillId} target={target} skillId={skillId} onConfirm={onConfirm}/>}
  </section>;
}

export default function Improvements({history}){
  const r=useResource('/api/improvements'),action=useAction();
  const [params]=useSearchParams(),linkedChange=history?params.get('change'):null;
  const [selected,setSelected]=useState(''),[target,setTarget]=useState('planner'),[skillId,setSkillId]=useState('');
  const [confirmation,setConfirmation]=useState(null),[newDraft,setNewDraft]=useState(null),[revision,setRevision]=useState(0);
  if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
  if(!r.data)return <p role="status">正在读取改进建议…</p>;
  const {groups,skills,drafts}=r.data,group=groups.find(g=>g.id===selected)||groups[0];
  const chosenTarget=target==='skill'&&!skills.length?'planner':target;
  const selectedSkill=skills.some(s=>s.id===skillId)?skillId:'';
  const pending=drafts.filter(d=>d.status==='draft');
  async function generate(){
    await action.run(async()=>{
      const draft=await api('/api/improvements/generate-prompt',{groupId:group.id,target:chosenTarget,...(chosenTarget==='skill'?{skillId:selectedSkill}:{})});
      setNewDraft(draft.id);action.setNotice({text:'改进草案已保存，当前生效正文仍是原版本。'});r.reload();
    });
  }
  async function confirm(){
    await action.run(async()=>{
      const op=confirmation;
      if(op.kind==='restore'){
        await api('/api/improvements/restore-version',{target:op.target,skillId:op.target==='skill'?op.skillId:undefined,version:op.version,expectedVersion:op.expectedVersion,confirm:true});
      }else await api('/api/improvements/'+(op.kind==='apply'?'apply-prompt':'rollback'),{draftId:op.draft.id,confirm:true});
      setConfirmation(null);setRevision(v=>v+1);r.reload();
      action.setNotice({text:op.kind==='apply'?'改进已应用，可在改进记录中核对和回滚。':'历史正文已恢复，已保存改进记录。'});
    });
  }
  const confirmTitle=confirmation?.kind==='apply'?'确认应用改进':confirmation?.kind==='rollback'?'确认回滚这次改进':'确认恢复历史正文';
  const ordered=drafts.filter(d=>!linkedChange||d.id===linkedChange).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  return <>
    {action.notice&&<p className={'admin-notice'+(action.notice.error?' error':'')} role={action.notice.error?'alert':'status'}>{action.notice.text}</p>}
    {history?<>
      {!linkedChange&&<Restore key={revision} skills={skills} onConfirm={setConfirmation}/>}
      <section className="admin-card"><div className="admin-section-title"><h2>改进记录</h2><button onClick={r.reload}>刷新</button></div>
        {linkedChange&&<Link to="/ops?tab=history">查看全部改进记录</Link>}
        {ordered.length?ordered.map(d=><DraftRecord key={d.id} draft={d} onConfirm={setConfirmation}/>):<p className="admin-muted">当前范围没有可查看的改进记录。</p>}
      </section></>:<>
      <section className="admin-card"><div className="admin-section-title"><h2>按问题归类的样本</h2><button onClick={r.reload}>刷新</button></div>
        {groups.length?<><div className="ops-clusters">{groups.map(g=><button key={g.id} aria-pressed={g.id===group?.id} onClick={()=>setSelected(g.id)}>{g.category} · {g.count}</button>)}</div>
        <h3>{group.category} · 改进方向</h3><ul className="ops-directions">{group.directions.map(d=><li key={d.type}><strong>{d.type}</strong> {d.advice}</li>)}</ul>
        <h3>样本问答</h3><ul className="ops-samples">{group.samples.map((s,i)=><li key={s.issueId||s.runId||i}><strong>{s.question||'未记录问题'}</strong><p>{s.reason}</p><small>{s.sources.join(' · ')}</small><div className="ops-links">
          {s.runId&&<Link to={'/runs/'+encodeURIComponent(s.runId)}>样本 Run</Link>}
          {s.issueId&&<><Link to={repairLink(s.issueId)}>跟踪处理</Link>{s.annotationIds?.length?<Link to={'/ops?tab=annotations&annotationId='+encodeURIComponent(s.annotationIds[0])}>查看来源标注</Link>:<Link to={'/admin/evals/cases?issue='+encodeURIComponent(s.issueId)}>拟定评测案例</Link>}</>}
        </div></li>)}</ul></>:<p className="admin-muted">还没有可用于生成建议的问题样本。</p>}
      </section>
      {group&&<section className="admin-card"><h2>生成 Prompt 改进草案</h2><p className="admin-muted">使用所选问题组的样本生成草案，审阅差异后可以确认应用。</p>
        <TargetFields target={chosenTarget} onTarget={setTarget} skills={skills} skillId={selectedSkill} onSkill={setSkillId}/>
        <button className="primary" disabled={action.busy||(chosenTarget==='skill'&&!selectedSkill)} onClick={generate}>{action.busy?'处理中…':'生成改进草案'}</button>
      </section>}
      <section className="admin-card"><h2>待确认草案</h2>
        {pending.length?[...pending].sort((a,b)=>Number(b.id===newDraft)-Number(a.id===newDraft)||String(b.createdAt).localeCompare(String(a.createdAt))).map(d=><DraftRecord key={d.id} draft={d} onConfirm={setConfirmation}/>):<p className="admin-muted">暂无待确认草案。</p>}
      </section></>}
    {confirmation&&<ConfirmDialog title={confirmTitle} confirmLabel={confirmTitle} busy={action.busy} onCancel={()=>setConfirmation(null)} onConfirm={confirm}>
      {confirmation.kind==='restore'?<p>将 {targets[confirmation.target]} {confirmation.target==='skill'&&confirmation.skillId} 恢复为 {confirmation.label} 的正文。</p>:
        <><p>{confirmation.kind==='apply'?'当前版本将保留，确认后草案的正文会生效。':'确认后将恢复下列差异中的修改前正文。'}</p><Diff draft={confirmation.draft}/></>}
      {action.notice?.error&&<p role="alert" className="admin-error">{action.notice.text}</p>}
    </ConfirmDialog>}
  </>;
}
