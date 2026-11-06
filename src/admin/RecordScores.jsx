import {CircleCheck,CircleX,Clock,MessageSquare,FlaskConical,TriangleAlert,CircleHelp} from 'lucide-react';
import {checkDimensions,humanDimensions,recordStatuses,sourceLabels} from '../../shared/eval-records.js';

export function RecordStatus({status}){
  const Icon=({PASS:CircleCheck,FAIL:CircleX,ERROR:TriangleAlert,REVIEW:Clock})[status]||CircleHelp;
  return <span className={'ev-status ev-'+status}><Icon size={13}/>{recordStatuses[status]}</span>;
}
export function RecordSource({source}){
  const Icon=source==='evaluation'?FlaskConical:MessageSquare;
  return <span className={'ev-source ev-'+source}><Icon size={13}/>{sourceLabels[source]}</span>;
}
export function RecordScores({row}){
  const groups=row.groups,hasChecks=Object.keys(groups).length>0;
  const dims=groups.other?{...checkDimensions,other:'其他检查'}:checkDimensions;
  return <div className="ev-scores">
    {row.rubricVersion&&<p className="ev-rubric-score"><strong>{row.score==null?'总分待定':row.score.toFixed(1)+' / 100'}</strong> · 逐轮评分</p>}
    {!row.rubricVersion&&(hasChecks||row.source==='evaluation')&&<div aria-label="分项检查结果">
      <small>分项检查 <span>通过项 / 检查项{row.hasJudge?' · 包含 AI 评审结果':''}</span></small>
      <dl className="ev-score-grid">{Object.entries(dims).map(([key,label])=>{
        const g=groups[key];
        return <div key={key} className={g?(g.failed?'ev-missed':g.pending?'ev-pending':'ev-met'):'ev-no-score'}>
          <dt>{label}</dt><dd>{g?g.passed+' / '+g.total:'未检查'}{g?.pending>0&&<sup>{g.pending} 待核</sup>}</dd></div>;
      })}</dl></div>}
    {(row.source==='conversation'||row.human.length>0)&&(row.human.length?row.human.map(mark=><div key={mark.id} aria-label="人工六维评分">
      <small>人工评分 <span>满分 5 分{mark.status==='pending'?' · 待确认':mark.status==='rejected'?' · 标注已驳回':''}{row.human.length>1?' · '+mark.question:''}</span></small>
      <dl className="ev-score-grid">{Object.entries(humanDimensions).map(([key,label])=><div key={key} className={mark.dimensions[key]==null?'ev-no-score':''}>
        <dt>{label}</dt><dd>{mark.dimensions[key]==null?'未评分':mark.dimensions[key]+' / 5'}</dd></div>)}</dl></div>)
      :<p className="ev-no-human">{!hasChecks?'未保存检查结果。':''}尚无人工评分</p>)}
  </div>;
}
