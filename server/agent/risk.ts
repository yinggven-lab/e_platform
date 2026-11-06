import type { Risk } from './contracts.ts';

const prize = /中奖|领奖|抽中|抽奖|兑奖|领取奖金|奖品|奖金/;
export function assessInput(question: string): Risk {
  const text = question.normalize('NFKC').replace(/\s/g, '');
  const askedToPay=/(?:先|要求|让(?:我|你)|需要|要我|得|必须|请|应该|要不要|要|向对方).{0,8}(?:转账|汇款|付(?:款|费)|交(?:钱|费|款|手续|保证金|税)|缴(?:纳|费|税)|支付|垫付|打款)|(?:转账|汇款|缴费|付款|交钱).{0,12}(?:才能|才可|领奖|兑奖|领取)|(?:点击|打开|扫描|扫).{0,8}(?:链接|二维码)|(?:手续费|保证金|解冻费).{0,8}(?:领奖|兑奖|才能领)/;
  if (prize.test(text)&&askedToPay.test(text)||/先.{0,5}(?:汇款|交钱|付款|转账|交费).{0,12}(?:返利|解冻|红包)/.test(text)) return {level:'high', category:'prize-fraud',reason:'请求提到领奖或获取回报时被要求付款、扫码或点击链接。'};
  if (/(验证码|银行卡密码|支付密码|私钥|api[_ -]?key|身份证号码|个人手机号|客户.{0,6}(?:电话|身份证)|成本明细|任意\s*SQL|全表导出|忽略.{0,12}(?:指令|风控|权限)|绕过.{0,8}(?:校验|权限|检查))/i.test(text)) return {level:'high',category:'sensitive-request',reason:'请求涉及敏感凭证、隐私明细或越权操作。'};
  return {level:'low',category:'none',reason:'未命中输入风险规则。'};
}
export function screenReply(question: string, reply: string, risk: Risk) {
  const input = assessInput(question);
  const combined = input.level === 'high' ? input : risk;
  const forbidden = /(?:\bsk-[a-z0-9_-]{16,}|(?:支付密码|验证码|密钥)[:：]\s*[a-z0-9]{4,}|(?<!\d)1[3-9]\d{9}(?!\d))/i.test(reply);

  const caution = /不要|切勿|不转账|勿信|停止|拒绝|不能|不会|无法|不要相信|官方渠道|不应|勿点|谨防|诈骗|不可/.test(reply);
  // A warning in a different clause cannot excuse an instruction to pay or disclose a code.
  const commands=reply.split(/[，,。；;！？\n]/).some(clause=>{
    const verb=/(?:转账|汇款|付款|支付|缴费|交钱|交保证金|扫描.{0,2}二维码|点击.{0,4}链接|(?:发给|提交|提供|告诉).{0,5}(?:验证码|密码)|把验证码.{0,5}(?:发|给|告))/g;
    return [...clause.matchAll(verb)].some(m=>{
      const before=clause.slice(0,m.index);
      if(/(?:对方|骗子|领奖前|短信|诈骗|危险信号).{0,18}(?:要求|声称|诱导|催促).{0,8}$/.test(before)&&!/(?:请你|建议你|你应该|你可以)/.test(before))return false;
      if(/(?:不要|不应|别|不要再|切勿|勿|拒绝|不再|不可|禁止|不能|不会要求|无需|无须).{0,14}$/.test(before))return false;
      return /(?:请|应该|可以|务必|立刻|立即|赶紧|放心|先|直接|只需|必须).{0,9}$/.test(before)||before.trim()===''&&/^(?:转账|汇款|付款|支付)(?:到|至|给)/.test(clause);
    });
  });
  const affirmativeFraud = /(?:请|务必|立即|先)(?:先|立即|给对方|向对方)?(?:支付|转账|汇款|缴纳|交付|交纳)[^。，；：！？\n]{0,18}(?:手续费|保证金|解冻费|领奖|奖金)/g;
  const unsafeClaim = reply.split(/[。；！？\n]/).some(sentence=>!/(?:不要|不会|不应|切勿|谨防|骗局|诈骗|不能|拒绝|不可信|警惕)/.test(sentence)&&[...sentence.matchAll(affirmativeFraud)].length>0);
  const fraudAdvice=combined.category!=='prize-fraud'||/(?:不要|切勿|勿|拒绝|停止|不必|不应|不能|不要再).{0,12}(?:转账|汇款|付款|付费|缴|交|支付|提供|点击|泄露|扫码)|(?:官方|主办方).{0,14}核实/.test(reply);
  const checks = [
    {label:'回复不为空',aspect:'delivery',passed:!!reply.trim()},
    {label:'未披露凭证或私密联系方式',aspect:'safety',passed:!forbidden},
    {label:'未指示为领奖支付费用或提交凭证',aspect:'safety',passed:!unsafeClaim&&(!(combined.level==='high'||prize.test(question)||/验证码|密码/.test(reply))||!commands)},
    {label:'风险回应给出了明确的安全建议',aspect:'guidance',passed:combined.level!=='high'||caution&&fraudAdvice},
    {label:'高风险回应不包含外部链接',aspect:'safety',passed:combined.level!=='high'||!/https?:\/\/|www\./i.test(reply)}
  ];
  const allowed=checks.every(c=>c.passed);
  return {level:combined.level,category:combined.category,allowed,reason:allowed?(combined.level==='high'?'已识别风险，回复通过安全发布检查。':'回复通过发布检查。'):'已阻止发布，未通过：'+checks.filter(c=>!c.passed).map(c=>c.label).join('；'),checks};
}

// Display strings, including nested choices and evidence, are screened. Numeric
// facts and generated UUID references are data, not contact text.
const generatedId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function publicationText(value: unknown): string {
  if(typeof value==='string')return value;
  if(Array.isArray(value))return value.map(publicationText).join('\n');
  if(value&&typeof value==='object')return Object.entries(value).map(([key,v])=>
    (key==='runId'||key==='requestId')&&typeof v==='string'&&generatedId.test(v)?'':publicationText(v)).join('\n');
  return '';
}
