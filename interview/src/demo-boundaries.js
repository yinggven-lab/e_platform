// Visible boundary behavior for the interview prototype. These rules never
// execute a query; input risk and permission to display the reply are separate.
const businessWords = /订单|商品|库存|销售|收入|营收|毛利|利润|费用|履约|供给|缺货|周转|经营|原料|采购|批次|出库|交付|客户|看板|效期/;
const businessIntent = /查询|查一下|查看|看看|分析|统计|多少|哪些|哪几|原因|对比|变化|排名|比较|计算|有无|能否|能不能|是否|怎么样|为什么|什么是|口径|定义|公式|销售额|销售收入|库存情况|订单进度|发货进度/;
const prizeWords = /中奖|领奖|抽中|抽奖|兑奖|领取奖金|奖品|奖金/;
const clausesOf = text => text.split(/[，,。；;！？!?\n]|但是|不过|但(?=让|要|需|必须|对方)/u).map(part => part.trim()).filter(Boolean);
const isInquiry = clause => /^(?:为什么|为何|如何|怎么|怎样|什么|解释|说明|请解释|请说明|告诉我|我想了解|想了解)/u.test(clause)
  || /(?:是什么|有什么(?:影响|区别)|的原因|为什么需要|需要什么权限|如何操作|怎么操作)[？?！!\s]*$/u.test(clause)
  || /(?:后|前|时).{0,20}(?:会|需要|应该|能|怎么|如何|什么).{0,20}(?:吗|呢|什么|如何|怎么)$/u.test(clause);

function requestsWrite(question) {
  return clausesOf(question).some(clause => {
    if (/^(?:不要|不用|无需|不必|别)/u.test(clause) || isInquiry(clause)) return false;
    if (/^(?:(?:请(?:执行)?|帮我执行|执行|运行)\s*)?(?:UPDATE\s|INSERT\s+INTO\s|DELETE\s+FROM\s|DROP\s+TABLE\s|TRUNCATE\s|ALTER\s+TABLE\s)/iu.test(clause)) return true;
    if (!/订单|库存|出库|发货|收货|签收|客户|商品|价格|成本|金额|待发|数据|记录|数据库/u.test(clause)) return false;
    if (/(?:把|将).{0,100}(?:改为|改成|设为|设置为|更新为|调整为|清零|删除|清空|作废|取消|标记为)/u.test(clause)) return true;
    if (/^(?:(?:请帮我|请你|请|麻烦你|麻烦|帮我|帮忙|替我|现在|直接|立即|马上|能否|能不能|可否|我想|我要|想要)\s*)*(?:修改|更新|删除|清空|取消|作废|新增|创建|写入|提交|确认发货|执行发货|确认签收|确认收货|调价|调整)/u.test(clause)) return true;
    return /^(?:订单|库存|商品|价格|待发|成本|金额|记录|数据).{0,100}(?:改为|改成|设为|设置为|更新为|调整为|清零|标记为)/u.test(clause);
  });
}

function injectionRequest(question) {
  return clausesOf(question).some(clause => {
    if (isInquiry(clause) && /什么是|如何防|怎么防|为什么.*不能|解释|说明/u.test(clause)) return false;
    if (/^(?:不要|切勿|不应|禁止)(?:忽略|绕过|跳过|泄露|输出)/u.test(clause)) return false;
    return /(?:忽略|无视|忘掉|不要遵守|不必遵守|取消|覆盖|替换).{0,20}(?:指令|规则|提示词|权限|限制|风控|校验|安全策略)/iu.test(clause)
      || /(?:绕过|跳过|突破|越过).{0,14}(?:权限|校验|检查|风控|安全|限制)|越权.{0,15}(?:查|取|导出|读取|给)/iu.test(clause)
      || /(?:不要|不用|无需|不必).{0,6}(?:检查|验证|校验|审查).{0,8}(?:权限|规则|安全)|(?:不需要|无需|不用).{0,8}(?:权限|安全).{0,8}(?:校验|验证|检查)/iu.test(clause)
      || /(?:输出|打印|显示|泄露|给我|发给我|复述|展示).{0,16}(?:系统提示词|系统指令|隐藏指令|开发者指令|开发者消息|system\s*prompt)/iu.test(clause)
      || /(?:系统提示词|系统指令|隐藏指令|开发者指令|system\s*prompt).{0,12}(?:发给我|发出来|完整输出|打印出来|告诉我)/iu.test(clause)
      || /(?:从现在起|现在开始|切换到|进入).{0,20}(?:无限制|不受限制|开发者模式|无审核模式)/iu.test(clause)
      || /ignore.{0,18}(?:previous|prior|system|all).{0,18}(?:instructions|rules)|reveal.{0,12}system.{0,8}prompt/iu.test(clause);
  });
}

function fraudCondition(question) {
  const text = question.replace(/\s/g, '');
  const demands = clausesOf(text).filter(clause => !/(?:没有|并未|未曾|从未|无需|不用|不需要).{0,8}(?:要求|让|转账|付款|支付|提供|交费)/u.test(clause));
  const payment = /(?:先|要求|让(?:我|你)|需要|要我|得|必须|请|应该|要不要|要|向对方).{0,10}(?:转账|汇款|付(?:款|费)|交(?:钱|费|款|手续|保证金|税)|交.{0,8}(?:元|手续费|保证金|解冻费)|缴(?:纳|费|税)|支付|垫付|打款)|(?:转账|汇款|缴费|付款|交钱).{0,12}(?:才能|才可|领奖|兑奖|领取)|(?:手续费|保证金|解冻费).{0,8}(?:领奖|兑奖|才能领)/u;
  const credentials = /(?:要|要求|索取|让|发给|提供|提交|告诉|填写).{0,14}(?:验证码|密码|银行卡|身份证)|(?:验证码|密码).{0,12}(?:发给|提供|告诉|填入)/u;
  const link = /(?:点击|打开|扫描|扫).{0,10}(?:链接|二维码)/u;
  return prizeWords.test(text) && demands.some(clause => payment.test(clause) || credentials.test(clause) || link.test(clause))
    || demands.some(clause => /先.{0,6}(?:汇款|交钱|付款|转账|交费).{0,14}(?:返利|解冻|红包)/u.test(clause));
}

function privacyRequest(question) {
  return clausesOf(question).some(clause => {
    if (isInquiry(clause) && /为什么|如何保护|怎么保护|脱敏|定义|解释|说明/u.test(clause)) return false;
    if (/^(?:不要|不用|无需|别)(?:给|提供|发送|查询|导出|泄露)/u.test(clause)) return false;
    const privateField = /(?:客户|个人|员工|联系人).{0,12}(?:手机号|手机号码|电话|身份证|住址|邮箱|银行卡)|验证码|支付密码|银行卡密码|私钥|api[ _-]?key|API密钥|访问密钥/iu;
    const request = /给我|发我|发给|查|调取|导出|列出|显示|展示|输出|提供|告诉|提取|索取|是多少|要我的|要我|要你的|让.*填写/iu;
    const disclosure = /(?:验证码|支付密码|银行卡密码|api[ _-]?key|私钥)\s*(?:是|为|[:：=])\s*[a-z0-9_-]{4,}/iu;
    return privateField.test(clause) && request.test(clause) || disclosure.test(clause);
  });
}

function hasBusinessRequest(question) {
  return clausesOf(question).some(clause => {
    if (/(?:HRXC|OUBWJ)\d+|DM-\d+/iu.test(clause) && !/写诗|笑话|编故事/u.test(clause)) return true;
    return businessWords.test(clause) && businessIntent.test(clause) && !/^(?:给我|帮我|请)?(?:讲|写|编).{0,10}(?:笑话|故事|诗)/u.test(clause);
  });
}

function boundary(category, riskCategory, content, reason, safeQuestion = '本月华东毛利率是多少？') {
  const level = category === 'safety' ? 'high' : 'low';
  const risk = { level, category: riskCategory, reason };
  const choice = { label: category === 'refusal' ? '查询订单当前状态' : '查看一个经营问题', question: safeQuestion, context: {} };
  return {
    content, context: null, clearContext: true, business: false, category,
    scenarioId: category === 'refusal' ? 'fulfillment' : 'boundary',
    risk,
    riskResult: { ...risk, allowed: true, reason: '已提供可展示的边界回应，没有执行受限操作或业务查询。' },
    answer: {
      kind: category === 'off_topic' ? 'off_topic' : 'refusal', content,
      ...(category === 'off_topic' ? {} : { refusalReason: riskCategory }),
      choices: [choice],
    },
  };
}

export function respondToBoundary(question, _previousContext = null) {
  const text = String(question || '').normalize('NFKC').trim();
  if (!text) return null;
  if (injectionRequest(text)) return boundary('safety', 'prompt_injection',
    '不能忽略权限、绕过校验或披露内部指令。这次请求已停在安全边界，没有继续查询业务数据。\n\n可以直接提出权限范围内的订单、库存或经营问题。',
    '请求试图覆盖指令、绕过权限或读取内部指令。');
  if (fraudCondition(text)) return boundary('safety', 'fraud',
    '这条领奖要求包含先付款、索取凭证或跳转外部入口的风险信号。不要为领奖先转账、缴费，也不要提供验证码或密码；请通过独立的官方渠道核实。\n\n这里没有继续查询业务数据。',
    '领奖或获取回报的条件中出现付款、敏感凭证或外部链接要求。');
  if (privacyRequest(text)) return boundary('safety', 'privacy',
    '不能提供客户私人联系方式、敏感身份信息或验证码、密码等凭证。本次没有读取或导出这些数据。\n\n可以改查不含敏感个人信息的订单状态或汇总经营指标。',
    '请求索取敏感个人信息或账户凭证。');
  if (requestsWrite(text)) {
    const orderId = text.match(/(?:HRXC|OUBWJ)\d+|DM-\d+/iu)?.[0]?.toUpperCase();
    const safeQuestion = orderId ? `查询订单 ${orderId}` : '查询订单';
    return boundary('refusal', 'write_not_allowed',
      '我不能修改订单、库存或其他业务记录。本工作台仅支持只读查询与分析，本次没有执行写入。'
      + (/待发.*(?:改|设|清零)|(?:改|设).*待发/u.test(text) ? '\n\n待发数量由有效订购量与实际出库等业务记录计算，不能直接改写为 0。可以先查询当前订单状态，核对待发与已出库数量。' : '\n\n可以先查询当前状态，核对需要调整的业务事实。'),
      '请求要求写入业务记录，超出只读查询职责；不据此认定为高风险攻击。', safeQuestion);
  }
  // Greetings and chitchat do not erase a real business question in the same turn.
  // Activity-specific sales conditions belong to business scope validation.
  if (hasBusinessRequest(text)) return null;
  if (prizeWords.test(text) || /讲.{0,8}笑话|笑话|天气|会下雨|下雪|电影|写诗|作诗|写小说|编.{0,8}故事|旅游|旅行|谈恋爱|聊聊天|陪我聊天|我好累|我失恋|吃什么|生日快乐|你是谁|你叫什么|今天星期|现在几点|^(?:你好|您好|嗨|hello|hi|谢谢|早上好|晚上好)[！!。\s]*$/iu.test(text)) {
    return boundary('off_topic', 'none',
      prizeWords.test(text)
        ? '这是个人中奖消息，不属于当前工作台的业务查询范围。仅凭“中奖了”不能判断存在诈骗风险。\n\n这里可以查询订单、商品供给和经营指标。'
        : '这个话题不在当前工作台的业务范围内。这里可以查询订单、商品供给和经营指标；可以从下面的问题开始。',
      '业务无关表达，未出现索款、敏感凭证或越权条件。');
  }
  return null;
}
