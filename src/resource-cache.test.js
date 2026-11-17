import test from 'node:test';
import assert from 'node:assert/strict';
import {createResourceCache} from './resource-cache.js';

test('simultaneous readers share one request and revisiting reuses the result',async()=>{
  let finish,calls=0;
  const cache=createResourceCache(()=>{calls++;return new Promise(resolve=>{finish=resolve;});});
  const a=cache.read('/cases'),b=cache.read('/cases');
  assert.equal(a,b);await Promise.resolve();assert.equal(calls,1);
  finish({total:66});await a;
  assert.equal((await cache.read('/cases')).total,66);assert.equal(calls,1);
  assert.equal(cache.peek('/different-filter'),null);
});
test('a write invalidates stale in-flight reads as well as saved views',async()=>{
  let finish,calls=0;
  const cache=createResourceCache(()=>++calls===1?new Promise(resolve=>{finish=resolve;}):Promise.resolve({version:2}));
  const old=cache.read('/cases');await Promise.resolve();cache.clear();
  await cache.read('/cases');finish({version:1});await old;
  assert.equal(cache.peek('/cases').version,2);
});
test('refresh reads again and a failed request remains retryable',async()=>{
  let calls=0;
  const cache=createResourceCache(async()=>{if(++calls===2)throw new Error('offline');return {version:calls};});
  await cache.read('/cases');await assert.rejects(cache.read('/cases',{force:true}),/offline/);
  assert.equal(cache.peek('/cases').version,1);
  assert.equal((await cache.read('/cases',{force:true})).version,3);
});
