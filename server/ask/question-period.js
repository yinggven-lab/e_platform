import {AsyncLocalStorage} from 'node:async_hooks';
import {dateAt} from '../../shared/dates.js';

const dayOfQuestion=new AsyncLocalStorage();
const shanghai=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
// A turn may cross midnight between routing, validation and execution.
export const onQuestionDate=(instant,work)=>dayOfQuestion.run(shanghai.format(instant),work);
export const questionDate=()=>dayOfQuestion.getStore()??shanghai.format(new Date());

function dayNumber(token){
  const text=token.normalize('NFKC').replaceAll('两','二');
  if(/^\d+$/u.test(text))return Number(text);
  const digits='零一二三四五六七八九',digit=c=>digits.indexOf(c);
  const hundred=/^([一二三四五六七八九])百/u.exec(text);
  const base=hundred?digit(hundred[1])*100:0,rest=text.slice(hundred?2:0);
  if(!rest)return base;
  if(base&&/^零[一二三四五六七八九]$/u.test(rest))return base+digit(rest[1]);
  if(!base&&rest.length===1&&digit(rest)>0)return digit(rest);
  const tens=/^([一二三四五六七八九])?十([一二三四五六七八九])?$/u.exec(rest);
  return tens?base+(tens[1]?digit(tens[1]):1)*10+(tens[2]?digit(tens[2]):0):0;
}

export function recentDays(text){
  const match=/(?:最近|近)\s*([0-9０-９]{1,3}|[零一二两三四五六七八九十百]{1,6})\s*天/u.exec(text);
  const count=match&&dayNumber(match[1]);
  if(!count)return null;
  const end=questionDate();
  return {quote:match[0],count,time:{start:dateAt(1-count,end),end}};
}
