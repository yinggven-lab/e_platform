import {actionNames,routeLabels} from '../../shared/eval-routing.js';

const options=Object.entries(routeLabels).map(([key,name])=><option key={key} value={key}>{name}</option>);

export function RouteFields({turns,script=[],value=[],onChange}){
  if(!turns.length)return null;
  function change(i,route){
    const next=turns.map((_,j)=>j===i?route:value[j]||null);
    onChange(next.some(Boolean)?next:undefined);
  }
  return <fieldset className="ev-route-fields"><legend>预期业务流程</legend>
    <small>按每轮实际要办理的业务标注。留空的轮次不计入路由准确率。</small>
    <div>{turns.map((question,i)=>{
      const click=script[i]?.click,actions=value[i]?.byAction;
      return <div key={i}><label><span>第 {i+1} 轮 · {question}</span>
        <select aria-label={'第 '+(i+1)+' 轮预期路由'} value={actions?'byAction':value[i]||''}
          onChange={e=>change(i,e.target.value==='byAction'?{byAction:{[click.direction]:value[i]||'metric'}}:e.target.value||null)}>
          <option value="">未标注</option>{options}{click?.alternate&&<option value="byAction">按点击方向分别核对</option>}
        </select></label>
        {actions&&<details><summary>各按钮的预期业务流程</summary>
          {Object.entries(actionNames).map(([key,name])=><label key={key}>
            {name}{key===click.direction?'（首选）':''}
            <select value={actions[key]||''} onChange={e=>{
              const byAction={...actions};if(e.target.value)byAction[key]=e.target.value;else delete byAction[key];
              change(i,{byAction});
            }}>{key!==click.direction&&<option value="">未标注</option>}{options}</select></label>)}
        </details>}
      </div>;
    })}</div>
  </fieldset>;
}
