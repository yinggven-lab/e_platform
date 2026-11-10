import assert from 'node:assert/strict';
import {cpSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {RuntimeStore} from '../server/ask/runtime-store.js';
import {SkillRegistry,skillsDirectory} from '../server/skills/registry.js';
import {createApp} from '../server/app.js';
import {archiveWorkspace} from '../server/hosted/workspace.js';
import {annotationDimensions} from '../server/ops/reviews.js';
import {activeCases,saveCase,confirmCase} from '../server/ask/case-library.js';
import {startEvaluation} from '../server/ask/evaluation.js';
import {activeRag,changeRag,clientToken,ragState} from '../server/ask/rag-settings.js';
import {workspacePolicy} from '../server/ask/policy.js';
import {setToolEnabled,toolConfig} from '../server/tools/index.js';
import {demoQuestions} from '../shared/demo-questions.js';

// All records come from the normal product against a freshly seeded warehouse.
// No operator's runtime file, credentials, conversations or reports are inputs.
export async function seedProductWorkspace(dir,database,destination){
  mkdirSync(dir,{recursive:true});cpSync(skillsDirectory,join(dir,'skills'),{recursive:true});
  const store=new RuntimeStore(join(dir,'workspace.sqlite')),skillRegistry=new SkillRegistry(join(dir,'skills'),'configs/skills');
  const config={provider:'mock',model:'',baseURL:'',key:''},opts={store,database,skillRegistry,config};
  const server=createApp({askOptions:opts}).listen(0,'127.0.0.1');await once(server,'listening');
  const api=async(path,body,method='POST')=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const text=await response.text();
    if(!response.ok)throw new Error(path+': '+text.slice(0,500));
    if(response.headers.get('content-type')?.includes('event-stream'))return text;
    return text?JSON.parse(text):null;
  };
  async function ask(question,conversationId=randomUUID(),context){
    const events=await api('/api/agent/run',{question,source:'workbench',conversationId,context});
    const event=JSON.parse(/event: run\ndata: ([^\n]+)/.exec(events)[1]);
    await api('/api/runs/'+event.id+'/delivery',{token:event.deliveryToken,event:'displayed'});
    return store.get('agent_runs',event.id);
  }
  const evaluate=(caseIds,name,more={})=>startEvaluation({...opts,promptId:store.release().active,suite:'regression',caseIds,name,...more}).promise;
  try{
    // Compare two real retrieval settings, and leave the published product's
    // normal settings active. The previous version remains available to preview.
    const current=activeRag(store).config,comparison=structuredClone(current);
    comparison.ranking.topK=comparison.ranking.baseK;
    const saveRag=draft=>changeRag(store,'save',{expectedVersion:clientToken(ragState(store),workspacePolicy(store)),draft});
    await saveRag(comparison);await saveRag(current);
    const id=randomUUID(),low=await ask(demoQuestions.stock.question,id);
    assert.equal(low.status,'NEEDS_INPUT');assert.equal(low.sqlCounts.ok,0);
    const choice=low.presentation.answer.choices.find(c=>c.label.includes('0104011001'));
    const confirmed=await ask(choice.question,id,choice.context);
    assert.match(confirmed.finalReply,/195\.5 箱/);
    await api('/api/feedback',{runId:confirmed.id,vote:'up'});
    const finance=await ask(demoQuestions.finance.question);

    const tool='query_orders',switchTool=enabled=>setToolEnabled(tool,{enabled,expectedVersion:toolConfig(tool,store).version},store);
    switchTool(false);
    const blocked=await ask(demoQuestions.order.question);assert.equal(blocked.status,'DEGRADED');
    const vote=await api('/api/feedback',{runId:blocked.id,vote:'down',reason:'数据缺失',comment:'演示反馈：订单号完整，但没有返回发货进度。'});
    const admitted=await api('/api/feedback/'+encodeURIComponent(vote.id)+'/triage',{action:'accept'});
    const reference='调用订单查询工具，按给定单号返回实际发货进度。';
    const denied=blocked.steps.find(step=>step.status==='BLOCKED');
    assert.ok(denied?.stepId&&blocked.validationErrors.some(e=>e.code==='DISABLED'&&e.capability===tool));
    const mark=await api('/api/annotations/'+admitted.annotationId,{status:'accepted',verdict:'defect',annotator:'演示运营员',
      expectedAnswer:reference,note:'运行轨迹显示订单工具被关闭，查询降级。',problemType:'工具配置',
      diagnosis:{stage:'planner',stepId:denied.stepId,action:'在配置中心核对 query_orders 准入；恢复后用原单号复跑，检查实际调用和发货结果。'},
      dimensions:Object.fromEntries(annotationDimensions.map(k=>[k,2]))},'PATCH');
    const entry=saveCase(store,{name:'订单工具准入：指定单号应返回履约结果',turns:[blocked.question],type:'订单查询',
      expectedBehavior:'result',requiredCapabilities:[tool],sourceAnnotation:mark.id,note:'演示回流：验证订单工具真实执行，并返回指定单号的履约事实。'},skillRegistry,database);
    confirmCase(store,entry.revision);
    const failed=await evaluate([entry.id],'演示 · 订单工具关闭时的回归');
    assert.equal(failed.results[0].status,'ERROR');assert.match(failed.results[0].reason,/query_orders/);
    const restored=switchTool(true);
    const repaired=await evaluate([entry.id],'演示 · 恢复订单工具后复跑',{rerunOf:failed.id});
    assert.equal(repaired.results[0].status,'REVIEW');
    assert.ok(repaired.results[0].checks.some(c=>c.label.includes(tool)&&c.pass===true));
    await api('/api/admin/badcases/'+admitted.caseId,{status:'处理中',category:'服务异常',
      fixType:'服务配置',fixVersion:restored.version,fixNote:'重新启用订单事实查询（query_orders）；保持原用例与预期不变。',
      regressionCaseId:entry.id,verificationId:repaired.id,
      review:'已恢复订单工具；同一用例的工具和结果检查通过，人工参考答法仍待复核，保留修复单。'});
    await ask(demoQuestions.order.question);
    await api('/api/feedback',{runId:finance.id,vote:'down',reason:'解释不清',comment:'演示反馈：看到了各类目的销售额和毛利率，还想知道差异来自哪里。'});

    const baseline=activeCases(store).filter(item=>/^E\d+$/.test(item.id)).slice(0,30).map(item=>item.id);
    assert.equal(baseline.length,30);
    const original=await evaluate(baseline,'演示 · 30 条经营问数回归',{versionLabel:'内置规则 · 基线'});
    assert.equal(original.status,'done');assert.equal(original.completed,30);
    const before=store.selectPrompt(),modules=structuredClone(before.modules);
    modules.writing.systemPrompt+='\n商品名称可能对应多个编码时，说清需要确认的商品；确认后再给出该商品的库存。';
    const candidate=await api('/api/admin/prompts',{expectedActive:before.id,modules,author:'演示运营员',note:'演示版本：把商品候选澄清的表达要求写入共同规则。'});
    const repeat=await evaluate(baseline,'演示 · 同一批 30 题复跑',{versionLabel:candidate.id+' · 澄清表达',rerunOf:original.id,
      changeNote:'样本与工具设置不变。规则模式未调用模型，此对照不能证明 Prompt 改善了模型回答。'});
    assert.equal(repeat.completed,30);assert.equal(repeat.caseSetHash,original.caseSetHash);
    console.log('演示样本实际执行：30 条，'+original.passed+' 通过 / '+original.failed+' 未通过 / '+original.review+' 待复核 / '+original.errors+' 中断；订单反馈回归 '+failed.results[0].status+' → '+repaired.results[0].status);
  }finally{await new Promise(r=>server.close(r));store.close();}
  writeFileSync(destination,archiveWorkspace(dir));
}
