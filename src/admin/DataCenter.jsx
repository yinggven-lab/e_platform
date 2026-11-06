import { NavLink, Route, Routes, Navigate } from 'react-router';
import CatalogPage from './CatalogPage.jsx';
import SemanticPage from './SemanticPage.jsx';

export default function DataCenter() {
  return <>
    <header className="admin-heading"><div><h1>数据管理</h1><p>统一查看业务数据、指标口径、业务规则和知识文档。</p></div></header>
    <nav className="admin-section-tabs" aria-label="数据分类">{[['catalog', '业务数据'], ['metrics', '指标口径'], ['rules', '业务规则'], ['knowledge', '知识文档']].map(([id, label]) =>
      <NavLink key={id} to={'/admin/data-management/' + id} className={({ isActive }) => isActive ? 'active' : undefined}>{label}</NavLink>
    )}</nav>
    <Routes>
      <Route path="catalog" element={<CatalogPage/>}/>
      <Route path="metrics" element={<SemanticPage key="metrics" section="metrics"/>}/>
      <Route path="rules" element={<SemanticPage key="rules" section="rules"/>}/>
      <Route path="knowledge" element={<SemanticPage key="knowledge" section="knowledge"/>}/>
      <Route path="*" element={<Navigate to="/admin/data-management/catalog" replace/>}/>
    </Routes>
  </>;
}
