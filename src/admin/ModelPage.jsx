import { useEffect, useId, useState } from 'react';
import { api, useResource, useAction } from './api.js';
import { LoadError } from './Admin.jsx';
import { AdminActions } from './AdminLayout.jsx';
import { hostedWorkspace } from '../hosted.js';

export default function ModelPage() {
  const formId = useId();
  const resource = useResource('/api/admin/model'), action = useAction();
  const [form, setForm] = useState({ provider: 'mock', baseURL: '', model: '', key: '' });
  const canEdit=Boolean(resource.data)&&!hostedWorkspace;
  useEffect(() => { if (resource.data) setForm({ provider: resource.data.provider, baseURL: resource.data.baseURL, model: resource.data.model || '', key: '' }); }, [resource.data]);
  const change = (key, value) => setForm(f => ({ ...f, [key]: value }));
  if (resource.error) return <LoadError error={resource.error} reload={resource.reload} />;
  return <><header className="admin-heading"><div><h1>模型连接</h1><p>意图识别与解释组织使用同一个模型；指标数值由已验证的计算产生。</p></div><span className="admin-tag">{resource.data?.realModel ? '模型已配置' : '规则计算模式'}</span></header>
    <span className="admin-tag">{resource.data?.draftPending?'存在待启用连接':'当前连接'}</span>
    <p className="admin-muted">正式问数使用：{resource.data?.active?.model||'规则计算'}。{hostedWorkspace?'访客工作区使用内置规则，无需填写 API 密钥。':'连接修改先保存草稿、测试，再单独启用；Prompt 保存不会更改模型连接。'}</p>
    <form id={formId} className="admin-card admin-form" onSubmit={e => { e.preventDefault(); if(!canEdit)return; action.run(async () => { await api('/api/admin/model', form); setForm(f => ({ ...f, key: '' })); resource.reload(); action.setNotice({ text: '连接草稿已保存。请测试这份草稿，然后点击“启用”。' }); }); }}>
      <label>运行模式<select value={form.provider} disabled={!canEdit} onChange={e => change('provider', e.target.value)}><option value="openai-compatible">真实模型 · 兼容 OpenAI 接口</option><option value="mock">规则计算模式</option></select></label>
      {form.provider === 'openai-compatible' ? <>
        <label>接口基础地址<input type="url" required value={form.baseURL} onChange={e => change('baseURL', e.target.value)} placeholder="https://你的模型服务/v1" autoComplete="off" /></label>
        <label>模型名称<input required value={form.model} onChange={e => change('model', e.target.value)} placeholder="填写服务商提供的模型名称" autoComplete="off" /></label>
        <label>API 密钥<input type="password" value={form.key} onChange={e => change('key', e.target.value)} placeholder={resource.data?.hasKey ? '已保存在服务端；留空保持原密钥' : '仅保存在本机服务端'} autoComplete="new-password" /></label>
        <p className="admin-muted">密钥不返回前端、不进入聊天记录。模型调用失败会明确报错，不会自动切回规则计算。</p>
      </> : <p className="admin-muted">使用规则识别与真实的本地数据计算，不调用大模型。界面和评测报告会明确标注该模式。</p>}
      <AdminActions notice={action.notice} label="模型连接操作"><button type="submit" form={formId} className="primary" disabled={!canEdit || action.busy}>保存</button><button type="button" disabled={!canEdit || action.busy || form.provider === 'mock'} onClick={() => action.run(async () => { const r = await api('/api/admin/model/test', form); action.setNotice({ text: r.message }); })}>测试</button>{resource.data?.draftPending&&<button type="button" disabled={!canEdit || action.busy} onClick={()=>action.run(async()=>{await api('/api/admin/model/activate',{confirm:true});resource.reload();action.setNotice({text:'模型连接已启用，下一次请求使用新连接。'});})}>启用</button>}{resource.data?.draftPending&&<button type="button" disabled={!canEdit || action.busy} onClick={()=>action.run(async()=>{await api('/api/admin/model/discard',{});resource.reload();action.setNotice({text:'已放弃连接草稿，正式连接不变。'});})}>放弃修改</button>}</AdminActions>
    </form>
    <section className="admin-card"><h2>业务查询与分析</h2><div className="admin-flow"><span>订单号 / 商品编码 → 业务事实查询</span><span>经营问数 → 识别 → 口径 → 查询 / 关联计算 → 依据组织</span><span>点踩 → 数据标注 → 评测用例 → 改进与回归</span></div><p className="admin-muted">订单、商品供给、问数与看板共用经营数据；固定事实查询不调用语言模型。</p></section>
  </>;
}
