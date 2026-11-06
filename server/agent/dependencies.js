// Explicit projections of structured business facts. No model text, arbitrary
// JavaScript, guessed identifiers, Cartesian expansion, or first-item fallback.
export const referenceFields = {
  query_orders:['asOf','orders.*.orderId','orders.*.rows.*.sku','orders.*.warehouseId','orders.*.region'],
  query_product_supply:['asOf','products.*.sku','products.*.warehouses.*.warehouseId','products.*.warehouses.*.region'],
  query_database:['rows.*.region','rows.*.sku'],
};
const forbidden=new Set(['__proto__','prototype','constructor']);
export const fieldValue=(root,path)=>path.split('.').reduce((v,k)=>v!=null&&!forbidden.has(k)&&Object.hasOwn(v,k)?v[k]:undefined,root);
const targetKind=field=>/^calls\.\d+\.input\.(orderIds|skuCodes)$/.test(field)?'many':/^calls\.\d+\.input\.(asOf|region|warehouseId|plan\.filters\.(region|product|warehouse|product_line)|plan\.time\.(start|end)|scope\.(start|end|region|product|product_line))$/.test(field)?'one':null;
export function dependencyGraph(tasks,question,history=new Map()) {
  const errors=[],byId=new Map(tasks.map(t=>[t.taskId,t])),order=[],visiting=new Set(),done=new Set();
  const fail=message=>errors.push({code:'INVALID_DEPENDENCY',capability:'planner',severity:'error',message});
  if(byId.size!==tasks.length)fail('任务标识重复。');
  for(const task of tasks){
    const fields=new Set();
    for(const dep of task.dependsOn)if(dep===task.taskId||!byId.has(dep))fail('任务 '+task.taskId+' 引用了不存在的上游或自己。');
    for(const b of task.bindings){
      const source=b.runId?history.get(b.runId+':'+b.taskId)?.plan.draft:byId.get(b.taskId),value=fieldValue(task,b.field),kind=targetKind(b.field);
      if(b.runId?!source:!task.dependsOn.includes(b.taskId)||!source)fail('结果引用必须指向当前对话可用的历史结果或已声明的上游依赖。');
      if(!kind||kind!==b.mode||fields.has(b.field)||value===undefined)fail('结果引用目标无效、重复或类型不符：'+b.field);
      if(value!==null&&!(Array.isArray(value)&&value.length===0))fail('待引用条件必须留空，不能同时填写推测值：'+b.field);
      if(!b.quote.trim()||!question.includes(b.quote))fail('结果依赖缺少本轮原文依据。');
      if(!referenceFields[source?.calls[b.callIndex]?.tool]?.includes(b.path))fail('上游工具没有开放此结果字段：'+b.path);
      fields.add(b.field);
    }
  }
  function visit(id){
    if(done.has(id)||!byId.has(id))return;
    if(visiting.has(id)){fail('任务依赖形成循环，不能执行。');return;}
    visiting.add(id);for(const dep of byId.get(id).dependsOn)visit(dep);visiting.delete(id);done.add(id);order.push(id);
  }
  for(const task of tasks)visit(task.taskId);
  return {order,errors};
}
function project(value,path){
  let values=[value];
  for(const key of path.split('.')){
    const next=[];
    for(const v of values){
      if(key==='*'){if(!Array.isArray(v)||!v.length)throw new Error('引用结果为空，不能补成全部范围。');next.push(...v);}
      else {if(v==null||forbidden.has(key)||!Object.hasOwn(v,key))throw new Error('上游没有完整返回所需字段：'+path);next.push(v[key]);}
    }
    values=next;
  }
  if(!values.length||values.some(v=>typeof v!=='string'||!v.trim()))throw new Error('引用没有返回有效的业务编号或条件。');
  return [...new Set(values)];
}
export function resolveBindings(task,results,history=new Map()) {
  const draft=structuredClone(task),resolved=new Map(),records=[];
  try{
  for(const b of task.bindings){
    const upstream=b.runId?history.get(b.runId+':'+b.taskId):results.get(b.taskId);
    if(!upstream||upstream.status!=='SUCCESS')throw new Error('上游任务 '+b.taskId+' 未成功，不能使用其结果。');
    const output=upstream.outputs[b.callIndex];
    if(!output||output.truncated||[...(output.orders||[]),...(output.products||[])].some(x=>x.status==='not_found'))throw new Error('上游结果不完整，不能据此展开后续范围。');
    const values=project(output,b.path);
    if(b.mode==='one'&&values.length!==1)throw new Error('上游返回 '+values.length+' 个不同条件，当前字段只接受一个；请明确要查询的范围。');
    const value=b.mode==='many'?values:values[0],keys=b.field.split('.'),key=keys.pop(),parent=fieldValue(draft,keys.join('.'));
    parent[key]=value;resolved.set(b.field,{value,taskId:b.taskId});
    draft.evidence=draft.evidence.filter(e=>e.field!==b.field);draft.evidence.push({field:b.field,source:'result',taskId:b.taskId});
    records.push({...b,value,sourceStepId:upstream.outputSteps[b.callIndex]});
  }
  }catch(e){e.draft=draft;e.resolutions=records;throw e;}
  return {draft,resolved,records};
}
