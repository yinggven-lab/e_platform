# 配置中心

入口：侧栏「配置中心」，默认打开 /admin/config/prompts。四个页签地址为 /tools、/skills、/planner、/admin/config/prompts，沿用同一后台布局和固定操作栏。旧的 /admin/config/tools 与 /admin/config/skills 路由已移除，内部链接同步更新。模型连接仍有独立入口。

## Prompt 模块与运行时

| 模块 | 实际使用位置 |
| --- | --- |
| [Planner 规划](http://127.0.0.1:5173/admin/config/prompts?module=planner) | 自由提问使用[规划指令](../configs/agent-planner.md)。User 消息是原问题、服务端任务状态、权限、指标/商品/工具目录及 JSON 契约；只返回 planning-v4 草案，Validator 检查后才执行。有效按钮已绑定原任务，不再让模型重猜意图。 |
| [统一回复](http://127.0.0.1:5173/admin/config/prompts?module=answer) | [回答指令](../configs/ask-answer.md)只看 question、facts、knowledge；返回 paragraphs 中的事实 ID，由服务端使用原文组成正文。不能调用工具、更改范围、新算数字或生成按钮。 |
| Skill 回复 | 将所选 Skill 的业务职责与它的输出契约一同展开。经营 Skill 收到 question、scope、facts、prior，只选择 summaryIds；安全回应收到 question、risk，只返回 reply。 |
| 共用写作规范 | 提供自然期间、数值单位和证据边界等表达规则，供回答与 Skill 引用，不接收独立的模型请求。 |

每个模块有独立 System prompt / User prompt。共用 User 规范默认空白，需要时可添加要求并引用运行时信息。本机 Prompt 不控制云端工作流；只有手动选择 Coze 时才执行原工作流。

操作员模板控制任务、事实选择与分段；服务端输出契约、工具权限、事实引用校验、必要能力检查及最终 risk-check 由代码执行。模板修改不会授予新权限。对象、范围、数值和单位来自不可拆分的已核验事实；模型不能返回自由正文，也不能省略 required 结果或失败说明。

指标问数和复合回答在执行结束后最多组织一次；单一订单/商品查询直接展示工作流结果，单一诊断可直接展示 Skill 选取的已核实结论。没有额外的润色调用。规则在这几条路径上一致：查数给所问结果；看表现给当前值与有效参照；问原因先核对前提，确定指标后先说结果和变化，再说有凭据的主要影响。没有原因凭证就说明缺什么。澄清、无数据与失败不能写成已完成。

有效追问引用本轮任务与查询参数，重新检查权限和工具；回答最多给三个不同方向，计算口径、日期、SQL 和来源继续保存在依据里。它们不由回答 Prompt 生成。

前台显示业务回答与默认折叠的“数据与口径”，必须保留指标口径、数据更新日期、实际 SQL / 参数和数据来源引用；不显示 Planner 过程、任务状态、发布检查、Trace 或模型 / Prompt 版本。来源引用的章节、原文摘录与内容指纹属于业务依据，仍供用户复核。后台运行记录继续保存技术过程以及统一回复引用的事实，配置中心的查看和核对能力保留。具体调整记录见 [统一回复验证](../evidence/unified-response-verification.md)。

保存会在同一个 SQLite 事务内生成不可覆盖的版本并更新当前版本，不需要额外发布或灰度。所有新请求读取当前版本；执行中的请求冻结开始时的 Prompt 快照。RunRecord 保存 promptVersion 和 promptSnapshot，旧回答不重算。旧的发布 / 回滚 API 已移除。

保存需要 expectedActive；页面版本落后时拒绝覆盖。历史配置保留用于回查，旧格式不能继续执行，也不会静默回退。

## 占位符

用双花括号表示，例如 {{input.question}}。右侧清单说明名称、含义和适用模块，点击后插入当前编辑框的选区，并把光标移到插入内容后；不要求手动复制。

- 支持嵌套对象：{{input.scope.region}}。
- 支持数组路径：{{input.facts.0.text}}。
- 支持模板引用：{{prompts.writing.systemPrompt}}、{{prompts.writing.userPrompt}}。模板中的变量会继续展开。
- 运行时输入是终值：用户问题或工具事实中即使包含双花括号，也不会再次作为模板解释。
- 未知变量原样保留，并显示警告。null、0 和 false 保留其明确值，不变成空白。
- 循环引用保留对应占位符并提示；超过嵌套、展开次数或长度限制时明确报错。
- 无脚本求值、HTML 渲染或任意代码执行。原型路径不可访问。

各页签显示自己的输入、输出和规则。展开预览和实际调用共用消息构造逻辑；Planner 用工作台当前实际能力目录、默认值和权限，Skill 用选中 Skill 的真实职责和对应输出契约。示例问题、事实和来源不代表实际查询；工作台真实数据与按钮请看当轮回答。通常首轮发送一条 System 和一条 User 消息；若输出未通过校验，会追加上次候选和校验反馈，最多重试一次。

## 模型连接与验证

Planner 页管理可选 Skill / Tool 和 mandatoryCapabilities，并查看当前 Planner System / User 模板；模板正文仍在 Prompt 页编辑。预览复用正式 makePlan 和 Plan Validator，仅规划，不执行 Skill 或业务 Tool。配置版本与 Prompt 版本分别记录，正式 RunRecord 同时保存 plannerVersion / plannerSnapshot 和 promptVersion / promptSnapshot。必要风险检查不可移除；额外必要能力与工作流冲突时明确阻断。

Prompt 保存不再连带启用模型草稿。连接页仍先保存草稿并测试；「启用连接草稿」只接受与测试一致的真实连接，规则模式可单独确认启用。密钥不出现在公开接口或审计中。

按用户给定的三项验收，浏览器已检查光标插入、未知占位符以及保存后工作台真实生成，证据见 [配置中心验证](../evidence/config-center-verification.md)。工程回归覆盖模板引用、原型路径、循环限制、立即生效、版本冲突与持久化。正式整体产品质量验收不由这些检查替代。
