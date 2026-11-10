import { useId, useState } from 'react';
import { Link } from 'react-router';
import { api, dateText, useAction, useResource } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { LoadError } from './Admin.jsx';

const fields=c=>({allowedSkills:c.allowedSkills,allowedTools:c.allowedTools,mandatoryCapabilities:c.mandatoryCapabilities});
function PlannerEditor({data,onDirtyChange,onSaved}){
  const formId=useId(),[draft,setDraft]=useState(()=>fields(data.configuration)),[changeNote,setChangeNote]=useState(''),[question,setQuestion]=useState('有什么值得我关注的经营问题'),[preview,setPreview]=useState(null),[errors,setErrors]=useState([]);
  const action=useAction(),dirty=JSON.stringify(draft)!==JSON.stringify(fields(data.configuration));
  function update(next){setDraft(next);setPreview(null);setErrors([]);action.setNotice(null);onDirtyChange(JSON.stringify(next)!==JSON.stringify(fields(data.configuration)));}
  function toggle(field,id,checked){update({...draft,[field]:checked?[...draft[field],id]:draft[field].filter(v=>v!==id)});}
  async function save(){await action.run(async()=>{
    try{const saved=await api('/api/planner',{...draft,changeNote,expectedVersion:data.configuration.version});onDirtyChange(false);onSaved(saved);}
    catch(e){setErrors(e.details||[]);throw e;}
  });}
  async function inspect(){setPreview(null);setErrors([]);await action.run(async()=>{
    try{setPreview(await api('/api/planner/preview',{question,configuration:dirty?draft:undefined,expectedVersion:data.configuration.version,expectedPromptVersion:data.prompt.version}));}
    catch(e){setErrors(e.details||[]);throw e;}
  });}
  return <>
    <form className="admin-card" id={formId} onSubmit={e=>{e.preventDefault();save();}}>
      <div className="admin-section-title"><h2>Planner 配置</h2><span className="admin-tag">{data.configuration.version==='initial'?'初始版本':data.configuration.version.slice(0,8)}</span></div>
      <p className="admin-muted">规划契约 {data.planningContractVersion} · 配置版本 {data.configuration.version} · Prompt {data.prompt.version} · {data.model.model||'规则模式'} · temperature {data.model.temperature} · maxTokens {data.model.maxTokens}</p>
      <p className="admin-muted">勾选项控制服务端能执行哪些能力。只有依赖和权限齐全的业务操作才会提供给 Planner。</p>
      <details><summary>当前已开放的业务操作（{data.operations.length}）</summary><ul>{data.operations.map(o=><li key={o.id}><code>{o.id}</code> · {o.description}</li>)}</ul></details>
      <div className="planner-capabilities">
        <fieldset disabled={action.busy}><legend>可选 Skill</legend>{data.skills.map(s=><label key={s.id}><input type="checkbox" checked={draft.allowedSkills.includes(s.id)} disabled={(!s.enabled||!s.availability.loadable)&&!draft.allowedSkills.includes(s.id)} onChange={e=>toggle('allowedSkills',s.id,e.target.checked)}/><span>{s.name}<small>{s.id}{!s.enabled?' · 已停用':!s.availability.loadable?' · 依赖未就绪':''}</small></span></label>)}</fieldset>
        <fieldset disabled={action.busy}><legend>可选 Tool</legend>{data.tools.map(t=><label key={t.id}><input type="checkbox" checked={draft.allowedTools.includes(t.id)} disabled={t.id==='risk-check'||!t.enabled&&!draft.allowedTools.includes(t.id)} onChange={e=>toggle('allowedTools',t.id,e.target.checked)}/><span>{t.name}<small>{t.id}{!t.enabled?' · 已停用':''}{t.id==='risk-check'?' · 必需':''}</small></span></label>)}</fieldset>
      </div>
      <fieldset className="planner-mandatory" disabled={action.busy}><legend>mandatoryCapabilities · 每个计划的必要能力</legend>
        <p className="admin-muted">risk-check 固定必需。额外能力与固定工作流或风险路径冲突时会阻断，请先预览对应问题。</p>
        {[...data.skills,...data.tools].map(c=><label key={c.id}><input type="checkbox" checked={draft.mandatoryCapabilities.includes(c.id)} disabled={c.id==='risk-check'||![...draft.allowedSkills,...draft.allowedTools].includes(c.id)&&!draft.mandatoryCapabilities.includes(c.id)} onChange={e=>toggle('mandatoryCapabilities',c.id,e.target.checked)}/>{c.name} <code>{c.id}</code></label>)}
      </fieldset>
      <label>变更说明 changeNote<input value={changeNote} maxLength={300} required disabled={action.busy} onChange={e=>setChangeNote(e.target.value)}/></label>
      {errors.length>0&&<ul className="planner-errors" role="alert">{errors.map((e,i)=><li key={i}>{e.message}</li>)}</ul>}
      <AdminActions label="Planner 操作" notice={action.notice}>
        <button className="primary" type="submit" form={formId} disabled={action.busy||!dirty||!changeNote.trim()}>保存</button>
        <button type="button" disabled={action.busy||!dirty} onClick={()=>{update(fields(data.configuration));setChangeNote('');}}>放弃修改</button>
        <button type="button" disabled={action.busy||!question.trim()} onClick={inspect}>{action.busy?'处理中…':'预览'}</button>
      </AdminActions>
    </form>
    <section className="admin-card"><div className="admin-section-title"><h2>Planner Prompt</h2><Link to="/admin/config/prompts?module=planner">编辑 Prompt →</Link></div><p className="admin-muted">与 Prompt 页共用当前生效版本 {data.prompt.version}。</p><details><summary>System prompt</summary><pre>{data.prompt.systemPrompt}</pre></details><details><summary>User prompt</summary><pre>{data.prompt.userPrompt}</pre></details></section>
    <section className="admin-card planner-preview" aria-label="Planner 预览"><h2>测试问题与计划预览</h2><p className="admin-muted">使用当前表单配置调用真实 Planner 和 Plan Validator，仅预览计划，不执行 Skill 或业务 Tool。</p><label>测试问题<textarea rows={3} maxLength={7900} value={question} disabled={action.busy} onChange={e=>{setQuestion(e.target.value);setPreview(null);}}/></label>
      {preview&&<div aria-live="polite"><p className={'admin-tag '+(preview.validation.valid?'ok':'bad')}>{!preview.plan?'未生成计划':preview.validation.valid?'计划校验通过':'计划不可执行'}</p><p className="admin-muted">{preview.planningContractVersion} · {preview.elapsedMs} ms · {preview.draft?'未保存草稿':'已保存配置'} · Prompt {preview.promptVersion}</p>
        {preview.proposal?.understanding.tasks.map(t=><p key={t.taskId}><strong>{t.request}</strong> · <code>{t.operation||t.issue}</code> {t.arguments?JSON.stringify(t.arguments):t.reason}</p>)}
        {preview.plan&&<dl className="tool-meta"><div><dt>路径</dt><dd>{preview.plan.route}</dd></div><div><dt>selectedSkills</dt><dd>{preview.plan.selectedSkills.join('、')||'无'}</dd></div><div><dt>selectedTools</dt><dd>{preview.plan.selectedTools.join('、')||'无'}</dd></div><div><dt>reasoning</dt><dd>{preview.plan.reasoning}</dd></div><div><dt>必需能力</dt><dd>{preview.required.join('、')}</dd></div></dl>}
        {preview.validation.errors.length>0&&<ul className="planner-errors" role="alert">{preview.validation.errors.map((e,i)=><li key={i}><code>{e.code}</code> · {e.message}</li>)}</ul>}<details><summary>完整计划与校验结果</summary><pre>{JSON.stringify(preview,null,2)}</pre></details></div>}
    </section>
    <details className="admin-card"><summary>Planner 配置版本（{data.versions.length}）</summary>{data.versions.map(v=><section key={v.version}><h3>{v.version} · {dateText(v.createdAt)}</h3><p>{v.changeNote}</p><pre>{JSON.stringify(fields(v),null,2)}</pre></section>)}</details>
  </>;
}
export default function PlannerPage({onDirtyChange}){
  const resource=useResource('/api/planner'),[saved,setSaved]=useState(null);
  if(resource.error)return <LoadError error={resource.error} reload={resource.reload}/>;
  if(!resource.data)return <p>正在读取 Planner 配置…</p>;
  return <>{saved&&<p className="admin-notice" role="status">Planner 配置已保存，下次运行使用版本 {saved.version}。</p>}<PlannerEditor key={resource.data.configuration.version+resource.data.prompt.version} data={resource.data} onDirtyChange={value=>{onDirtyChange(value);if(value)setSaved(null);}} onSaved={value=>{setSaved(value);resource.reload();}}/></>;
}
