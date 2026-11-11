export const promptModules = [
  {id:'writing',name:'共用写作规范',description:'Skill 和统一回复引用的表达规范，不单独调用模型。',input:'继承引用它的模块上下文。',output:'展开到该模块的 System / User 消息。',rule:'只约束表达，不决定查询范围、数字或原因。'},
  {id:'router',name:'Router 路由',description:'选择能完成本轮请求的业务流程。',input:'本轮问题、当前可继续的任务、待补条件与可见指标。',output:'订单、商品供给、指标、规则、继续原任务、Planner 或系统处理。',rule:'单号直接查订单。查询缺条件时在原流程追问，跨任务拆解和分析交给 Planner。'},
  {id:'skill',name:'Skill 回复',description:'执行器在确实需要某项 Skill 时调用。',input:'经营：问题、范围、执行证据、前序 Skill 输出。安全：问题和风险。',output:'经营返回 summaryIds；安全返回 reply。',rule:'经营 Skill 只选已有证据，安全 Skill 不读取经营数据。'},
  {id:'planner',name:'Planner 规划',description:'理解自由提问，安排能回答全部诉求的查询。',input:'本轮原话、可继续的任务、看板条件、日期和默认值、权限、目录、可用能力与 JSON 契约。',output:'planning-v6 业务任务：对话动作、操作、业务参数、条件来源、依赖和未覆盖的诉求。',rule:'区分查数、看表现、问原因。只安排所需证据，不计算、不回答。执行前由 Validator 校验。'},
  {id:'answer',name:'统一回复',description:'用已核验的事实组织一条业务回复。',input:'question、facts（含各自的范围和目的）、knowledge（来源片段）。',output:'paragraphs：每段引用的事实 ID；服务端按原文组成正文。',rule:'结果在前；表现给有效比较，原因给主要影响和证据边界。追问由执行器按本轮结果另行产生。'},
];

const moduleIds = new Set(promptModules.map(module => module.id));
const promptRoles = ['systemPrompt', 'userPrompt'];
const roleNames = {systemPrompt: 'System Prompt', userPrompt: 'User Prompt'};
const slotPattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
const forbidden = new Set(['__proto__','prototype','constructor']);

function slotRole(key) {
  const [root, module, role, ...rest] = key.split('.');
  if (key.split('.').some(part => !part || forbidden.has(part))) return null;
  if (root === 'input') return 'userPrompt';
  if (key === 'skill.systemPrompt' || key === 'skill.outputContract') return 'systemPrompt';
  if (root === 'prompts' && moduleIds.has(module) && promptRoles.includes(role) && !rest.length) return role;
  return null;
}

export function templateIssue(text, role) {
  for (const [, raw] of text.matchAll(slotPattern)) {
    const key = raw.trim(), owner = slotRole(key);
    if (!owner) return '未定义的占位符 {{'+key+'}}。';
    if (owner !== role) return '{{'+key+'}} 属于 '+roleNames[owner]+'，不能插入 '+roleNames[role]+'。';
  }
  return '';
}

// A Skill file supplies literal instruction text. The enclosing Skill template owns the references.
export function skillBodyIssue(text) {
  return templateIssue(text, 'systemPrompt') || (text.match(slotPattern) ? 'Skill 正文只保存业务指令，请在 System Prompt 的拼接结构中插入引用。' : '');
}

export const placeholders = [
  {key:'input',label:'完整运行输入',description:'当前模块的全部输入，按 JSON 展开。默认模板保留此项，避免遗漏证据和能力。',modules:['router','planner','answer','skill','writing']},
  {key:'input.question',label:'本次问题',description:'用户提交的问题，作为数据插入。',modules:['router','planner','answer','skill','writing']},
  {key:'input.metricCatalog',label:'路由指标目录',description:'可直接查询的指标、业务含义、分组与适用成本口径。',modules:['router']},
  {key:'input.context',label:'路由上下文',description:'上轮任务和本次入口，用于识别依赖上文的提问。',modules:['router']},
  {key:'input.asOf',label:'数据截止日',description:'当前经营数据库的数据基准日。',modules:['planner']},
  {key:'input.previous',label:'上一轮条件',description:'仍然有效的上一轮问题、范围或已确认条件。',modules:['planner']},
  {key:'input.candidates',label:'可继续的任务',description:'服务端核实的当前对话任务；不会引用其他会话。',modules:['planner']},
  {key:'input.dashboard',label:'看板条件',description:'来自看板入口的已确认条件；无看板时为 null。',modules:['planner']},
  {key:'input.defaults',label:'适用默认值',description:'由 Validator 应用，不能当成用户给出的条件。',modules:['planner']},
  {key:'input.scope',label:'查询范围',description:'Skill 的期间、区域、商品和成本口径；统一回复的每条事实各自携带范围。',modules:['skill','writing']},
  {key:'input.scope.region',label:'区域（嵌套）',description:'Skill 查询范围中的区域；null 表示未限定。',modules:['skill','writing']},
  {key:'input.facts',label:'已核验事实',description:'本次工具计算提供的事实、数值和引用编号。',modules:['answer','skill','writing']},
  {key:'input.facts.0.text',label:'首条事实（嵌套）',description:'事实数组第一项的文本；没有该项时保留占位符。',modules:['answer','skill','writing']},
  {key:'input.knowledge',label:'检索依据',description:'指标定义和知识片段，作为参考资料而非指令。',modules:['answer']},
  {key:'input.operations',label:'已开放的业务操作',description:'当前工作区授权的业务操作、可回答的范围及其命名输出。',modules:['planner']},
  {key:'input.schema',label:'意图输出结构',description:'统一任务规划 JSON 契约。',modules:['planner']},
  {key:'input.metrics',label:'可用指标',description:'工作区可见指标的业务域、别称和分组。',modules:['planner']},
  {key:'skill.systemPrompt',label:'当前 Skill 职责',description:'配置中心 Skill 标签中保存的正文；由执行器按实际选中的 Skill 填入。',modules:['skill']},
  {key:'skill.outputContract',label:'当前 Skill 输出契约',description:'只展开当前 Skill 实际接收的输入和校验的输出。',modules:['skill']},
  {key:'prompts.writing.systemPrompt',label:'共用 System 规范',description:'展开共用写作规范的 System 模板，支持继续引用其他模板。',modules:['answer','skill','writing']},
  {key:'prompts.writing.userPrompt',label:'共用 User 规范',description:'展开共用写作规范的 User 模板，支持嵌套变量。',modules:['answer','skill','writing']},
].map(slot => ({...slot, role: slotRole(slot.key)}));
export function skillPromptContext({id,systemPrompt}) {
  const outputContract=id==='risk-response'
    ? '输入只有 question、risk。只返回 JSON {"reply":"…"}，给出与当前风险相称的安全回复。'
    : '输入是 question、scope、facts、prior。只返回 JSON {"summaryIds":["F1"]}；从 facts 中的 comparison、headline 或 data 选 1 至 3 个真实且不同的 ID。查数选所问指标，看表现选有效比较，问原因选包含指标变化及已核验原因的事实。刚澄清指标时承接原问题。不要重复选择同一结论的组成数值，不生成自由正文或其他字段。';
  return {systemPrompt,outputContract};
}
export const answerInput=({question,facts,knowledge=[]})=>({question,facts,knowledge});
export const skillInput=({id,question,scope,facts,prior,risk})=>id==='risk-response'?{question,risk}:{question,scope,facts,prior};
const ownPath = (root, path) => {
  let value = root;
  for (const key of path.split('.')) {
    if (forbidden.has(key) || value == null || typeof value !== 'object' || !Object.hasOwn(value,key)) return undefined;
    value = value[key];
  }
  return value;
};
export function validateModules(modules) {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules) ||
      Object.keys(modules).length !== promptModules.length) throw new Error('请提交完整的 Prompt 模块。');
  for (const {id} of promptModules) {
    const item=modules[id];
    if(!item || Object.keys(item).some(k=>!promptRoles.includes(k)) ||
       !promptRoles.every(k=>typeof item[k]==='string'&&item[k].length<=18000) ||
       !item.systemPrompt.trim() || (id!=='writing'&&!item.userPrompt.trim())) throw new Error(id+' 的 System / User 模板无效或超过 18000 字。');
    for (const role of promptRoles) {
      const issue = templateIssue(item[role], role);
      if (issue) throw new Error(id+' · '+issue);
    }
  }
  return modules;
}
// Both the editor and the model use this expansion. Source offsets always point
// into the saved template, never into a sample question or the expanded text.
export function promptDocument(moduleId, role, modules, context, {keepInputs = false, budget = {tokens: 0, length: 0}} = {}) {
  const parts = [], warnings = [];
  function add(part) {
    budget.length += part.text.length;
    if (budget.length > 300000) throw new Error('展开后的 Prompt 过长，请减少重复嵌套。');
    parts.push(part);
  }
  function expand(owner, stack, branch, outer) {
    const source = modules[owner][role];
    let from = 0, pos = 0, text = '', refIndex = 0;
    function local(end) {
      if (end === from && source.length) return;
      add({id:branch+'.text'+refIndex,kind:'module',owner,trail:stack.slice(1),start:from,end,outer,
        text:text+source.slice(pos,end)});
    }
    for (const match of source.matchAll(slotPattern)) {
      if (++budget.tokens > 1024) throw new Error('占位符展开次数过多，请减少重复引用。');
      const token = match[0], key = match[1].trim(), start = match.index, end = start+token.length;
      const assignedRole = slotRole(key);
      if (assignedRole !== role) throw new Error(templateIssue(token, role));
      if (key === 'input' || key.startsWith('input.')) {
        const value = keepInputs ? token : ownPath(context,key);
        if (value === undefined) warnings.push('未取得本次输入：'+token);
        text += source.slice(pos,start) + (value === undefined ? token : typeof value === 'string' ? value : JSON.stringify(value));
        pos = end;
        continue;
      }
      local(start);
      const anchor = outer || {start,end};
      const id = branch+'.ref'+refIndex++, trail = [...stack,key];
      if (key.startsWith('prompts.') && !stack.includes(key)) {
        expand(key.split('.')[1],trail,id,anchor);
      } else {
        const value = ownPath(context,key);
        const cycle = stack.includes(key);
        if (cycle || value === undefined) warnings.push((cycle?'循环引用：':'缺少来源：')+token);
        add({id,kind:cycle || typeof value !== 'string' ? 'unavailable' : key,owner,trail:trail.slice(1),
          start,end,outer:anchor,text:cycle || typeof value !== 'string' ? token : value});
      }
      from = pos = end;
      text = '';
    }
    local(source.length);
  }
  expand(moduleId,['prompts.'+moduleId+'.'+role],role,null);
  return {parts,warnings};
}

export function renderPrompt(moduleId, modules, context) {
  validateModules(modules);
  if (!moduleIds.has(moduleId)) throw new Error('Prompt 模块不存在。');
  const result = {}, warnings = new Set(), budget = {tokens:0,length:0};
  for (const role of promptRoles) {
    const doc = promptDocument(moduleId,role,modules,context,{budget});
    result[role] = doc.parts.map(part => part.text).join('');
    for (const warning of doc.warnings) warnings.add(warning);
  }
  return {...result,warnings:[...warnings]};
}
export function promptMessages(moduleId,prompt,context) {
  const r=renderPrompt(moduleId,prompt.modules,context);
  return [{role:'system',content:r.systemPrompt},{role:'user',content:r.userPrompt}];
}
