import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Play, RefreshCw, Wrench } from 'lucide-react';
import { api, useResource, useAction } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { Notice, LoadError } from './Admin.jsx';
import { EnabledDot, EnabledSwitch } from './CapabilityControls.jsx';

function TestOutput({ result, pending }) {
  if (!result) return <p className="io-placeholder">{pending?'正在执行工具…':'运行左侧参数后，在这里查看本次输出。'}</p>;
  if (!result.ok) return <><p className="admin-error">本次测试失败{result.elapsedMs!=null?' · '+result.elapsedMs+' ms':result.code==='INVALID_JSON'?' · 未发送':''}</p>
    <Notice value={{ error: true, text: `${result.code || 'TEST_FAILED'} · ${result.error}` }}/>{result.details?.length>0&&<pre>{JSON.stringify(result.details,null,2)}</pre>}<p className="admin-muted">没有成功输出。</p></>;
  const output = result.output, checks = output.checks || output.validation || [];
  return <><pre tabIndex={0} aria-label="本次真实输出" className="tool-actual-output">{JSON.stringify(output, null, 2)}</pre>
    <details><summary>执行摘要与校验</summary>
    <p className="admin-muted">输入和输出 schema 均已校验 · {output.sources ? output.sources.length+' 个依据片段' : output.rows ? output.rows.length+' 行明细' : output.facts ? output.facts.length+' 条证据' : output.reason}</p>
    {output.content && <p>{output.content}</p>}
    {output.totals && <div className="tool-totals">{output.columns.filter(c => c.type === 'number').map(c => <div key={c.key}><span>{c.label}</span><strong>{output.totals[c.key] == null ? '暂无数值' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(output.totals[c.key])}{output.totals[c.key] != null && c.unit}</strong></div>)}</div>}
    {checks.length > 0 && <ul className="tool-checks">{checks.map(c => <li key={c.label}>{c.passed ? '✓' : '✕'} {c.label}</li>)}</ul>}
    </details>
  </>;
}
function ToolInspector({ tool, onToggle, configBusy, onTested }) {
  const [input, setInput] = useState(() => JSON.stringify(tool.testInput, null, 2)), [result, setResult] = useState(null);
  const action = useAction(), busy = action.busy || configBusy;
  async function test() {
    let value;
    try { value = JSON.parse(input); } catch { setResult({ ok: false, error: '参数不是有效的 JSON，请检查引号、逗号与括号。', code: 'INVALID_JSON' }); return; }
    setResult(null);
    try { const response=await api(`/api/tools/${tool.id}/test`, { input: value }); setResult(response); onTested(); }
    catch (e) { setResult(e.payload?.ok===false?e.payload:{ ok: false, error: e.message, code: e.code, details: e.details }); }
  }
  const example=result?.ok?result:tool.outputExample;
  return <section className="admin-card tool-inspector"><div className="admin-section-title"><h2>{tool.name}</h2><EnabledSwitch enabled={tool.enabled} onChange={onToggle} disabled={busy} label={'启用' + tool.name} hint="切换后立即生效"/></div>
    <p className="admin-muted">{tool.description}</p><p className="tool-impact">{tool.impact}</p>
    <dl className="tool-meta"><div><dt>工具标识</dt><dd><code>{tool.id}</code></dd></div><div><dt>读取来源</dt><dd>{tool.dataSources.join('、')}</dd></div><div><dt>执行约束</dt><dd>只读 · 工作区权限 · 输入及输出校验</dd></div></dl>
    {tool.catalogIds.length > 0 && <div className="tool-source-links">{tool.catalogIds.map(id => <Link key={id} to={'/admin/data-management/catalog?type=' + encodeURIComponent(id)}>查看{({ sales: '销售', expenses: '费用', inventory: '库存', inbound: '补货', orders: '订单', shipments: '出库' })[id]}数据 →</Link>)}</div>}
    <div className="io-pair tool-schemas"><details><summary>输入 schema</summary><pre tabIndex={0} aria-label="输入 schema">{JSON.stringify(tool.inputSchema, null, 2)}</pre></details><details><summary>输出 schema</summary><pre tabIndex={0} aria-label="输出 schema">{JSON.stringify(tool.outputSchema, null, 2)}</pre></details></div>
    <details><summary>最近一次成功测试 · 输入与输出示例</summary>{example?<><p className="admin-muted">服务端真实测试记录 · {new Date(example.at).toLocaleString('zh-CN')} · {example.elapsedMs} ms</p>
      <div className="io-pair"><div><h3>当时的输入</h3><pre tabIndex={0} aria-label="当时的输入">{JSON.stringify(example.input,null,2)}</pre></div><div><h3>当时的输出</h3><pre tabIndex={0} aria-label="当时的输出">{JSON.stringify(example.output,null,2)}</pre></div></div></>:<p className="admin-muted">当前版本和工作区尚无成功测试记录。</p>}</details>
    <div className="admin-section-title"><h3>运行单项测试</h3><button disabled={busy} onClick={() => { setInput(JSON.stringify(tool.testInput, null, 2)); setResult(null); }}>重置</button></div>
    <div className="io-pair tool-test-pair"><div>
      <label>输入参数 JSON<textarea className="tool-json-input" spellCheck={false} rows={12} value={input} disabled={busy} onChange={e => { setInput(e.target.value); setResult(null); }}/></label>
      {result&&Object.hasOwn(result,'input')&&<details><summary>服务端收到的输入</summary><pre tabIndex={0} aria-label="服务端收到的输入">{JSON.stringify(result.input,null,2)}</pre></details>}
    </div><div className="tool-test-output" aria-live="polite"><div className="tool-output-heading"><h3>本次输出</h3>{result?.ok&&<span className="admin-tag ok">执行成功 · {result.elapsedMs} ms</span>}</div>
      <TestOutput result={result} pending={action.busy}/></div></div>
    <AdminActions label="工具操作" notice={result && !result.ok ? {error: true, text: result.error} : result?.ok ? {text: '执行成功，可在页面查看完整结果。' } : null}><button className="primary" disabled={!tool.enabled || busy} onClick={() => action.run(test)}><Play size={13}/>{action.busy ? '运行中…' : '运行'}</button></AdminActions>
    <details className="tool-errors"><summary>错误处理说明</summary><ul>{tool.errors.map(e => <li key={e.code}><code>{e.code}</code> · {e.message}</li>)}</ul></details>
  </section>;
}
export default function ToolsPage() {
  const resource = useResource('/api/tools'), action = useAction(), [params, setParams] = useSearchParams();
  if (resource.error) return <LoadError error={resource.error} reload={resource.reload}/>;
  if (!resource.data) return <p>正在读取工具目录…</p>;
  const tools = resource.data.tools, selected = tools.find(t => t.id === params.get('tool')) || tools[0];
  return <><div className="capability-toolbar"><div className="capability-list-heading"><h2>Tools <small>{tools.length}</small></h2></div><button disabled={action.busy} onClick={resource.reload}><RefreshCw size={13}/>刷新</button></div>
    <Notice value={action.notice}/><div className="tool-directory"><section className="admin-card tool-list" aria-label="Tool 列表">
      {tools.map(t => <div key={t.id} className={'tool-list-item' + (selected.id === t.id ? ' selected' : '')}><button className="tool-select" aria-pressed={selected.id === t.id} disabled={action.busy} onClick={() => setParams({ tool: t.id })}><Wrench size={16}/><span><strong>{t.name}</strong><small>{t.id}</small></span><EnabledDot enabled={t.enabled}/></button></div>)}
      <p className="admin-muted">可配置工具的启停。输入输出契约与读取逻辑由服务端统一维护。</p>
    </section><ToolInspector key={selected.id + selected.version} tool={selected} configBusy={action.busy} onTested={resource.reload} onToggle={()=>action.run(async()=>{await api(`/api/tools/${selected.id}/config`, {enabled:!selected.enabled,expectedVersion:selected.version});resource.reload();action.setNotice({text:`${selected.name}已${selected.enabled?'停用':'启用'}，正式问数和测试入口已同步。`});})}/></div>
  </>;
}
