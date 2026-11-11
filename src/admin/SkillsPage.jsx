import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { BookOpen, Check, RefreshCw, Save, TriangleAlert } from 'lucide-react';
import { api, dateText, useAction, useResource } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { LoadError } from './Admin.jsx';
import { EnabledDot, EnabledFilter, EnabledSwitch } from './CapabilityControls.jsx';

const editable = skill => Object.fromEntries(['name', 'description', 'enabled', 'model', 'temperature', 'maxTokens', 'requiredTools', 'systemPrompt'].map(key => [key, skill[key]]));
function SkillHistory({skill}){
  const resource=useResource('/api/skills/'+skill.id+'/versions'),[detail,setDetail]=useState(null),action=useAction();
  if(resource.error)return <LoadError error={resource.error} reload={resource.reload}/>;
  return <section className="skill-history"><h3>版本历史</h3>
    <p className="admin-muted">每次保存前创建不可覆盖的快照；diff 对比该版本与其上一个版本。</p>
    {action.notice&&<p className="admin-error" role="alert">{action.notice.text}</p>}
    <div className="skill-version-list">{resource.data?.versions.map(v=><button key={v.revision} disabled={action.busy} aria-pressed={detail?.revision===v.revision} onClick={()=>action.run(async()=>setDetail(await api('/api/skills/'+skill.id+'/versions/'+v.revision)))}><strong>v{v.version}{v.current?' · 当前':''}</strong><span>{dateText(v.createdAt)} · {v.changeNote}</span></button>)}</div>
    {detail&&<div><h3>v{detail.version} · {detail.changeNote}</h3><p className="admin-muted">{dateText(detail.createdAt)} · {detail.revision}</p><details open><summary>版本正文与配置</summary><pre>{detail.source}</pre></details><details open><summary>与上个版本的 diff</summary>{detail.comparedTo?<pre className="version-diff">{detail.diff.split('\n').map((line,i)=><span key={i} className={line.startsWith('+')?'diff-added':line.startsWith('-')?'diff-removed':''}>{line+'\n'}</span>)}</pre>:<p className="admin-muted">这是基线版本，没有更早的快照可对比。</p>}</details></div>}
  </section>;
}
function SkillEditor({ skill, tools, onDirty, onSaved, onBusy, notice }) {
  const formId = useId();
  const [draft, setDraft] = useState(() => editable(skill)), [loaded, setLoaded] = useState(null),[changeNote,setChangeNote]=useState('');
  const action = useAction(), dirty = JSON.stringify(draft) !== JSON.stringify(editable(skill));
  function change(key, value) {
    const next = { ...draft, [key]: value }; setDraft(next); setLoaded(null);
    onDirty(JSON.stringify(next) !== JSON.stringify(editable(skill))); action.setNotice(null);
  }
  async function perform(fn) { onBusy(true); try { await action.run(fn); } finally { onBusy(false); } }
  const save = () => perform(async () => {
    const saved=await api(`/api/skills/${skill.id}/config`, { ...draft, changeNote, expectedRevision: skill.revision });
    onSaved(saved.warning||'Skill 文件与版本快照已保存；下次加载使用新内容。');
  });
  const load = () => perform(async () => {
    const result = await api(`/api/skills/${skill.id}/load`, { expectedRevision: skill.revision });
    setLoaded(result);
    action.setNotice({ text: '校验通过，已从文件加载指令和工具定义；本次没有执行模型或工具。' });
  });
  return <section className="admin-card skill-editor">
    <div className="admin-section-title"><h2>{skill.name}</h2><div className="capability-header-controls"><span className="admin-tag">v{skill.version}</span>{draft.enabled !== skill.enabled && <span className="switch-save-hint" role="status">待保存</span>}<EnabledSwitch enabled={draft.enabled} onChange={value => change('enabled', value)} disabled={action.busy} label={'启用' + skill.name} hint="修改后点击保存生效"/></div></div>
    <dl className="tool-meta"><div><dt>id</dt><dd><code>{skill.id}</code></dd></div><div><dt>文件路径</dt><dd><code>{skill.filePath}</code></dd></div></dl>
    {skill.availability.blockedBy.length > 0 && <div className="skill-blockers" role="status">{skill.availability.blockedBy.map(b => <p key={b.code + b.id}>{b.message}</p>)}</div>}
    <form id={formId} onSubmit={e => { e.preventDefault(); save(); }}>
      <fieldset disabled={action.busy}>
        <label>Skill 名称<input value={draft.name} required maxLength={80} onChange={e => change('name', e.target.value)}/></label>
        <label>触发描述<textarea rows={3} required maxLength={800} value={draft.description} onChange={e => change('description', e.target.value)}/></label>
        <div className="skill-parameters">
          <label>模型 model<input required maxLength={200} value={draft.model} onChange={e => change('model', e.target.value)}/></label>
          <label>temperature<input type="number" min={0} max={2} step={0.1} required value={draft.temperature} onChange={e => change('temperature', e.target.value === '' ? '' : Number(e.target.value))}/></label>
          <label>maxTokens<input type="number" min={128} max={32768} step={1} required value={draft.maxTokens} onChange={e => change('maxTokens', e.target.value === '' ? '' : Number(e.target.value))}/></label>
        </div>
        <p className="admin-muted">模型名需与后续执行所用的模型服务匹配。注册和加载不会测试远端模型，也不保存密钥。</p>
        <fieldset className="skill-tools"><legend>工具权限与必需证据</legend><p>下列工具已获授权；勾选后，每次运行此 Skill 都必须调用。</p>{tools.filter(tool=>skill.allowedTools.includes(tool.id)).map(tool => <label key={tool.id}>
          <input type="checkbox" checked={draft.requiredTools.includes(tool.id)} onChange={e => change('requiredTools', e.target.checked ? [...draft.requiredTools, tool.id] : draft.requiredTools.filter(id => id !== tool.id))}/>
          <span>{tool.name}<small><code>{tool.id}</code></small></span><EnabledDot enabled={tool.enabled}/><Link to={'/tools?tool=' + tool.id}>查看工具</Link>
        </label>)}</fieldset>
        <label>此 Skill 的业务指令<textarea className="skill-prompt" spellCheck={false} required rows={22} maxLength={8000} value={draft.systemPrompt} onChange={e => change('systemPrompt', e.target.value)}/></label>
        <p className="admin-muted">{draft.systemPrompt.length} / 8000 字符 · 保存前创建版本快照，再原子更新 Markdown 文件。</p>
        <label>变更说明 changeNote<input required maxLength={300} value={changeNote} onChange={e=>setChangeNote(e.target.value)}/></label>
        {dirty && <p className="admin-muted">有未保存修改，请保存或放弃后再切换 Skill。</p>}
        <AdminActions notice={action.notice || notice} label="Skill 文件操作">
          <button className="primary" type="submit" form={formId} disabled={action.busy || !dirty || !changeNote.trim()}><Save size={14}/>保存</button>
          <button type="button" disabled={action.busy || !dirty} onClick={() => { setDraft(editable(skill)); setLoaded(null); setChangeNote('');onDirty(false); action.setNotice(null); }}>放弃修改</button>
          <button type="button" disabled={action.busy || dirty || !skill.availability.loadable} onClick={load}><Check size={14}/>校验</button>
        </AdminActions>
      </fieldset>
    </form>
    <SkillHistory key={skill.revision} skill={skill}/>
    {loaded && <section className="tool-test-result" aria-live="polite"><h3>加载校验通过</h3><p>已从文件读取 v{loaded.skill.version} 的完整指令和 {loaded.tools.length} 个工具 schema。此次没有调用模型或执行工具。</p><dl className="tool-meta"><div><dt>模型</dt><dd>{loaded.modelSettings.model}</dd></div><div><dt>采样参数</dt><dd>temperature {loaded.modelSettings.temperature} · maxTokens {loaded.modelSettings.maxTokens}</dd></div><div><dt>文件指纹</dt><dd><code>{loaded.skill.revision}</code></dd></div></dl><details><summary>查看实际加载内容</summary><pre>{JSON.stringify(loaded, null, 2)}</pre></details></section>}
  </section>;
}

export default function SkillsPage({onDirtyChange}) {
  const resource = useResource('/api/skills'), [params, setParams] = useSearchParams();
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState(null),[enabledFilter,setEnabledFilter]=useState('all');
  if (resource.error) return <LoadError error={resource.error} reload={resource.reload}/>;
  if (!resource.data) return <p>正在读取 Skill 注册中心…</p>;
  const { skills, tools } = resource.data;
  const visible=skills.filter(s=>enabledFilter==='all'||s.enabled===(enabledFilter==='enabled'));
  const selected = visible.find(s => s.id === params.get('skill')) || visible[0];
  return <><div className="capability-toolbar"><div className="capability-list-heading"><h2>Skills <small>{enabledFilter === 'all' ? skills.length : `${visible.length} / ${skills.length}`}</small></h2><EnabledFilter value={enabledFilter} onChange={setEnabledFilter} disabled={dirty || busy}/></div><button disabled={dirty || busy} onClick={resource.reload}><RefreshCw size={14}/>刷新</button></div>
    <div className="tool-directory"><section className="admin-card tool-list" aria-label="Skill 列表">
      {visible.map(skill => <div className={'tool-list-item' + (selected?.id === skill.id ? ' selected' : '')} key={skill.id}><button className="tool-select" disabled={dirty || busy} aria-pressed={selected?.id === skill.id} onClick={() => { setParams({ skill: skill.id }); setNotice(null); }}><BookOpen size={16}/><span><strong>{skill.name}</strong><small>{skill.id}</small></span><span className="capability-status">{skill.enabled && !skill.availability.loadable && <TriangleAlert size={14} role="img" aria-label="依赖未就绪"><title>依赖未就绪</title></TriangleAlert>}<EnabledDot enabled={skill.enabled}/></span></button></div>)}
      {!visible.length && <p className="admin-muted">没有符合当前启用状态的 Skill。</p>}
    </section>{selected && <SkillEditor key={selected.id + selected.revision} skill={selected} tools={tools} notice={notice} onDirty={value=>{setDirty(value);onDirtyChange(value);}} onBusy={setBusy} onSaved={text => { setDirty(false); onDirtyChange(false); setNotice({ text }); resource.reload(); }}/>}</div>
  </>;
}
