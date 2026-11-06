import { readEvents } from '../shared/events.js';
import { buildOrderCards } from './order-cards.js';

// These two output nodes in B2B_Query_Demo_V12 report progress, not business answers.
const progressNodes = new Set(['125430', '139789']);
// These output nodes emit one compact JSON facts line, then the streamed prose.
const resultNodes = new Set(['108799', '167310', '194251']);

export async function* runWorkflow({ message, resume, conversationName, token, workflowId, signal, fetchImpl = fetch }) {
  const endpoint = resume ? 'stream_resume' : 'stream_run';
  const body = resume
    ? { workflow_id: workflowId, event_id: resume.eventId, interrupt_type: resume.type, resume_data: message }
    : { workflow_id: workflowId, parameters: { USER_INPUT: message, CONVERSATION_NAME: conversationName }, ext: { user_id: conversationName } };
  const response = await fetchImpl(`https://api.coze.cn/v1/workflow/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) throw new Error('Coze 请求失败（HTTP '+response.status+'）。');
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const problem = await response.json().catch(() => ({}));
    throw new Error('Coze 未返回工作流事件'+(Number.isSafeInteger(problem.code)?'（错误码 '+problem.code+'）':'')+'。');
  }
  let expectedEvent = 0;
  let messageIndex = 0;
  let activeMessage = null;
  let hasAnswer = false;
  for await (const { id, event, data } of readEvents(response)) {
    if (id !== String(expectedEvent++)) throw new Error('Incomplete workflow stream');
    if (event === 'Error') throw new Error('Coze 工作流执行失败'+(Number.isSafeInteger(data.error_code)?'（错误码 '+data.error_code+'）':'')+'。');
    if (event === 'Message') {
      if (typeof data.content !== 'string') throw new Error('Invalid workflow message');
      if (data.node_type === 'End' && !data.content) continue;
      const node = data.node_execute_uuid || data.node_id;
      if (!activeMessage) activeMessage = { node, sequence: 0, id: String(messageIndex++), content: '', factsRead: false, hasText: false };
      if (activeMessage.node !== node || String(data.node_seq_id) !== String(activeMessage.sequence++)) {
        throw new Error('Incomplete workflow message');
      }
      activeMessage.content += data.content;
      if (progressNodes.has(data.node_id)) {
        yield { event: 'progress', data: { content: activeMessage.content } };
      } else if (resultNodes.has(data.node_id)) {
        let content = data.content;
        if (!activeMessage.factsRead) {
          const newline = activeMessage.content.indexOf('\n');
          if (newline < 0) {
            if (data.node_is_finish) throw new Error('Missing query facts');
            continue;
          }
          const facts = JSON.parse(activeMessage.content.slice(0, newline));
          const cards = buildOrderCards(facts);
          const references = [
            ...cards.map(c=>'订单 '+c.orderNo+' · '+c.status),
            ...(facts.products||[]).flatMap(p=>(p.warehouse_records||[]).map(row=>[
              row.sku_code||p.sku_code,row.product_name,row.warehouse_name||row.warehouse_code,
              Number.isFinite(row.allocatable_stock)?'可分配库存 '+row.allocatable_stock+(row.unit_name||''):null,
            ].filter(Boolean).join(' · '))),
          ].map((text,i)=>({id:activeMessage.id+'-'+i,text}));
          yield { event: 'cards', data: { id: activeMessage.id, cards, references } };
          activeMessage.factsRead = true;
          content = activeMessage.content.slice(newline + 1);
        }
        activeMessage.hasText ||= Boolean(content.trim());
        if (data.node_is_finish && !activeMessage.hasText) throw new Error('Missing reply text');
        hasAnswer ||= activeMessage.hasText;
        yield { event: 'message', data: { id: activeMessage.id, content, finished: data.node_is_finish === true } };
      } else {
        hasAnswer ||= Boolean(data.content.trim());
        yield { event: 'message', data: { id: activeMessage.id, content: data.content, finished: data.node_is_finish === true } };
      }
      if (data.node_is_finish) activeMessage = null;
    } else if (event === 'Interrupt') {
      const interrupt = data.interrupt_data;
      if (activeMessage || !hasAnswer || interrupt?.type !== 2 || typeof interrupt.event_id !== 'string') {
        throw new Error('Unsupported workflow interruption');
      }
      yield { event: 'interrupt', data: { eventId: interrupt.event_id, type: interrupt.type } };
      return;
    } else if (event === 'Done') {
      if (activeMessage || !hasAnswer) throw new Error('Workflow returned no complete answer');
      yield { event: 'done', data: {} };
      return;
    }
  }
  throw new Error('Workflow stream ended early');
}
