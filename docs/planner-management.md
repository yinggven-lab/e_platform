# Planner 管理

配置中心的 Planner 页地址为 `/planner`，与 `/skills`、`/tools` 和 Prompt 页共用导航及固定操作栏。

## 配置与运行

- `allowedSkills`、`allowedTools` 限定 Planner 可选范围；全局停用仍然有效，不会因 Planner 勾选而重新启用。
- `mandatoryCapabilities` 是每个计划都必须满足的能力。`risk-check` 固定必需，不能从可选工具或必要能力中移除。
- 允许的 Skill 必须同时允许其声明的工具依赖和证据规则要求的工具。
- 额外必要能力与固定工作流或风险路径冲突时，计划会被阻断；应先用对应问题预览。
- 保存需提交 `expectedVersion` 和 `changeNote`。SQLite 事务同时保存旧版本、新版本、当前配置及审计，版本冲突返回 409。
- 新请求使用当前配置；运行开始时记录 `plannerVersion` 与 `plannerSnapshot`。执行期间配置变化会中止继续执行。

Planner 的 System / User prompt 仍由配置中心 Prompt 模块维护，本页提供正文查看和直接跳转。Planner 配置版本与 Prompt 版本分别记录，避免维护两份指令。

## API

| 接口 | 用途 |
| --- | --- |
| `GET /api/planner` | 当前配置、最近 30 个配置版本、当前 Prompt、可用能力和公开模型参数 |
| `POST /api/planner` | 校验并保存配置，提交三个能力列表、`expectedVersion` 和 `changeNote` |
| `POST /api/planner/preview` | 提交 `question`、`expectedVersion`、`expectedPromptVersion`；可附未保存的 `configuration` |

预览复用正式 Planner 和独立 Plan Validator，会实际调用已配置的规划模型；不执行 Skill、业务 Tool，也不创建 Agent RunRecord。返回 `selectedSkills`、`selectedTools`、`reasoning`、必需能力、风险判断、耗时和校验错误。配置非法返回 400；版本冲突返回 409；生成的计划非法则返回 `validation.valid: false`，页面标红显示原因。模型 JSON 解析失败会返回安全交接计划和 `PLANNING_FAILED`，不会伪装为成功。

Tool 页面显示的输出示例来自服务端最近一次成功测试，限定同一工具实现、配置版本和工作区访问策略。没有成功记录时明确提示；测试接口只接收 `input`，不接受客户端提交成功状态、结果或耗时。

实现与验证记录见 [能力管理验证](../evidence/capability-management-verification.md)。
