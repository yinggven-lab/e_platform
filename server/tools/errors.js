export class ToolError extends Error {
  constructor(code, message, status = 400, details = []) {
    super(message); this.name = 'ToolError'; this.code = code; this.status = status; this.details = details;
  }
}
export const toolErrors = [
  { code: 'TOOL_DISABLED', message: '工具已停用，恢复启用后重试。' },
  { code: 'INVALID_INPUT', message: '输入不符合 schema，或查询条件尚未确定。' },
  { code: 'ACCESS_DENIED', message: '所需数据不在工作区开放范围内。' },
  { code: 'DATA_COVERAGE', message: '请求范围超出数据覆盖期间。' },
  { code: 'CHECK_FAILED', message: '依据或数值核对失败，本次不返回结果。' },
  { code: 'INVALID_OUTPUT', message: '执行结果不符合输出 schema，本次不返回结果。' },
  { code: 'EXECUTION_FAILED', message: '数据读取或计算失败，请核对数据源后重试。' },
];
