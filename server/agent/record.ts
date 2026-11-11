import { randomUUID, createHash } from 'node:crypto';
import type { RunRecord, Step } from './contracts.ts';
export function newRecord(question:string,source:string,conversationId:string,provider:string,model:string|null,createdAt=new Date().toISOString()):RunRecord {
  return {id:randomUUID(),question,source,conversationId,createdAt,status:'RUNNING',finalReply:'',plan:null,steps:[],riskResult:null,durationMs:0,error:null,provider,model,skillVersions:{},toolVersions:{},validationErrors:[]};
}
export function newStep(index:number,type:Step['type'],name:string,input:unknown):Step {
  return {stepId:'s'+String(index+1).padStart(2,'0'),type,name,input,output:null,startedAt:new Date().toISOString(),durationMs:0,status:'RUNNING',error:null};
}
export const digestText=(s:string)=>createHash('sha256').update(s).digest('hex');
export const redact=(s:string)=>s.replace(/\bsk-[a-z0-9_-]{12,}\b/gi,'[密钥已隐去]').replace(/((?:验证码|支付密码|银行卡密码|密钥|API[_ -]?KEY)\s*[为是:：=]?\s*)[a-z0-9_-]{4,}/gi,'$1[已隐去]').replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g,'[手机号已隐去]');
