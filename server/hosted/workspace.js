import {mkdtempSync,readdirSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {zipSync,unzipSync} from 'fflate';
import {RuntimeStore} from '../ask/runtime-store.js';
import {defaultModules} from '../prompts/defaults.js';
import {SkillRegistry} from '../skills/registry.js';

// An archive is produced only on the server. The warehouse and model are
// immutable deployment assets; only the visitor's small writable files travel.
const capacity=96*1024*1024;
export function archiveWorkspace(dir){
  const files=Object.create(null);
  let bytes=0;
  for(const row of readdirSync(dir,{recursive:true,withFileTypes:true})){
    if(!row.isFile()||/-(wal|shm)$|\.tmp$|\.lock$/.test(row.name))continue;
    const path=join(row.parentPath,row.name),key=relative(dir,path).split(sep).join('/');
    const data=readFileSync(path);
    if((bytes+=data.length)>capacity)throw Object.assign(new Error('工作区已达到托管容量上限，本次修改未保存。'),{status:413});
    files[key]=data;
  }
  return Buffer.from(zipSync(files,{level:2}));
}
export function openWorkspace(archive){
  const dir=mkdtempSync(join(tmpdir(),'zy-visit-'));
  try{
    let total=0;
    const files=unzipSync(archive,{filter:entry=>{
      total+=entry.originalSize;
      if(total>capacity)throw new Error('Workspace exceeds capacity');
      return true;
    }});
    for(const [key,bytes] of Object.entries(files)){
      const path=resolve(dir,key);
      if(!path.startsWith(dir+sep)||!(key==='workspace.sqlite'||key.startsWith('skills/')||key.startsWith('rag-indexes/')))throw new Error('Invalid workspace archive');
      mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);
    }
    const store=new RuntimeStore(join(dir,'workspace.sqlite'));
    // This private materialization is accessed by one Node event loop.
    store.db.exec('PRAGMA journal_mode=DELETE;');
    return {store,skillRegistry:new SkillRegistry(join(dir,'skills'),'configs/skills'),snapshot:()=>archiveWorkspace(dir),
      close(){try{store.close();}finally{rmSync(dir,{recursive:true,force:true});}}};
  }catch(error){rmSync(dir,{recursive:true,force:true});throw error;}
}

// A saved visitor workspace can outlive a release. Activate the product's
// published defaults once for a new routing contract; older prompt versions,
// conversations and evaluation evidence keep their original IDs.
export async function loadHostedWorkspace(storage,path,seed){
  for(let attempt=0; ;attempt++){
    const saved=await storage.read(path);
    const space=openWorkspace(saved?.bytes??seed);
    try{
      const {store}=space;
      if(!saved||store.release()||store.get('hosted','evaluation')?.expiresAt>Date.now()){
        return {space,etag:saved?.etag};
      }
      store.savePrompt({modules:defaultModules(),author:'产品发布',note:'启用当前路由契约的产品默认模板'},null);
      const etag=await storage.write(path,space.snapshot(),saved.etag);
      return {space,etag};
    }catch(error){
      space.close();
      if(error.status!==409||attempt>0)throw error;
      // Another tab may have activated this contract before our write.
    }
  }
}
