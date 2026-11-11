import {useState} from 'react';
import {api,useAction} from './api.js';
import {AdminActions} from './AdminLayout.jsx';
import {Notice} from './Admin.jsx';
import {metrics} from '../../shared/metrics.js';
import {AdditionalScopes,rubricMeasureScopes} from './QueryScopeFields.jsx';
import {RouteFields} from './RouteFields.jsx';

const fields={must:'这项必须答什么',allow:'哪些差异可以接受',soft:'哪些问题只扣分',hard:'哪些问题直接判未通过',proof:'用什么证据核对'};
export default function RubricEditor({item,catalog,onClose,onSaved}){
  const action=useAction(),[name,setName]=useState(item.name),[note,setNote]=useState('');
  const [rows,setRows]=useState(()=>item.rubric.items.map(r=>Object.fromEntries(['key',...Object.keys(fields)].map(k=>[k,r[k]]))));
  const [scopes,setScopes]=useState(item.measurement?.additionalScopes||[]);
  const [routes,setRoutes]=useState(item.measurement?.routes);
  const suggested=rubricMeasureScopes(item);
  function change(i,k,v){setRows(prior=>prior.map((r,j)=>i===j?{...r,[k]:v}:r));}
  async function save(){
    await api('/api/eval/cases/'+encodeURIComponent(item.id),{name,note,rubricEdits:rows,
      measurement:{...item.measurement,routes,additionalScopes:scopes.length?scopes:undefined},expectedRevision:item.revision},undefined,'PATCH');
    onSaved();onClose();
  }
  return <section className="admin-card case-rubric-editor"><h2>编辑评分标准 · {item.name}</h2>
    <label>用例名称<input value={name} onChange={e=>setName(e.target.value)}/></label>
    <p>通过需达到 {item.rubric.threshold} 分，且每轮都满足必过条件。</p>
    <RouteFields turns={item.turns} script={item.rubric.script} value={routes} onChange={setRoutes}/>
    {item.rubric.script.map((s,i)=><section className="ev-turn" key={i}><strong>第 {i+1} 轮 · {s.question||s.instruction}</strong>
      {item.rubric.items.map((rule,j)=>rule.turn===i+1&&<details key={rule.key}><summary>{rule.title}</summary>
        <p>核对{rule.dimensions.join('、')}。满足只扣分条件时，「{rule.softDimension}」这一项可得半分。</p>
        {rule.measure&&<small>对照数值：{metrics[rule.measure.metric]?.label||rule.measure.metric} {rule.measure.value} {metrics[rule.measure.metric]?.unit}（{rule.measure.time.join(' 至 ')}）</small>}
        {Object.entries(fields).map(([k,label])=><label key={k}>{label}<textarea rows={2} value={rows[j][k]} onChange={e=>change(j,k,e.target.value)}/></label>)}
      </details>)}</section>)}
    <details><summary>评测台 · 末轮查询口径</summary>
      {!scopes.length&&suggested.length>0&&<button type="button" onClick={()=>setScopes(suggested)}>按末轮数值对照预填</button>}
      <AdditionalScopes catalog={catalog} first={1} scopes={scopes} onChange={setScopes}/>
    </details>
    <label>本次修订说明<input value={note} onChange={e=>setNote(e.target.value)}/></label><Notice value={action.notice}/>
    <AdminActions label="逐轮评分表"><button className="primary" disabled={action.busy||!note.trim()||!name.trim()} onClick={()=>action.run(save)}>保存为草稿</button>
      <button onClick={onClose}>关闭</button></AdminActions></section>;
}
