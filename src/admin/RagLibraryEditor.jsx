import {useRef,useState} from 'react';
import {heading,ragLimits,sectionText} from '../../shared/rag-config.js';

const updateAt=(items,index,value)=>items.map((old,i)=>i===index?value:old);
const lines=text=>[...new Set(text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];
const newSection=(name,groups)=>({markdown:'## '+name+'\n\n',groups,metrics:[],rules:[],aliases:[],scopeNotes:[]});
function uniqueName(stem,exists) {
  let name=stem;
  for(let i=2;exists(name);i++)name=stem+' '+i;
  return name;
}
function replaceHeading(block,level,title) {return level+' '+title+(block.includes('\n')?block.slice(block.indexOf('\n')):'\n\n');}
function ReferencePicker({label,choices,values,onChange}) {
  return <fieldset className="rag-checks"><legend>{label}</legend>
    {Object.entries(choices).map(([id,title])=><label key={id}><input type="checkbox" checked={values.includes(id)}
      onChange={e=>onChange(e.target.checked?[...values,id]:values.filter(v=>v!==id))}/>{title}</label>)}
  </fieldset>;
}

function PassageCatalog({inventory,onEdit,onAddSection}) {
  const list=useRef(null);
  const {documents}=inventory;
  const [reading,setReading]=useState(documents[0]?.id);
  const current=documents.some(d=>d.id===reading)?reading:documents[0]?.id;
  function syncReading() {
    const pane=list.current,top=pane.getBoundingClientRect().top;
    const visible=Array.from(pane.children).find(group=>group.getBoundingClientRect().bottom>top+1);
    if(visible)setReading(visible.dataset.doc);
  }
  function showDocument(index) {
    const pane=list.current,group=pane.children[index];
    pane.scrollTop+=group.getBoundingClientRect().top-pane.getBoundingClientRect().top;
    group.focus({preventScroll:true});
    setReading(documents[index].id);
  }
  if(!documents.length)return <p className="rag-empty">知识库里还没有资料。点击「新增文档」即可写入第一条。</p>;
  return <div className="rag-catalog">
    <nav aria-label="知识文档目录" className="rag-index">{documents.map((d,index)=><button key={d.id} aria-current={d.id===current?'true':undefined} onClick={()=>showDocument(index)}>
      <span><strong>{d.title||'未命名文档'}</strong><small>{d.sections.map(s=>s.title||'未命名章节').join('、')||'暂无章节'}</small></span>
      <span className="rag-count">{d.count} 段</span></button>)}</nav>
    <div className="rag-reader" ref={list} onScroll={syncReading} tabIndex={0} role="region" aria-label="全部知识片段原文">
      {documents.map(d=><section key={d.id} data-doc={d.id} tabIndex={-1} aria-label={d.title||'未命名文档'}>
        <div className="rag-doc-head"><h3>{d.title||'未命名文档'}</h3><div>
          <button onClick={()=>onEdit(d.id,null)} aria-label={'编辑文档 '+d.title}>编辑文档</button>
          <button onClick={()=>onAddSection(d.id)} aria-label={'为'+d.title+'新增章节'}>新增章节</button></div></div>
        {!d.sections.length&&<p className="rag-empty">此文档尚无章节。</p>}
        {d.sections.map((s,i)=><div className="rag-read-section" key={i}>
          <div className="rag-section-head"><h4>{s.title||'未命名章节'}</h4>
            <button aria-label={'编辑章节 '+d.title+' · '+s.title} onClick={()=>onEdit(d.id,i)}>编辑</button></div>
          {s.chunks.map(c=><div className="rag-piece" key={c.start}>
            <span className="rag-piece-id">片段 {c.number}</span> {c.topic&&<strong>{c.topic}</strong>} <span className="rag-offset">原文 {c.start}–{c.end}</span>
            <p>{c.text}</p></div>)}
          {!s.chunks.length&&<p className="rag-empty">{s.body||'章节正文为空。'}</p>}
        </div>)}
      </section>)}
    </div>
  </div>;
}

function RagStrategy({config,embedding,onChange}) {
  const r=config.ranking,expanded=r.topK>r.baseK;
  function number(label,value,min,max,update) {return <label>{label}<input type="number" value={value??''} min={min} max={max} step="1"
    onChange={e=>update(e.target.value===''?null:e.target.valueAsNumber)}/></label>;}
  function rank(change){onChange({...config,ranking:{...r,...change}});}
  return <details className="rag-strategy"><summary>检索设置</summary>
    <div className="rag-fields">{number('每路召回段数',r.channelK,1,ragLimits.channelMax,channelK=>rank({channelK}))}
      {number('RRF 排名常数',r.rrfConstant,1,ragLimits.rrfMax,rrfConstant=>rank({rrfConstant}))}
      {number('默认选中段数',r.baseK,1,ragLimits.baseMax,baseK=>rank({baseK,topK:baseK===null?null:baseK+Number(expanded)}))}
      <label className="rag-toggle"><input type="checkbox" checked={expanded} onChange={e=>rank({topK:(r.baseK||0)+Number(e.target.checked)})}/>满足关联条件时再补一段</label></div>
    <p>先按权限筛选，再用 BM25 和向量分别查找，以目录匹配和 RRF 合并排名。向量模型 {embedding.model}，{embedding.dimensions} 维，{embedding.dtype}，使用 sqlite-vec。</p>
  </details>;
}

export default function RagLibraryEditor({config,inventory,meta,dirty,onChange}) {
  const [edit,setEdit]=useState(null),[adding,setAdding]=useState(false),[title,setTitle]=useState('');
  const docs=config.documents,di=docs.findIndex(d=>d.id===edit?.id),doc=docs[di];
  const si=edit?.index,section=doc?.sections[si];
  const defaultGroups=Object.keys(meta.groups).slice(0,1);
  function editAt(id,index) {setAdding(false);setEdit({id,index});}
  function writeDoc(value) {onChange({...config,documents:updateAt(docs,di,value)});}
  function writeSection(change) {writeDoc({...doc,sections:updateAt(doc.sections,si,{...section,...change})});}
  function addDocument(e) {
    e.preventDefault();
    const name=title.trim();
    if(!name)return;
    const stem=name.replace(/[^\p{L}\p{N}_-]+/gu,'-').slice(0,82).replace(/^-+|-+$/g,'')||'document';
    const id=uniqueName(stem,n=>docs.some(d=>d.id.toLowerCase()===(n+'.md').toLowerCase()))+'.md';
    onChange({...config,documents:[...docs,{id,header:'# '+name+'\n\n',sections:[newSection('适用规则',defaultGroups)]}]});
    setTitle('');editAt(id,0);
  }
  function addSection(id) {
    const i=docs.findIndex(d=>d.id===id),target=docs[i];
    const name=uniqueName('新章节',n=>target.sections.some(s=>heading(s.markdown)===n));
    const groups=target.sections[0]?.groups||defaultGroups;
    onChange({...config,documents:updateAt(docs,i,{...target,sections:[...target.sections,newSection(name,groups)]})});
    editAt(id,target.sections.length);
  }
  function remove() {
    if(section)writeDoc({...doc,sections:doc.sections.filter((_,i)=>i!==si)});
    else onChange({...config,documents:docs.filter(d=>d!==doc)});
    setEdit(null);
  }
  return <section className="admin-card rag-library" aria-labelledby="rag-library-title">
    <header className="rag-bar"><div><h2 id="rag-library-title">{dirty?'草稿知识库':'当前知识库'}</h2>
      <p>{docs.length} 份文档 · {inventory.sectionCount} 个章节 · <strong>{inventory.total} 个知识片段</strong></p></div>
      <button aria-expanded={adding} onClick={()=>{setAdding(!adding);setEdit(null);}}>新增文档</button></header>
    {adding&&<form className="rag-add" onSubmit={addDocument}><label>新文档名称<input autoFocus required maxLength={90} value={title} onChange={e=>setTitle(e.target.value)}/></label>
      <button type="submit" disabled={!title.trim()}>创建文档</button></form>}
    <PassageCatalog inventory={inventory} onEdit={editAt} onAddSection={addSection}/>
    <div className="rag-cut-info">每段对应章节中的一条业务规则，保留条件和例外。
      <RagStrategy config={config} embedding={meta.embedding} onChange={onChange}/></div>
    {doc&&<section className="rag-edit" key={doc.id+'-'+si} aria-label={section?'编辑章节':'编辑文档'}>
      <div className="rag-bar"><h3>{section?'编辑章节 · ':'编辑文档 · '}{heading(doc.header)}</h3><button onClick={()=>setEdit(null)}>收起编辑</button></div>
      {section?<><label>章节标题<input autoFocus maxLength={100} defaultValue={heading(section.markdown)}
        onChange={e=>writeSection({markdown:replaceHeading(section.markdown,'##',e.target.value)})}/></label>
        <label>条款正文<textarea rows={6} aria-describedby="rag-rule-format" defaultValue={sectionText(section.markdown)}
          onChange={e=>writeSection({markdown:'## '+heading(section.markdown)+'\n'+e.target.value+'\n\n'})}/></label>
        <small id="rag-rule-format">多条规则可用「### 规则名」分别命名。把条件和例外写在所属规则下。</small>
        <details><summary>检索别名、适用权限与关联口径</summary>
          <label>检索别名（每行一个）<textarea rows={2} defaultValue={section.aliases.join('\n')} onChange={e=>writeSection({aliases:lines(e.target.value)})}/></label>
          <ReferencePicker label="可见权限组（需要全部具备）" choices={meta.groups} values={section.groups} onChange={groups=>writeSection({groups})}/>
          <ReferencePicker label="关联指标" choices={meta.metrics} values={section.metrics} onChange={metrics=>writeSection({metrics})}/>
          <ReferencePicker label="关联规则" choices={meta.rules} values={section.rules} onChange={rules=>writeSection({rules})}/>
          <label>资料边界（从正文逐句摘录，每行一条）<textarea rows={2} defaultValue={section.scopeNotes.join('\n')} onChange={e=>writeSection({scopeNotes:lines(e.target.value)})}/></label>
        </details></>:<><label>文档标题<input autoFocus maxLength={100} defaultValue={heading(doc.header)}
          onChange={e=>writeDoc({...doc,header:replaceHeading(doc.header,'#',e.target.value)})}/></label>
        <label>文档简介<textarea rows={2} defaultValue={sectionText(doc.header)}
          onChange={e=>writeDoc({...doc,header:'# '+heading(doc.header)+'\n\n'+e.target.value+'\n\n'})}/></label>
        <p className="admin-muted">引用文件 {doc.id}</p></>}
      <button className="rag-delete" onClick={remove}>{section?'删除章节':'删除文档'}</button>
    </section>}
  </section>;
}
