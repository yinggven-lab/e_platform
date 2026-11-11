import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { answerInput, promptModules, renderPrompt, skillInput, templateIssue } from '../../shared/prompt-templates.js';
import { routingLabel } from '../../shared/ask-stages.js';
import { api, dateText, useAction, useResource } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { LoadError } from './Admin.jsx';
import PromptRoleEditor from './PromptRoleEditor.jsx';

const roles=[['systemPrompt','System Prompt'],['userPrompt','User Prompt']];
const sameTemplate=(a,b)=>a&&b&&roles.every(([field])=>a[field]===b[field]);
const descriptions={
  skill:'各项 Skill 共用这份回复模板。运行时填入所选 Skill 的业务指令和输出格式。',
  writing:'供各项 Skill 和统一回复引用。在这里修改，引用它的模板会一起生效。',
};
function exampleContext(id,inputs,skill,question) {
  if(id==='planner'||id==='router')return {input:{...inputs[id],question}};
  const fact={scope:'上月 · 华北',text:'上月，华北销售额为 100 元（仅为示例）。'};
  if(id==='skill')return {skill,input:skillInput({id:skill?.id,question,
    scope:{start:'2026-09-01',end:'2026-09-30',region:'华北'},facts:[{id:'F1',kind:'data',...fact}],
    prior:[],risk:{level:'high',category:'sensitive-request',reason:'示例风险类别。'}})};
  return {input:answerInput({question,facts:[{id:'f0',taskId:'t1',required:true,role:'result',purpose:'query',label:'销售额',...fact}]})};
}

function ExampleRequest({ moduleId, modules, inputs, skill }) {
  const [open,setOpen]=useState(false), [question,setQuestion]=useState('上月华北销售额是多少？'), [consumer,setConsumer]=useState(skill?'skill':'answer');
  const target=moduleId==='writing'?consumer:moduleId;
  let preview,error;
  if(open)try{
    if(target==='skill'&&!skill)throw new Error('当前没有可用于预览的 Skill。');
    preview=renderPrompt(target,modules,exampleContext(target,inputs,skill,question));
  }catch(e){error=e.message;}
  return <details className="admin-card prompt-expanded" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{moduleId==='writing'?'查看共用规范的引用效果':'查看示例模型请求'}</summary>
    {open&&<><p className="admin-muted">使用示例输入展开引用，以下是只读预览。</p>
    {moduleId==='writing'&&<label>应用位置<select value={consumer} onChange={e=>setConsumer(e.target.value)}>
      <option value="skill" disabled={!skill}>Skill 回复{skill?' · '+skill.name:''}</option><option value="answer">统一回复</option></select></label>}
    <label>示例问题<input value={question} maxLength={2000} onChange={e=>setQuestion(e.target.value)}/></label>
    {error&&<p role="alert">{error}</p>}
    {!!preview?.warnings.length&&<ul className="prompt-warnings">{preview.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
    {preview&&<div className="io-pair">{roles.map(([field,label])=><div key={field}><h3>{label}</h3>
      <pre>{preview[field]||'（无附加指令）'}</pre></div>)}</div>}</>}
  </details>;
}

function RouterTrial({ modules, dirty, version, plannerVersion }) {
  const [question,setQuestion]=useState('华东上个月卖了多少钱？'), [trial,setTrial]=useState(null);
  const request=useRef(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  const current=trial?.modules===modules&&trial.question===question?trial:null;
  async function preview(e){
    e.preventDefault();
    if(!question.trim()||current?.pending)return;
    request.current?.abort();
    const controller=new AbortController(), key={question,modules};
    request.current=controller;setTrial({...key,pending:true});
    try{
      const result=await api('/api/planner/preview',{question,routeOnly:true,modules:dirty?modules:undefined,
        expectedVersion:plannerVersion,expectedPromptVersion:version},controller.signal);
      if(!controller.signal.aborted)setTrial({...key,result});
    }catch(err){if(!controller.signal.aborted)setTrial({...key,error:err.message});}
  }
  return <section className="admin-card prompt-router-trial" aria-label="路由试问">
    <div className="admin-section-title"><h2>路由试问</h2><span>{dirty?'使用未保存草稿':'使用生效版本 '+version}</span></div>
    <p className="admin-muted">只判断这个问题会去哪里，不执行查询或 Planner。</p>
    <div className="io-pair prompt-trial-pair"><form onSubmit={preview}><label>试问内容<textarea rows={4} maxLength={7900} value={question} onChange={e=>{
      request.current?.abort();setTrial(null);setQuestion(e.target.value);
    }}/></label><button className="primary" disabled={current?.pending||!question.trim()}>{current?.pending?'正在分流…':'预览路由'}</button></form>
    <div className="prompt-trial-output"><h3>分流结果</h3>
    {current?.error&&<p className="admin-error" role="alert">{current.error}</p>}
    {current?.result&&<div className="prompt-route-result" role="status"><strong>{routingLabel(current.result.routing)}</strong>
      <p>{current.result.draft?'未保存草稿 · 基于 ':'生效版本 '}{current.result.promptVersion} · {current.result.elapsedMs} ms</p>
      {current.result.routing.reason&&<p>{current.result.routing.reason}</p>}
      {current.result.routing.source==='mock'&&<p>当前使用离线模拟；测试提示词修改需要启用模型连接。</p>}
      {current.result.routing.arguments&&<details><summary>查看路由参数</summary><pre>{JSON.stringify(current.result.routing.arguments,null,2)}</pre></details>}
    </div>}
    {!current?.result&&!current?.error&&<p className="io-placeholder" role="status">{current?.pending?'正在判断去向…':'试问后，这里显示问题的去向。'}</p>}
    </div></div>
  </section>;
}

function Editor({ moduleId, data, current, onDirtyChange, onSaved, saved }) {
  const base=current.modules[moduleId],definition=promptModules.find(m=>m.id===moduleId);
  const title=moduleId==='skill'?'Skill 共用回复模板':definition.name;
  const [draft,setDraft]=useState(base),[role,setRole]=useState('systemPrompt'),[note,setNote]=useState('');
  const [skillId,setSkillId]=useState(''),skills=data.preview.skills,skill=skills.find(s=>s.id===skillId)||skills[0];
  const modules=useMemo(()=>({...current.modules,[moduleId]:draft}),[current.modules,moduleId,draft]);
  const dirty=!sameTemplate(base,draft),action=useAction(),formId=useId();
  // Releases are newest first; a save in another editor does not create a change here.
  const versions=data.versions.filter((v,i)=>v.modules[moduleId]&&!sameTemplate(v.modules[moduleId],data.versions[i+1]?.modules[moduleId]));

  function change(value){
    const issue=templateIssue(value,role);
    if(issue)return issue;
    if(value.length>18000)return '模板不能超过 18000 字。';
    const next={...draft,[role]:value};setDraft(next);
    onDirtyChange(!sameTemplate(base,next));action.setNotice(null);
    return '';
  }
  function discard(){setDraft(base);setNote('');onDirtyChange(false);action.setNotice(null);}
  async function save(e){
    e.preventDefault();if(!dirty||!note.trim()||action.busy)return;
    await action.run(async()=>{
      const value=await api('/api/admin/prompts',{modules,note:note.trim(),expectedActive:current.id});
      onDirtyChange(false);onSaved(title+'已保存，'+value.id+' 已生效。');
    });
  }
  return <div className={'prompt-owned-workspace'+(moduleId==='router'?' with-trial':'')}>
    <div className="prompt-owned-content">
      <form id={formId} onSubmit={save} className="admin-card prompt-form">
        <div className="admin-section-title"><h2>{title}</h2><span>{current.id} · {dirty?'未保存修改':'当前生效'}</span></div>
        <p className="admin-muted">{descriptions[moduleId]||definition.description}</p>
        <fieldset className="prompt-edit-fields" disabled={action.busy}>
          {moduleId==='skill'&&<label className="prompt-skill-picker">预览用的 Skill<select value={skill?.id||''} disabled={!skills.length} onChange={e=>setSkillId(e.target.value)}>
            {skills.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
          <div className="prompt-role-tabs" role="group" aria-label="消息角色">{roles.map(([field,label])=>
            <button type="button" key={field} aria-pressed={role===field} onClick={()=>setRole(field)}>{label}</button>)}</div>
          <PromptRoleEditor key={role} moduleId={moduleId} role={role} value={draft[role]} onChange={change}
            slots={data.placeholders} context={exampleContext(moduleId,data.preview,skill,'')}/>
          {dirty&&<label className="prompt-change-note">变更说明<input required maxLength={300} value={note} onChange={e=>setNote(e.target.value)} placeholder="说明修改目的"/></label>}
        </fieldset>
        <AdminActions label={title+'操作'} notice={action.notice||saved}><button type="submit" className="primary" form={formId} disabled={!dirty||!note.trim()||action.busy}>保存{title}</button>
          <button type="button" disabled={!dirty||action.busy} onClick={discard}>放弃修改</button></AdminActions>
      </form>
      <details className="admin-card"><summary>输入、输出和规则</summary><dl className="io-pair prompt-contract">
        <div><dt>输入</dt><dd>{definition.input}</dd></div><div><dt>输出</dt><dd>{definition.output}</dd></div>
        <div className="prompt-contract-rule"><dt>规则</dt><dd>{definition.rule}</dd></div></dl></details>
      <ExampleRequest moduleId={moduleId} modules={modules} inputs={data.preview} skill={skill}/>
      <details className="admin-card prompt-history"><summary>本模块的变更记录（{versions.length}）</summary>{versions.map(v=><details key={v.id}>
        <summary>{v.id} · {dateText(v.createdAt)} · {v.note}</summary><div className="io-pair">{roles.map(([field,label])=><div key={field}>
          <h3>{label}</h3><pre>{v.modules[moduleId][field]||'（无附加指令）'}</pre></div>)}</div></details>)}</details>
    </div>
    {moduleId==='router'&&<RouterTrial modules={modules} dirty={dirty} version={current.id} plannerVersion={data.preview.plannerVersion}/>}
  </div>;
}

export default function PromptModuleEditor({ moduleId, onDirtyChange }) {
  const resource=useResource('/api/admin/prompts'),[saved,setSaved]=useState(null);
  if(resource.error)return <LoadError error={resource.error} reload={resource.reload}/>;
  if(!resource.data)return <p role="status">正在读取提示词…</p>;
  const data=resource.data,current=data.versions.find(p=>p.id===data.release.active);
  if(!current?.modules[moduleId])return <LoadError error="当前生效版本缺少这份提示词。" reload={resource.reload}/>;
  return <Editor key={current.id+moduleId} moduleId={moduleId} data={data} current={current} saved={saved}
    onDirtyChange={value=>{onDirtyChange(value);if(value)setSaved(null);}} onSaved={text=>{setSaved({text});resource.reload();}}/>;
}
