# 后台页面公共约定

所有后台页面（包括配置中心、业务数据目录、运行记录详情）使用 `src/admin/AdminLayout.jsx`。在 `Admin.jsx` 注册路由，并在 `adminPages` 登记导航；详情页沿用所属列表入口。桌面侧栏、窄屏页面选择器和底栏由布局统一提供。返回工作台放在导航中；底栏不显示页面名或返回入口。顶部只放一个标题和一句说明。

## 固定操作栏

- 正文仅在 `.admin-main` 内滚动。底栏是正文的同级元素，占据真实布局空间，始终留在视口底部，不覆盖最后一个字段。
- 保存、启动/停止任务、页面翻页等页面主操作使用 `AdminActions`。局部筛选、行操作、预览试问保留在所属内容旁。只读页面不添加虚假的保存按钮。
- 多组主操作使用明确的 `label`；成功或失败反馈通过 `notice={{text, error}}` 放在共用提示区，底栏只放操作按钮。请求中显式禁用按钮；失败不显示成功。
- `AdminActions` 通过 React Portal 移动 DOM 位置，不搬运节点、不复制按钮，也不另存一份页面表单状态。
- 表单提交按钮必须声明 `type="submit" form={formId}`，原表单声明同一 `id`。即使按钮位于原 fieldset 的 React 子树中，它也不在该 fieldset 的 DOM 内，因此必须显式传入 `disabled`。
- 多余空间不靠固定底部 padding 估算。短屏与窄屏按钮换行由底栏自身布局处理，提示区独立滚动；底栏最多占 40dvh，超出时内部滚动。
- 确认对话框单独保留正文滚动区和操作区，不把对话框按钮送入页面底栏。

示例：

```jsx
const formId = useId();
return <form id={formId} onSubmit={save}>
  <label>名称<input required value={name} onChange={updateName}/></label>
  <AdminActions label="配置操作" notice={notice}>
    <button type="submit" form={formId} disabled={busy}>保存</button>
    <button type="button" disabled={busy} onClick={reset}>放弃修改</button>
  </AdminActions>
</form>;
```

## 操作文案与轻量状态

- 保存类操作统一为“保存”，重新读取为“刷新”，任务执行为“运行 / 停止”；计划查看为“预览”，连接检查为“测试”，文件检查为“校验”。草稿、立即生效等差异由表单说明表达。
- 放弃未保存内容使用“放弃修改”；恢复测试参数使用“重置”。需要区分不同动作时保留必要宾语，例如“记录问题”“标记人工接管”“确认预期”。
- Skill / Tool 列表标题使用 `Skills` / `Tools`，数量作为轻量辅助信息。启用状态使用行右侧绿色圆点，停用为灰色圆点；保留悬停说明和可访问名称。依赖未就绪单独提示，不能与是否启用混淆。
- 状态圆点只表示状态；Skill / Tool 的启用控制统一放在配置卡片右上角，使用通用滑块开关，开启为绿色、关闭为灰色。开关使用 `role="switch"` 与 `aria-checked`，支持键盘操作和请求中禁用。Tool 切换后立即生效；Skill 随表单保存，未保存的状态变更在开关旁标明“待保存”。底栏不重复放置启停按钮。
- Skill 启用状态筛选放在列表外、标题旁的漏斗按钮中。筛选生效时图标高亮；有未保存修改或保存中禁止切换。菜单使用浏览器原生 [Popover](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using)，支持 Esc 和点击外部关闭。

## 用户输入安全展示

输入、API 返回的历史内容、模型输出、错误信息、文件正文、标注和 JSON 都按不可信文本处理。

- 用 JSX 表达式 `<p>{value}</p>`、`<pre>{JSON.stringify(data, null, 2)}</pre>`、受控表单的 `value` 展示。React 在渲染边界处理转义，标签、引号和事件属性只作为文字。
- 数据库存储原始业务字符串；不要在保存时 HTML 编码，也不要编码一次后再交给 React，以免双重转义和破坏 Prompt / JSON 正文。
- 禁止 `dangerouslySetInnerHTML`、`innerHTML`、`outerHTML`、`insertAdjacentHTML`、`srcDoc`、`document.write`、`eval` 等可执行内容入口。
- 路由与链接使用明确的应用内路径；动态参数用 `URLSearchParams` 或 `encodeURIComponent`。不能将用户填写的字符串直接当作链接地址、标签名、事件回调或样式代码。今后如需外部链接，应独立校验协议与目标范围；HTML 转义不能代替 URL 校验。
- 当前不提供用户 HTML 富文本。需要新增富文本时，应另行设计白名单消毒和验证，不能解除现有拦截直接输出 HTML。

`.oxlintrc.json` 对整个 `src` 设置以上危险入口的错误规则，`pnpm lint` 执行这些规则。`scripts/admin-ui-security.test.mjs` 使用临时文件验证危险入口确实被拒绝、普通 React 文本被允许，测试结束删除临时文件。

相关原理：[React Portal](https://react.dev/reference/react-dom/createPortal)、[Oxlint no-danger](https://oxc.rs/docs/guide/usage/linter/rules/react/no-danger.html)。

## 本次工程验证

浏览器验证记录与截图见 [后台公共界面验证](../evidence/admin-ui-verification.md)。这是工程与交互检查，不替代正式产品验收。
