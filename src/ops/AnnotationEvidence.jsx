import {useState} from 'react';
import {executionStages} from '../../shared/eval-diagnosis.js';
import {humanDimensions} from '../../shared/eval-records.js';
import {hasAnnotationRecord} from '../../shared/annotation-decision.js';
import {dateText} from '../admin/api.js';
import {StepInputOutput} from '../agent/StepPayload.jsx';

export const annotationStatuses={pending:'待标注',accepted:'已完成',rejected:'不采用样本'};
export const annotationVerdicts={defect:'确认存在问题',meets_expectation:'原答符合预期'};
export function decisionLabel(status,verdict){
  if(status==='accepted')return annotationVerdicts[verdict]||'已完成标注，未记录回答质量判定';
  if(status==='rejected')return '不采用样本';
  if(status==='pending'&&verdict==='insufficient_evidence')return '证据不足，待补充';
  return null;
}

export function StepEvidence({step}){
  const [open,setOpen]=useState(false);
  return <details className="ops-step-proof" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>核对这一步的记录：{step.label}</summary>
    {open&&<>{step.error&&<p>{step.error}</p>}<StepInputOutput step={step}/></>}
  </details>;
}

export function ProblemDiagnosis({item,steps=item.steps}){
  const defect=item.status==='accepted'&&item.verdict==='defect',d=item.diagnosis;
  const step=steps?.find(s=>s.id===d?.stepId);
  if(!defect)return <><p><strong>{decisionLabel(item.status,item.verdict)||'尚无人工判定'}</strong></p>
    {item.note&&<p>{item.note}</p>}</>;
  return <dl className="ops-diagnosis">
    <dt>用户遇到的问题</dt><dd>{item.problemType||'未记录具体表现。'}</dd>
    <dt>出错位置</dt><dd><strong>{executionStages[d?.stage]||'尚未定位'}</strong>{d?.stepId&&' · '+(step?.label||d.stepId)}
      {step&&<StepEvidence step={step}/>}</dd>
    <dt>判定依据</dt><dd className="ops-saved-text">{item.note||'未记录依据。'}</dd>
    <dt>建议怎么改</dt><dd>{d?.action||'暂未记录建议。'}</dd>
  </dl>;
}

function DecisionEntry({entry,steps}){
  const isDefect=entry.status==='accepted'&&entry.verdict==='defect',hasScores=Object.keys(entry.dimensions||{}).length>0;
  return <div className="decision-entry">
    <div className="decision-heading"><strong>{decisionLabel(entry.status,entry.verdict)||'标注草稿，尚未判定'}</strong>
      <small>{entry.annotator||'未记录标注人'}{entry.updatedAt&&<> · <time dateTime={entry.updatedAt}>{dateText(entry.updatedAt)}</time></>}</small></div>
    {isDefect?<ProblemDiagnosis item={entry} steps={steps}/>:<dl className="ops-diagnosis">
      {entry.problemType&&<><dt>问题类型</dt><dd>{entry.problemType}</dd></>}
      <dt>{entry.verdict==='insufficient_evidence'?'待补充的依据':'标注依据'}</dt><dd className="ops-saved-text">{entry.note||'未记录依据。'}</dd>
    </dl>}
    {(entry.expectedAnswer||hasScores)&&<details className="decision-scores"><summary>{[entry.expectedAnswer&&'参考答法',hasScores&&'维度评分'].filter(Boolean).join('与')}</summary>
      {entry.expectedAnswer&&<p className="ops-saved-text">{entry.expectedAnswer}</p>}
      {hasScores&&<p className="ops-scores">{Object.entries(humanDimensions).map(([k,v])=><span key={k}>{v} {entry.dimensions[k]??'—'}</span>)}</p>}
    </details>}
  </div>;
}

export function AnnotationDecisionRecord({item,steps=[],emptyText='待标注，尚未保存人工判定。'}){
  const history=item?.history||[];
  return <section className="ops-decision-record" aria-label="人工标注记录">
    <h3>人工标注记录</h3>
    {item?.recheck&&<p className="ops-recheck"><strong>待复核</strong> · {item.recheck.reason} <small>{dateText(item.recheck.at)} 申请；下方保留上次判定。</small></p>}
    {hasAnnotationRecord(item)?<DecisionEntry entry={item} steps={steps}/>:<p className="admin-muted">{emptyText}</p>}
    {history.length>0&&<details className="decision-history"><summary>以往标注（{history.length} 条）</summary>
      <ol>{history.slice().reverse().map((entry,i)=><li key={entry.updatedAt||i}>
        <DecisionEntry entry={entry} steps={steps}/>
        {entry.recheck&&<p className="ops-recheck">此后申请复核：{entry.recheck.reason} · {dateText(entry.recheck.at)}</p>}
      </li>)}</ol></details>}
    {steps.length>0&&<details className="decision-trace"><summary>当时的执行记录（{steps.length} 步）</summary>
      {steps.map(step=><StepEvidence key={step.id} step={step}/>)}</details>}
  </section>;
}
