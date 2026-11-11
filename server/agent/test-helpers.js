// Test fixtures use the same public planning contract and executor as runtime.
import {parsedTime} from '../ask/plan.js';
import {timeDefault,INITIAL_DEFAULTS} from '../../shared/business-defaults.js';
import {taskFromExecution} from './business-tasks.js';
import { executeRun } from './runner.js';
import {PLANNING_CONTRACT_VERSION} from '../../shared/planning-contracts.ts';
import { makePlan } from './planner.js';
import { listSkills } from '../skills/registry.js';
import { listTools } from '../tools/index.js';
import { plannerConfiguration } from './planner-config.js';
import { validateConfiguredPlan } from './planning-service.js';
import { businessDefaults } from '../ask/default-settings.js';
import { workspacePolicy } from '../ask/policy.js';

export const response = value => Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
// Fixtures for downstream planning, execution and answer failures first return a
// valid Router decision. Tests of routing itself use the unwrapped transport.
export const routeToPlanner = downstream => (url,init) => {
  const message=JSON.parse(init.body).messages[1].content;
  return message.includes('"metricCatalog":') ? response({route:'planner'}) : downstream(url,init);
};
export function executionFixture(plan, question, {previous, action='new_task', unresolved=[]}={}) {
  const p=structuredClone(plan), t={taskId:previous?.taskId||'t1',goal:'metric_query',request:question,
    calls:[{tool:p.analysis?'analyze_operations':'query_database',input:p.analysis?{question,plan:p}:{plan:p}}],skills:[],dependsOn:[],bindings:[],evidence:[],unresolved};
  const values={'time':p.time,...Object.fromEntries(Object.entries(p.filters).map(([k,v])=>['filters.'+k,v])),...Object.fromEntries(Object.entries(p.methods).map(([k,v])=>['methods.'+k,v]))};
  for(const [key,value]of Object.entries(values))if(value!=null&&!(value.start===null&&value.end===null)){
    const field='calls.0.input.plan.'+key,old=key.split('.').reduce((v,k)=>v?.[k],previous?.calls?.[0]?.input.plan);
    const inherited=action!=='new_task'&&JSON.stringify(old)===JSON.stringify(value);
    t.evidence.push({field,source:inherited?'conversation':'user',...(inherited?{taskId:previous.taskId}:{quote:question})});
  }
  return {contractVersion:PLANNING_CONTRACT_VERSION,understanding:{action,confidence:p.confidence??1,tasks:[t],risk:{level:'low',category:'none',reason:'工程测试'}},reasoning:'工程测试的模型草案'};
}
export function queryDraft(plan,question,options={}){
  const d=executionFixture(plan,question,options);
  d.understanding.tasks=d.understanding.tasks.map(t=>{
    const wire=taskFromExecution(t);
    // The business planner omits default dates rather than claiming the user said them.
    if(wire.arguments?.period&&!options.previous&&!parsedTime(question)&&JSON.stringify(plan.time)===JSON.stringify(timeDefault(plan.metrics,plan.domain,INITIAL_DEFAULTS))){delete wire.arguments.period;if(wire.evidence)wire.evidence=wire.evidence.filter(e=>e.field!=='period');}
    return wire;
  });
  return d;
}
export const savedPlan=(store,context)=>store.get('agent_runs',context.runId).plan.understanding.tasks[0].calls.find(c=>c.input.plan)?.input.plan;
export async function collectRun(question,{store,context,conversationId='engineering-session',...options}) {
  const agentEvents=[];
  if(options.fetchImpl)options.fetchImpl=routeToPlanner(options.fetchImpl);
  const run=await executeRun({question,context,conversationId}, {store,...options},(event,data)=>agentEvents.push({event,data}));
  return {run,agentEvents,events:run.queryEvents||[],answer:run.presentation?.answer,plan:run.plan?.understanding.tasks[0]?.calls.find(c=>c.input.plan)?.input.plan};
}
export async function planned(input,{store,...options}) {
  const skills=listSkills({store}),tools=listTools(store),settings=plannerConfiguration(store,skills,tools),defaults=businessDefaults(store),policy=workspacePolicy(store);
  const decision=await makePlan({input,skills,tools,defaults,policy,prompt:store.selectPrompt(),config:{provider:'mock'},...options});
  const errors=validateConfiguredPlan(decision,settings,skills,tools,{input,defaults,policy});
  return {...decision,errors};
}
