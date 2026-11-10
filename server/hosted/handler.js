import {createReadStream, createWriteStream, existsSync} from 'node:fs';
import {mkdir, readFile, rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {waitUntil} from '@vercel/functions';
import {blobStorage} from './blob-storage.js';

// The warehouse module reads dimensions at import time. Unpack the immutable
// seed first and share that read-only file across this instance's requests.
const assets=new URL('../../hosted-assets/',import.meta.url);
const seed=await readFile(new URL('workspace.zip',assets));
const release=(process.env.VERCEL_DEPLOYMENT_ID||'local').replace(/[^\w-]/g,'');
const dataDir=join(tmpdir(),'zhiying-'+release);
process.env.ZHIYING_DATA_DIR=dataDir;
await mkdir(join(dataDir,'warehouse'),{recursive:true});
const database=join(dataDir,'warehouse','operations.sqlite');
if(!existsSync(database)){
  // A second process sharing /tmp must wait instead of expanding another
  // 404 MB copy. SQLite releases this OS lock even if initialization crashes.
  const lock=new DatabaseSync(join(dataDir,'initialization.sqlite'),{timeout:60_000});
  try{
    lock.exec('BEGIN EXCLUSIVE');
    if(!existsSync(database)){
      const part=database+'.partial';
      await pipeline(createReadStream(new URL('operations.gz',assets)),createGunzip(),createWriteStream(part));
      await rename(part,database);
    }
  } finally {lock.close();}
}
const {createHostedApp}=await import('./app.js');
const app=createHostedApp({database,seed,storage:blobStorage,keepAlive:waitUntil});
export default function handler(req,res) {
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/business' && url.searchParams.has('__route')){
    const route=url.searchParams.get('__route');
    url.searchParams.delete('__route');
    req.url='/api/'+route+url.search;
  }
  return app(req,res);
}
