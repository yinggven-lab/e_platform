# Skill 注册与文件

入口：运营后台侧栏 → **配置中心 → Skill**，地址 `/skills`。

「单项 Skill」维护各个技能自己的业务指令和工具权限；「Skill 共用回复模板」维护所有 Skill 如何组合职责、输出契约和输入；[共用写作规范编辑页](../evidence/skill-shared-prompt-editor.jpg)只维护一份规范，Skill 回复与统一回复都通过引用使用。共用模板与写作规范随 Prompt 版本保存，单项 Skill 仍随各自的 Markdown 文件版本保存。

注册中心负责登记、编辑、启停与加载。工作台 Planner 只获知启用的能力；执行器用文件正文、模型和参数实际执行，通过独立校验和发布风险检查后才返回结论。后台「加载校验」本身不运行模型。

## 首批能力

| id | 名称 | 适用问题 |
| --- | --- | --- |
| business-overview | 经营问题概览 | 有什么值得关注、哪些经营问题应优先处理 |
| sales-performance | 销售表现分析 | 销售情况如何、哪个区域或类目影响最大 |
| margin-diagnosis | 收入与毛利诊断 | 销售额升而毛利降、毛利率变化 |
| fulfillment-diagnosis | 订单履约诊断 | 履约率与周期变化、影响订单及补货覆盖 |
| inventory-supply | 库存与供给分析 | 有货吗、缺货、效期、呆滞与周转 |
| cross-domain-analysis | 跨主题经营分析 | 同一商品还有货吗、毛利高吗等组合问题 |
| risk-response | 风险回应 | 中奖诈骗、敏感信息或越权请求 |

指令沿用当前产品的实际指标和工具，要求先核实再总结。开放概览先总结再引导；销售承接已确认的商品与区域；组合问题保留全部子问题；毛利额和毛利率分开；缺货、风险成本、实际出库与未来预计覆盖分开。未取得价格、成本或销量证据时不能声称已证实具体原因。编排、授权、数值核对和外部操作不交由这些指令替代。

## 唯一文件来源

每个 Skill 位于 `configs/skills/<id>.md`，开头是一个 JSON fenced block，其后所有正文就是 system prompt。使用标准 JSON，不依赖 YAML 解析器，也不在数据库中维护另一份可覆盖文件的配置。

```text
配置块：id、name、description、enabled、model、temperature、maxTokens、requiredTools、version
配置块之后：system prompt 正文
```

注册中心从目录自动发现 `.md` 文件，不需要另加一张手工注册清单。id 必须与文件名一致，使用小写字母、数字和连字符；未知工具、非法字段、损坏文件、符号链接或空 prompt 会明确报错。文件路径 `filePath` 从真实读取位置推导，不接受客户端提供的文件路径。`systemPrompt` 返回完整正文，不拼接隐形指令。

每条记录包含用户要求的全部字段，并附加：

- `revision`：原始文件完整内容的 SHA-256，用于并发保存和外部编辑冲突检测。
- `availability`：是否允许加载及阻断原因。Skill 停用或任意必需工具停用都会阻止加载。

参数约束：temperature 为 0–2；maxTokens 为 128–32768 的整数；system prompt 正文最多 8000 字符；model 为明确的非空模型名。初始模型均为 `deepseek-flash`。加载结果保留每个 Skill 的模型参数，未借用当前问数节点固定的温度和 token 数。真正调用模型时，后续执行器仍需使用匹配该模型的服务端连接，并检查供应商支持范围；注册中心不存储或暴露 API 密钥。

## 保存与版本

后台可编辑名称、触发描述、启停、模型参数、依赖工具及完整指令正文。正文编辑框标为 `skill.md`，不包含文件开头由表单维护的 JSON 配置块。列表只展示名称、标识与状态，可按启用状态筛选。

保存需要 `expectedRevision` 和 `changeNote`，服务端先创建旧版与新版快照，再通过同目录临时文件与原子重命名更新原文件，自动递增语义版本的 patch 部分。快照或文件写入失败时保留原文件，页面保留编辑内容并显示错误。id、路径和版本不能由网页任意修改。

不可覆盖的快照保存在 `configs/skills/.versions/<id>/<revision>.json`，包含文件原文、配置、时间、changeNote 和前版指纹；网页可查看版本列表、正文及与前版的 unified diff。diff 使用 [jsdiff](https://github.com/kpdecker/jsdiff)。首次保存前的文件会作为基线归档；尚未归档的当前文件在版本列表明确标记。

通用审计仍写入 `data/runtime/ask.sqlite`，运行时加载始终读取当前 Markdown。网页间的旧版本保存、编辑器直接改动后的旧网页保存返回 409。直接编辑文件时应自行更新语义版本；内容指纹仍会识别变化。版本历史用于回查，不自动覆盖当前文件。

## 服务端与 API

- `server/skills/registry.js`：`SkillRegistry.list/get/update` 及统一 `listSkills`、`loadSkill`。
- `server/skills/routes.js`：沿用本机 API 的同源限制，只有按注册 id 访问的接口。
- `GET /api/skills`：全部定义、完整正文、当前工具依赖及自动调度状态。
- `GET /api/skills/:id`：单条定义。
- `POST /api/skills/:id/config`：保存字段、`expectedRevision` 和 `changeNote`。
- `GET /api/skills/:id/versions`：版本元数据列表。
- `GET /api/skills/:id/versions/:revision`：完整版本正文、配置、changeNote 和 diff。
- `POST /api/skills/:id/load`：传 `expectedRevision`，校验后返回 `loaded: true, executed: false`、Skill 快照、modelSettings、完整 systemMessage 和必需工具的输入/输出 schema。

对话执行器按注册版本加载：

```js
const loaded = loadSkill('business-overview', { store });
// loaded.systemMessage: 文件中的完整 system prompt
// loaded.modelSettings: model、temperature、maxTokens
// loaded.tools: 仅包含该 Skill 声明且目前启用的工具及 schema
// loaded.skill: id、version、revision 等完整快照，用于执行记录
```

`loadSkill` 准备执行材料。执行器通过注册工具取得证据，发布前再核实文件指纹、工具启停与工作区权限，完整结果关联一次 RunRecord。

经营 Skill 返回状态、结论、引用的事实 ID、限度及一个后续问题；风险 Skill 只生成安全回应。实际执行边界和端点见 [运行契约](agent-runtime.md)。

## 验证

`node --test server/skills/skills.test.js` 覆盖完整字段与真实文件正文、精确模型参数、持久化和版本冲突、外部修改可见性、停用与依赖阻断、非法参数/路径/工具、损坏文件、API 并发保存与无模型执行、源文件静态访问保护。

这些是注册和加载的工程验证，不是 Skill 业务回答质量的正式验收。
