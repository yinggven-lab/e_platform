import { useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import SkillsPage from './SkillsPage.jsx';
import ToolsPage from './ToolsPage.jsx';
import PromptModuleEditor from './PromptModuleEditor.jsx';
import { promptLocations } from './prompt-locations.js';
import PlannerPage from './PlannerPage.jsx';
import RagPage from './RagPage.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
const sections={
  skills:[[null,'单项 Skill','/skills'],['skill','Skill 共用回复模板',promptLocations.skill],['writing','共用写作规范',promptLocations.writing]],
  planner:[[null,'分流策略与试问','/planner'],['router','Router 路由',promptLocations.router],['planner','Planner 规划',promptLocations.planner]],
};
export default function ConfigCenter({page='prompts'}) {
  const [dirty,setDirty]=useState(false),[pending,setPending]=useState(null), navigate=useNavigate();
  const {pathname,search}=useLocation(), requested=new URLSearchParams(search).get('module');
  const moduleId=page==='prompts'?'answer':sections[page]?.find(([id])=>id&&id===requested)?.[0];
  function switchTab(e,to) {
    if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;
    if(pathname+search===to||(pathname===to&&!(sections[page]&&moduleId))){e.preventDefault();return;}
    if(dirty){e.preventDefault();setPending(to);}
  }
  return <>
    {page!=='planner'&&<header className={'admin-heading'+(page==='rag'?' rag-config-heading':'')}><div><h1>配置中心</h1>{page!=='rag'&&<p>管理工作台使用的工具、技能、规划策略、提示词与检索知识库。</p>}</div></header>}
    <nav className={'admin-section-tabs'+(page==='planner'?' planner-nav':'')} aria-label="配置分类">{page==='planner'&&<span className="planner-nav-label">配置中心</span>}{[['/tools','Tool'],['/skills','Skill'],['/planner','路由与规划'],['/admin/config/prompts','Prompt'],['/admin/config/rag','RAG']].map(([path,label])=>
      <NavLink key={path} to={path} onClick={e=>switchTab(e,path)} className={({isActive})=>isActive?'active':undefined}>{label}</NavLink>
    )}</nav>
    {pending&&<ConfirmDialog title="放弃未保存的修改？" confirmLabel="放弃修改并切换" onCancel={()=>setPending(null)} onConfirm={()=>{setDirty(false);navigate(pending);setPending(null);}}><p>切换后，当前草稿将不会保留。</p></ConfirmDialog>}
    {page==='planner'&&moduleId&&<header className="pl-heading"><div><h1>路由与规划</h1><p>管理问题分流与任务规划使用的提示词。</p></div></header>}
    {(page==='skills'||page==='planner'&&moduleId)&&<nav className="prompt-owner-nav" aria-label={page==='skills'?'Skill 设置':'路由与规划设置'}>
      {sections[page].map(([id,label,path])=><Link key={path} to={path} onClick={e=>switchTab(e,path)}
        aria-current={(moduleId||null)===id?'page':undefined}>{label}</Link>)}</nav>}
    {moduleId?<PromptModuleEditor key={moduleId} moduleId={moduleId} onDirtyChange={setDirty}/>:
      {tools:<ToolsPage/>,skills:<SkillsPage onDirtyChange={setDirty}/>,planner:<PlannerPage onDirtyChange={setDirty} onNavigate={switchTab}/>,rag:<RagPage onDirtyChange={setDirty}/>}[page]}
  </>;
}
