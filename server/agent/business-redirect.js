import {randomInt} from 'node:crypto';
import {metricGroup} from '../ask/policy.js';
import {supplyOverview} from '../../shared/supply-quantities.js';
import {metrics,products} from '../ask/catalog.js';
import {canOffer} from './follow-ups.js';

// Rank question types, never quote another user's question, order or result.
const topics=[
  {id:'sales',metrics:['sales_amount','net_revenue','sales_qty'],question:r=>'上月'+r+'销售额是多少？'},
  {id:'margin',metrics:['gross_margin','gross_profit'],question:r=>'近30天'+r+'毛利率是多少？'},
  {id:'fulfillment',metrics:['fulfillment','average_cycle','overdue_orders'],question:r=>'近7天'+r+'履约率是多少？'},
  {id:'inventory',metrics:['on_hand','in_transit','turnover_days'],question:r=>'当前'+r+'库存有多少箱？'},
  {id:'expenses',metrics:['expense_ratio','expense'],question:r=>'上月'+r+'费用率是多少？'},
];
function recentTypes(store,policy){
  return store.db.prepare(`WITH recent AS (
    SELECT id,body FROM records WHERE kind='agent_runs' AND json_extract(body,'$.workspace')='local'
    AND json_extract(body,'$.source') IN ('workbench','dashboard','api') AND json_extract(body,'$.riskResult.allowed')=1
    AND json_extract(body,'$.policyVersion')=? AND json_extract(body,'$.status') IN ('SUCCESS','PARTIAL')
    ORDER BY rowid DESC LIMIT 200)
    SELECT r.id, json_extract(t.value,'$.plan.draft.goal') goal,
      (SELECT json_extract(c.value,'$.input.plan.metrics[0]') FROM json_each(t.value,'$.plan.draft.calls') c
       WHERE json_array_length(c.value,'$.input.plan.metrics')>0 LIMIT 1) metric,
      json_extract(t.value,'$.plan.selectedSkills[0]') skill
    FROM recent r, json_each(r.body,'$.tasks') t WHERE json_extract(t.value,'$.status')='SUCCESS'`).all(policy.version);
}
function starter(topic,region,origin){
  const question=topic.question(region),metric=topic.metrics?.[0];
  const scopes=region?{region}:{};
  const operation=metric?(metrics[metric].domain==='operations'?'analyze_fulfillment':'summarize_metrics'):topic.id==='orders'?'lookup_orders':'product_supply';
  const args=metric?{...(operation==='analyze_fulfillment'?{metric}:{metrics:[metric]}),period:question.match(/上月|近30天|近7天|当前/)[0],...scopes}:
    operation==='lookup_orders'?{orderIds:[]}:{products:[products[0].id],quantities:supplyOverview,...scopes};
  const task={taskId:origin.taskId,request:question,operation,arguments:args};
  return {label:'查这个问题',direction:'starter',action:'new_task',task};
}
export function businessRedirect(env,origin){
  const {store,policy,tools,settings}=env,enabled=id=>settings.allowedTools.includes(id)&&tools.some(t=>t.id===id&&t.enabled);
  const regional=policy.regions?.[0]||'';
  const options=topics.filter(t=>policy.groups.includes(metricGroup(t.metrics[0]))&&enabled('retrieve_metrics')&&
    enabled(metrics[t.metrics[0]].domain==='operations'?'analyze_operations':'query_database'));
  if(!options.some(t=>t.id==='inventory')&&enabled('query_product_supply')&&policy.groups.includes('inventory'))
    options.push({id:'inventory',question:r=>'查'+r+'商品 '+products[0].id+' 的供给'});
  if(enabled('query_orders')&&policy.groups.includes('fulfillment'))
    options.push({id:'orders',question:()=>'查询订单发货进度'});
  if(!options.length)return null;
  const uses=new Map(options.map(t=>[t.id,new Set()]));
  for(const row of recentTypes(store,policy)){
    const id=row.goal==='order_query'?'orders':row.goal==='product_query'?'inventory':
      row.skill==='margin-diagnosis'?'margin':topics.find(t=>t.metrics.includes(row.metric))?.id;
    uses.get(id)?.add(row.id);
  }
  const ready=options.map(t=>({count:uses.get(t.id).size,offer:starter(t,regional,origin)}))
    .filter(t=>canOffer(origin,t.offer,env));
  const ranked=ready.filter(t=>t.count).sort((a,b)=>b.count-a.count).slice(0,3);
  const pool=ranked.length?ranked:ready;
  return pool.length?pool[randomInt(pool.length)].offer:null;
}
export function executeRedirect(plan,env){
  const origin={taskId:plan.taskId,plan,request:plan.request,status:'SUCCESS'};
  const offer=env.run.plan.tasks.length===1||env.run.plan.tasks.every(t=>t.route==='off_topic')&&plan===env.run.plan.tasks[0]
    ? businessRedirect(env,origin):null;
  const question=offer?.task.request,content=plan.response.content+(question?'试着问问：“'+question+'”':'');
  const context=offer&&{kind:'agent',runId:env.run.id,taskId:plan.taskId,followUp:offer.direction};
  const answer={kind:'off_topic',content,choices:offer?[{label:offer.label,question,context}]:[]};
  return {status:'SUCCESS',content,presentation:{answer,clearContext:true},followUps:offer?[offer]:[],outputs:[],outputSteps:[],candidates:[]};
}
