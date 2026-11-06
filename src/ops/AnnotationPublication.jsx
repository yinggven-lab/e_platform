import {useState} from 'react';
import {Link} from 'react-router';
import {LoadError} from '../admin/Admin.jsx';
import {useResource} from '../admin/api.js';
import {CaseEditor} from '../admin/CaseEditor.jsx';
import {Acceptance} from '../admin/CaseSummary.jsx';

function PublishPreview({item,head,catalog,onSaved,onClose}){
  const replay=useResource('/api/annotations/'+encodeURIComponent(item.id)+'/case-source');
  if(replay.error)return <LoadError error={replay.error} reload={replay.reload}/>;
  if(!replay.data)return <p role="status">正在读取原始提问与上下文…</p>;
  const prior=head?.draft||head?.active,source=replay.data;
  const spec={...prior,...source,turns:prior?.sourceReplay==='rewritten'?prior.turns:source.turns,
    sourceQuestion:source.question,sourceTurns:source.turns,sourceReplay:prior?.sourceReplay,
    sourceAnnotation:item.id,sourceAnnotationUpdatedAt:item.updatedAt,sourceRunId:item.runId,
    expectedReply:item.expectedAnswer,expectedReplySource:'reference',note:prior?.expectedReply===item.expectedAnswer?prior.note:item.note,
    coverage:head?.coverage,workspace:item.workspace};
  return <section aria-label="发布预览" className="annotation-publication">
    {prior&&<div className="case-specification"><section><h4>怎样算通过</h4><Acceptance item={spec} catalog={catalog}/></section></div>}
    <CaseEditor item={spec} catalog={catalog} onSaved={onSaved} onClose={onClose} publishing/>
  </section>;
}

export default function AnnotationPublication({item}){
  const catalog=useResource('/api/eval');
  const [open,setOpen]=useState(false),[notice,setNotice]=useState('');
  if(catalog.error)return <LoadError error={catalog.error} reload={catalog.reload}/>;
  if(!catalog.data)return <p role="status">正在查找关联用例…</p>;
  const head=catalog.data.cases.find(c=>{
    const v=c.draft||c.active;
    return v.sourceAnnotation===item.id && !v.copiedFrom;
  });
  const current=head?.active?.sourceAnnotationUpdatedAt===item.updatedAt && !head.draft;
  const complete=item.status==='accepted' && ['defect','meets_expectation'].includes(item.verdict) && !item.recheck;
  const link='/admin/evals/cases?case='+encodeURIComponent(head?.id||'');
  function saved(result,published){
    setOpen(false);
    setNotice((published?'已发布为正式用例 ':'已保存草稿 ')+result.id);
    catalog.reload();
  }
  return <section className="ops-publication" aria-label="评测用例">
    <h3>评测用例</h3>
    <div className="ops-links">
      {head?.active&&<Link to={link}>查看已发布用例 · {head.id}</Link>}
      {head?.draft&&<Link to={link+'&suite=draft'}>查看草稿 · {head.id}</Link>}
      {head?.draft&&!head.draft.needsReview&&!item.recheck&&<Link to={'/admin/evals?'+new URLSearchParams({mode:'single',case:head.id,suite:'draft'})}>试跑草稿</Link>}
      {complete&&!current&&!open&&item.workspace!=='coze'&&
        <button className="primary" type="button" onClick={()=>{setNotice('');setOpen(true);}}>{head?.active?'更新评测用例':'发布为评测用例'}</button>}
    </div>
    {!complete&&<small>完成标注并给出明确结论后可发布。</small>}
    {complete&&item.workspace==='coze'&&<small>这条反馈需在 Coze 工作区验证。</small>}
    {notice&&<p role="status">{notice}</p>}
    {open&&complete&&<PublishPreview item={item} head={head} catalog={catalog.data} onClose={()=>setOpen(false)} onSaved={saved}/>}
  </section>;
}
