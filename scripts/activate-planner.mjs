import {isDeepStrictEqual} from 'node:util';
import {RuntimeStore,ROUTING_CONTRACT_VERSION} from '../server/ask/runtime-store.js';
import {defaultModules} from '../server/prompts/defaults.js';
import {PLANNING_CONTRACT_VERSION} from '../shared/planning-contracts.ts';

const store=new RuntimeStore();
try{
  const active=store.release()?.active;
  const from=process.argv.slice(2).find(v=>/^--from=p\d+$/.test(v))?.slice(7);
  const current=store.prompt(active||from);
  if(!current)throw new Error('首次启用此契约，请用 --from=p版本号 指定保留其他模块的已发布版本。');
  const defaults=defaultModules();
  const sameRouter=current.routingContractVersion===ROUTING_CONTRACT_VERSION;
  const planner=current.planningContractVersion===PLANNING_CONTRACT_VERSION&&!sameRouter
    ? current.modules.planner : defaults.planner;
  if(active&&sameRouter&&current.modules.router&&current.planningContractVersion===PLANNING_CONTRACT_VERSION&&isDeepStrictEqual(current.modules.planner,planner)){
    console.log(current.id+' 已启用 '+PLANNING_CONTRACT_VERSION);
  }else{
    if(active&&from!==active)throw new Error('请用 --from='+active+' 指定要更新 Planner 模块的活动版本。');
    const next=store.savePrompt({modules:{...current.modules,planner,router:sameRouter?current.modules.router:defaults.router},
      note:'启用订单、商品供给、指标和规则分流 '+ROUTING_CONTRACT_VERSION+' · '+PLANNING_CONTRACT_VERSION},active??null);
    console.log(current.id+' → '+next.id+' · '+next.planningContractVersion);
  }
}finally{store.close();}
