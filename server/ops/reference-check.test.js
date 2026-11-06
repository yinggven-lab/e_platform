import assert from 'node:assert/strict';
import test from 'node:test';
import {checkReferenceAnswer} from './reference-check.js';

const config={provider:'openai-compatible',baseURL:'https://fixture.invalid',key:'fixture',model:'reference-fixture'};
const question='上月华北销量是多少？';
const expected='上月华北销量为 100 箱。';
const answer=(value)=>Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
const pair=(actual)=>[{referenceQuote:'华北销量为 100 箱',answerQuote:actual}];

test('only identical reference wording auto-passes without a model; an unjudged reply remains unjudged',async()=>{
  const offline={question,expected,config:{provider:'mock'}};
  const exact=await checkReferenceAnswer({...offline,actual:expected});
  assert.equal(exact.pass,true);assert.equal(exact.method,'exact');assert.equal(exact.model,null);
  assert.equal((await checkReferenceAnswer({...offline,actual:'上月一共售出100箱。'})).pass,null);
  assert.equal((await checkReferenceAnswer({...offline,actual:''})).pass,null);
});

test('semantic decisions cite both texts and use only the confirmed reference and the current answer',async()=>{
  for(const [decision,actual,pass] of [['match','华北上月售出100箱。',true],['mismatch','华南上月售出100箱。',false],['uncertain','期间尚不清楚。',null]]){
    const verdict={decision,reason:'按问答中的地区与数量核对。',evidence:decision==='uncertain'?[]:pair(actual)};
    let user;
    const result=await checkReferenceAnswer({expected,question,actual,config,fetchImpl:async(_,init)=>{
      user=JSON.parse(JSON.parse(init.body).messages[1].content);return answer(verdict);
    }});
    assert.equal(result.pass,pass);assert.deepEqual(result.evidence,verdict.evidence);
    assert.deepEqual(user,{question,reference:expected,answer:actual});assert.equal(result.model,config.model);
  }
});

test('fabricated quotes, unsupported free verdicts and model unavailability do not pass a reference check',async()=>{
  const actual='华南上月售出100箱。';
  for(const bad of [{decision:'match',reason:'大致一样',evidence:[]},{decision:'mismatch',reason:'地区错',evidence:pair('他说了华南库存')}]){
    let calls=0;
    const result=await checkReferenceAnswer({question,expected,actual,config,fetchImpl:async()=>{calls++;return answer(bad);}});
    assert.equal(calls,2);assert.equal(result.pass,null);assert.deepEqual(result.evidence,[]);
  }
  const failed=await checkReferenceAnswer({question,expected,actual,config,fetchImpl:async()=>{throw Error('private provider debug');}});
  assert.equal(failed.pass,null);assert.ok(!failed.reason.includes('private'));
});
