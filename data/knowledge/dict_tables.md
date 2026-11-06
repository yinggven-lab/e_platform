# 数据字典
版本：semantic-v4。数据日期 2026-10-28。

## 销售与财务
fact_sales：id 主键，date 销售日期，region 区域，product_id 商品ID，qty 箱数，sales_amount_cents 含税金额分，net_revenue_cents 不含税收入分，business_cost_cents 标准成本分，financial_cost_cents 实际成本分，order_id 订单ID，shipment_id 出库单ID。
expense_entries：每条为一笔月度费用凭证，包含月份、区域、类目、费用类别及整数分金额；独立记录，不按收入比例生成。
fact_finance：月、区域、类目的汇总视图，不是可写明细表。收入来自销售记录，费用来自费用凭证，分别汇总后关联。month + region + product_line 唯一；revenue_cents 不含税收入分，expense_cents 经营费用分。不能将费用复制到每条销售行再累加。

## 库存与补货
inventory_lots：id + snapshot_date 联合唯一；product_id、warehouse_id、balance 合格且未冻结的批次余额、physical_balance 实际现存量、frozen 冻结量、expires_at 到期日。冻结量不进入可用于订单分配的库存。
inbound_plans：id + snapshot_date 联合唯一；product_id、warehouse_id、qty 确认待入库量、available_at 预计可用日。
dim_product：id 主键、name 商品名、product_line 类目。
dim_warehouse：id 主键、name 仓库名、region 所在区域。

## 关联约定
事实到维度是多对一。库存和在途各自聚合后再关联商品仓库键。跨期库存用单个快照查询，不能把多个快照相加。金额以整数分存储；计算汇总比率时先汇总分子分母。

## 共用事实
看板和问数使用同一套源记录。实际出库消耗批次库存，并产生对应销售确认和销售成本；售后折让单独关联原订单及出库单，不制造重复出库。月度费用独立记录，只在月、区域、类目粒度汇总，不复制到订单行。
customers 为虚拟客户；orders 保存订单及商品行；receipts 保存批次与已确认补货信息；shipments 关联订单、商品和来源批次；fulfillment_failures 记录分配不足的事实。取消订单不进入有效需求、逾期待发及履约率；取消前的历史快照保留当时状态。
以上明细供服务器计算使用。问数仅开放既有指标与维度，增加存储表不代表开放任意明细查询。
