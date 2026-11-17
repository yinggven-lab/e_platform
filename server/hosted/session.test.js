import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import handler from './handler.js';

test('workspace opens without loading a warehouse or visitor archive',async t=>{
  // There are no hosted-assets in this checkout. The previous eager handler
  // could not even be imported here; identity must not depend on those files.
  const server=createServer(handler).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/workspace';
  const first=await fetch(url,{method:'POST'});
  assert.equal(first.status,204);assert.match(first.headers.get('X-Zhiying-Workspace'),/^[a-f\d]{24}$/);
  const cookie=first.headers.get('set-cookie');assert.match(cookie,/HttpOnly; SameSite=Strict/);
  const again=await fetch(url,{method:'POST',headers:{cookie:cookie.split(';')[0]}});
  assert.equal(first.headers.get('X-Zhiying-Workspace'),again.headers.get('X-Zhiying-Workspace'));
  const other=await fetch(url,{method:'POST'});
  assert.notEqual(first.headers.get('X-Zhiying-Workspace'),other.headers.get('X-Zhiying-Workspace'));
  const foreign=await fetch(url,{method:'POST',headers:{origin:'https://unrelated.example'}});
  assert.equal(foreign.status,403);assert.equal(foreign.headers.get('set-cookie'),null);
});
