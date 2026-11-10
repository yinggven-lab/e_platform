import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,readdirSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {runtimePath} from '../data/paths.js';
import {ruleChunking} from '../../shared/rag-config.js';
import {DEFAULT_POLICY,workspacePolicy} from './policy.js';
import {defaultRuleIndexPath,indexMatches,prepareRuleIndex} from './rule-vector-index.js';
import {canRestoreRagConfig,configError,factoryRagConfig,fingerprint,mergeScopedConfig,scopedRagConfig,validateRagConfig} from './rag-library.js';
import {ruleChunks} from './rule-knowledge.js';

const sameIndex=(a,b)=>same(a.documents,b.documents);
const indexPath=(store,key)=>key?join(dirname(store.db.location()||runtimePath),'rag-indexes',ruleChunking+'-'+key+'.sqlite'):defaultRuleIndexPath;
function factorySnapshot() {
  const config=factoryRagConfig();
  return {id:'factory-'+fingerprint(JSON.stringify(config)),config,indexKey:null,parent:null,at:null};
}
function readSnapshot(store,id) {
  const saved=store.get('rag_configs',id);
  if(!saved)return null;
  // Documents and ranking are operator settings. Segmentation belongs to the indexer.
  const {documents,ranking}=saved.config;
  return {...saved,config:{documents,ranking}};
}
function readHead(store) {
  const head=store.get('settings','rag');
  if(!head){const current=factorySnapshot();return {token:current.id,current};}
  const current=readSnapshot(store,head.id);
  if(!current)throw new Error('当前知识配置未找到。');
  return {token:head.token,current};
}
export function activeRag(store) {
  const {token,current}=readHead(store);
  return {token,config:current.config,indexPath:indexPath(store,current.indexKey)};
}
export function ragToken(store) { return store.get('settings','rag')?.token??factorySnapshot().id; }
export function ragState(store) {
  const {token,current}=readHead(store),previous=current.parent?readSnapshot(store,current.parent):null;
  return {token,current,previous};
}
export function clientToken(state,policy) {return state.token+'@'+policy.version;}
export function checkRagHead(store,expected) {
  const policy=workspacePolicy(store),state=ragState(store);
  if(expected!==clientToken(state,policy))throw configError('生效配置或工作区权限已改变，请重新载入后再操作。',409);
  return {state,policy};
}
export function editableConfig(current,draft,policy) {
  validateRagConfig(draft,policy);
  const config=same(draft,scopedRagConfig(current,policy))?current:mergeScopedConfig(current,draft,policy);
  return validateRagConfig(config,DEFAULT_POLICY);
}
export function rollbackAllowed(state,policy) {
  return !!state.previous&&canRestoreRagConfig(state.current.config,state.previous.config,policy);
}
export async function changeRag(store,action,{expectedVersion,draft}) {
  const {state,policy}=checkRagHead(store,expectedVersion);
  const {current,previous}=state;
  if(action==='rollback'&&!rollbackAllowed(state,policy))throw configError('没有可在当前范围内回退的上一次配置。',409);
  const target=action==='rollback'?previous.config:editableConfig(current.config,
    action==='reset'?scopedRagConfig(factoryRagConfig(),policy):draft,policy);
  if(action!=='rollback'&&same(target,current.config))return;
  const chunks=ruleChunks(DEFAULT_POLICY,undefined,target);
  const known=[current,previous,factorySnapshot()].find(s=>s&&sameIndex(s.config,target)&&indexMatches(chunks,indexPath(store,s.indexKey)));
  const id=randomUUID(),key=known?known.indexKey:id,path=indexPath(store,key);
  try {
    if(!known)await prepareRuleIndex(chunks,path,{download:false});
    store.db.exec('BEGIN IMMEDIATE');
    try {
      checkRagHead(store,expectedVersion);
      if(!store.get('rag_configs',current.id))store.put('rag_configs',current.id,current);
      const next=action==='rollback'?{...previous,indexKey:key}:{id,parent:current.id,indexKey:key,config:target,at:new Date().toISOString()};
      store.put('rag_configs',next.id,next);
      store.put('settings','rag',{id:next.id,token:randomUUID()});
      store.audit({save:'保存 RAG 配置',reset:'恢复默认 RAG 配置',rollback:'回退 RAG 配置'}[action],{from:current.id,to:next.id});
      store.db.exec('COMMIT');
    }catch(error){store.db.exec('ROLLBACK');throw error;}
  }catch(error) {
    if(!known)for(const suffix of ['','-shm','-wal'])if(existsSync(path+suffix))unlinkSync(path+suffix);
    throw error;
  }
}

export async function withPreviewIndex(store,snapshot,config,callback) {
  const chunks=ruleChunks(DEFAULT_POLICY,undefined,config);
  const storedPath=indexPath(store,snapshot.indexKey);
  if(sameIndex(snapshot.config,config)&&indexMatches(chunks,storedPath))return callback(storedPath);
  const dir=mkdtempSync(join(tmpdir(),'rag-preview-')),path=join(dir,'draft.sqlite');
  try {
    await prepareRuleIndex(chunks,path,{download:false});
    return await callback(path);
  }finally{for(const item of readdirSync(dir))unlinkSync(join(dir,item));rmdirSync(dir);}
}
