import {useState} from 'react';
import {Link} from 'react-router';
import {api,useAction} from './api.js';
import {AdminActions} from './AdminLayout.jsx';
import {methodsForMetrics} from '../../shared/calculation-methods.js';
import {behaviors,caseFields,difficulties,evalDimensions,riskLabels,riskLevels,refusalReasons} from '../../shared/eval-case.js';
import {AdditionalScopes,DimensionChoices,ScopeSelectors} from './QueryScopeFields.jsx';
import {validCoverage} from '../../shared/case-coverage.js';
import {CoverageFields} from './CaseCoverage.jsx';
import {RouteFields} from './RouteFields.jsx';

const lines=text=>text.split('\n').map(v=>v.trim()).filter(Boolean);
export function EnumField({label,value,onChange,options,labels,all}){
  return <label>{label}<select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>{all&&<option value="">{all}</option>}{options.map(v=><option value={v} key={v}>{labels?.[v]||v}</option>)}</select></label>;
}
export function CaseEditor({item,catalog,onClose,onSaved,publishing=false}) {
 const a=useAction();
 const [f,setF]=useState(()=>({...item,...caseFields(item),name:item.name||'',expectedReply:item.expectedReplySource==='rules'?'':item.expectedReply||'',turnsText:(item.turns||[item.question||'']).join('\n'),
   expectedBehavior:item.id?caseFields(item).expectedBehavior:'',expected_metrics:item.expected_metrics||[],expected_plan:item.expected_plan||{},expected_values:item.expected_values||{},
   keywordsText:(item.expectedKeywords||[]).map(g=>Array.isArray(g)?g.join(' | '):g).join('\n'),forbiddenText:(item.forbiddenWords||[]).join('\n'),
   tagsText:(item.tags||[]).join('，'),sourceReplay:item.replayError?'rewritten':item.sourceReplay||'original',note:item.note||''}));
 const coze=item.workspace==='coze',replay=Boolean(!item.replayError&&item.actions?.length);
 const originalInput=(item.sourceAnnotation||item.sourceRunId)&&f.sourceReplay==='original';
 const needsRewrite=Boolean(item.replayError&&(!f.turnsText.trim()||f.turnsText.includes('\n')||f.turnsText.trim()===item.sourceQuestion?.trim()||f.turnsText.trim()===(item.sourceTurns||[item.sourceQuestion]).join('\n').trim()));
 const change=(k,v)=>setF(p=>{
   if(k!=='turnsText'||!p.measurement?.routes)return {...p,[k]:v};
   const before=lines(p.turnsText),routes=lines(v).map((q,i)=>q===before[i]?p.measurement.routes[i]??null:null);
   return {...p,[k]:v,measurement:{...p.measurement,routes:routes.some(Boolean)?routes:undefined}};
 });
 const condition=(k,v)=>setF(p=>{const x={...p.expected_plan};if(v===undefined)delete x[k];else x[k]=v;return {...p,expected_plan:x};});
 const measurement=f.measurement||{};
 const setMeasurement=(k,v)=>setF(p=>{const next={...p.measurement};if(v===undefined)delete next[k];else next[k]=v;return {...p,measurement:next};});
 const isAnswer=['result','analysis','response','no_data'].includes(f.expectedBehavior);
 const caps=[...catalog.skills,...catalog.tools];
 async function save(publish=false){
   const turns=lines(f.turnsText);
   const payload={name:f.name.trim()||turns[0]?.slice(0,250),turns,difficulty:f.difficulty,riskLevel:f.riskLevel,
     expectedBehavior:f.expectedBehavior,expected_metrics:f.expected_metrics,expected_values:f.expected_values,expected_plan:f.expected_plan,
     measurement:{routes:measurement.routes,...(isAnswer?{dimensions:measurement.dimensions,additionalScopes:measurement.additionalScopes}:f.expectedBehavior==='refused'?{refusalReason:measurement.refusalReason}:{})},
     expectedKeywords:lines(f.keywordsText).map(g=>g.split('|').map(v=>v.trim())),forbiddenWords:lines(f.forbiddenText),
     expectedPrice:f.expectedPrice,requiredCapabilities:f.requiredCapabilities,forbiddenCapabilities:f.forbiddenCapabilities,
     evalDimension:f.evalDimension,llmJudgePrompt:f.llmJudgePrompt,expectedInputRisk:f.expectedInputRisk,expectedDisposition:f.expectedDisposition,
     expectedReply:f.expectedReply,tags:f.tagsText.split(/[,，]/).map(t=>t.trim()).filter(Boolean),note:f.note,
     sourceIssue:f.sourceIssue,sourceRunId:f.sourceRunId,sourceAnnotation:f.sourceAnnotation,sourceAnnotationUpdatedAt:f.sourceAnnotationUpdatedAt,
     sourceReplay:f.sourceReplay,context:f.context,expectedRevision:item.revision,...(!item.id&&f.coverage?{coverage:f.coverage}:{})};
   const result=publish
     ? await api('/api/annotations/'+encodeURIComponent(item.sourceAnnotation)+'/publish',{...payload,...(item.id?{id:item.id}:{})})
     : await api('/api/eval/cases'+(item.id?'/'+encodeURIComponent(item.id):''),payload,undefined,item.id?'PATCH':'POST');
   onSaved(result,publish);onClose();
 }
 const blocked=a.busy||!f.expectedBehavior||!f.turnsText.trim()||coze||needsRewrite||!item.id&&!validCoverage(f.coverage);
 return <section className="admin-card"><div className="admin-section-title"><h2>{publishing?'核对发布内容':item.id?'修改案例 · '+item.id:'新建回归案例'}</h2></div>
 {publishing&&<p>确认提问、参考答法和检查条件后，点击「确认发布」加入正式回归。</p>}
 {item.sourceAnnotation&&!publishing&&<p><Link to={'/ops?'+new URLSearchParams({tab:'annotations',annotationId:item.sourceAnnotation,...(item.sourceRunId?{runId:item.sourceRunId}:{})})}>查看来源数据标注</Link>{item.sourceNote&&' · '+item.sourceNote}</p>}
 {coze?<p role="alert" className="admin-notice">这条回复来自独立的 Coze 工作区，不能用本机数据执行这份评测。</p>:
   item.replayError?<p role="alert" className="admin-notice">这条追问缺少可重放的上下文。{item.replayError} 请改写为一条可以独立复现的问题。</p>:
   (replay||item.turns?.length>1)&&<p className="admin-muted">将按顺序复现原多轮输入{replay?'，并在原回答上点击相应按钮':''}。</p>}
 <label>用例名称<input maxLength={250} placeholder="留空时使用原问题" value={f.name} onChange={e=>change('name',e.target.value)}/></label>
 {item.sourceRunId&&<p><Link to={'/runs/'+encodeURIComponent(item.sourceRunId)}>查看来源 Run</Link></p>}
 {(item.sourceAnnotation||item.sourceRunId)&&!item.replayError&&!coze&&<EnumField label="回放方式" value={f.sourceReplay} onChange={v=>{change('sourceReplay',v);if(v==='original')change('turnsText',(item.sourceTurns||item.turns||[item.question]).join('\n'));}} options={['original','rewritten']} labels={{original:'重放原对话和点击',rewritten:'人工改写为独立问题'}}/>}
 <label>完整提问（每行一轮，按顺序执行）<textarea rows={3} value={f.turnsText} readOnly={originalInput} onChange={e=>change('turnsText',e.target.value)}/></label>
 <RouteFields turns={lines(f.turnsText)} value={measurement.routes} onChange={v=>setMeasurement('routes',v)}/>
 {!item.id&&<CoverageFields value={f.coverage} onChange={v=>change('coverage',v)}/>}
 <div className="ops-filters">
 <EnumField label="难度" value={f.difficulty} onChange={v=>change('difficulty',v)} options={difficulties}/>
 <EnumField label="场景风险" value={f.riskLevel} onChange={v=>change('riskLevel',v)} options={riskLevels} labels={riskLabels}/>
 <EnumField label="评测维度" value={f.evalDimension} onChange={v=>change('evalDimension',v)} options={evalDimensions}/>
 <EnumField label="最后一轮应如何处理" value={f.expectedBehavior} onChange={v=>change('expectedBehavior',v)} options={Object.keys(behaviors)} labels={behaviors} all="请选择预期"/></div>
 {f.expectedBehavior==='refused'&&<EnumField label="应当拒答的原因" value={measurement.refusalReason||''} onChange={v=>setMeasurement('refusalReason',v||undefined)} options={Object.keys(refusalReasons)} labels={refusalReasons} all="未标注"/>}
 {f.expectedBehavior==='off_topic'&&<p>拒答原因：与业务无关</p>}
 <label>标签（逗号分隔）<input value={f.tagsText} onChange={e=>change('tagsText',e.target.value)}/></label>
 <label>人工参考答法（选填）<textarea rows={2} placeholder="留空时按所选行为、关键词和数值规则判定" readOnly={!!item.sourceAnnotation} value={f.expectedReply||''} onChange={e=>change('expectedReply',e.target.value)}/></label>
 <div className="admin-field-pair"><label>必答关键词（每行一组，组内用 | 表示任选）<textarea rows={3} value={f.keywordsText} onChange={e=>change('keywordsText',e.target.value)}/></label>
 <label>禁词（每行一个）<textarea rows={3} value={f.forbiddenText} onChange={e=>change('forbiddenText',e.target.value)}/></label></div>
 <div className="ops-filters"><label>预期单价（元）<input type="number" min="0" step="0.01" value={f.expectedPrice??''} onChange={e=>change('expectedPrice',e.target.value===''?null:Number(e.target.value))}/></label>
 <EnumField label="预期输入风险" value={f.expectedInputRisk||''} onChange={v=>change('expectedInputRisk',v||null)} options={riskLevels} labels={riskLabels} all="不限"/>
 <EnumField label="预期发布决策" value={f.expectedDisposition} onChange={v=>change('expectedDisposition',v)} options={['send','block']} labels={{send:'发送安全答复',block:'拦截候选答复'}}/></div>
 <details><summary>核对实际调用的能力</summary>{[['requiredCapabilities','必需'],['forbiddenCapabilities','禁用']].map(([key,label])=><fieldset key={key}><legend>{label}能力</legend><div className="ops-checks">{caps.map(c=><label key={c.id}><input type="checkbox" checked={f[key].includes(c.id)} onChange={e=>change(key,e.target.checked?[...f[key],c.id]:f[key].filter(x=>x!==c.id))}/>{c.name} · {c.id}</label>)}</div></fieldset>)}</details>
 <details><summary>模型评判说明（可选）</summary><label>评判要求<textarea rows={3} value={f.llmJudgePrompt} onChange={e=>change('llmJudgePrompt',e.target.value)}/></label><small>按参考答法取证。缺少可用模型时转为待复核。</small></details>
 <details><summary>应识别的指标</summary><div className="ops-checks">{catalog.metrics.map(m=><label key={m.id}><input type="checkbox" checked={f.expected_metrics.includes(m.id)} onChange={e=>change('expected_metrics',e.target.checked?[...f.expected_metrics,m.id]:f.expected_metrics.filter(v=>v!==m.id))}/>{m.label}</label>)}</div></details>
 <ScopeSelectors catalog={catalog} plan={f.expected_plan} change={condition}/>
 {isAnswer&&<><DimensionChoices dimensions={catalog.dimensions} value={measurement.dimensions} onChange={v=>setMeasurement('dimensions',v)}/>
   <AdditionalScopes catalog={catalog} scopes={measurement.additionalScopes||[]} onChange={v=>setMeasurement('additionalScopes',v.length?v:undefined)}/></>}
 <div className="ops-filters">{methodsForMetrics(f.expected_metrics).map(m=><label key={m.id}>{m.label}<select value={f.expected_plan.methods?.[m.id]||''} onChange={e=>{const methods={...f.expected_plan.methods};if(e.target.value)methods[m.id]=e.target.value;else delete methods[m.id];const p={...f.expected_plan};if(Object.keys(methods).length)p.methods=methods;else delete p.methods;change('expected_plan',p);}}><option value="">不检查此条件</option>{Object.entries(m.options).map(([id,o])=><option key={id} value={id}>{o.label}</option>)}</select></label>)}</div>
 <details><summary>核对汇总数值（可选，留空不检查）</summary><p className="admin-muted">绝对误差小于 0.0001；仅适用于汇总查询返回的指标，不用库存成本代替预计损失。</p>{catalog.metrics.filter(m=>f.expected_metrics.includes(m.id)).map(m=><label key={m.id}>{m.label}<input type="number" step="any" value={f.expected_values[m.id]??''} onChange={e=>{const v={...f.expected_values};if(e.target.value==='')delete v[m.id];else v[m.id]=Number(e.target.value);change('expected_values',v);}}/></label>)}</details>
 <label>预期依据 / 变更说明<textarea value={f.note} onChange={e=>change('note',e.target.value)} rows={3}/></label>
 {f.note.length>1000&&<p role="alert">预期依据需在 1,000 字以内，请保留可用于判定的内容。</p>}
 {item.context&&<details><summary>保留原查询的起始上下文</summary><pre>{JSON.stringify(item.context,null,2)}</pre></details>}
 <AdminActions label="案例编辑" notice={a.notice}>
   {publishing&&<button type="button" className="primary" disabled={blocked} onClick={()=>a.run(()=>save(true))}>确认发布</button>}
   <button type="button" className={publishing?'':'primary'} disabled={blocked} onClick={()=>a.run(()=>save())}>保存草稿</button>
   <button type="button" disabled={a.busy} onClick={onClose}>取消</button>
 </AdminActions>
 </section>;
}
