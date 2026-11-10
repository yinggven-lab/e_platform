import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {acceptRubricClick} from '../ask/business-actions.js';
import {stopEvaluation,finishBatch} from '../ask/evaluation.js';

const readJSON=entry=>JSON.parse(entry.bytes.toString());
const encode=value=>Buffer.from(JSON.stringify(value));
const pending=(store)=>store.get('hosted','evaluation');
function clear(store){store.db.prepare("DELETE FROM records WHERE kind='hosted' AND id='evaluation'").run();}
export function activeEvaluation(store){
  const owner=pending(store);
  if(!owner||owner.expiresAt>Date.now())return owner;
  const job=store.get('evals',owner.id);
  if(job&&['queued','running'].includes(job.status))finishBatch(store,job,'error','托管评测执行已中断，可以使用原用例重新运行。');
  clear(store);return null;
}

// A worker owns its workspace while a batch is running. Other function
// instances read its real SQLite checkpoints. Stop and manual rubric clicks
// must go back to that worker, which owns the actual AbortController/waiter.
export function runHostedEvaluation({handle,store,save,storage,prefix}){
  const started=Date.now(),path=prefix+'/control-'+handle.id+'.json';
  store.put('hosted','evaluation',{id:handle.id,expiresAt:started+300_000});
  const ready=save();
  const finished=(async()=>{
    let ended=false;
    const terminal=handle.promise.finally(()=>{ended=true;});
    const cutoff=setTimeout(handle.cancel,250_000);
    try{
      await ready;
      while(!ended){
        await Promise.race([terminal,delay(1200)]);
        if(ended)break;
        const entry=await storage.read(path);
        if(entry){
          const command=readJSON(entry);
          if(command.state==='pending'){
            let status=200,result;
            try{result=command.action==='stop'?stopEvaluation(store,handle.id):acceptRubricClick(store,handle.id,command.body);}
            catch(error){status=error.status||400;result={error:error.message};}
            await storage.write(path,encode({id:command.id,state:'done',status,result}),entry.etag);
          }
        }
        await save();
      }
      await terminal;
      clear(store);await save();
    }finally{clearTimeout(cutoff);handle.cancel();await terminal.catch(()=>{});}
  })();
  return {ready,finished};
}

export async function sendEvaluationCommand(storage,prefix,jobId,action,body){
  const path=prefix+'/control-'+jobId+'.json',id=randomUUID();
  const before=await storage.read(path);
  if(before&&readJSON(before).state==='pending')throw Object.assign(new Error('另一项评测操作仍在处理。'),{status:409});
  await storage.write(path,encode({id,action,body,state:'pending'}),before?.etag);
  for(let i=0;i<16;i++){
    await delay(450);
    const result=await storage.read(path);
    if(result){
      const value=readJSON(result);
      if(value.id===id&&value.state==='done'){
        await storage.remove(path,result.etag);
        return value;
      }
    }
  }
  throw Object.assign(new Error('未收到评测执行器的确认，请刷新报告查看当前状态。'),{status:409});
}
