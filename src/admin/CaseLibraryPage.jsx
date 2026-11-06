import { useEffect,useRef,useState } from 'react';
import { useSearchParams } from 'react-router';
import { api,useResource,useAction } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { Notice,LoadError } from './Admin.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import {CaseEditor,EnumField} from './CaseEditor.jsx';
import {difficulties,evalDimensions,riskLabels,riskLevels} from '../../shared/eval-case.js';
import {suiteLabels} from '../../shared/eval-suite.js';
import RubricEditor from './RubricEditor.jsx';
import CaseSummary from './CaseSummary.jsx';
import {CoverageMatrix,LibraryOverview} from './CaseCoverage.jsx';
import {businessTasks,questionForms} from '../../shared/case-coverage.js';
import './case-library.css';
const initialFilters={enabled:'',task:'',form:'',difficulty:'',evalDimension:'',riskLevel:'',source:'',suite:'regression'};
export default function CaseLibraryPage(){
 const r=useResource('/api/eval'),a=useAction(),[params]=useSearchParams(),[edit,setEdit]=useState(null),[search,setSearch]=useState(()=>params.get('case')||'');
 const [filters,setFilters]=useState(()=>({...initialFilters,suite:params.get('suite')==='draft'?'draft':'regression'})),[page,setPage]=useState(1),[deleting,setDeleting]=useState(null);
 const issueId=params.get('issue'),catalogItems=r.data?.cases;
 const opened=useRef(null),[sourceError,setSourceError]=useState('');
 const editorRef=useRef(null),listRef=useRef(null);
 useEffect(()=>{if(edit)editorRef.current?.scrollIntoView({block:'start'});},[edit]);
 useEffect(()=>{
   const key=issueId;
   if(!key){opened.current=null;return;}
   if(!catalogItems||opened.current===key)return;
   const abort=new AbortController();
   async function load(){
     const data=await api('/api/admin/badcases/'+encodeURIComponent(issueId),undefined,abort.signal);
     if(abort.signal.aborted)return;
     if((!data.evaluationId && (data.requestId||data.runId)) || data.feedbackId || ['用户反馈','数据标注','人工标注'].includes(data.source))throw new Error('请从对应标注核对并发布这条用例。');
     setEdit({question:data.request?.question||data.question,turns:data.evaluation?.turns,context:data.request?.context,sourceIssue:data.id});
     opened.current=key;
     setSourceError('');
   }
   load().catch(err=>{if(!abort.signal.aborted)setSourceError(err.message);});
   return ()=>abort.abort();
 },[issueId,catalogItems]);
 if(r.error)return <LoadError error={r.error} reload={r.reload}/>;
 const filterBy=(k,v)=>{setFilters(s=>({...s,[k]:v}));setPage(1);};
 const query=search.trim().toLowerCase();
 const entries=(catalogItems||[]).flatMap(head=>{
   if(filters.enabled && head.enabled!==(filters.enabled==='enabled'))return [];
   const suites=['regression','draft'].filter(suite=>{
     const version=suite==='draft'?head.draft:head.active;
     if(!version || (filters.suite && filters.suite!==suite))return false;
     if(filters.source && filters.source!==(version.originFeedbackId?'dislike':'library'))return false;
     return ['difficulty','evalDimension','riskLevel'].every(key=>!filters[key]||version[key]===filters[key]) &&
       [version.id,version.name,version.question,...(version.tags||[]),...(version.turns||[])].join(' ').toLowerCase().includes(query);
   });
   return suites.length?[{head,suites}]:[];
 });
 const suite=filters.suite||'regression';
 const shown=entries.filter(({head})=>(!filters.task||(filters.task==='unclassified'?!head.coverage:head.coverage?.tasks.includes(filters.task)))&&
   (!filters.form||head.coverage?.form===filters.form));
 function selectCell(task,form){setFilters(f=>({...f,suite,task,form}));setPage(1);requestAnimationFrame(()=>listRef.current?.scrollIntoView({block:'start'}));}
 const pages=Math.max(1,Math.ceil(shown.length/12)),current=Math.min(page,pages);
 async function toggle(c){await api('/api/eval/cases/'+c.id,{enabled:!c.enabled,expectedRevision:c.revision},undefined,'PATCH');r.reload();}
 return <div className="case-library"><LibraryOverview entries={shown} suite={suite} loaded={!!r.data}/>
 <section className="admin-card case-library-filters"><div className="admin-section-title"><h2>筛选用例</h2>
 {(Object.keys(filters).some(k=>filters[k]!==initialFilters[k])||search)&&<button onClick={()=>{setFilters(initialFilters);setSearch('');setPage(1);}}>清除筛选</button>}</div>
 <div className="grouped-filters"><label>查找用例<input value={search} placeholder="名称、问题、标签或编号" onChange={e=>{setSearch(e.target.value);setPage(1);}}/></label>
 <EnumField label="用例来源" value={filters.source} onChange={v=>filterBy('source',v)} options={['library','dislike']} labels={{library:'评测集',dislike:'对话点踩'}} all="全部"/>
 <EnumField label="版本用途" value={filters.suite} onChange={v=>filterBy('suite',v)} options={['regression','draft']} labels={{...suiteLabels,regression:"正式用例",draft:"草稿"}}/>
 <EnumField label="业务任务" value={filters.task} onChange={v=>filterBy('task',v)} options={[...Object.keys(businessTasks),'unclassified']} labels={{...businessTasks,unclassified:'待分类'}} all="全部"/>
 <EnumField label="提问情形" value={filters.form} onChange={v=>filterBy('form',v)} options={Object.keys(questionForms)} labels={questionForms} all="全部"/>
 </div><details className="case-extra-filters"><summary>更多筛选{(filters.enabled||filters.riskLevel||filters.difficulty||filters.evalDimension)?'（已选）':''}</summary>
 <div className="grouped-filters"><EnumField label="启用状态" value={filters.enabled} onChange={v=>filterBy('enabled',v)} options={['enabled','disabled']} labels={{enabled:'已启用',disabled:'已停用'}} all="全部"/>
 {[[difficulties,'difficulty','难度'],[riskLevels,'riskLevel','风险'],[evalDimensions,'evalDimension','评测维度']].map(([options,key,label])=><EnumField key={key} label={'筛选'+label} value={filters[key]} onChange={v=>filterBy(key,v)} options={options} labels={key==='riskLevel'?riskLabels:undefined} all="全部"/>)}</div></details>
 </section>{r.data&&<CoverageMatrix entries={entries} suite={suite} task={filters.task} form={filters.form} onSelect={selectCell}/>}<Notice value={a.notice}/>
 {sourceError&&issueId&&<LoadError error={sourceError} reload={r.reload}/>}
 {!edit&&<AdminActions label="评测集操作"><button className="primary" onClick={()=>setEdit({})}>新增</button></AdminActions>}
 {edit&&r.data&&<div ref={editorRef}>{edit.rubric?<RubricEditor key={edit.revision} item={edit} catalog={r.data} onClose={()=>setEdit(null)} onSaved={r.reload}/>:
   <CaseEditor key={edit.revision||edit.id||edit.sourceAnnotation||edit.sourceIssue||'new'} item={edit} catalog={r.data} onClose={()=>setEdit(null)} onSaved={result=>{r.reload();setFilters({...initialFilters,suite:'draft'});setSearch(result.id);setPage(1);}}/>}</div>}
 <section className="case-library-list" aria-label="用例列表" ref={listRef}>
 {(filters.task||filters.form)&&<div className="case-selection"><strong>{[businessTasks[filters.task]||(filters.task?'待分类':''),questionForms[filters.form]].filter(Boolean).join(' · ')}（{shown.length} 题）</strong>
   <button onClick={()=>{setFilters(f=>({...f,task:'',form:''}));setPage(1);}}>取消分类筛选</button></div>}
 {!r.data&&<p role="status">正在读取用例…</p>}
 {shown.slice((current-1)*12,current*12).map(({head:item,suites})=><CaseSummary key={item.id} item={item} suites={suites} catalog={r.data} busy={a.busy}
   onEdit={()=>setEdit(item.draft||item.active)} onToggle={()=>a.run(()=>toggle(item))} onDelete={()=>setDeleting(item)}
   onClassify={(coverage,done)=>a.run(async()=>{await api('/api/eval/cases/'+item.id,{coverage,expectedRevision:item.revision},undefined,'PATCH');r.reload();done();})}
   onCopy={()=>a.run(async()=>{const copy=await api('/api/eval/cases/'+item.id+'/copy',{expectedRevision:item.revision});r.reload();setEdit(copy);})}
   onConfirm={()=>a.run(async()=>{if(!window.confirm('将这份草稿纳入正式回归？之后正式测试将使用这份预期。'))return;await api('/api/eval/cases/'+item.id+'/confirm',{revision:item.draft.revision,confirm:true});r.reload();})}/>)}
 {r.data&&!shown.length&&<p className="admin-muted">没有符合当前筛选的用例。</p>}<div className="ops-links"><button disabled={current===1} onClick={()=>setPage(current-1)}>上一页</button><span>{shown.length} 条 · {current}/{pages} 页</span><button disabled={current>=pages} onClick={()=>setPage(current+1)}>下一页</button></div></section>
 {deleting&&<ConfirmDialog title="从评测集删除用例" confirmLabel="删除用例" busy={a.busy} onCancel={()=>setDeleting(null)} onConfirm={()=>a.run(async()=>{await api('/api/eval/cases/'+deleting.id,{expectedRevision:deleting.revision},undefined,'DELETE');setDeleting(null);if(edit?.id===deleting.id)setEdit(null);r.reload();})}><p>{deleting.name} 将移出评测集。已保存报告保留当时的输入和结果。</p></ConfirmDialog>}</div>;
}
