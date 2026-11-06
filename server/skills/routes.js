import { listSkills, loadSkill, skillAvailability, skillRegistry, SkillError } from './registry.js';
import { listTools } from '../tools/index.js';

export function registerSkillRoutes(app, { store, registry = skillRegistry }) {
  const route = fn => (req, res) => {
    try { res.json(fn(req)); }
    catch (e) { res.status(e instanceof SkillError ? e.status : 500).json({ error: e instanceof SkillError ? e.message : 'Skill 操作未完成，请重试。', code: e instanceof SkillError ? e.code : 'REGISTRY_UNAVAILABLE', details: e instanceof SkillError ? e.details : [] }); }
  };
  app.get('/api/skills', route(() => ({
    skills: listSkills({ registry, store }),
    tools: listTools(store).map(({ id, name, description, enabled }) => ({ id, name, description, enabled })),
    integration: { automaticRouting: true, message: '经营对话已接入 Planner：固定查询走工作流，复杂问题按需加载可用 Skill，发布前统一检查风险。' },
  })));
  app.get('/api/skills/:id/versions',route(req=>({versions:registry.versions(req.params.id)})));
  app.get('/api/skills/:id/versions/:revision',route(req=>registry.versionDetail(req.params.id,req.params.revision)));
  app.get('/api/skills/:id', route(req => { const skill = registry.get(req.params.id); return { ...skill, availability: skillAvailability(skill, store) }; }));
  app.post('/api/skills/:id/config', route(req => {
    const { before, after } = registry.update(req.params.id, req.body);
    let warning=null;
    try{store.audit('更新 Skill 文件', { id: after.id, before, after, changeNote:req.body.changeNote });}
    catch{warning='文件与版本快照已保存，但通用审计写入失败，请检查运行数据库。';}
    return { ...after, availability: skillAvailability(after, store), warning };
  }));
  app.post('/api/skills/:id/load', route(req => {
    if (!req.body || Object.keys(req.body).some(k => k !== 'expectedRevision') || typeof req.body.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.expectedRevision)) throw new SkillError('INVALID_INPUT', '请提供当前文件的 expectedRevision。');
    const loaded = loadSkill(req.params.id, { registry, store, expectedRevision: req.body.expectedRevision });
    return { loaded: true, executed: false, ...loaded };
  }));
}
