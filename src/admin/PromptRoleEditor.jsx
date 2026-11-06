import {useLayoutEffect, useRef, useState} from 'react';
import {promptDocument, promptModules} from '../../shared/prompt-templates.js';

const moduleName = id => promptModules.find(module => module.id === id)?.name || id;

function sourceLabel(part, skill) {
  switch (part.kind) {
    case 'skill.systemPrompt': return (skill?.name || '当前 Skill')+' · 业务指令';
    case 'skill.outputContract': return '输出格式 · 程序维护，只读';
    case 'unavailable': return '引用未能展开';
    default: return moduleName(part.owner);
  }
}

export default function PromptRoleEditor({moduleId, role, modules, context, slots, skillLock, promptDirty, onTemplate, onSkill}) {
  const [structure, setStructure] = useState(false);
  const [error, setError] = useState('');
  const [anchorLabel, setAnchorLabel] = useState('');
  const raw = modules[moduleId][role];
  const caret = useRef({start:raw.length,end:raw.length});
  const focusAfterInsert = useRef(null), editor = useRef(null);
  const roleName = role === 'systemPrompt' ? 'System' : 'User';
  const choices = slots.filter(slot => {
    if (slot.role !== role || !slot.modules.includes(moduleId) || slot.key==='prompts.'+moduleId+'.'+role) return false;
    // The safety Skill receives question and risk, while business Skills receive facts and scope.
    return moduleId!=='skill' || !slot.key.startsWith('input.') || Object.hasOwn(context.input,slot.key.split('.')[1]);
  });
  let parts = [], warnings = [], documentError = '';
  try {
    ({parts,warnings} = promptDocument(moduleId,role,modules,context,{keepInputs:true}));
  } catch (e) { documentError = e.message; }

  useLayoutEffect(() => {
    const pos = focusAfterInsert.current;
    if (pos === null) return;
    focusAfterInsert.current = null;
    const fields = Array.from(editor.current?.querySelectorAll('textarea') || []);
    const local = fields.find(el => el.dataset.from !== undefined && +el.dataset.from <= pos && +el.dataset.to >= pos);
    const target = local || fields.find(el => +el.dataset.after === pos);
    if (target) {
      const offset = local ? pos - Number(local.dataset.from) : target.value.length;
      target.focus();
      target.setSelectionRange(offset,offset);
    }
  },[raw]);

  function remember(el, start, outer, label) {
    caret.current = outer ? {start:outer.end,end:outer.end}
      : {start:start+el.selectionStart,end:start+el.selectionEnd};
    setAnchorLabel(outer ? label : '');
  }
  function editTemplate(owner, next) {
    const problem = onTemplate(owner,role,next);
    setError(problem);
    return !problem;
  }
  function insert(slot) {
    if (slot.role !== role || skillLock) return;
    const {start,end} = caret.current;
    const token = '{{'+slot.key+'}}', from = Math.min(start,raw.length);
    if (editTemplate(moduleId,raw.slice(0,from)+token+raw.slice(end))) {
      const pos = from+token.length;
      caret.current = {start:pos,end:pos};
      focusAfterInsert.current = pos;
    }
  }
  function editPart(part, value) {
    if (part.kind === 'skill.systemPrompt') {
      setError(onSkill(value));
    } else if (part.kind === 'module') {
      const source = modules[part.owner][role];
      editTemplate(part.owner,source.slice(0,part.start)+value+source.slice(part.end));
    }
  }

  return <div className="prompt-editor-layout">
    <section ref={editor} className="prompt-role-editor" aria-label={roleName+' Prompt 正文'}>
      <div className="prompt-editor-heading"><h3>{structure?'拼接结构':'正文'}</h3>
        <button type="button" aria-pressed={structure} disabled={skillLock} onClick={()=>{
          setStructure(!structure); setAnchorLabel(''); setError(''); caret.current = {start:raw.length,end:raw.length};
        }}>{structure?'返回正文':'编辑拼接结构'}</button></div>
      {structure ? <textarea className="mono" rows={10} aria-label={roleName+' 拼接结构'} spellCheck={false}
        data-from={0} data-to={raw.length} maxLength={18000} value={raw}
        onSelect={e=>remember(e.currentTarget,0)} onChange={e=>editTemplate(moduleId,e.target.value)}/> :
        documentError ? <p role="alert">{documentError}</p> : <div className="prompt-document">
          {parts.map(part => {
            if (part.kind==='module' && part.text && !part.text.trim()) return <div key={part.id} className="prompt-break" aria-hidden="true"/>;
            const label = sourceLabel(part,context.skill);
            const key = part.trail.at(-1);
            const skillBody = part.kind==='skill.systemPrompt';
            const readOnly = skillBody ? promptDirty || !context.skill?.revision : part.kind!=='module' || skillLock;
            const hint = skillBody && promptDirty ? '保存或放弃模板修改后，可编辑此 Skill。'
              : skillLock && part.kind==='module' ? '保存或放弃 Skill 修改后，可编辑模板。' : '';
            return <label className={'prompt-fragment'+(key?' is-reference':'')} data-source={key || moduleId} key={part.id}>
              <span className="prompt-source-name">{label}{key && <code>{'{{'+key+'}}'}</code>}</span>
              <textarea aria-label={roleName+' · '+label} spellCheck={false} readOnly={readOnly}
                rows={Math.min(14,Math.max(1,part.text.trimEnd().split('\n').length))}
                data-from={!part.outer?part.start:undefined} data-to={!part.outer?part.end:undefined}
                data-after={part.outer?.end} value={part.kind==='unavailable'?'':part.text} placeholder={part.kind==='unavailable'?'无法取得该片段的正文':'暂无正文'}
                onFocus={e=>remember(e.currentTarget,part.start,part.outer,label)}
                onSelect={e=>remember(e.currentTarget,part.start,part.outer,label)}
                onChange={e=>editPart(part,e.target.value)}/>
              {hint&&<small className="prompt-edit-hint">{hint}</small>}
            </label>;
          })}
        </div>}
      {error && <p role="alert" className="prompt-field-error">{error}</p>}
      {warnings.map(warning=><p role="status" className="prompt-field-error" key={warning}>{warning}</p>)}
    </section>
    <aside className="prompt-slots" aria-label={roleName+' 占位符清单'}>
      <h3>{roleName} 可插入{role==='systemPrompt'?'片段':'变量与片段'}</h3>
      {choices.length===0 ? <p className="admin-muted">此模块的 {roleName} 正文直接填写。</p> : <>
        <p className="admin-muted">{skillLock?'先保存或放弃正在编辑的 Skill 正文。':anchorLabel?'将插在「'+anchorLabel+'」引用之后。':'插入到本模块的光标位置。'}</p>
        <ul>{choices.map(slot=><li key={slot.key}><button type="button" disabled={skillLock}
          title={slot.description} aria-label={'插入 '+slot.key} onMouseDown={e=>e.preventDefault()} onClick={()=>insert(slot)}>
          <span>{slot.label}</span><code>{'{{'+slot.key+'}}'}</code></button></li>)}</ul>
      </>}
    </aside>
  </div>;
}
