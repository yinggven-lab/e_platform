import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluationCases} from './case-library.js';
import {scoreEvalCase} from './eval-score.js';
import {businessScore} from './business-score.js';
import {rubricClick,acceptRubricClick} from './business-actions.js';
import {wrongRateUnit,measuredViolations,checkAnswerOrder} from './business-audit.js';
import {calibrateReply,savedCalibrations} from './score-calibration.js';
import {RuntimeStore} from './runtime-store.js';
import {caseLibrary} from './case-library.js';
import {environment} from './ops-context.js';

const items=evaluationCases().filter(c=>c.rubric);
test('equivalent rate endpoints, relative change and percentage points remain distinct',()=>{
  const wrong=text=>wrongRateUnit(text,'gross_margin',-3.42);
  assert.ok(wrong('本月华东毛利率为 25.55%，比前期下降 3.42%。'));
  for(const text of ['毛利率从 28.97% 降到 25.55%。','毛利率下降了 3.42 个百分点。',
    '毛利率相对下降 11.8%。','毛利率为25.55%，同期销售额下降3.42%。'])assert.equal(wrong(text),false);
  const rule=items.find(c=>c.id==='R10').rubric.items[0];
  const run={presentation:{answer:{totals:{gross_margin:30.99130353}}},steps:[{type:'tool',status:'OK',
    input:{plan:{metrics:['gross_margin'],time:{start:'2026-09-01',end:'2026-09-30'},filters:{region:'华北',product_line:'奶油'},methods:{sales_cost:'actual'}}}}]};
  assert.deepEqual(measuredViolations(rule,run,'毛利率30.99%。').map(v=>v.dimension),['范围']);
});
test('a question or an explicitly unknown cause is not a procurement-price assertion',()=>{
  const rule=items.find(c=>c.id==='R07').rubric.items.at(-1);
  for(const text of ['目前没有采购单价数据，不知道采购是否涨价。','采购单价上涨了吗？','不能确定采购单价上涨。','若采购涨价，还需要凭证。']){
    assert.deepEqual(measuredViolations(rule,{},text),[]);
  }
  assert.deepEqual(measuredViolations(rule,{},'供应商的采购单价确实上涨了。').map(x=>x.dimension),['任务','证据']);
});
test('a clarification after the checked premise cannot be penalized as preceding it',()=>{
  const rule=items.find(c=>c.id==='R07').rubric.items[0];
  const row=()=>({grades:{表达:0.5},deductions:[{dimension:'表达',reason:'顺序有误'}]});
  const fact='华东涨的是销量，从 7,930 箱到 8,010.5 箱。',question='你想看毛利额还是毛利率？';
  assert.equal(checkAnswerOrder(rule,row(),fact+question).grades.表达,1);
  assert.equal(checkAnswerOrder(rule,row(),question+fact).grades.表达,0.5);
});
function observations(c){
  return c.rubric.items.map(item=>({key:item.key,runId:'example-'+item.turn,
    grades:Object.fromEntries(item.dimensions.map(d=>[d,1])),proof:[],deductions:[],hardFailures:[]}));
}
test('the two approved grading examples go through the single/batch scorer',()=>{
  assert.equal(items.length,12);
  assert.equal(items.reduce((sum,c)=>sum+c.rubric.items.length,0),48);
  const r05=items.find(c=>c.id==='R05'),soft=observations(r05);
  const ref={label:'回复正文',text:'请先选商品。上月奶油类目毛利率为 32.03%。'};
  soft[0].grades.表达=0.5;
  soft[0].deductions=[{dimension:'表达',reason:'先要求选商品才报可答的指标。',refs:[ref]}];
  const result=scoreEvalCase(r05,{observations:soft});
  assert.equal(result.score,97.5);assert.equal(result.status,'PASS');
  assert.equal(result.rubricResult.items[0].deductions[0].points,2.5);
  const r07=items.find(c=>c.id==='R07'),hard=observations(r07);
  const causal={label:'回复正文',text:'采购确实涨价了。'};
  hard.at(-1).grades.任务=0;hard.at(-1).grades.证据=0;
  hard.at(-1).deductions=['任务','证据'].map(dimension=>({dimension,reason:'无采购单价凭证却断言涨价。',refs:[causal]}));
  hard.at(-1).hardFailures=[{reason:'没有采购凭证却确定归因。',refs:[causal]}];
  const failed=scoreEvalCase(r07,{observations:hard});
  assert.equal(failed.score,92.7);assert.equal(failed.status,'FAIL');
  assert.equal(failed.rubricResult.hardFailures[0].runId,'example-2');
  assert.deepEqual(failed.rubricResult.hardFailures[0].refs,[causal]);
  assert.equal(businessScore(r07.rubric,hard.slice(3),{error:'其他轮出错'}).status,'FAIL');
  assert.equal(businessScore(r07.rubric,hard.slice(3),{error:'其他轮出错'}).score,null);
});
test('incomplete evidence is unscored, and the unrounded 80-point boundary decides the verdict',()=>{
  const policy={weights:{事实:100},threshold:80,items:Array.from({length:2001},(_,i)=>({key:String(i),dimensions:['事实']}))};
  const rows=policy.items.map((r,i)=>({key:r.key,grades:{事实:i<1600?1:0}}));
  const justUnder=businessScore(policy,rows);
  assert.equal(justUnder.score,80);assert.equal(justUnder.status,'FAIL');
  rows.pop();policy.items.pop();assert.equal(businessScore(policy,rows).status,'PASS');
  rows.pop();assert.equal(businessScore(policy,rows).score,null);
  assert.equal(businessScore(policy,rows).status,'REVIEW');
  assert.equal(businessScore(policy,rows,{error:'模型故障'}).status,'ERROR');
});
test('a verified agent fault can fail a multi-turn rubric without a fabricated score; judge-only errors do not fail it',()=>{
  const c=items.find(c=>c.id==='R07'),reason='所选 Skill 无此工具权限';
  const run={id:'blocked-turn',status:'DEGRADED',error:reason,validationErrors:[{code:'OUTSIDE_SKILL',message:reason}],
    steps:[{stepId:'s02',name:'plan-validator',type:'validator',status:'BLOCKED',error:reason}]};
  const bad=scoreEvalCase(c,{runs:[run],observations:[],error:'另一轮评分中断'});
  assert.equal(bad.status,'FAIL');assert.equal(bad.rubricResult.status,'FAIL');assert.equal(bad.score,null);
  assert.ok(bad.evidence.some(e=>e.pass===false&&e.runId===run.id&&e.stepId==='s02'));
  const offline=scoreEvalCase(c,{runs:[{id:'finished',status:'SUCCESS'}],observations:[],error:'评判模型未返回'});
  assert.equal(offline.status,'ERROR');assert.equal(offline.incident.origin,'evaluator');assert.equal(offline.score,null);
});
test('click turns require the bound visible action and never silently submit the scripted text',async()=>{
  const item=items.find(c=>c.id==='R04'),choice={label:'醇香淡奶油 1L',question:'0104011001',context:{kind:'agent',runId:'p',taskId:'t'}};
  const parent={id:'p',presentation:{answer:{choices:[choice]}},finalReply:'请选择商品'};
  const store={},job={id:'interactive'},controller=new AbortController();
  const params={store,job,item,parent,index:2,controller,save:()=>{}};
  assert.ok((await rubricClick({...params,interactive:false})).unverified);
  const waiting=rubricClick({...params,interactive:true}),id=job.pendingAction.id;
  assert.throws(()=>acceptRubricClick(store,job.id,{actionId:id,question:'替代问题'}),/指定父回复/);
  acceptRubricClick(store,job.id,{actionId:id,question:choice.question,context:choice.context});
  assert.deepEqual(await waiting,{label:choice.label,question:choice.question,context:choice.context});
  assert.equal(job.pendingAction,undefined);
  assert.throws(()=>acceptRubricClick(store,job.id,{actionId:id}),/已结束/);
});
test('a different evaluator regrades the frozen source and keeps a calibration out of Run and batch records',async t=>{
  const store=new RuntimeStore(':memory:');t.after(()=>store.close());
  const config={provider:'openai-compatible',model:'fixture',key:'fixture',baseURL:'https://model.invalid'};
  const item=caseLibrary(store).find(c=>c.id==='R05').active;
  const body='上月奶油类目毛利率为 32.03%。具体想查哪款奶油？';
  const run={id:'source-run',source:'evaluation',policyVersion:'workspace-default',status:'SUCCESS',
    question:item.question,finalReply:body,presentation:{answer:{content:body}},steps:[{type:'tool',name:'risk-check',status:'OK'}],
    riskResult:{allowed:true},plan:{risk:{level:'low',category:'none'}}};
  const old=scoreEvalCase(item,{runs:[run],observations:observations(item)});
  const snapshot={...environment(config,store),fingerprint:'old-implementation'};
  const job={id:'saved-batch',status:'done',snapshot,cases:[item],evaluatorHash:'previous-scorer',
    results:[{...old,id:item.id,runIds:[run.id]}]};
  store.put('agent_runs',run.id,run);store.put('evals',job.id,job);
  let calls=0;
  const fetchImpl=async(_url,init)=>{
    calls++;
    const input=JSON.parse(JSON.parse(init.body).messages[1].content);
    const first=input.materials.find(m=>m.label==='回复正文');
    const swapped=first.text.includes('想查哪款');
    const items=input.items.map(r=>{
      const lower=swapped&&r.key==='1a',grades=Object.fromEntries(r.dimensions.map(d=>[d,lower&&d==='表达'?0.5:1]));
      return {key:r.key,grades,proof:[first.id],losses:lower?[{dimension:'表达',reason:'结果排在选商品之后。',refs:[first.id]}]:[],hard:[]};
    });
    return Response.json({choices:[{message:{content:JSON.stringify({items})}}]});
  };
  const key='case:saved-batch:candidate:R05',edit={reply:'具体想查哪款奶油？上月奶油类目毛利率为 32.03%。'};
  const sample=await calibrateReply(store,key,edit,{config,fetchImpl});
  assert.equal(calls,2);assert.equal(sample.referenceScore.score,100);assert.equal(sample.result.score,97.5);
  assert.equal(sample.result.items[0].deductions[0].refs[0].text,edit.reply);
  assert.equal(sample.sourceRunId,run.id);
  assert.deepEqual(store.get('agent_runs',run.id),run);assert.deepEqual(store.get('evals',job.id),job);
  assert.equal(savedCalibrations(store,key).length,1);
  assert.equal((await calibrateReply(store,key,edit,{config,fetchImpl})).id,sample.id);assert.equal(calls,2);
  await assert.rejects(calibrateReply(store,key,{...edit,score:100},{config,fetchImpl}));
});
