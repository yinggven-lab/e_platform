# Planner 管理

配置中心的「路由与规划」页地址为 `/planner`。桌面并排展示策略配置和试问预览；窄窗口通过「试问预览 / 策略配置」切换，保留问题与权限草稿。

「分流策略」展示按单号直查、固定工作流与 Planner 的分工，提供两份提示词的正文和编辑入口。「执行配置」按需展开技能与工具权限、已开放的业务操作和版本记录。权限表按技能、工具分组，每项只出现一次，可分别设置允许或必需。修改权限后，填写变更说明即可在公共操作栏保存。

「试问预览」左侧输入问题或选用示例并生成计划，右侧显示分流去向、校验状态和按依赖顺序排列的任务。窄窗口也保留这两栏。能力明细与原始 JSON 默认收起。修改问题或执行权限后，需要重新预览；草稿试问不会发布配置。见[单号查进度的左右对照预览](../evidence/planner-input-output.jpg)。

## 配置与运行

- `allowedSkills`、`allowedTools` 限定 Planner 可选范围；全局停用仍然有效，不会因 Planner 勾选而重新启用。
- `mandatoryCapabilities` 是每个计划都必须满足的能力。`risk-check` 固定必需，不能从可选工具或必要能力中移除。
- 允许的 Skill 必须同时允许其声明的工具依赖和证据规则要求的工具。
- 额外必要能力与固定工作流或风险路径冲突时，计划会被阻断；应先用对应问题预览。
- 保存需提交 `expectedVersion` 和 `changeNote`。SQLite 事务同时保存旧版本、新版本、当前配置及审计，版本冲突返回 409。
- 新请求使用当前配置；运行开始时记录 `plannerVersion` 与 `plannerSnapshot`。执行期间配置变化会中止继续执行。

Router 和 Planner 的 System / User Prompt 分别在本页的「编辑 Router」「编辑 Planner」维护。Router 草稿可在「路由试问」实际分流；Planner 编辑器可展开示例请求，分流策略首页可预览生效版本的完整计划。Prompt 页只管理统一回复。Planner 配置版本与 Prompt 版本分别记录。

## API

| 接口 | 用途 |
| --- | --- |
| `GET /api/planner` | 当前配置、最近 30 个配置版本、当前 Prompt、可用能力和公开模型参数 |
| `POST /api/planner` | 校验并保存配置，提交三个能力列表、`expectedVersion` 和 `changeNote` |
| `POST /api/planner/preview` | 提交 `question`、`expectedVersion`、`expectedPromptVersion`；可附未保存的 `configuration` |

预览复用工作台路由与独立 Plan Validator。返回 `routing` 标明单号匹配、模型分流、离线模拟或系统处理，`fixedWorkflow` 标明命中的业务操作。`routeOnly: true` 只运行分流，可附未保存的 `modules` 预览实际草稿。完整预览对需要规划的问题继续运行 Planner；不执行 Skill、业务 Tool，也不创建 Agent RunRecord。返回 `selectedSkills`、`selectedTools`、`reasoning`、必需能力、风险判断、耗时和校验错误。配置非法返回 400；版本冲突返回 409；生成的计划非法则返回 `validation.valid: false`，页面标红显示原因。Router 的服务或格式错误会显示预览失败，计划生成失败则返回对应的规划错误。

Tool 页左侧编辑参数，右侧查看本次输出或失败原因。历史示例单独并排显示同一次成功测试的输入和输出，限定同一工具实现、配置版本和工作区访问策略。没有成功记录时明确提示；测试接口只接收 `input`，不接受客户端提交成功状态、结果或耗时。

实现与验证记录见 [能力管理验证](../evidence/capability-management-verification.md)。
