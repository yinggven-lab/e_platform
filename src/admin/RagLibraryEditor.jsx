import {useState} from 'react';
import {heading,ragLimits,sectionText,splitRuleBody} from '../../shared/rag-config.js';

export function previewSlices(section,chunking) {
  const {size,overlap}=chunking;
  if(!section || !Number.isInteger(size)||size<ragLimits.sizeMin||size>ragLimits.sizeMax||
    !Number.isInteger(overlap)||overlap<0||overlap>=size)return null;
  return splitRuleBody(sectionText(section.markdown),size,overlap);
}
function SlicePreview({section,chunking}) {
  const slices=previewSlices(section,chunking);
  return <section className="rag-slices" aria-label="实际切片预览">
    <div className="rag-heading"><h3>实际切片预览</h3><span>{slices?.length??'—'} 个片段</span></div>
    {!slices?<p className="admin-muted">填写有效窗口和重叠长度后可查看切片。</p>:!slices.length?<p className="admin-muted">填写正文后，这里会显示送入检索的片段。</p>:
      slices.map((s,i)=><details key={s.start} open={i===0}><summary>片段 {i+1} · 位置 {s.start}–{s.end} · {s.end-s.start} 字{i>0?' · 与上段重叠 '+(slices[i-1].end-s.start)+' 字':''}</summary><pre>{s.text}</pre></details>)}
  </section>;
}
const updateAt=(items,index,value)=>items.map((old,i)=>i===index?value:old);
function lists(text) {return [...new Set(text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];}
function newSection(name,groups) {return {markdown:'## '+name+'\n\n',groups,metrics:[],rules:[],aliases:[],scopeNotes:[]};}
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
export default function RagLibraryEditor({config,meta,onChange}) {
  const [docId,setDocId]=useState(config.documents[0]?.id),[position,setPosition]=useState(0);
  const [adding,setAdding]=useState(false),[title,setTitle]=useState(''),[epoch,setEpoch]=useState(0);
  const docs=config.documents,doc=docs.find(d=>d.id===docId)||docs[0],di=docs.indexOf(doc);
  const si=doc?Math.min(position,doc.sections.length-1):-1,section=doc?.sections[si];
  const options=Object.keys(meta.groups),nextGroups=section?.groups?.length?section.groups:options.slice(0,1);
  function writeDoc(value) {onChange({...config,documents:updateAt(docs,di,value)});}
  function writeSection(change) {writeDoc({...doc,sections:updateAt(doc.sections,si,{...section,...change})});}
  function addDocument(e) {
    e.preventDefault();
    const name=title.trim();
    if(!name)return;
    const stem=name.replace(/[^\p{L}\p{N}_-]+/gu,'-').slice(0,82).replace(/^-+|-+$/g,'')||'document';
    const id=uniqueName(stem,n=>docs.some(d=>d.id===n+'.md'))+'.md';
    onChange({...config,documents:[...docs,{id,header:'# '+name+'\n\n',sections:[newSection('适用规则',nextGroups)]}]});
    setDocId(id);setPosition(0);setTitle('');setAdding(false);
  }
  function deleteDoc() {
    const rest=docs.filter(d=>d!==doc);
    onChange({...config,documents:rest});setDocId(rest[Math.min(di,rest.length-1)]?.id);setPosition(0);
  }
  function addSection() {
    const name=uniqueName('新章节',n=>doc.sections.some(s=>heading(s.markdown)===n));
    writeDoc({...doc,sections:[...doc.sections,newSection(name,nextGroups)]});
    setPosition(doc.sections.length);setEpoch(epoch+1);
  }
  function deleteSection() {
    writeDoc({...doc,sections:doc.sections.filter((_,i)=>i!==si)});
    setPosition(Math.max(0,si-1));setEpoch(epoch+1);
  }
  return <div className="rag-library">
    <aside className="admin-card rag-docs">
      <div className="rag-heading"><h2>知识文档</h2><button onClick={()=>setAdding(!adding)} aria-expanded={adding}>新增文档</button></div>
      {adding&&<form className="rag-add-doc" onSubmit={addDocument}><label>新文档名称<input required maxLength={90} value={title} onChange={e=>setTitle(e.target.value)} autoFocus/></label>
        <button type="submit" disabled={!title.trim()}>创建文档</button></form>}
      <nav aria-label="RAG 知识文档">{docs.map(d=><button key={d.id} aria-pressed={doc?.id===d.id} onClick={()=>{setDocId(d.id);setPosition(0);}}>
        <strong>{heading(d.header)||'未命名文档'}</strong><small>{d.sections.length} 个章节</small></button>)}</nav>
      {!docs.length&&<p className="admin-muted">当前知识库为空，可以新增第一份文档。</p>}
    </aside>
    {doc&&<section className="admin-card rag-editor" key={doc.id}>
      <div className="rag-heading"><h2>文档编辑</h2><button className="rag-delete" onClick={deleteDoc}>删除文档</button></div>
      <label>文档标题<input maxLength={100} defaultValue={heading(doc.header)} onChange={e=>writeDoc({...doc,header:replaceHeading(doc.header,'#',e.target.value)})}/></label>
      <p className="rag-file">引用文件 <code>{doc.id}</code></p>
      <details className="rag-intro"><summary>文档简介</summary><label>简介正文<textarea rows={2} defaultValue={sectionText(doc.header)}
        onChange={e=>writeDoc({...doc,header:'# '+heading(doc.header)+'\n\n'+e.target.value+'\n\n'})}/></label></details>
      <div className="rag-section-picker"><label>当前章节<select value={si} onChange={e=>setPosition(Number(e.target.value))}>
        {!section&&<option value={-1}>暂无章节</option>}{doc.sections.map((s,i)=><option key={i} value={i}>{heading(s.markdown)||'未命名章节'}</option>)}</select></label>
        <button onClick={addSection}>新增章节</button>{section&&<button className="rag-delete" onClick={deleteSection}>删除章节</button>}</div>
      {section&&<div key={si+'-'+epoch}>
        <label>章节标题<input maxLength={100} defaultValue={heading(section.markdown)} onChange={e=>writeSection({markdown:replaceHeading(section.markdown,'##',e.target.value)})}/></label>
        <label>条款正文<textarea rows={5} defaultValue={sectionText(section.markdown)}
          onChange={e=>writeSection({markdown:'## '+heading(section.markdown)+'\n'+e.target.value+'\n\n'})}/></label>
        <details className="rag-meta"><summary>检索别名、适用范围与关联口径</summary>
          <label>检索别名（每行一个）<textarea rows={2} defaultValue={section.aliases.join('\n')} onChange={e=>writeSection({aliases:lists(e.target.value)})}/></label>
          <ReferencePicker label="可见权限组（需要全部具备）" choices={meta.groups} values={section.groups} onChange={groups=>writeSection({groups})}/>
          <ReferencePicker label="关联指标" choices={meta.metrics} values={section.metrics} onChange={metrics=>writeSection({metrics})}/>
          <ReferencePicker label="关联规则" choices={meta.rules} values={section.rules} onChange={rules=>writeSection({rules})}/>
          <label>资料边界（从正文逐句摘录，每行一条）<textarea rows={2} defaultValue={section.scopeNotes.join('\n')} onChange={e=>writeSection({scopeNotes:lists(e.target.value)})}/></label>
        </details>
        <SlicePreview section={section} chunking={config.chunking}/>
      </div>}
      {!section&&<p className="admin-muted">新增章节并填写正文，或删除这份文档。</p>}
    </section>}
  </div>;
}

export function RagStrategy({config,embedding,onChange}) {
  const c=config.chunking,r=config.ranking,expanded=r.topK>r.baseK;
  function number(label,value,min,max,update) {return <label>{label}<input type="number" value={value??''} min={min} max={max} step="1"
    onChange={e=>update(e.target.value===''?null:e.target.valueAsNumber)}/></label>;}
  function chunk(change){onChange({...config,chunking:{...c,...change}});}
  function rank(change){onChange({...config,ranking:{...r,...change}});}
  return <section className="admin-card rag-strategy"><h2>切片与检索策略</h2>
    <div className="rag-strategy-row"><div><h3>按章节切片</h3><p>每个二级标题独立成章。短条款整段保留，长条款按句末或换行切分，相邻片段尽量在句界重叠。实际位置可在文档编辑中查看。</p></div>
      <div className="rag-fields">{number('窗口长度（字）',c.size,ragLimits.sizeMin,ragLimits.sizeMax,size=>chunk({size}))}
        {number('目标重叠（字）',c.overlap,0,(c.size||1)-1,overlap=>chunk({overlap}))}</div></div>
    <div className="rag-strategy-row"><div><h3>双路召回与排序</h3><p>关键词使用 SQLite FTS5 / BM25，语义检索使用 sqlite-vec 余弦距离。先限制可见范围，再按目录匹配优先级和 RRF 排序融合。</p>
      <small>向量模型 {embedding.model} · {embedding.dimensions} 维 · {embedding.dtype}</small></div>
      <div className="rag-fields">{number('每路召回段数',r.channelK,1,ragLimits.channelMax,channelK=>rank({channelK}))}
        {number('RRF 排名常数',r.rrfConstant,1,ragLimits.rrfMax,rrfConstant=>rank({rrfConstant}))}</div></div>
    <div className="rag-strategy-row"><div><h3>送入回答的证据</h3><p>先取排名靠前的片段。开启补充后，候选片段须与问题指定的口径或已选多个章节有关联。最终回答仍逐条选择并校验原文引用。</p></div>
      <div className="rag-fields">{number('默认上下文段数',r.baseK,1,ragLimits.baseMax,baseK=>rank({baseK,topK:baseK===null?null:baseK+Number(expanded)}))}
        <label className="rag-toggle"><input type="checkbox" checked={expanded} onChange={e=>rank({topK:(r.baseK||0)+Number(e.target.checked)})}/>满足关联条件时再补一段</label></div></div>
  </section>;
}
