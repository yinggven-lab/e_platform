// Give a millisecond query a readable beat; longer recorded steps get more
// time on screen. This clock never enters the run or its measured durations.
const dwell = node => Math.min(2400, 600 + 2 * (node.durationMs ?? 0));

export function createTracePlayback(show, signal) {
  const seen = new Set();
  let view, currentId, openedAt, timer, resolve, stopped = false;
  const finished = new Promise(r => { resolve = r; });
  function stop() {
    stopped = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    resolve();
  }
  signal.addEventListener('abort', stop, {once:true});

  function advance() {
    clearTimeout(timer);
    if (stopped || signal.aborted) return stop();
    const terminal = view.status !== 'RUNNING';
    // Final task outcomes can precede publication. Wait for the committed
    // snapshot before presenting that last step or its reply.
    const nodes = terminal ? view.nodes : view.nodes.filter(n => n.kind !== 'publish');
    let current = nodes.find(n => n.id === currentId) || nodes.find(n => !seen.has(n.id));
    const now = performance.now();
    if (current && current.id === currentId && current.state !== 'running' && now - openedAt >= dwell(current)) {
      seen.add(current.id);
      current = nodes.find(n => !seen.has(n.id));
    }
    if (!current && terminal) {
      show(view, false);
      return stop();
    }
    if (current?.id !== currentId) {
      currentId = current?.id;
      openedAt = now;
    }
    const visible = nodes.filter(n => seen.has(n.id));
    if (current) {
      // A skipped or failed step retains its actual state. Do not reveal
      // retrieved sections or a routing decision before the step is shown.
      const {id, kind, title, group, durationMs, state} = current;
      const step = state === 'done' || state === 'running'
        ? {id, kind, title, group, durationMs, state:'running'} : current;
      visible.push({...step, replay:{start:openedAt, span:state === 'running' ? null : dwell(current)}});
      if (state !== 'running') timer = setTimeout(advance, Math.max(1, dwell(current) - (now - openedAt)));
    }
    show({...view, status:'RUNNING', durationMs:null, nodes:visible}, true);
  }
  return {update(snapshot) { view = snapshot; advance(); }, finished, stop};
}
