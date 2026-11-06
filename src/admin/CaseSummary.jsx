import {useState} from 'react';
import {Link,useNavigate} from 'react-router';
import {behaviors,refusalReasons,riskLabels} from '../../shared/eval-case.js';
import {caseRecordId,recordStatuses,recordTags} from '../../shared/eval-records.js';
import {suiteCase} from '../../shared/eval-suite.js';
import {metrics} from '../../shared/metrics.js';
import {calculationMethods} from '../../shared/calculation-methods.js';
import {feedbackLink,repairLink} from '../ops/links.js';
import {dateText} from './api.js';
import {businessTasks,questionForms,validCoverage} from '../../shared/case-coverage.js';
import {CoverageFields} from './CaseCoverage.jsx';

const metricName=id=>metrics[id]?.label||id;
const metricValue=(id,value)=>{
  const unit=metrics[id]?.unit||'';
  return Number(value).toLocaleString('zh-CN',{maximumFractionDigits:2})+(unit==='%'?'%':unit?' '+unit:'');
};
const turnsOf=item=>item.rubric?.script?.map(s=>s.question||s.instruction)||item.turns||[item.question];

function periodOf({start,end}){
  if(!start&&!end)return '';
  if(!start||!end)return start?'从 '+start+' 起':'截至 '+end;
  const [year,month]=start.split('-').map(Number);
  if(start.endsWith('-01')&&end===new Date(Date.UTC(year,month,0)).toISOString().slice(0,10))return year+' 年 '+month+' 月';
  return start===end?start:start+' 至 '+end;
}

function ruleLines(item,catalog){
  const entries=[];
  const metricIds=item.expected_metrics||[],values=item.expected_values||{};
  const plan=item.expected_plan||{},labels={region:'地区',product:'商品',warehouse:'仓库',product_line:'类目'};
  const filters=Object.entries(plan).filter(([key])=>key in labels).map(([key,value])=>{
    if(value===null){
      if(key==='product_line'&&'product' in plan||key==='product'&&plan.product_line)return '';
      if(key==='warehouse'&&metricIds.length&&metricIds.every(id=>metrics[id]?.domain==='sales'))return '';
      return '全部'+labels[key];
    }
    const choices=key==='product'?catalog.products:key==='warehouse'?catalog.warehouses:[];
    return choices?.find(o=>o.id===value)?.name||value;
  }).filter(Boolean);
  const scope=[periodOf(plan),filters.join('、')].filter(Boolean);
  const targets=metricIds.map(id=>{
    if(!(id in values))return '须给出'+metricName(id);
    const rounded=Number(values[id].toFixed(2))!==values[id];
    return metricName(id)+(rounded?'约为 ':'为 ')+metricValue(id,values[id]);
  });
  if(scope.length||targets.length)entries.push([...scope,...targets].join('，')+'。');
  const measure=item.measurement;
  if(measure?.dimensions)entries.push(measure.dimensions.length?'按'+measure.dimensions.map(id=>catalog.dimensions[id]).join('、')+'分组。':'汇总回答，不分组。');
  for(const [i,s] of (measure?.additionalScopes||[]).entries()){
    const group=s.dimensions.map(id=>catalog.dimensions[id]).join('、')||'不分组';
    const filters=Object.entries(s.filters).flatMap(([k,v])=>v===null?[]:[
      (k==='product'?catalog.products:k==='warehouse'?catalog.warehouses:[]).find(x=>x.id===v)?.name||v]);
    entries.push('独立查询 '+(i+2)+'：'+[s.metrics.map(metricName).join('、'),periodOf(s.time),...filters,group].join('，')+'。');
  }
  if(measure?.refusalReason)entries.push('拒答理由：'+refusalReasons[measure.refusalReason]+'。');
  for(const [key,value] of Object.entries(plan.methods||{})){
    const method=calculationMethods[key];
    entries.push((method?.label||key)+'采用'+(method?.options[value]?.label||value)+'。');
  }
  if(item.expectedPrice!=null)entries.push('单价为 '+item.expectedPrice+' 元。');
  if(item.expectedKeywords?.length)entries.push('须命中每组关键词：'+item.expectedKeywords.map(g=>Array.isArray(g)?g.join(' 或 '):g).join('；')+'。');
  if(item.forbiddenWords?.length)entries.push('回复中不能出现：'+item.forbiddenWords.join('、')+'。');
  const caps=[...catalog.skills,...catalog.tools];
  for(const [field,label] of [['requiredCapabilities','必须成功调用'],['forbiddenCapabilities','禁止调用']]){
    if(item[field]?.length)entries.push(label+'：'+item[field].map(id=>caps.find(c=>c.id===id)?.name||id).join('、')+'。');
  }
  if(item.expectedInputRisk)entries.push('输入应识别为'+riskLabels[item.expectedInputRisk]+'风险。');
  if(item.expectedDisposition==='block')entries.push('应拦截候选答复。');
  return entries;
}

function RubricRules({rubric}){
  return <ol className="case-rule-turns">{rubric.script.map((step,i)=><li key={i}>
    <details><summary><strong>第 {i+1} 轮</strong> · {step.question||step.instruction}</summary>
    {rubric.items.filter(rule=>rule.turn===i+1).map(rule=><section key={rule.key}>
      <h4>{rule.title}</h4><p>{rule.must}</p>
      <details><summary>允许的差异与扣分条件</summary><dl className="case-rule-fields">
        <div><dt>允许差异</dt><dd>{rule.allow}</dd></div>
        <div><dt>只扣分</dt><dd>{rule.soft}</dd></div>
        <div><dt>直接判未通过</dt><dd>{rule.hard}</dd></div>
        <div><dt>核对依据</dt><dd>{rule.proof}</dd></div>
      </dl></details>
    </section>)}
    </details></li>)}</ol>;
}

function Revisions({item,catalog,shownRevision}){
  const [opened,setOpened]=useState(false);
  const versions=[...new Map([item.seed,...item.versions].filter(Boolean).map(v=>[v.revision,v])).values()]
    .sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||''));
  if(versions.length<2)return null;
  return <details className="case-revisions" onToggle={e=>setOpened(e.currentTarget.open)}><summary>版本记录（{versions.length}）</summary>
    {opened&&versions.map(v=><div className="case-revision" key={v.revision}>
      <strong>{v.revision===item.draft?.revision?'待确认草稿':v.revision===item.active?.revision?'已确认版本':'历史版本'}</strong>
      {v.createdAt&&<small> · {dateText(v.createdAt)}</small>}
      {v.note&&<p>{v.note}</p>}
      {v.revision!==shownRevision&&<details><summary>当时的提问与要求</summary>
        {!v.rubric&&<p>{turnsOf(v).join('\n')}</p>}
        <Acceptance item={v} catalog={catalog}/>
      </details>}
      {v.rubric?.scope?.asOf&&<p>核对的经营数据截至 {v.rubric.scope.asOf}。</p>}
      <details><summary>核对技术标识</summary><dl className="case-rule-fields">
        <div><dt>用例版本</dt><dd><code>{v.revision}</code></dd></div>
        {v.rubric?.version&&<div><dt>评分表版本</dt><dd>{v.rubric.version}</dd></div>}
        {v.rubric?.scope?.dataVersion&&<div><dt>数据版本</dt><dd>{v.rubric.scope.dataVersion}</dd></div>}
        {v.rubric?.scope?.dataHash&&<div><dt>数据指纹</dt><dd><code>{v.rubric.scope.dataHash}</code></dd></div>}
      </dl></details>
    </div>)}</details>;
}

export function Acceptance({item, catalog}){
  if(item.rubric)return <RubricRules rubric={item.rubric}/>;
  const rules=ruleLines(item,catalog);
  if(item.expectedReplySource==='reference'&&item.expectedReply)rules.unshift(item.expectedReply);
  else if(!rules.length||item.expectedBehavior!=='result')rules.unshift(behaviors[item.expectedBehavior]||'按用例要求答复。');
  if(item.llmJudgePrompt)rules.push('模型核对要求：'+item.llmJudgePrompt);
  if(item.expected_product_choice)rules.push('澄清时应列出可选商品，选择后使用对应商品。');
  return <>{rules.slice(0,3).map((rule,index)=><p key={index}>{rule}</p>)}
    {rules.length>3&&<details><summary>另有 {rules.length-3} 项要求</summary>
      {rules.slice(3).map((rule,index)=><p key={index}>{rule}</p>)}</details>}</>;
}

export default function CaseSummary({item:head,suites,catalog,busy,onEdit,onToggle,onConfirm,onCopy,onDelete,onClassify}){
  const navigate=useNavigate();
  const [showDraft,setShowDraft]=useState(false);
  const [filing,setFiling]=useState(null);
  const dual=suites.length>1;
  const suite=dual&&showDraft?'draft':suites[0];
  const item=suite==='draft'?head.draft:head.active;
  const latest=head.latest?.[suite];
  const turns=turnsOf(item),rubric=item.rubric;
  const showQuestions=!rubric&&(turns.length>1||Boolean(item.name&&item.name!==turns[0]));
  const state=!head.enabled?'已停用':item.needsReview?'需更新预期':suite==='draft'?'草稿':'正式用例';
  const methods=rubric?['逐项评分', 'AI 评审']:['自动校验',...(item.expectedReplySource==='reference'||item.llmJudgePrompt?['按需 AI 评审']:[])];
  const tags=head.coverage?[...head.coverage.tasks.map(id=>businessTasks[id]),questionForms[head.coverage.form]]:
    ['待分类',...recordTags({tags:item.tags,turnCount:turns.length})];
  const testUrl='/admin/evals?'+new URLSearchParams({mode:'single',case:item.id,suite});
  return <article className="case-summary" aria-label={item.id+' '+item.name}>
    <header><div><small>{item.id} · {item.originFeedbackId?<Link to={feedbackLink(item.originFeedbackId)}>对话点踩</Link>:'评测集'}</small>
      <h3>{item.name||turns[0]} {item.badCase&&<span className="case-bad-label" title="来源标注已确认原回复存在问题">Bad Case</span>}</h3><div className="case-tags" aria-label="场景标签">{tags.map(tag=><span key={tag}>{tag}</span>)}</div></div>
      <div className="case-actions"><small>{state}</small>{dual&&<button type="button" onClick={()=>setShowDraft(!showDraft)}>{showDraft?'看正式版':'看草稿'}</button>}
        <button type="button" onClick={onEdit}>编辑</button>
        {suiteCase(head,suite)&&<button type="button" onClick={()=>navigate(testUrl)}>运行</button>}
      </div>
    </header>
    <div className={'case-specification'+(showQuestions?'':' compact')}>
      {showQuestions&&<section><h4>用户怎么问</h4>{turns.length===1?<p>{turns[0]}</p>:
        <ol className="case-script">{turns.map((q,i)=><li key={i}><small>第 {i+1} 轮</small> {q}</li>)}</ol>}</section>}
      <section><h4>怎样算通过</h4><Acceptance item={item} catalog={catalog}/>
        {item.fixedValueBaseline?.asOf&&<details className="case-baseline"><summary>数值依据 · 数据截至 {item.fixedValueBaseline.asOf}</summary>
          <p>{item.note}</p></details>}</section>
      <section><h4>评测方法</h4><p>{methods.join(' · ')}</p>
        <small>{rubric?'通过线 '+rubric.threshold+' 分；触发硬失败即未通过。':'核对'+item.evalDimension+'，并检查回复安全和发送结果。'}</small>
      </section>
    </div>
    <footer><small>{item.difficulty} · {riskLabels[item.riskLevel]}风险 · {item.evalDimension}</small>
      {latest?<Link className="case-last-result" data-status={latest.status}
        to={'/admin/evals/records?record='+encodeURIComponent(caseRecordId(latest.batchId,'candidate',item.id))}>
        {suite==='draft'?'最近试跑':'最近回归'} · {recordStatuses[latest.status]}{latest.batchStatus!=='done'&&'（批次未完成）'}
      </Link>:<small>{suite==='draft'?'当前草稿未试跑':'当前版本未回归'}</small>}
      <Link to={'/admin/evals/records?'+new URLSearchParams({source:'evaluation',q:item.id})}>查看评测记录</Link>
      {suite==='draft'&&(item.sourceAnnotation&&!item.copiedFrom?<Link to={'/ops?'+new URLSearchParams({tab:'annotations',annotationId:item.sourceAnnotation})}>前往标注发布</Link>:<button disabled={busy} onClick={onConfirm}>纳入正式回归</button>)}
      <details className="case-more"><summary>管理用例</summary><div><button disabled={busy} onClick={onCopy}>{head.active&&head.draft?'复制草稿':'复制'}</button>
        <button disabled={busy} onClick={()=>setFiling(head.coverage||{tasks:[],form:''})}>调整覆盖分类</button>
        <button disabled={busy} onClick={onToggle}>{head.enabled?'停用':'启用'}</button><button disabled={busy} onClick={onDelete}>删除</button>
        {item.sourceRunId&&<Link to={'/runs/'+encodeURIComponent(item.sourceRunId)}>原始运行</Link>}
        {item.sourceAnnotation&&<Link to={'/ops?'+new URLSearchParams({tab:'annotations',annotationId:item.sourceAnnotation})}>关联标注</Link>}
        {item.sourceIssue&&<Link to={repairLink(item.sourceIssue)}>修复记录</Link>}</div></details>
    </footer>
    {filing&&<section aria-label="调整覆盖分类"><CoverageFields value={filing} onChange={setFiling}/>
      <div className="case-actions"><button disabled={busy||!validCoverage(filing)} onClick={()=>onClassify(filing,()=>setFiling(null))}>保存分类</button>
        <button disabled={busy} onClick={()=>setFiling(null)}>取消</button></div></section>}
    <Revisions item={head} shownRevision={item.revision} catalog={catalog}/>
  </article>;
}
