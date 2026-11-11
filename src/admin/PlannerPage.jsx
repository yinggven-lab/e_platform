import { Fragment, useId, useState } from 'react';
import { Link } from 'react-router';
import {
  ArrowRight, ArrowUpRight, BookOpenText, Boxes, ChartNoAxesCombined, ChevronDown,
  Cpu, FileText, GitBranch, History, ListChecks, LockKeyhole, ScanLine, SlidersHorizontal,
} from 'lucide-react';
import { api, dateText, useAction, useResource } from './api.js';
import { AdminActions } from './AdminLayout.jsx';
import { LoadError } from './Admin.jsx';
import PlannerPreview from './PlannerPreview.jsx';
import { promptLocations } from './prompt-locations.js';
import './planner.css';

const accessKeys = ['allowedSkills', 'allowedTools', 'mandatoryCapabilities'];
const accessFields = config => Object.fromEntries(accessKeys.map(key => [key, config[key]]));
const sameAccess = (a, b) => accessKeys.every(key =>
  a[key].length === b[key].length && a[key].every(id => b[key].includes(id)));
const versionLabel = version => version === 'initial' ? '初始版本' : version.slice(0, 8);

function RoutingCard({ data, onNavigate }) {
  const [template, setTemplate] = useState(null);
  const bodyId = useId();
  const routes = [
    [ScanLine, '查订单或发货进度', '订单查询', 'direct'],
    [Boxes, '查商品库存、占用和在途', '商品供给', 'fixed'],
    [ChartNoAxesCombined, '按范围查经营指标或明细', '指标查询', 'fixed'],
    [BookOpenText, '咨询规则或指标口径', '固定规则问答', 'fixed'],
    [GitBranch, '复合问题、归因分析', 'Planner 拆解', 'planned'],
  ];
  const prompt = template === 'router' ? data.routerPrompt : data.prompt;
  return <section className="pl-card" aria-labelledby="pl-routing-title">
    <div className="pl-card-heading">
      <h2 id="pl-routing-title"><GitBranch/>分流策略</h2>
    </div>
    <p className="pl-lead">单号可直接查单。自然语言由 Router 分流，补条件和选候选项都回到原任务。</p>
    <ul className="pl-routes">{routes.map(([Icon, label, target, tone]) =>
      <li key={target}>
        <span className={'pl-route-icon '+tone}><Icon size={18}/></span>
        <strong className="pl-route-copy">{label}</strong>
        <span className={'pl-destination '+tone}><ArrowRight size={13}/>{target}</span>
      </li>)}</ul>
    <div className="pl-templates">
      <div className="pl-subhead"><h3>提示词</h3><span className="pl-quiet">生效版本 {data.prompt.version}</span></div>
      <div className="pl-template-links">{[['router','Router','分流'],['planner','Planner','规划']].map(([id, name, role]) => {
        const url = promptLocations[id];
        return <Fragment key={id}><div className="pl-template-link">
          <Link to={url} onClick={e=>onNavigate(e,url)} aria-label={'编辑 '+name+' '+role+'提示词'}><FileText size={15}/>编辑 {name}<ArrowUpRight size={13}/></Link>
          <button type="button" aria-expanded={template===id} aria-controls={bodyId+id} aria-label={(template===id?'收起 ':'查看 ')+name+' 提示词正文'} onClick={()=>setTemplate(template===id?null:id)}>{template===id?'收起':'查看'}</button>
        </div>
        {template===id&&<div className="pl-template-body" id={bodyId+id}><strong>{name} {role}提示词</strong>
          <div className="io-pair"><div><h4>System Prompt</h4><pre>{prompt.systemPrompt}</pre></div>
          <div><h4>User Prompt</h4><pre>{prompt.userPrompt || '无附加指令'}</pre></div></div>
        </div>}</Fragment>;
      })}</div>
    </div>
  </section>;
}

function AccessEditor({ data, draft, onToggle, disabled }) {
  const [kind, setKind] = useState('skills');
  const list = data[kind], field = kind === 'skills' ? 'allowedSkills' : 'allowedTools';
  return <>
    <p className="pl-help">“允许”表示计划可以调用；“必需”表示每个计划都要包含。回复风险检查始终必需。</p>
    <div className="pl-segment" role="group" aria-label="能力类型">{[['skills','技能'],['tools','工具']].map(([id,label])=>
      <button key={id} type="button" aria-pressed={kind===id} onClick={()=>setKind(id)}>{label}</button>)}</div>
    <table className="pl-access"><thead><tr><th scope="col">能力名称</th><th scope="col">允许</th><th scope="col">必需</th></tr></thead>
      <tbody>{list.map(c=>{
        const allowed=draft[field].includes(c.id), required=draft.mandatoryCapabilities.includes(c.id);
        const locked=c.id==='risk-check', unavailable=!c.enabled||c.availability&&!c.availability.loadable;
        return <tr key={c.id}><th scope="row">{c.name}
          {locked?<small><LockKeyhole size={11}/>始终必需</small>:unavailable&&<small>{c.enabled?'依赖未就绪':'已停用'}</small>}
        </th><td><input type="checkbox" aria-label={'允许'+c.name} checked={allowed} disabled={disabled||locked||required||unavailable&&!allowed} onChange={e=>onToggle(field,c.id,e.target.checked)}/></td>
        <td><input type="checkbox" aria-label={'必需'+c.name} checked={required} disabled={disabled||locked||!allowed&&!required} onChange={e=>onToggle('mandatoryCapabilities',c.id,e.target.checked)}/></td></tr>;
      })}</tbody></table>
  </>;
}

function Disclosure({ icon: Icon, title, description, children, open, onToggle, action }) {
  const id=useId();
  return <div className="pl-disclosure">
    <button type="button" className="pl-disclosure-toggle" onClick={onToggle} aria-expanded={open} aria-controls={id}>
      <Icon size={17}/><span><strong>{title}</strong><small>{description}</small></span>
      {(open||action)&&<span className="pl-collapse">{open?'收起':action}</span>}<ChevronDown className="pl-chevron" size={15}/>
    </button>
    {open&&<div id={id} className="pl-disclosure-body">{children}</div>}
  </div>;
}

function ConfigCard({ data, draft, dirty, onToggle, discard, onSaved, saved }) {
  const [section,setSection]=useState(null), [note,setNote]=useState(''), [issues,setIssues]=useState([]);
  const action=useAction(), formId=useId();
  const count=(field)=>draft[field].length;
  const panel=id=>({open:section===id,onToggle:()=>setSection(section===id?null:id)});
  function edit(field,id,value) { onToggle(field,id,value); setIssues([]); action.setNotice(null); }
  async function save(e) {
    e.preventDefault();
    if (!dirty||!note.trim()||action.busy) return;
    await action.run(async()=>{
      try { const value=await api('/api/planner',{...accessFields(draft),changeNote:note.trim(),expectedVersion:data.configuration.version}); onSaved(value); }
      catch(err){ setIssues(err.details||[]); throw err; }
    });
  }
  return <section className="pl-card" aria-labelledby="pl-config-title">
    <div className="pl-card-heading"><h2 id="pl-config-title"><SlidersHorizontal/>执行配置</h2>
      {dirty&&<span className="pl-state draft">未保存修改</span>}</div>
    {saved&&<p className="pl-success" role="status">配置已保存，新请求将使用版本 {versionLabel(saved.version)}。</p>}
    <div className="pl-settings">
      <Disclosure icon={Boxes} title="技能与工具权限" action="调整" description={count('allowedSkills')+' 项技能 · '+count('allowedTools')+' 项工具 · '+count('mandatoryCapabilities')+' 项必需'} {...panel('access')}>
        <form id={formId} onSubmit={save}>
          <AccessEditor data={data} draft={draft} onToggle={edit} disabled={action.busy}/>
          {dirty&&<div className="pl-save"><label>变更说明<input value={note} onChange={e=>setNote(e.target.value)} placeholder="记录这次权限调整的原因" maxLength={300} required disabled={action.busy}/></label>
            {issues.length>0&&<ul className="pl-errors">{issues.map((issue,i)=><li key={i}>{issue.message}</li>)}</ul>}
            <AdminActions label="执行权限操作" notice={action.notice}>
              <button type="submit" form={formId} className="primary" disabled={action.busy||!note.trim()}>{action.busy?'正在保存…':'保存权限配置'}</button>
              <button type="button" disabled={action.busy} onClick={()=>{discard();setNote('');setIssues([]);action.setNotice(null);}}>放弃修改</button>
              <span className="pl-save-hint">{note.trim()?'保存后，新请求使用这组权限。':'请先在权限表下填写变更说明。'}</span>
            </AdminActions>
          </div>}
        </form>
      </Disclosure>
      <Disclosure icon={ListChecks} title="已开放的业务操作" description={'生效配置下可规划 '+data.operations.length+' 项操作'} {...panel('operations')}>
        {data.operations.length?<ul className="pl-operation-list">{data.operations.map(o=><li key={o.id}><p>{o.description}</p><code>{o.id}</code></li>)}</ul>:<p>当前没有已开放的业务操作。</p>}
      </Disclosure>
      <Disclosure icon={History} title="配置版本" description={'当前 '+versionLabel(data.configuration.version)+(data.configuration.createdAt?' · '+dateText(data.configuration.createdAt).split(' ')[0]:'')} {...panel('versions')}>
        <p className="pl-help">规划契约 {data.planningContractVersion} · Planner 温度 {data.model.temperature} · 最大输出 {data.model.maxTokens.toLocaleString()} tokens</p>
        {data.versions.length?data.versions.map(v=><details key={v.version} className="pl-history"><summary>{versionLabel(v.version)} · {v.changeNote}</summary>
          <p>{dateText(v.createdAt)} · {v.version}</p><pre>{JSON.stringify(accessFields(v),null,2)}</pre></details>):<p>尚无保存记录。</p>}
      </Disclosure>
    </div>
  </section>;
}

function Workspace({ data, onDirtyChange, onNavigate, onSaved, saved, question, setQuestion, pane, setPane }) {
  const [edits,setEdits]=useState(null);
  const active=data.configuration, draft=edits||active, dirty=!!edits;
  function toggle(field,id,checked) {
    const next={...accessFields(draft),[field]:checked?[...draft[field],id]:draft[field].filter(item=>item!==id)};
    const changed=!sameAccess(next,active);
    setEdits(changed?next:null); onDirtyChange(changed);
  }
  return <div className="pl-page">
    <header className="pl-heading"><div><h1>路由与规划</h1><p>管理问题的处理方式，试问并查看执行计划。</p></div>
      <span className="pl-model"><Cpu size={15}/>{data.model.provider==='mock'?'离线模拟':data.model.model||'已配置模型'}</span>
    </header>
    <div className="pl-mobile-switch pl-segment" role="group" aria-label="当前工作区">
      <button type="button" onClick={()=>setPane('preview')} aria-pressed={pane==='preview'}>试问预览</button>
      <button type="button" onClick={()=>setPane('config')} aria-pressed={pane==='config'}>策略配置{dirty?' · 有修改':''}</button>
    </div>
    <div className="pl-columns" data-pane={pane}>
      <div className="pl-config-column">
        <RoutingCard data={data} onNavigate={onNavigate}/>
        <ConfigCard data={data} draft={draft} dirty={dirty} onToggle={toggle} discard={()=>{setEdits(null);onDirtyChange(false);}} onSaved={onSaved} saved={saved}/>
      </div>
      <PlannerPreview key={JSON.stringify(accessFields(draft))} data={data} draft={draft} dirty={dirty} question={question} setQuestion={setQuestion}/>
    </div>
  </div>;
}

export default function PlannerPage({ onDirtyChange, onNavigate }) {
  const resource=useResource('/api/planner'), [saved,setSaved]=useState(null);
  const [question,setQuestion]=useState('上个月华东的销售额是多少？'), [pane,setPane]=useState('preview');
  if(resource.error)return <LoadError error={resource.error} reload={resource.reload}/>;
  if(!resource.data)return <p role="status">正在读取路由与规划配置…</p>;
  return <Workspace key={resource.data.configuration.version+resource.data.prompt.version} data={resource.data} question={question} setQuestion={setQuestion} pane={pane} setPane={setPane}
    onNavigate={onNavigate} saved={saved} onDirtyChange={value=>{onDirtyChange(value);if(value)setSaved(null);}}
    onSaved={value=>{onDirtyChange(false);setSaved(value);resource.reload();}}/>;
}
