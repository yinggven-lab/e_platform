import {createReadStream,createWriteStream,existsSync} from 'node:fs';
import {cp, mkdir, mkdtemp, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createRequire} from 'node:module';
import {DatabaseSync,backup} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';
import {nodeFileTrace} from '@vercel/nft';
import {build} from 'vite';
import {prerenderWorkbench} from './prerender-workbench.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=join(root,'.vercel','output');
const fn=join(output,'functions','business.func');
const scratch=await mkdtemp(join(tmpdir(),'zhiying-build-'));
const require=createRequire(import.meta.url);
const copy=(from,to=from)=>cp(resolve(root,from),join(fn,to),{recursive:true,
  filter:path=>!path.endsWith('.test.js')&&!path.endsWith('.test.ts')});
process.env.VITE_HOSTED_WORKSPACE='1';
process.env.ZHIYING_DATA_DIR=scratch;
try {
  await rm(output,{recursive:true,force:true});
  await mkdir(join(fn,'hosted-assets'),{recursive:true});
  await build({root,build:{outDir:join(output,'static')}});
  await prerenderWorkbench(root,join(output,'static'));

  // Generate only from versioned source. A local warehouse or runtime
  // containing saved provider credentials never enters the deployment.
  const {seedDatabase}=await import('../server/data/database.js');
  const {operationsPath}=await import('../server/data/paths.js');
  seedDatabase(operationsPath,step=>console.log(step));
  await pipeline(createReadStream(operationsPath),createGzip({level:6}),createWriteStream(join(fn,'hosted-assets','operations.gz')));

  const {ruleChunks}=await import('../server/ask/rule-knowledge.js');
  const {prepareRuleIndex,ruleIndexFile,defaultRuleIndexPath}=await import('../server/ask/rule-vector-index.js');
  const {ruleEmbedding}=await import('../server/ask/rule-embeddings.js');
  const {repository}=await import('../server/data/repository.js');
  const ruleIndex=join(fn,'data/runtime',ruleIndexFile);
  console.log(await prepareRuleIndex(ruleChunks(),defaultRuleIndexPath));
  // A Lambda package is read-only. Publish one self-contained SQLite file,
  // with no need for the reader to create WAL or shared-memory sidecars.
  await mkdir(join(fn,'data/runtime'),{recursive:true});
  const sourceIndex=new DatabaseSync(defaultRuleIndexPath,{readOnly:true});
  try{await backup(sourceIndex,ruleIndex);}finally{sourceIndex.close();}
  const index=new DatabaseSync(ruleIndex);
  try {index.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');}
  finally {index.close();}
  const {seedProductWorkspace}=await import('./seed-product-workspace.mjs');
  try{await seedProductWorkspace(join(scratch,'visitor'),operationsPath,join(fn,'hosted-assets','workspace.zip'));}
  finally{repository(operationsPath).close();}
  const model='data/runtime/rag-models/'+ruleEmbedding.model+'/'+ruleEmbedding.revision;
  for(const file of ['config.json','tokenizer.json','tokenizer_config.json','onnx/model_int8.onnx'])await copy(model+'/'+file);

  for(const path of ['server','shared','contracts','configs','data/knowledge','data/eval/business-rubric.json','data/eval/eval_set.jsonl','data/eval/coverage.json'])
    await copy(path);
  await writeFile(join(fn,'package.json'),JSON.stringify({type:'module'}));

  // Keep Node's normal ESM resolution. Trace JS dependencies, then include the
  // native CPU libraries for this build platform explicitly. CUDA and the
  // other OS binaries in the ONNX npm tarball would exceed the function limit.
  const nativeArch=process.arch, nativeOS=process.platform, platform=nativeOS+'-'+nativeArch;
  const entry='server/hosted/handler.js';
  const {fileList}=await nodeFileTrace([join(root,entry),require.resolve('onnxruntime-node')],{
    base:root,processCwd:root,analysis:{emitGlobs:false,computeFileReferences:true,evaluatePureExpressions:true},
    ignore:['.vercel/**','data/runtime/**','data/warehouse/**','node_modules/onnxruntime-node/bin/**',
      'node_modules/onnxruntime-web/**','node_modules/@img/sharp-*/**','**/*.map']
  });
  for(const raw of fileList){
    const path=raw.replaceAll('\\','/');
    if(path.startsWith('node_modules/'))await copy(path);
  }
  await copy('node_modules/onnxruntime-node/bin/napi-v6/'+nativeOS+'/'+nativeArch);
  await copy('node_modules/sqlite-vec-'+(nativeOS==='win32'?'windows':nativeOS)+'-'+nativeArch);
  for(const prefix of ['sharp-','sharp-libvips-']){
    const path='node_modules/@img/'+prefix+platform;
    if(existsSync(join(root,path)))await copy(path);
  }
  await writeFile(join(fn,'.vc-config.json'),JSON.stringify({runtime:'nodejs24.x',handler:entry,launcherType:'Nodejs',
    maxDuration:300,supportsResponseStreaming:true}));
  await writeFile(join(output,'config.json'),JSON.stringify({version:3,routes:[
    {src:'/api/(.*)',dest:'/business?__route=$1'},{handle:'filesystem'},
    {src:'/(admin|ops|runs|skills|tools|planner)(/.*)?',dest:'/admin.html'},
    {src:'/(.*)',dest:'/index.html'}]}));
  let bytes=0;
  for(const file of await readdir(fn,{recursive:true,withFileTypes:true}))
    if(file.isFile())bytes+=(await stat(join(file.parentPath,file.name))).size;
  if(bytes>250_000_000)throw new Error('Function exceeds 250 MB: '+bytes);
  console.log('Vercel business function: '+(bytes/1e6).toFixed(1)+' MB ('+platform+').');
} finally { await rm(scratch,{recursive:true,force:true}); }
