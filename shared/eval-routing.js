// The expected destination is annotated independently of the runtime decision.
export const routeLabels = Object.freeze({
  order:'订单查询', supply:'商品供给', metric:'指标查询', rule:'规则咨询',
  planner:'Planner · 拆解与分析', system:'系统处理',
});

export const actionNames=Object.freeze({
  compare:'前期比较',drivers:'原因分析',breakdown:'分组明细',related:'关联查询',
  exceptions:'异常明细',coverage:'覆盖天数',risk:'风险查询',recovery:'补货恢复',
});
