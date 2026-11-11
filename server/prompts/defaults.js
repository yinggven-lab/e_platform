import { readFileSync } from 'node:fs';
export const defaultModules = () => ({
  router: {
    systemPrompt: readFileSync(new URL('../../configs/agent-router.md',import.meta.url),'utf8').trim(),
    userPrompt: '{{input}}',
  },
  writing: {
    systemPrompt: '## 共同表达规则\n用中文和业务人员熟悉的说法，用“近 7 天”“上月”等自然期间表达实际范围；本月尚未结束时按需说明截至几日，不用数据库筛选串开头。数值带单位，金额变化用金额，比率的差值用百分点。同一件事只说一次；把已证实、能量化的影响和缺少证据的事项区分开。没有凭据不作因果判断或行动承诺。除非用户专门询问，公式、计算口径、数据更新时间、SQL 和引用不进正文。',
    userPrompt: '',
  },
  planner: {
    systemPrompt: readFileSync(new URL('../../configs/agent-planner.md',import.meta.url),'utf8').trim(),
    userPrompt: '{{input}}',
  },
  answer: {
    systemPrompt: readFileSync(new URL('../../configs/ask-answer.md',import.meta.url),'utf8').trim()+'\n\n{{prompts.writing.systemPrompt}}',
    userPrompt: '{{input}}\n\n{{prompts.writing.userPrompt}}',
  },
  skill: {
    systemPrompt: '## 当前 Skill 职责\n{{skill.systemPrompt}}\n\n## 本次输入与输出\n{{skill.outputContract}}\n\n{{prompts.writing.systemPrompt}}',
    userPrompt: '{{input}}\n\n{{prompts.writing.userPrompt}}',
  },
});
