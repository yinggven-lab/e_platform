import { workspacePolicy } from '../ask/policy.js';
import { outcomeReport } from './outcomes.js';

const pageSize = 20;
const statuses = new Set(['RUNNING','SUCCESS','PARTIAL','NEEDS_INPUT','DEGRADED','ERROR','HANDOFF']);
const percent = (count, total) => total ? Math.round(count / total * 1000) / 10 : null;

function dateBoundary(day, end) {
  if (!day) return null;
  const midnight = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day + 'T00:00:00Z');
  if (!midnight || !Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day) throw new Error('请选择有效的起止日期。');
  return new Date(day + (end ? 'T23:59:59.999+08:00' : 'T00:00:00+08:00')).toISOString();
}

// Read the Run once per turn, not once per sub-query. Never fetch or return
// prompt snapshots, tool outputs or answers to render the monitoring list.
export function runMonitor(store, query = {}) {
  const start = dateBoundary(query.start, false), end = dateBoundary(query.end, true);
  const page = query.page === undefined ? 1 : Number(query.page);
  if (end && start && end < start) throw new Error('结束日期不能早于开始日期。');
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new Error('页码无效。');
  const status=query.status||'';
  if(status&&status!=='pending-support'&&!statuses.has(status))throw new Error('运行结果筛选无效。');

  const filters = ["r.kind='agent_runs'", "json_extract(r.body,'$.policyVersion')=?", "json_extract(r.body,'$.archivedAt') IS NULL", "COALESCE(json_extract(r.body,'$.source'),'')!='evaluation'"];
  const params = [workspacePolicy(store).version];
  if (start) { filters.push("json_extract(r.body,'$.createdAt')>=?"); params.push(start); }
  if (end) { filters.push("json_extract(r.body,'$.createdAt')<=?"); params.push(end); }
  const where = filters.join(' AND ');
  const sql=store.db.prepare(`SELECT
    COALESCE(sum(json_extract(r.body,'$.sqlCounts.ok')),0) ok,
    COALESCE(sum(json_extract(r.body,'$.sqlCounts.failed')),0) failed
    FROM records r WHERE ${where} AND json_extract(r.body,'$.sqlCounts') IS NOT NULL`).get(...params);
  const {cases:_cases,caseCount:_caseCount,...observed}=outcomeReport(store,{start,end,policyVersion:params[0]});
  const rows = store.db.prepare(`
    SELECT r.id, json_extract(r.body,'$.question') question,
      COALESCE(json_extract(r.body,'$.workspace'),'local') workspace,
      json_extract(r.body,'$.status') status, json_extract(r.body,'$.createdAt') createdAt,
      json_extract(r.body,'$.durationMs') durationMs,
      COALESCE(json_extract(r.body,'$.riskResult.level'),json_extract(r.body,'$.plan.risk.level'),'unknown') riskLevel,
      json_extract(r.body,'$.handoff.at') handoff, json_extract(r.body,'$.handoff.previousStatus') previousStatus,
      json_extract(r.body,'$.supportRequest.kind') supportKind
    FROM records r WHERE ${where} ORDER BY createdAt DESC, r.rowid DESC`).all(...params);
  const summary = {total:rows.length, finished:0, successes:0, handoffs:0, timed:0};
  const levels = new Map();
  let elapsed = 0;
  for (const row of rows) {
    levels.set(row.riskLevel, (levels.get(row.riskLevel) || 0) + 1);
    if (row.status === 'RUNNING') continue;
    summary.finished++;
    if ((row.previousStatus || row.status) === 'SUCCESS') summary.successes++;
    if (row.handoff) summary.handoffs++;
    if (Number.isFinite(row.durationMs)) { summary.timed++; elapsed += row.durationMs; }
  }
  const failures = store.db.prepare(`
    SELECT r.id runId, json_extract(step.value,'$.type') type, json_extract(step.value,'$.name') name
    FROM records r, json_each(r.body,'$.steps') step
    WHERE ${where} AND json_extract(step.value,'$.status') IN ('ERROR','BLOCKED')
    ORDER BY json_extract(r.body,'$.createdAt') DESC, r.rowid DESC`).all(...params);
  const groups = new Map();
  for (const failure of failures) {
    const key = JSON.stringify([failure.type, failure.name]);
    if (!groups.has(key)) groups.set(key, {...failure, count:0});
    groups.get(key).count++;
  }
  const offset = (page - 1) * pageSize;
  const filtered=status==='pending-support'?rows.filter(row=>row.supportKind&&!row.handoff):status?rows.filter(row=>row.status===status):rows;
  return {
    observed:{...observed,sql:{count:sql.ok,total:sql.ok+sql.failed,percent:percent(sql.ok,sql.ok+sql.failed)}},
    summary:{...summary, successRate:percent(summary.successes, summary.finished),
      handoffRate:percent(summary.handoffs, summary.finished), avgDurationMs:summary.timed ? Math.round(elapsed / summary.timed) : null},
    riskDistribution:[...levels].map(([level,count])=>({level,count})),
    failedSteps:[...groups.values()].sort((a,b)=>b.count-a.count),
    runs:filtered.slice(offset, offset+pageSize).map(({previousStatus:_previousStatus,...row})=>({...row,handoff:Boolean(row.handoff)})),
    total:filtered.length,page, pageSize,
  };
}
