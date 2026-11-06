import {createHash} from 'node:crypto';
import {closeSync,openSync,readSync} from 'node:fs';
import {AS_OF,DATA_VERSION} from './catalog.js';
import {operationsPath} from '../data/paths.js';
import {metricGroup} from './policy.js';

export function warehouseFingerprint(path=operationsPath){
  const hash=createHash('sha256'), buffer=Buffer.allocUnsafe(1024*1024);
  const fd=openSync(path,'r');
  try{
    let read;
    while((read=readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,read));
    return hash.digest('hex');
  }finally{closeSync(fd);}
}

// Pin the data at authoring time. The evaluated query never supplies its own expected value.
export function captureFixedValueBaseline(database,policy){
  return {asOf:AS_OF,dataVersion:DATA_VERSION,dataHash:warehouseFingerprint(database),regions:policy.regions};
}

export function fixedValueScopeMismatch(item,snapshot){
  const baseline=item.fixedValueBaseline;
  if(!baseline)return null;
  if(baseline.dataVersion!==snapshot.dataVersion||baseline.dataHash!==snapshot.warehouseHash||baseline.asOf!==AS_OF)
    return '经营数据或基准日已变化，当前数据不能与这条用例的固定数值比较。';
  const sameRegions=baseline.regions===null?snapshot.policy.regions===null:
    Array.isArray(snapshot.policy.regions)&&Array.isArray(baseline.regions)&&
    baseline.regions.length===snapshot.policy.regions.length&&baseline.regions.every(r=>snapshot.policy.regions.includes(r));
  if(!sameRegions||item.expected_metrics?.some(id=>!snapshot.policy.groups.includes(metricGroup(id))))
    return '当前数据权限与这条固定数值用例的核对范围不符。';
  return null;
}
