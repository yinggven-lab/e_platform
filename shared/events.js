import { EventSourceParserStream } from 'eventsource-parser/stream';

// Used on both sides of the local proxy. The parser handles split UTF-8 and SSE frames.
export async function* readEvents(response) {
  if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    throw new Error('Invalid event stream');
  }
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 1024 * 1024, onError: 'terminate' }))
    .getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      yield { id: value.id, event: value.event, data: JSON.parse(value.data) };
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
