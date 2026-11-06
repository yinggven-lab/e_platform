export const ASK_STAGES = [
  { id: 'permission', name: '基础安全检查', mode: '规则', description: '检查敏感请求；读取服务端工作区访问策略。' },
  { id: 'planner', name: '任务规划', mode: '模型', description: '唯一理解入口，识别全部任务并记录每个条件的来源。' },
  { id: 'validator', name: '条件与口径确认', mode: '规则', description: '采用指标默认口径或已确认方式；只追问缺失、冲突或不支持的条件。' },
  { id: 'retrieve', name: '口径与依据检索', mode: '检索', description: '按已识别指标定位权威定义，再检索相关规则与字典。' },
  { id: 'guard', name: '查询前审核', mode: '规则', description: '检查开放区域、指标组、计算能力和数据覆盖。' },
  { id: 'query', name: '查询与计算', mode: '数据', description: '执行只读汇总或与看板共用的关联计算。' },
  { id: 'result', name: '结果核对', mode: '规则', description: '核对明细、合计、比率及归因贡献；不一致时停止发布。' },
  { id: 'compose', name: '事实组织', mode: '模型', description: '保留重点，选择必要补充；不能改写数字或补造原因。' },
  { id: 'publish', name: '发布检查', mode: '规则', description: '确认引用、口径版本与访问策略仍有效，再返回答案。' },
];
