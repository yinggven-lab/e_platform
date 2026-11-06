import {runtimeStore} from '../ask/runtime-store.js';
import {versionQuality} from './version-quality.js';

export function registerQualityRoutes(app,options={}) {
  const store = options.store || runtimeStore();
  app.get('/api/eval/version-quality',(_req,res)=>{
    try { res.json(versionQuality(store,options)); }
    catch { res.status(500).json({error:'暂时无法读取版本质量，请刷新重试。'}); }
  });
}
