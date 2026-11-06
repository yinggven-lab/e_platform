import {methodsForMetrics} from '../../shared/calculation-methods.js';

export function DimensionChoices({value,onChange,dimensions}) {
  function toggle(id) {
    const next=(value||[]).includes(id)?value.filter(v=>v!==id):[...(value||[]),id];
    onChange(next.length?next:undefined);
  }
  return <fieldset className="ev-scope-choices"><legend>分组维度</legend><div className="ops-checks">
    <label><input type="checkbox" checked={value?.length===0} onChange={()=>onChange(value?.length===0?undefined:[])}/>不分组（汇总）</label>
    {Object.entries(dimensions).map(([id,label])=><label key={id}><input type="checkbox" checked={!!value?.includes(id)} onChange={()=>toggle(id)}/>{label}</label>)}
  </div></fieldset>;
}

export function ScopeSelectors({plan,change,catalog,allowUnset=true}) {
  const choices=[['region','区域',[...new Set(catalog.warehouses.map(w=>w.region))].map(id=>({id,name:id}))],
    ['product_line','类目',[...new Set(catalog.products.map(p=>p.line))].map(id=>({id,name:id}))],
    ['product','商品',catalog.products],['warehouse','仓库',catalog.warehouses]];
  return <div className="ops-filters">{choices.map(([key,label,options])=><label key={key}>{label}
    <select value={plan[key]===null?'__all':plan[key]||''} onChange={e=>change(key,e.target.value==='__all'?null:e.target.value||undefined)}>
      {allowUnset&&<option value="">未标注</option>}<option value="__all">全部（无筛选）</option>
      {options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
    </select></label>)}{[['start','数据开始日期'],['end','数据结束日期']].map(([k,label])=><label key={k}>{label}
      <input type="date" value={plan[k]||''} onChange={e=>change(k,e.target.value||undefined)}/></label>)}</div>;
}

export function AdditionalScopes({scopes,onChange,catalog,first=2}) {
  const update=(i,scope)=>onChange(scopes.map((s,n)=>n===i?scope:s));
  const append=()=>onChange([...scopes,{metrics:[],dimensions:[],time:{start:'',end:''},filters:{region:null,product:null,product_line:null,warehouse:null}}]);
  return <div className="ev-additional-scopes">{scopes.map((s,i)=><fieldset key={i} className="ev-scope-choices">
    <legend>独立查询 {i+first}</legend><div className="ops-checks">{catalog.metrics.map(m=><label key={m.id}><input type="checkbox"
      checked={s.metrics.includes(m.id)} onChange={e=>{
        const metrics=e.target.checked?[...s.metrics,m.id]:s.metrics.filter(k=>k!==m.id);
        const methods=Object.fromEntries(methodsForMetrics(metrics).filter(method=>s.methods?.[method.id]).map(method=>[method.id,s.methods[method.id]]));
        update(i,{...s,metrics,methods});
      }}/>{m.label}</label>)}</div>
    <DimensionChoices dimensions={catalog.dimensions} value={s.dimensions} onChange={v=>update(i,{...s,dimensions:v})}/>
    <ScopeSelectors catalog={catalog} allowUnset={false} plan={{...s.time,...s.filters}} change={(k,v)=>{
      const field=k==='start'||k==='end'?'time':'filters';update(i,{...s,[field]:{...s[field],[k]:v}});
    }}/>
    {methodsForMetrics(s.metrics).map(m=><label key={m.id}>{m.label}<select value={s.methods?.[m.id]||''} onChange={e=>{
      const methods={...s.methods};if(e.target.value)methods[m.id]=e.target.value;else delete methods[m.id];update(i,{...s,methods});
    }}><option value="">未标注</option>{Object.entries(m.options).map(([id,o])=><option key={id} value={id}>{o.label}</option>)}</select></label>)}
    <button type="button" onClick={()=>onChange(scopes.filter((_,n)=>i!==n))}>移除这组查询</button>
  </fieldset>)}{scopes.length<8&&<button type="button" onClick={append}>{first===1&&!scopes.length?'添加查询口径':'添加不同范围的查询'}</button>}</div>;
}

export function rubricMeasureScopes(item) {
  return item.rubric.items.filter(r=>r.turn===item.rubric.script.length && r.measure).map(({measure:m})=>({
    metrics:[m.metric],time:{start:m.time[0],end:m.time[1]},dimensions:[],
    filters:{region:m.region??null,product:m.product??null,warehouse:null,product_line:m.product_line??null},
    ...(m.cost?{methods:{sales_cost:m.cost}}:{}),
  }));
}
