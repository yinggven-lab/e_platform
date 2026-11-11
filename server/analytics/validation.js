import { check, close } from '../ask/validation.js';
const sum = (rows, fn) => rows.reduce((n,r) => n + (fn(r) ?? 0), 0);
export function auditFinance(a) {
  const c = a.current, p = a.previous;
  const comparable = c.gross_margin != null && p.gross_margin != null;
  const excessShare=(product,period)=>((product.gross_profit??0)-(product.net_revenue??0)*p.gross_margin/100)/period.net_revenue*100;
  return [check('商品收入合计与整体收入一致', !c.sourceCount || (c.net_revenue==null ? a.groups.some(g=>g.current.sourceCount&&g.current.net_revenue==null) : close(sum(a.groups,g=>g.current.net_revenue),c.net_revenue))),
    check('毛利额与收入、成本一致', c.gross_profit == null || close(c.gross_profit,c.net_revenue-c.cost)),
    check('毛利率按净销售收入计算', c.gross_margin == null || close(c.gross_margin,c.gross_profit/c.net_revenue*100)),
    check('商品变化贡献与整体变化一致', !comparable || close(sum(a.groups,g=>g.contribution),c.gross_margin-p.gross_margin)),
    check('各商品以同一前期整体毛利率为基准分解', !comparable || a.groups.every(g=>
      close(g.contribution,excessShare(g.current,c)-excessShare(g.previous,p))&&
      close(g.contribution,(g.rateEffect??0)+(g.mixEffect??0)+(g.nonComparableEffect??0)))),
    check('价格、成本、数量分解闭合', a.groups.every(g=>g.priceEffect==null||g.costEffect==null||g.volumeEffect==null||close(g.priceEffect+g.costEffect+g.volumeEffect,g.current.gross_profit-g.previous.gross_profit)))];
}
export function auditFulfillment(a) {
  const c = a.current, p = a.previous;
  return [check('履约样本与订单去重数一致', c.total===new Set(c.orders.map(o=>o.id)).size && c.onTime+c.late.length===c.total),
    check('履约率与完成订单数一致', c.total ? close(c.rate,c.onTime/c.total*100) : c.rate===null),
    check('平均履约周期与完成样本一致', c.completed.length ? close(c.averageCycle,sum(c.completed,r=>r.days)/c.completed.length) && c.completed.every(r=>r.days>=0) : c.averageCycle===null),
    check('变化贡献合计与整体下降一致', !c.total||!p?.total||close(sum(a.attribution,g=>g.points),p.rate-c.rate)),
    check('到期异常对应实际订单行、商品、仓库和承诺时点', a.attribution.every(g=>g.failures.every(f=>g.current.some(o=>o.id===f.orderId&&o.dueAt===f.at&&o.lines.some(l=>l.id===f.orderLineId&&l.sku===f.sku))&&f.warehouseId===g.warehouseId&&f.sku===g.sku)))];
}
export function auditInventory(rows) {
  return [check('逐日供需余额闭合', rows.every(r=>r.timeline.every(t=>close(t.stock,t.opening+t.incoming-t.demand-t.excluded)))),
    check('订单缺口不超过待交需求', rows.every(r=>r.affected.every(o=>o.gap>=0&&o.gap<=o.need))),
    check('库存覆盖天数与库存、需求一致', rows.every(r=>r.coverage==null||r.daily>0&&close(r.coverage,Math.max(0,r.onHand-r.backlog)/r.daily))),
    check('风险库存数量不超过批次结存', rows.every(r=>r.risks.every(l=>l.expiryQty>=0&&l.expiryQty<=l.balance+0.000001&&l.slowQty>=0&&l.slowQty<=l.balance+0.000001))),
    check('风险日期与紧急程度一致', rows.every(r=>!r.risk||r.risk.primaryGap.quantity>0&&r.risk.severity===r.severity&&r.risk.level===(r.severity===2?'紧急':'高风险')))];
}
