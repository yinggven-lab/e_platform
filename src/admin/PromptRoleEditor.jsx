import { useLayoutEffect, useRef, useState } from 'react';

// Edit only this module's source. References are expanded in the read-only preview.
export default function PromptRoleEditor({ moduleId, role, value, slots, context, onChange }) {
  const input=useRef(null), range=useRef(null), afterInsert=useRef(null);
  const [error,setError]=useState('');
  const roleName=role==='systemPrompt'?'System':'User';
  const choices=slots.filter(slot=>slot.role===role&&slot.modules.includes(moduleId)&&slot.key!=='prompts.'+moduleId+'.'+role
    &&(moduleId!=='skill'||!slot.key.startsWith('input.')||Object.hasOwn(context.input,slot.key.split('.')[1])));

  useLayoutEffect(()=>{
    if(afterInsert.current===null)return;
    input.current.focus();
    input.current.setSelectionRange(afterInsert.current,afterInsert.current);
    afterInsert.current=null;
  },[value]);

  function edit(next) {
    const issue=onChange(next);
    setError(issue);
    return !issue;
  }
  function insert(key) {
    const [start,end]=range.current||[value.length,value.length];
    const token='{{'+key+'}}';
    if(edit(value.slice(0,start)+token+value.slice(end))){
      afterInsert.current=start+token.length;
      range.current=[afterInsert.current,afterInsert.current];
    }
  }
  return <div className={'prompt-editor-layout'+(choices.length?'':' single-source')}>
    <div className="prompt-role-editor">
      <label className="prompt-source-label">{roleName} Prompt 正文
        <textarea ref={input} rows={role==='systemPrompt'?8:4} maxLength={18000} spellCheck={false}
          value={value} aria-invalid={!!error} onChange={e=>edit(e.target.value)}
          onSelect={e=>{range.current=[e.currentTarget.selectionStart,e.currentTarget.selectionEnd];}}/>
      </label>
      {error&&<p role="alert" className="prompt-field-error">{error}</p>}
    </div>
    {choices.length>0&&<aside className="prompt-slots" aria-label={roleName+' 占位符清单'}>
      <h3>可插入的{role==='systemPrompt'?'引用':'变量与引用'}</h3>
      <ul>{choices.map(slot=><li key={slot.key}><button type="button"
        title={slot.description} aria-label={'插入 '+slot.key} onMouseDown={e=>e.preventDefault()} onClick={()=>insert(slot.key)}>
        <span>{slot.label}</span><code>{'{{'+slot.key+'}}'}</code></button></li>)}</ul>
    </aside>}
  </div>;
}
