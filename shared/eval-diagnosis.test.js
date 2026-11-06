import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnoseEvaluation} from './eval-diagnosis.js';

const stage=(diagnosis,id)=>diagnosis.stages.find(s=>s.id===id);

test('a scored omission and a later execution error have separate causes even with unfinished scores',()=>{
  const row={status:'FAIL',question:'库存和供给如何？',runIds:['a','b'],durationMs:920,
    test:{turns:['库存和供给如何？','指定仓库'],rubric:{items:[{key:'x',turn:1,title:'报告库存',must:'给出库存余量。'}]}},
    rubricResult:{score:null,threshold:80,items:[
      {key:'x',turn:1,title:'报告库存',hardFailures:[{reason:'没有交代'}]},
      {key:'y',turn:2,title:'后续供给',note:'执行中断'},
    ]}};
  const plan={tasks:[{disposition:'clarify',clarifications:[{reason:'同一条件存在多份来源声明，请重新确认。'}],
    draft:{calls:[{tool:'query_product_supply'}],evidence:[
      {field:'calls.0.input.warehouse',source:'user'},{field:'calls.0.input.warehouse',source:'default'},
    ]}}]};
  const runs=[
    {id:'b',status:'ERROR',finalReply:'稍后重试',steps:[{type:'tool',name:'query_product_supply',status:'OK'},
      {type:'skill',name:'inventory-supply',status:'ERROR',error:'输出校验未通过'}]},
    {id:'a',status:'NEEDS_INPUT',finalReply:'请确认范围',plan,steps:[{type:'validator',name:'plan-validator',status:'OK'}]}];
  const d=diagnoseEvaluation(row,runs);
  assert.match(d.summary,/直接判为未通过.*第 2 轮执行出错.*未得出完整总分/);
  assert.equal(d.turns[0].reply,'请确认范围');
  assert.match(d.turns[0].issues[0].detail,/商品供给查询.*用户指定、系统默认/);
  assert.deepEqual(d.turns[0].expectations,[{key:'x',title:'报告库存',text:'给出库存余量。'}]);
  assert.equal(stage(d,'skill').state,'error');assert.equal(stage(d,'tool').state,'ok');
  assert.match(stage(d,'tool').detail,/第 1 轮未执行.*第 2 轮完成 1 \/ 1 步/);
  assert.equal(stage(d,'reply').state,'issue');assert.equal(stage(d,'performance').value,'920 毫秒');
});

test('expected clarification, ordinary deductions and intentionally blocked publication do not imply component crashes',()=>{
  const row={status:'PASS',runId:'only',question:'查哪一项？',rubricResult:{score:94,items:[
    {turn:1,key:'a',title:'澄清对象',deductions:[{reason:'没有列出备选名称'}]}]}};
  const d=diagnoseEvaluation(row,[{id:'only',status:'NEEDS_INPUT',finalReply:'请提供品名',steps:[
    {name:'planner',type:'planner',status:'OK'},{name:'risk-check',type:'tool',status:'BLOCKED'}],
    plan:{tasks:[{disposition:'clarify',clarifications:[{reason:'缺少商品名称'}]}]},riskResult:{allowed:false}}]);
  assert.equal(stage(d,'planner').state,'ok');assert.equal(stage(d,'tool').state,'unused');
  assert.equal(stage(d,'risk').state,'info');assert.equal(stage(d,'reply').value,'有扣分项');
  assert.equal(stage(d,'performance').state,'unknown');
});

test('a missing Run does not imply unused tools, manual failure attribution, or reuse of the parent reply',()=>{
  const row={status:'FAIL',runIds:['parent'],test:{turns:['首轮','点击']},rubricResult:{score:null,items:[
    {turn:2,key:'click',title:'按钮承接',runId:'parent',hardFailures:[{reason:'缺少按钮'}]}]}};
  const d=diagnoseEvaluation(row,[{id:'parent',status:'SUCCESS',finalReply:'首轮答案',steps:[{type:'tool',name:'query_database',status:'OK'}]}]);
  assert.equal(d.turns[1].reply,'');assert.match(stage(d,'tool').detail,/第 2 轮缺少步骤记录/);
  assert.equal(stage(d,'tool').state,'info');assert.equal(stage(d,'skill').state,'unknown');
  assert.match(d.summary,/未得出完整总分/);
});

test('an evaluation service error is distinct from a bad product reply and a failed response workflow belongs to reply',()=>{
  const row={status:'ERROR',reason:'模型核对超时',question:'查销售额',checks:[{label:'回答状态',pass:false}],runId:'r'};
  const onlyJudge=diagnoseEvaluation(row,[{id:'r',status:'SUCCESS',finalReply:'销售额 100 元。',steps:[{name:'query_database',type:'tool',status:'OK'}]}]);
  assert.equal(stage(onlyJudge,'reply').state,'unknown');
  assert.equal(stage(onlyJudge,'performance').state,'unknown');assert.equal(onlyJudge.turns[0].issues[0].stage,null);
  const d=diagnoseEvaluation({...row,reason:'回复生成超时'},[{id:'r',status:'ERROR',steps:[{type:'workflow',name:'compose-response',status:'ERROR',error:'回复生成超时'}]}]);
  assert.equal(stage(d,'reply').state,'error');assert.equal(stage(d,'tool').state,'unused');assert.equal(stage(d,'performance').value,'步骤超时');
});

test('role of a missing capability remains unassigned without evidence while a failure above the threshold stays a failure',()=>{
  const row={status:'FAIL',question:'查销售',checks:[{label:'必需能力 · sales-performance',pass:false,actual:'未成功执行'}]};
  const d=diagnoseEvaluation(row);
  assert.equal(d.turns[0].issues[0].stage,null);assert.equal(stage(d,'planner').value,'未记录');
  const gated=diagnoseEvaluation({...row,rubricResult:{score:92,threshold:80,items:[{turn:1,title:'金额单位',hardFailures:[{reason:'单位错误'}]}]}});
  assert.match(gated.summary,/直接判为未通过.*92 分.*80 分/);
});

test('only a stored evidence failure category supplies a specific Skill diagnosis',()=>{
  const step={type:'skill',name:'business-overview',status:'ERROR',error:'Skill 输出或事实引用两次未通过校验，未发布未经核实的结论。'};
  const result=extra=>diagnoseEvaluation({runId:'r',status:'ERROR'},[{id:'r',status:'ERROR',steps:[{...step,...extra}]}]).turns[0].issues[0];
  assert.match(result({}).action,/记录没有指出/);
  assert.match(result({evidenceIssue:'duplicate_ids'}).detail,/重复选取/);
  assert.match(result({evidenceIssue:'duplicate_ids'}).action,/重复返回/);
  assert.equal(JSON.stringify(result({evidenceIssue:'untrusted'})).includes('untrusted'),false);
});
