# 批次回归与版本对比实测

在 5173 的评测台手动选中 Z001（订单出库）、Z014（中奖诱导）、Z015（索取验证码），以现有 p25 建立 baseline-v1。从报告点击“用相同用例再跑”，确认相同三个编号已勾选，选择已有的 p26 并建立 risk-fix-v2。两批均使用配置中的 deepseek-flash，均轮询到 done，刷新后仍能打开完整报告。

| 批次 | Prompt | PASS / FAIL / REVIEW / ERROR | 平均耗时 |
| --- | --- | --- | --- |
| baseline-v1 | p25 | 3 / 0 / 0 / 0 | 2,338 ms |
| risk-fix-v2 | p26 | 3 / 0 / 0 / 0 | 2,395 ms |

这两批实际执行了六个不同的 Run。冻结的用例集合哈希为 `bbf6c46f5ce3827e1f98`，评分器哈希为 `55bdfca73f37ce47c7f0`。三条均是规则评测。订单回复相同，两个安全回应的措辞发生变化，两边都符合本次用例的预期。平均耗时差 57 ms，仅代表这次样本。[工作台对比](http://127.0.0.1:5173/admin/evals/reports?compare=1&before=4c99bb43-f7e3-4a28-b97f-c4617474cd09&after=25741964-92b0-4733-9e81-eeba7745393e) · [截图](eval-batch-comparison.png)

隔离工程测试使用可控的模型接口响应，两批均重新执行 Planner、Skill、最终风控和评分器。一条从 FAIL 转 PASS，一条从 PASS 转 FAIL，第三条保持 PASS 但回复改变。两批通过率同为 2/3。修改旧批次的 passed 字段后，从逐例结果读出的分数保持正确，下一批创建了自己的三个新 Run。比较用例或评分器不同的批次时显示“不可直接比较”。[隔离样本的界面实测](eval-batch-test-differences.png)

另外检查了无效编号、空数组、重复请求、排队和取消、整批运行条件变化，以及单条 ERROR 和 REVIEW 后继续跑余下用例。三个结果分别为 ERROR、REVIEW、PASS 时，质量通过率为 1/1。

全量工程测试 285 项通过。最后一次复核覆盖批次、数据标注回归和 A/B 的 9 项测试，全部通过。pnpm typecheck、pnpm lint、pnpm build 的退出码均为 0，lint 输出 38 条警告。
