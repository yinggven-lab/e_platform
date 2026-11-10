import {mkdtempSync,readdirSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {zipSync,unzipSync} from 'fflate';
import {RuntimeStore} from '../ask/runtime-store.js';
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
    if((bytes+=data.length)>capacity)throw Object.assign(new Error('工作区容量已满，请在评测中心清理不需要的记录后再试。'),{status:413});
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
