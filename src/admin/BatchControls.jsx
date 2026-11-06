import {useRef,useState} from 'react';
import {Link} from 'react-router';
import {AdminActions} from './AdminLayout.jsx';
import {api,useAction} from './api.js';
import {batchTitle} from '../../shared/eval-records.js';
import {suiteLabels} from '../../shared/eval-suite.js';

export default function BatchControls({cases,source,suite,promptId,running,onStarted}){
  const [scope,setScope]=useState(source?'selected':'all'),[ids,setIds]=useState(source?.caseIds||[]);
  const [name,setName]=useState(''),[versionLabel,setVersion]=useState(''),[changeNote,setNote]=useState(''),[search,setSearch]=useState('');
  const busy=useRef(false),submission=useRef(null),action=useAction();
  const enabled=cases;
  const shown=enabled.filter(c=>(c.id+' '+c.name+' '+c.category).toLowerCase().includes(search.trim().toLowerCase()));
  function toggle(id){setIds(list=>list.includes(id)?list.filter(c=>c!==id):[...list,id]);}
  async function start(){
    if(busy.current)return;
    busy.current=true;
    try{
      const body={promptId,suite,interactive:true,...(name.trim()?{name:name.trim()}:{}),...(versionLabel.trim()?{versionLabel:versionLabel.trim()}:{}),changeNote:changeNote.trim()};
      if(scope==='selected'){
        body.caseIds=ids;
        if(source)body.rerunOf=source.id;
      }
      const signature=JSON.stringify(body);
      if(submission.current?.signature!==signature)submission.current={signature,id:crypto.randomUUID()};
      const {batchId}=await api('/api/eval/batch/run',{...body,requestId:submission.current.id});
      submission.current=null;
      onStarted(batchId);
    }finally{busy.current=false;}
  }
  return <><div className="ops-filters">
    <label>批次名称<input maxLength={160} placeholder="例如，风控回归" value={name} onChange={e=>setName(e.target.value)}/></label>
    <label>版本标签<input maxLength={100} placeholder={promptId} value={versionLabel} onChange={e=>setVersion(e.target.value)}/></label></div>
    <label>变更说明<textarea rows={2} maxLength={2000} placeholder="本次核对哪项修改？" value={changeNote} onChange={e=>setNote(e.target.value)}/></label>
    {source&&scope==='selected'&&<p>已从 <Link to={'/admin/evals/reports?job='+source.id}>{batchTitle(source)}</Link> 带入用例，按当前{suiteLabels[suite]}版本重新执行。</p>}
    <fieldset><legend>用例范围</legend><div className="ops-links">
      <label><input type="radio" checked={scope==='all'} onChange={()=>setScope('all')}/> 全部{suiteLabels[suite]}用例（{enabled.length} 条）</label>
      <label><input type="radio" checked={scope==='selected'} onChange={()=>setScope('selected')}/> 指定用例（已选 {ids.length} 条）</label></div>
      {scope==='selected'&&<><label>查找待选用例<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="编号、名称或分类"/></label>
        <div className="eval-case-picker">{shown.map(c=><label key={c.id}><input type="checkbox" checked={ids.includes(c.id)} onChange={()=>toggle(c.id)}/>
          {c.id} · {c.name}</label>)}
          {ids.filter(id=>!enabled.some(c=>c.id===id)).map(id=><label key={id}><input type="checkbox" checked onChange={()=>toggle(id)}/>{id} · 已停用或不可用</label>)}
        </div></>}
    </fieldset>
    <AdminActions label="批量评测操作" notice={action.notice}><button className="primary" disabled={action.busy||running||!promptId||!enabled.length||scope==='selected'&&!ids.length}
      onClick={()=>action.run(start)}>{action.busy?'运行中…':'运行'}</button></AdminActions></>;
}
