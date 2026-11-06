// Targeted engineering exploration with the configured model; no product acceptance score.
import { readFileSync, writeFileSync } from 'node:fs';
import { RuntimeStore, runtimeStore } from '../server/ask/runtime-store.js';
import { providerConfig, publicConfig } from '../server/ask/provider.js';
import { startEvaluation } from '../server/ask/evaluation.js';

const store = runtimeStore(), config = providerConfig(process.env, store);
if (!publicConfig(config).realModel) throw new Error('需要已配置的真实模型。');
let prompt = process.argv[2] && store.prompt(process.argv[2]);
if (!prompt) {
  const defaults = new RuntimeStore(':memory:');
  try {
    prompt = store.savePrompt({ system: readFileSync(new URL('../configs/ask-system.md', import.meta.url), 'utf8'),
      answer: store.selectPrompt().answer, examples: defaults.selectPrompt().examples,
      note: '通用计算方式选择：指标默认值、语义变更、连续追问与恢复默认；同步 ask-v4 契约。' });
  } finally { defaults.close(); }
}
const caseIds = ['M001','M002','M003','M004','M005','M006','M007','M008','E002','E035'];
const job = startEvaluation({ store, config, promptId: prompt.id, caseIds });
console.log(JSON.stringify({ promptId: prompt.id, evaluationId: job.id, model: config.model, total: caseIds.length }));
const result = await job.promise;
const report = { promptId: prompt.id, evaluationId: job.id, model: config.model, status: result.status, failure: result.failure,
  label: result.label, environment: result.snapshot, results: result.results.map(r => ({ id: r.id, question: r.question, turns: r.turns,
    pass: r.pass, error: r.error, kind: r.actualKind, checks: r.checks, content: r.content,
    decisions: r.events.filter(e => e.event === 'trace' && e.data.id === 'interpret' && e.data.status === 'succeeded').map(e => ({ metrics: e.data.detail.metrics, methods: e.data.detail.methods, decision: e.data.detail.methodDecision, issue: e.data.detail.issue })),
    scope: r.events.filter(e => e.event === 'answer').at(-1)?.data.scope,
    totals: r.events.filter(e => e.event === 'answer').at(-1)?.data.totals,
  })) };
writeFileSync(new URL('./calculation-methods-live.json', import.meta.url), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ promptId: prompt.id, evaluationId: job.id, status: result.status, passed: result.results.filter(r => r.pass).length, total: caseIds.length,
  failures: result.results.filter(r => !r.pass).map(r => ({ id: r.id, error: r.error, checks: r.checks.filter(c => c.pass === false), content: r.content })) }));
store.close();
if (result.status !== 'completed' || result.results.some(r => !r.pass)) process.exitCode = 1;
