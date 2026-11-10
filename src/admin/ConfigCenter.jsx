import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import SkillsPage from './SkillsPage.jsx';
import ToolsPage from './ToolsPage.jsx';
import PromptPage from './PromptPage.jsx';
import PlannerPage from './PlannerPage.jsx';
import RagPage from './RagPage.jsx';
export default function ConfigCenter({page='prompts'}) {
  const [dirty,setDirty]=useState(false),[pending,setPending]=useState(null), navigate=useNavigate();
  function switchTab(e,to) { if(dirty){e.preventDefault();setPending(to);} }
  return <>
    <header className={'admin-heading'+(page==='rag'?' rag-config-heading':'')}><div><h1>配置中心</h1>{page!=='rag'&&<p>管理工作台使用的工具、技能、规划策略、提示词与检索知识库。</p>}</div></header>
    <nav className="admin-section-tabs" aria-label="配置分类">{[['/tools','Tool'],['/skills','Skill'],['/planner','Planner'],['/admin/config/prompts','Prompt'],['/admin/config/rag','RAG']].map(([path,label])=>
      <NavLink key={path} to={path} onClick={e=>switchTab(e,path)} className={({isActive})=>isActive?'active':undefined}>{label}</NavLink>
    )}</nav>
    {pending&&<div className="admin-notice error" role="alert">当前有未保存修改。<button onClick={()=>{setDirty(false);navigate(pending);setPending(null);}}>放弃修改并切换</button><button onClick={()=>setPending(null)}>继续编辑</button></div>}
    {{tools:<ToolsPage/>,skills:<SkillsPage onDirtyChange={setDirty}/>,planner:<PlannerPage onDirtyChange={setDirty}/>,prompts:<PromptPage onDirtyChange={setDirty}/>,rag:<RagPage onDirtyChange={setDirty}/>}[page]}
  </>;
}
