import { Route, Routes, Navigate, NavLink, Outlet } from 'react-router';
import AdminLayout from './AdminLayout.jsx';
import ModelPage from './ModelPage.jsx';
import ConfigCenter from './ConfigCenter.jsx';
import DataCenter from './DataCenter.jsx';
import EvalPage from './EvalPage.jsx';
import CaseLibraryPage from './CaseLibraryPage.jsx';
import PipelinePage from './PipelinePage.jsx';
import RunsPage from '../agent/RunsPage.jsx';
import OpsPage from '../ops/OpsPage.jsx';
import './admin.css';

export default function Admin() {
  return <AdminLayout><Routes>
    <Route path="/ops" element={<OpsPage/>}/>
    <Route path="/admin/pipeline" element={<PipelinePage/>}/>
    <Route path="/admin/config/prompts" element={<ConfigCenter/>}/>
    <Route path="/admin/config/rag" element={<ConfigCenter page="rag"/>}/>
    <Route path="/skills" element={<ConfigCenter page="skills"/>}/>
    <Route path="/tools" element={<ConfigCenter page="tools"/>}/>
    <Route path="/planner" element={<ConfigCenter page="planner"/>}/>
    <Route path="/admin/data-management/*" element={<DataCenter/>}/>
    <Route path="/admin/evals" element={<EvalCenter/>}>
      <Route index element={<EvalPage/>}/>
      <Route path="records" element={<EvalPage records/>}/>
      <Route path="cases" element={<CaseLibraryPage/>}/>
      <Route path="reports" element={<EvalPage readOnly/>}/>
    </Route>
    <Route path="/admin/model" element={<ModelPage/>}/>
    <Route path="/runs" element={<RunsPage/>}/>
    <Route path="/runs/:id" element={<RunsPage/>}/>
    <Route path="*" element={<Navigate to="/ops" replace/>}/>
  </Routes></AdminLayout>;
}
function EvalCenter(){
  return <><header className="admin-heading ev-center-heading"><div><h1>评测中心</h1><p>查看真实对话和测试用例的回答质量。</p></div></header>
    <nav className="ops-nav" aria-label="评测中心栏目">{[['','版本质量'],['cases','评测集'],['records','问答记录'],['reports','评测报告']].map(([path,title])=>
      <NavLink key={title} end to={'/admin/evals'+(path?'/'+path:'')}>{title}</NavLink>)}</nav><Outlet/></>;
}
export function Notice({ value }) { return value && <div className={'admin-notice' + (value.error ? ' error' : '')} role={value.error ? 'alert' : 'status'}>{value.text}</div>; }
export function LoadError({ error, reload }) { return <div className="admin-empty" role="alert">{error}<button onClick={reload}>刷新</button></div>; }
