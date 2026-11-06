// Only these validation categories may be retained for a rejected business Skill output.
export const skillEvidenceIssues = {
  invalid_json: ['最后一次输出无法解析为 JSON。','检查模型是否返回完整 JSON，以及回复是否被截断。'],
  invalid_shape: ['最后一次输出不符合约定的字段结构。','核对输出是否只有 summaryIds 一个字段，且其值为数组。'],
  missing_ids: ['最后一次输出没有提供证据编号。','核对本轮提供的证据，并检查 Skill 是否至少选了一条。'],
  too_many_ids: ['最后一次输出选取的证据超过三条。','将一次选取的证据限制为一到三条。'],
  duplicate_ids: ['最后一次输出重复选取了同一条证据。','检查 Skill 是否重复返回了同一编号。'],
  unknown_id: ['最后一次输出引用了本轮证据中不存在的编号。','核对本轮传入的证据编号与 Skill 的选择。'],
  ineligible_id: ['最后一次输出选取了不能用作结论的证据。','让 Skill 从数据、比较结果或主结论中选择证据。'],
};
