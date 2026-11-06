import {useId, useState} from 'react';
import {useSearchParams} from 'react-router';
import {api, dateText, useAction, useResource} from './api.js';
import {AdminActions} from './AdminLayout.jsx';
import {LoadError} from './Admin.jsx';
import PromptRoleEditor from './PromptRoleEditor.jsx';
import {answerInput, promptModules, renderPrompt, skillBodyIssue, skillInput, templateIssue} from '../../shared/prompt-templates.js';

function exampleContext(moduleId, planner, skill, question) {
  if (moduleId === 'planner') return {input:{...planner,question}};
  const sample = {scope:'上月 · 华北',text:'上月，华北销售额为 100 元（仅为示例）。'};
  if (moduleId === 'skill') return {skill,input:skillInput({
    id:skill?.id,question,scope:{start:'2026-09-01',end:'2026-09-30',region:'华北'},
    facts:[{id:'F1',kind:'data',...sample}],prior:[],risk:{level:'high',category:'sensitive-request',reason:'示例风险类别。'},
  })};
  return {input:answerInput({question,facts:[{id:'f0',taskId:'t1',required:true,role:'result',purpose:'query',label:'销售额',...sample}]})};
}

function ExampleRequest({moduleId, modules, planner, skill}) {
  const [question,setQuestion] = useState('上月华北销售额是多少？');
  let preview, error;
  try {
    if (moduleId==='skill' && !skill) throw new Error('当前没有可用于预览的 Skill。');
    preview = renderPrompt(moduleId,modules,exampleContext(moduleId,planner,skill,question));
  } catch (e) { error = e.message; }
  return <details className="admin-card prompt-expanded"><summary>查看示例模型请求</summary>
    <p className="admin-muted">用示例问题和数据展开当前编辑内容。</p>
    <label>预览问题<input aria-label="预览问题" value={question} maxLength={2000} onChange={e=>setQuestion(e.target.value)}/></label>
    {error && <p role="alert">{error}</p>}
    {preview?.warnings.length>0 && <ul className="prompt-warnings">{preview.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
    {preview && <div className="admin-diff"><div><h3>System Prompt</h3><pre data-testid="system-preview">{preview.systemPrompt}</pre></div>
      <div><h3>User Prompt</h3><pre data-testid="user-preview">{preview.userPrompt || '（无附加指令）'}</pre></div></div>}
  </details>;
}

function TemplateEditor({current,data,onSaved,onDirtyChange,successNotice}) {
  const [params,setParams] = useSearchParams();
  const [modules,setModules] = useState(()=>structuredClone(current.modules));
  const [skillDraft,setSkillDraft] = useState(null);
  const [note,setNote] = useState('');
  const action = useAction(), formId = useId();
  const definition = promptModules.find(m=>m.id===(skillDraft?'skill':params.get('module'))) || promptModules[0];
  const role = !skillDraft && params.get('role')==='user' ? 'userPrompt' : 'systemPrompt';
  const skills = data.preview.skills;
  const selectedSkill = skills.find(s=>s.id===(skillDraft?.id || params.get('skill'))) || skills.find(s=>s.id==='margin-diagnosis') || skills[0];
  const skill = skillDraft ? {...selectedSkill,systemPrompt:skillDraft.text} : selectedSkill;
  const promptDirty = JSON.stringify(modules)!==JSON.stringify(current.modules);
  const dirty = promptDirty || Boolean(skillDraft);

  function select(changes) {
    setParams(previous=>{
      const next = new URLSearchParams(previous);
      for (const [key,value] of Object.entries(changes)) next.set(key,value);
      return next;
    },{replace:true});
    action.setNotice(null);
  }
  function editTemplate(owner, field, value) {
    if (skillDraft) return '请先保存或放弃当前 Skill 的修改。';
    const issue = templateIssue(value,field);
    if (issue) return issue;
    if (value.length>18000) return '模板不能超过 18000 字。';
    const next = {...modules,[owner]:{...modules[owner],[field]:value}};
    setModules(next);
    onDirtyChange(JSON.stringify(next)!==JSON.stringify(current.modules));
    action.setNotice(null);
    return '';
  }
  function editSkill(text) {
    if (promptDirty) return '请先保存或放弃模板修改。';
    const issue = skillBodyIssue(text);
    if (issue) return issue;
    if (text.length>8000) return 'Skill 正文不能超过 8000 字。';
    const base = skillDraft || {id:selectedSkill.id,revision:selectedSkill.revision,original:selectedSkill.systemPrompt};
    const next = text===base.original ? null : {...base,text};
    setSkillDraft(next);
    onDirtyChange(Boolean(next));
    action.setNotice(null);
    return '';
  }
  function discard() {
    setModules(structuredClone(current.modules));
    setSkillDraft(null);
    setNote('');
    onDirtyChange(false);
    action.setNotice(null);
  }
  async function save(event) {
    event.preventDefault();
    if (!dirty || action.busy) return;
    await action.run(async()=>{
      let message;
      if (skillDraft) {
        const saved = await api('/api/skills/'+encodeURIComponent(skillDraft.id)+'/config',{
          systemPrompt:skillDraft.text,changeNote:note,expectedRevision:skillDraft.revision,
        });
        message = saved.warning || saved.name+' v'+saved.version+' 的业务指令已保存。';
      } else {
        const saved = await api('/api/admin/prompts',{modules,note,expectedActive:current.id});
        message = saved.id+' 已保存并生效。';
      }
      discard();
      onSaved(message);
    });
  }

  return <>
    <div className="prompt-module-tabs" aria-label="Prompt 模块">{promptModules.map(m=><button type="button" key={m.id}
      aria-pressed={m.id===definition.id} disabled={action.busy || !!skillDraft} onClick={()=>select({module:m.id,role:'system'})}>{m.name}</button>)}</div>
    <form className="admin-card prompt-form" id={formId} onSubmit={save}>
      <div className="admin-section-title"><h2>{definition.name}</h2><span>{current.id}{dirty?' · 有未保存修改':' · 当前生效'}</span></div>
      {definition.id==='skill' && <label className="prompt-skill-picker">当前 Skill
        <select aria-label="当前 Skill" value={selectedSkill?.id||''} disabled={!!skillDraft || !skills.length || action.busy}
          onChange={e=>select({skill:e.target.value})}>{skills.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>
      </label>}
      <fieldset className="prompt-edit-fields" disabled={action.busy}>
        <div className="prompt-role-tabs" aria-label="消息角色">{[['systemPrompt','system','System Prompt'],['userPrompt','user','User Prompt']].map(([field,id,label])=>
          <button type="button" key={field} aria-pressed={role===field} disabled={!!skillDraft && role!==field} onClick={()=>select({role:id})}>{label}</button>)}</div>
        <PromptRoleEditor key={[definition.id,role,skill?.id].join('/')} moduleId={definition.id} role={role} modules={modules}
          context={exampleContext(definition.id,data.preview.planner,skill,'')} slots={data.placeholders} skillLock={!!skillDraft} promptDirty={promptDirty}
          onTemplate={editTemplate} onSkill={editSkill}/>
        {dirty && <label className="prompt-change-note">{skillDraft?'本 Skill 的变更说明':'Prompt 变更说明'}
          <input aria-label="变更说明" required maxLength={300} value={note} onChange={e=>setNote(e.target.value)} placeholder="说明修改目的"/></label>}
      </fieldset>
      <AdminActions label="Prompt 操作" notice={action.notice||successNotice}>
        <button type="submit" form={formId} className="primary" disabled={action.busy||!dirty}>{skillDraft?'保存此 Skill':'保存 Prompt'}</button>
        <button type="button" disabled={action.busy||!dirty} onClick={discard}>放弃修改</button>
      </AdminActions>
    </form>
    <details className="admin-card"><summary>输入、输出和规则</summary>
      <dl className="prompt-contract">{[['输入',definition.input],['输出',definition.output],['规则',definition.rule]].map(([label,value])=>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </details>
    <ExampleRequest moduleId={definition.id} modules={modules} planner={data.preview.planner} skill={skill}/>
  </>;
}

export default function PromptPage({onDirtyChange}) {
  const resource=useResource('/api/admin/prompts'),[saved,setSaved]=useState(null);
  if(resource.error)return <LoadError error={resource.error} reload={resource.reload}/>;
  if(!resource.data)return <p>正在加载 Prompt…</p>;
  const data=resource.data,current=data.versions.find(p=>p.id===data.release.active);
  if(!current)return <LoadError error="当前没有完整的 Prompt 模板，请初始化配置。" reload={resource.reload}/>;
  return <>
    <TemplateEditor key={current.id} current={current} data={data} successNotice={saved?{text:saved}:null}
      onDirtyChange={value=>{onDirtyChange(value);if(value)setSaved(null);}}
      onSaved={message=>{setSaved(message);resource.reload();}}/>
    <details className="admin-card"><summary>保存历史（{data.versions.length} 个版本）</summary>{data.versions.map(p=><div key={p.id}><h3>{p.id} · {dateText(p.createdAt)}</h3><p>{p.note}</p><details><summary>查看当时的模板</summary><pre>{JSON.stringify(p.modules,null,2)}</pre></details></div>)}</details>
  </>;
}
