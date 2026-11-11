// Only these fixed system messages may reach a toast. Provider responses,
// model output, SQL, and exception details belong in the server trace.
export const runNoticeText=Object.freeze({
  MODEL_UNAVAILABLE:'模型调用失败，请稍后重试。',
  JSON_PARSE_FAILED:'返回的数据格式有误，无法解析，请重试。',
  KNOWLEDGE_UNAVAILABLE:'规则资料读取失败，请稍后重试。',
  SQL_QUERY_FAILED:'数据库查询失败，请稍后重试。',
  INVALID_PLAN:'没能生成可执行的查询，请重试。',
  INVALID_ROUTE:'未能识别本次请求的处理方式，请重试。',
  INVALID_RESULT:'查询结果没能通过核对，请重试。',
  TIMEOUT:'这次请求超时了，请稍后重试。',
  CONNECTION_FAILED:'运行服务连接失败，请稍后重试。',
  DISCONNECTED:'连接已中断，请重新发送问题。',
  SESSION_CONFLICT:'对话状态已变化，请稍后重试。',
  SERVICE_FAILED:'这次请求没有完成，请稍后重试。',
});
