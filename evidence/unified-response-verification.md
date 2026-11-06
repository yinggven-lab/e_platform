# 统一回复与业务依据保留：实施验证

日期：2026-11-02。当前本地服务：`http://127.0.0.1:5173/`，真实模型 `deepseek-flash`，启用 Prompt `p17`，查询契约 `ask-v7-unified-response`。这些是工程验证和有限真实模型探索，不是正式产品验收。

## 实际行为

- 既有 Planner、Validator、任务依赖和后台 Trace 保留。聊天不显示 Planner、工具状态、发布状态或内部任务编号，加载只显示“正在查询…”。
- 查询工具先返回经过核对的事实；数量查询直接取数，表现评价使用已有比较工具，原因问题按需使用分析工具或 Skill。子查询不再分别调用回复模型，复合查询只组织一次统一回复。
- 回复模型返回 `paragraphs` 中的事实 ID，不能改写数字或自由补造原因。各条事实保留自己的对象、日期、区域与成本口径；未取得的结果及其影响必须保留。归因的证据限制不能省略。
- 统一正文后提供默认折叠的“数据与口径”。保留生成时的指标定义、规则、实际 SQL、绑定参数、合计 SQL、来源表、文档章节、引用原文及内容指纹。文档链接指向现有知识文档页面；历史引用原文与当前文档分别查看。
- Skill 使用实际工具返回的证据建立相同的详情结构，包含自动展开的指标检索结果。引用校验递归覆盖这些详情；去重保留不同 hash 的引用快照。
- `dataAsOf` 是数据更新覆盖日，`asOf` / `scope` 保留查询时点或统计期间。没有实际聚合 SQL 的规则分析如实说明，不生成展示用 SQL。

## 工程检查

| 检查 | 结果与证据 |
| --- | --- |
| 全量 `npm test` | 181 项中 180 通过，1 项旧协议夹具失败，记录见 `unified-response-full-tests-final.txt`。失败是归因的必要限制新增为 required 后，旧夹具仍只返回 f0，违反完整引用契约；未改成本计算断言。 |
| 修正该夹具后重跑成本相关套件 | 9/9 通过，`unified-response-methods-final.txt`。夹具按实际 required ID 返回，保留原有成本、看板、贡献核平和跟进断言。没有宣称重新执行过整个全量套件。 |
| 统一事实及证据回归 | 15/15 通过，`unified-response-evidence-tests.txt`。覆盖复合条件隔离、依赖阻断、真实 SQL/参数/来源原文保留、Skill 证据传输、归因限制必须保留和错误域拦截。该套件亦包含在上述全量测试中。 |
| 最终回复模块检查 | 清理已废弃的子查询模型参数后，`unified-response-response-final.txt` 的 7/7 通过。最终服务进程 PID 2044，HTTP 200，Prompt p17。 |
| Planner 必需工具及评价回归 | 6/6 通过，`unified-response-planner-tests.txt`，含一次修复上限、不能跨任务借用工具，以及本期/前期直接计算核对。 |
| 前端针对性静态渲染 | 子代理完成 13 项断言，检查 SQL/参数/合计 SQL、引用原文转义、文档链接、数据更新日与历史时点分开、复制保留依据。临时编译文件已删除；不是正式产品验收。 |
| TypeScript / lint / 构建 | 均退出 0，见 `unified-response-typecheck-final.txt`、`unified-response-lint-final.txt`、`unified-response-build-final.txt`。lint 仍有既有警告；构建仍有大于 500 kB 的包体提示。 |

## 真实模型探索与失败记录

探索脚本使用相同共享数据、当前配置及真实模型，不改业务库。失败保留，不用规则替换真实模型结果。

- `unified-response-live.json`：早期库存加毛利评价草案混用跨域 Skill 和错误 domain；原因问题遗漏必需工具。均被拦截，未发布错误经营结果。
- `unified-response-live-final.json`：库存加毛利评价、不同日期/区域的独立查询成功；不存在订单的依赖查询停止，独立销售查询成功，整体 PARTIAL。原因问题仍因遗漏必需工具失败。
- 随后把 Skill 已声明必需工具检查接入原有一次修复预算，没有增加重试次数、备用路由或自动补业务调用。`unified-response-live-cause-final.json` 的原因问题一次探索成功，实际执行 `retrieve_metrics → query_database → explain_margin_change → margin-diagnosis → risk-check`，首个草案已经完整。脚本原先误把 Skill 模型调用计作 answer；JSON 中已明确更正说明，原控制台文件保留。
- 原因探索仍观察到旧 Skill 的追问建议提及当前未开放的客户分组。此项建议质量问题尚未解决；没有因此新增查询维度或宣称任意原因分析均可靠。

## 页面验证

在原有浏览器页通过真实 UI 提问并查看后端实际 RunRecord：

1. `p16` 首次询问“淡奶油还有多少库存，毛利怎么样”时，模型把默认日期说明写入 `issue`，导致 NEEDS_INPUT，见 `unified-response-ui-first-run.json`。随后明确 Prompt 中 issue 只能承载阻止执行的条件，默认值说明必须放 reasoning，启用 `p17`；这是一项 Prompt 约束，不能保证模型永远遵守。
2. `p17` 重试同一原问题成功，Run ID `4606b254-1d37-4713-9c13-f6f9f8e1ea1e`，见 `unified-response-ui-stock-margin.json`：合格库存 1,025.5 箱；毛利率 8.4%，较等长前期下降 24.2 个百分点，当前与比较期间均保留。正文按业务组织，没有 1/2 任务编号。展开口径、来源、摘录及 hash 后，点击链接确实打开对应毛利文档。
3. “上月华东销售额，同时本月华南毛利率”成功，Run ID `9f6826e2-0d0b-479c-9c17-524503b0b7a8`，见 `unified-response-ui-independent.json`：分别为 2,493,742.66 元与 27.36%；两条查询各自的期间、区域、SQL、参数和引用均保留，后台两次查询只调用一次 compose-response。
4. 页面展示 SQL 与绑定参数已实际展开；浏览器捕获的 error/warn 日志为空。来源链接打开的新标签页核对后已关闭，原对话页保留。

截图：

- `unified-response-loading.png`：加载状态。
- `unified-response-ui.png`：统一正文与依据入口。
- `unified-response-evidence-ui.png`：实际 SQL、参数、数据更新日与引用入口。
- `unified-response-source-document.png`：点击引用后打开的完整文档。

完整 DOM 与精简核对结果：`unified-response-ui-dom.txt`、`unified-response-ui-checks.json`。HTTP 200、模型配置与当前 Prompt 见 `unified-response-http.json`。

## 配置与边界

`unified-response-activation.json` 记录 p15 → p16 → p17。模型连接、业务默认值、访问策略、Planner 配置、现有 writing/skill 模块及 `.env.local` 保留；没有重建共享业务数据库。后台状态和运行详情仍可从运行记录入口查看。

当前只实现本轮统一回复及证据展示修正，完整服务端 ConversationState 仍是阶段 4。历史回答不重新计算或迁移；旧编号正文仍是当时生成的历史文本。模型输出仍存在规划和建议质量波动，以上少量探索不能作为全面质量或上线结论。
