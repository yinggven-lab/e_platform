import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import SkillsPage from './SkillsPage.jsx';
import ToolsPage from './ToolsPage.jsx';
import PromptPage from './PromptPage.jsx';
import PlannerPage from './PlannerPage.jsx';
export default function ConfigCenter({page='prompts'}) {
  const [dirty,setDirty]=useState(false),[pending,setPending]=useState(null), navigate=useNavigate();
  function switchTab(e,to) { if(dirty){e.preventDefault();setPending(to);} }
  return <>
    <header className="admin-heading"><div><h1>配置中心</h1><p>管理 Tool、Skill、Planner 和 Prompt，统一配置工作台实际使用的能力与指令。</p></div></header>
    <nav className="admin-section-tabs" aria-label="配置分类">{[['/tools','Tool'],['/skills','Skill'],['/planner','Planner'],['/admin/config/prompts','Prompt']].map(([path,label])=>
      <NavLink key={path} to={path} onClick={e=>switchTab(e,path)} className={({isActive})=>isActive?'active':undefined}>{label}</NavLink>
    )}</nav>
    {pending&&<div className="admin-notice error" role="alert">当前有未保存修改。<button onClick={()=>{setDirty(false);navigate(pending);setPending(null);}}>放弃修改并切换</button><button onClick={()=>setPending(null)}>继续编辑</button></div>}
    {{tools:<ToolsPage/>,skills:<SkillsPage onDirtyChange={setDirty}/>,planner:<PlannerPage onDirtyChange={setDirty}/>,prompts:<PromptPage onDirtyChange={setDirty}/>}[page]}
  </>;
}
