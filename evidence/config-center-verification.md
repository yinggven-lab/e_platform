# 配置中心实施验证

验证日期：2026-11-01。本记录对应用户明确提出的三项验收及必要工程检查，不代表全部经营分析场景或模型回答质量已完成产品验收。

## 页面与配置

- 入口：`http://127.0.0.1:5173/admin/config/prompts`，侧栏统一为「配置中心」，页内切换 Tool / Skill / Prompt。
- 页面顶部为一个标题和一句说明；固定底栏只含操作按钮。反馈提示移出底栏，返回工作台保留在侧栏。
- Prompt 分为共用写作规范、Skill 回复、Planner 规划、问数理解、问数事实组织，各有 System / User 编辑框。
- 桌面 1280px 与窄屏 390px 检查中没有页面水平溢出；底栏随滚动保持可见。最终浏览器控制台 error 记录为空。

## 用户指定验收的实际观察

1. **修改规范后立即用于真实生成**
   - 在浏览器「共用写作规范」中添加“经营分析的结论摘要以‘经营观察：’开头”，保存生成 `p10`。
   - 回到工作台创建新对话，实际提交“有什么值得我关注的经营问题”。真实模型生成的摘要出现该前缀。
   - 运行 `49ab66e8-f2f0-4c24-a15d-ffac1032e034`：`SUCCESS`，`promptVersion=p10`，`deepseek-flash`，耗时 18563ms。Prompt 快照包含新规范，风险检查允许。
   - Trace 包含 planner、plan-validator、retrieve_metrics、query_database、scan_business_signals、business-overview、risk-check，均为 OK。
   - 验证后移除测试前缀，保留原有简洁回复约束，保存为当前版本 `p11`；刷新后版本与正文仍保留。
2. **点击占位符插到光标/选区**
   - System 中将光标放在“前后”之间，点击 `input.question`，得到 `前{{input.question}}后`，光标位于插入内容后，编辑框保持焦点。
   - User 中选中“甲乙丙”的“乙”，点击 `input.scope.region`，得到 `甲{{input.scope.region}}丙`，正确替换选区。
   - 同时检查了模板引用继续展开嵌套变量：Skill 引用共用模板时，区域示例展开为“华南”。这些临时编辑已放弃，没有保存为生效配置。
3. **未知占位符原样保留**
   - 预览 `区域：{{input.scope.region}}；未知：{{not_existing_variable}}`，已知区域正常展开，未知项仍为 `{{not_existing_variable}}`，页面显示未知变量提示。
   - 前端预览与服务端实际请求使用同一个模板展开函数；工程测试同时覆盖运行时保留未知项。

## 当前版本真实调用

最终服务重启后再次提交“为什么销售额变高了但毛利变低了”：

- 运行 `d2742f32-0683-435a-ae1e-1cda00e2c26b`，`SUCCESS`，`promptVersion=p11`，`error=null`，风险检查允许。
- planner、plan-validator、retrieve_metrics、query_database、explain_margin_change、margin-diagnosis、risk-check 全部 OK。
- 回复先给出增收不增利的数值结论，再提供数学分解、代表商品与证据限制，最后引导按商品线继续查询。测试用“经营观察：”前缀已移除。

## 工程检查

- `pnpm test`：143 项通过，0 失败、0 跳过。详见 [完整测试日志](config-center-full-tests.log)。
- `pnpm typecheck`、`pnpm lint`、`pnpm build` 通过。lint 仍有既有代码警告，build 仍提示主包较大；没有将警告描述为已消除。
- 新增覆盖：嵌套路径与模板引用、未知变量、零值/null、原型路径阻断、循环与展开预算、保存立即生效、并发版本冲突、Prompt 快照与持久化。
- 旧发布/灰度接口已移除；保存 Prompt 不再隐式启用模型连接草稿。模型连接启用单独测试，未测试的真实连接不能直接启用。

## 截图

- [配置中心最终页面](config-center.jpg)
- [窄屏页面](config-center-mobile.jpg)
- [未知占位符预览](config-placeholder-preview.jpg)
- [真实生成与新规范](config-prompt-live-reply.jpg)
