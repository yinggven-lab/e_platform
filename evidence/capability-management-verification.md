# Skill、Tool、Planner 管理验证

日期：2026-11-01。本记录是实现核对、工程验证及用户指定问题的运行观察，不替代整体产品质量验收。

## 核对与补齐

| 部分 | 原有基础 | 本次补齐 |
| --- | --- | --- |
| Skill | 文件注册、编辑、依赖加载 | 启用筛选、保存前版本快照、历史正文、diff、changeNote、并发冲突与失败保留 |
| Tool | 注册、启停、服务端真实执行 | 持久化真实输出示例、实际输入、失败耗时、拒绝客户端伪造结果 |
| Planner | 运行时规划与独立校验 | 配置中心页面、配置版本、可选能力范围、必要能力设置、真实预览及非法计划提示 |

页面 `/skills`、`/tools`、`/planner` 均归配置中心。最新界面要求已落实：Skill 列表不显示描述；编辑字段为“触发描述”；指令正文编辑区名称为 `skill.md`。文件仍为 `configs/skills/<id>.md`，正文对应运行时 system prompt，文件头配置由其他字段维护。

## 工程验证

- `pnpm test`：149 项通过，0 失败、0 跳过。新增 6 项覆盖版本与 diff、实际快照写入失败、Tool 成功伪造拒绝、配置持久化与运行限制、真实模型请求协议、非法计划及 JSON 解析失败。
- `pnpm typecheck`：退出码 0。
- `pnpm lint`：退出码 0；现有代码仍有 warning，本次新增管理模块未出现 warning。
- `pnpm build`：退出码 0；仍有主包超过 500 kB 的体积提示。
- 最后的页面调整仅扩大 Planner 结果标签列宽；该调整后重新执行 typecheck、lint 和 build。
- 日志：[全部测试](capability-management-full-tests.log)、[类型检查](capability-management-typecheck.log)、[Lint](capability-management-lint.log)、[构建](capability-management-build.log)。

## 浏览器与真实服务

1. Skill 保存 temperature 0.2 → 0.3 → 0.2，生成 v1.1.2、v1.1.3；历史可查看版本正文和差异。已用 API 对比基线，名称、描述、启停、模型、参数、依赖工具及正文完全恢复。验证了启用筛选和精简列表。
2. Planner 增加必要口径检索并保存，刷新后保留；真实预览“有什么值得我关注的经营问题”用时 6320 ms，选择 `business-overview`、`retrieve_metrics`、`query_database`、`scan_business_signals`、`risk-check`，校验通过。
3. 从预览草稿移除 `business-overview` 后，页面显示“计划不可执行”，并标红 `MISSING_CAPABILITY`、`NO_SKILL`、`PLANNER_NOT_ALLOWED` 等原因。未保存此非法草稿。配置已恢复为与初始配置相同的能力列表和必要能力，保留版本审计。
4. Tool 测试 `{}` 返回 `INVALID_INPUT`、真实输入和 1 ms 耗时，没有成功输出；恢复示例后异常扫描实际执行成功，用时 2831 ms，返回 10 条证据。六个工具均有当前版本下的真实成功测试输出示例。[测试记录](capability-tool-live-tests.json)。
5. 配置中心四个页签可切换；Planner 的编辑 Prompt 链接直接选中 Planner 模块；操作栏滚动后仍固定在底部。
6. 正式 Agent 运行与刷新详情均成功。以下两次记录均使用 Planner 配置 `385f21ca-f3cc-435f-b8ef-fc9cff6e34f0`、Prompt `p11`，包含 7 步 Trace 和最终风险检查：

| 用户指定问题 | 实际观察 | 记录 |
| --- | --- | --- |
| 有什么值得我关注的经营问题 | 先总结扫描 10 项指标、6 项异常或预警，再解释收入毛利、履约和库存证据，最后引导定位毛利异常商品；10744 ms，SUCCESS | [完整记录](http://127.0.0.1:5173/runs/a695e126-015c-490d-8ac8-23c853c39449)、[精简证据](capability-agent-live-run.json) |
| 为什么销售额变高了但毛利变低了 | 先确认销售额增加 273010.21 元、毛利额减少 345685.37 元、毛利率下降 4.55 个百分点，再给出数学分解及商品证据并引导按商品线追问；11926 ms，SUCCESS | [完整记录](http://127.0.0.1:5173/runs/3fe4dcf9-d24a-40e8-a7bb-71dd2985dfa6)、[精简证据](capability-margin-live-run.json) |

运行成功表明链路、真实调用、结果持久化和最终检查完成；不表示所有自然语言问题的分析质量均已验收。毛利问题当前给出的是数学贡献，未将未经证实的促销或采购原因作定论。

截图：[Skill](capability-skills.jpg)、[Planner 预览](capability-planner-preview.jpg)、[非法计划](capability-planner-invalid.jpg)、[Tool 错误](capability-tool-error.jpg)、[Tool 成功](capability-tool-success.jpg)。
