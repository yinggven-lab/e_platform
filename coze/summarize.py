import json
import math
from datetime import datetime, timezone, timedelta

# 问题分类：影响范围与输出资格由契约确定，诊断文本不直接决定回复。
ISSUE_POLICY = {
 'ORDER_NOT_FOUND': (['query_result'], True, None),
 'SKU_NOT_FOUND': (['supply'], True, None),
 'NO_ALLOWED_WAREHOUSE': (['supply'], True, None),
 'SKU_NOT_IN_ORDER': (['object_relation'], True, None),
 'SHIPMENT_STATUS_UNKNOWN': (['shipment_progress'], False, '具体履约阶段暂未确认。'),
 'SHIPMENT_QTY_STATUS_CONFLICT': (['dispatch','shipment_progress'], True, '阶段记录与出库数量不一致，相关发货进度暂不能确认。'),
 'ORDER_QTY_INVALID': (['quantities','dispatch'], True, '数量记录不一致，相关履约数量与进度暂不能确认。'),
 'ORDER_STATUS_CONFLICT': (['order_state'], True, None),
 'SHIPMENT_RULE_CONFLICT': (['shipment_rule'], True, None),
 'ALLOCATION_TIME_CONFLICT': (['allocation_sla'], True, '分配成功时间记录不一致，无法判断分配后发货时效。'),
 'ALLOCATION_TIME_UNKNOWN': (['allocation_sla'], True, '分配成功时间暂未确认，无法判断分配后发货时效。'),
 'ALLOCATION_TIME_INVALID': (['allocation_sla'], True, '分配成功时间尚不能用于判断发货时效。'),
 'ALLOCATION_STAGE_CONFLICT': (['allocation','allocation_sla'], True, None),
 'SHIPPING_TIMELINE_INVALID': (['timeline'], True, None),
 'WAREHOUSE_UNKNOWN': (['local_supply'], True, None),
 'LOCAL_SUPPLY_NOT_FOUND': (['local_supply'], True, None),
 'ORDER_EXCEPTION': (['business'], True, None),
 'SUPPLY_QTY_INVALID': (['supply'], True, None),
 'SUPPLY_TIME_UNKNOWN': (['supply_time'], True, None),
 'SUPPLY_TIME_INVALID': (['supply_time'], True, None),
}

def dump_data(value):
 def clean(item):
  if isinstance(item, float) and not math.isfinite(item):
   return None
  if isinstance(item, dict):
   return {key:clean(val) for key,val in item.items()}
  if isinstance(item, list):
   return [clean(val) for val in item]
  return item
 return json.dumps(clean(value), ensure_ascii=False, allow_nan=False)

def normalize_order_time(value):
 # 数据表使用月/日/两位年，内部统一为带东八区偏移的 ISO 时间。
 if not isinstance(value, str) or not value.strip():
  return value
 text = value.strip()
 try:
  parsed = datetime.strptime(text, '%m/%d/%y %H:%M') if '/' in text else datetime.fromisoformat(text.replace('Z', '+00:00'))
  cn_tz = timezone(timedelta(hours=8))
  parsed = parsed.replace(tzinfo=cn_tz) if parsed.tzinfo is None else parsed.astimezone(cn_tz)
  return parsed.isoformat()
 except ValueError:
  # 保留无法解析的原值，让既有校验标记无效，不能改造成正常时效。
  return value

async def main(args):
 p = args.params
 raw_request = p.get('request_json') or ''
 if not raw_request:
  raise ValueError('request_json 为空')
 request = json.loads(raw_request)
 order_rows = p.get('order_rows')
 direct_rows = p.get('direct_rows')
 shortage_rows = p.get('shortage_rows')
 if (
  not isinstance(order_rows, list)
  or not isinstance(direct_rows, list)
  or not isinstance(shortage_rows, list)
 ):
  raise ValueError('查询结果必须是数组')
 cn_tz = timezone(timedelta(hours=8))
 now = datetime.now(cn_tz)
 requested_orders = []
 for x in request.get('order_nos', []):
  if isinstance(x, str) and x and x not in requested_orders:
   requested_orders.append(x)
 requested_skus = []
 for item in request.get('products', []):
  if not isinstance(item, dict):
   continue
  sku = item.get('sku_code')
  if isinstance(sku, str) and sku and sku not in requested_skus:
   requested_skus.append(sku)
 product_map = {}
 for row in direct_rows + shortage_rows:
  if not isinstance(row, dict):
   continue
  sku = row.get('sku_code')
  warehouse = row.get('warehouse_code') or ''
  if not sku:
   continue
  key = (str(sku), str(warehouse))
  if key not in product_map:
   product_map[key] = dict(row)
 product_by_sku = {}
 for row in product_map.values():
  sku = row.get('sku_code')
  if sku:
   product_by_sku.setdefault(sku, []).append(row)
 order_by_no = {}
 for row in order_rows:
  if not isinstance(row, dict):
   continue
  order_no = row.get('order_no')
  if order_no:
   normalized = dict(row)
   for field in ('order_at', 'allocated_at', 'shipped_at', 'delivered_at', 'delivery_due_at'):
    normalized[field] = normalize_order_time(row.get(field))
   order_by_no.setdefault(order_no, []).append(normalized)
 orders = []
 products = []
 relations = []
 issues = []
 status_terms = []
 chase_orders = []
 def add_issue(issue_type, message, **extra):
  affected, blocking, _ = ISSUE_POLICY.get(issue_type, (['business'], True, None))
  item = {'type': issue_type, 'message': message, 'affected_facts': affected,
          'blocks_customer_reply': blocking}
  item.update(extra)
  issues.append(item)
 for order_no in requested_orders:
  rows = order_by_no.get(order_no, [])
  if not rows:
   orders.append({
    'order_no': order_no,
    'query_status': 'NOT_FOUND',
   })
   add_issue(
    'ORDER_NOT_FOUND',
    f'未查询到订单 {order_no}。',
    order_no=order_no,
   )
   continue
  order_statuses = []
  shipment_rules = []
  ordered_times = []
  allocation_times = []
  allocation_missing_lines = False
  for row in rows:
   if not row.get('allocated_at'):
    allocation_missing_lines = True
   for field, target in (
    ('order_status', order_statuses),
    ('shipment_rule', shipment_rules),
    ('order_at', ordered_times),
    ('allocated_at', allocation_times),
   ):
    value = row.get(field)
    if value and value not in target:
     target.append(value)
  order_status = (
   order_statuses[0]
   if len(order_statuses) == 1
   else 'UNKNOWN'
  )
  shipment_rule = (
   shipment_rules[0]
   if len(shipment_rules) == 1
   else 'UNKNOWN'
  )
  if len(order_statuses) > 1:
   add_issue(
    'ORDER_STATUS_CONFLICT',
    f'订单 {order_no} 查询到多个不同的订单状态，当前无法确认准确状态。',
    order_no=order_no,
   )
  if len(shipment_rules) > 1:
   add_issue(
    'SHIPMENT_RULE_CONFLICT',
    f'订单 {order_no} 查询到多个不同的发货规则，当前无法确认准确发货方式。',
    order_no=order_no,
   )
  if len(allocation_times) > 1 or (allocation_times and allocation_missing_lines):
   add_issue('ALLOCATION_TIME_CONFLICT',
    f'订单 {order_no} 的分配完成时间在不同行之间不一致，暂时无法判定分配后24小时发货时限。', order_no=order_no)
  allocation_at = allocation_times[0] if len(allocation_times) == 1 and not allocation_missing_lines else None
  lines = []
  shortage_lines = []
  stage_valid = True
  stage_conflict = False
  quantity_valid = True
  all_remaining_reserved = True
  has_unshipped = False
  has_any_shipped = False
  total_shortage = 0
  for row in rows:
   sku = row.get('sku_code')
   try:
    q = float(row.get('ordered_qty'))
    reserved = float(row.get('reserved_qty'))
    shipped = float(row.get('shipped_qty'))
    shortage = float(row.get('shortage_qty'))
    valid = (
     all(math.isfinite(x) for x in (q, reserved, shipped, shortage))
     and not any(isinstance(row.get(k), bool) for k in ('ordered_qty','reserved_qty','shipped_qty','shortage_qty'))
     and q >= 0
     and reserved >= 0
     and shipped >= 0
     and shortage >= 0
     and reserved + shipped <= q
    )
   except Exception:
    q = reserved = shipped = shortage = None
    valid = False
   if valid:
    remaining = q - shipped
    unreserved = q - shipped - reserved
    if remaining > 0:
     has_unshipped = True
    if shipped > 0:
     has_any_shipped = True
    if unreserved > 0:
     all_remaining_reserved = False
    if shortage > 0:
     total_shortage += shortage
    if remaining.is_integer():
     remaining = int(remaining)
    if unreserved.is_integer():
     unreserved = int(unreserved)
    if shortage.is_integer():
     shortage = int(shortage)
   else:
    quantity_valid = False
    all_remaining_reserved = False
    remaining = None
    unreserved = None
    add_issue(
     'ORDER_QTY_INVALID',
     f"订单 {order_no} 商品 {sku or '未知'} 的数量记录存在异常，当前无法准确判断该商品的履约情况。",
     order_no=order_no,
     line_no=row.get('line_no'),
     sku_code=sku,
    )
   line_fact = {
    'line_no': row.get('line_no'),
    'sku_code': sku,
    'product_name': row.get('product_name'),
    'unit_name': row.get('unit_name'),
    'ordered_qty': row.get('ordered_qty'),
    'reserved_qty': row.get('reserved_qty'),
    'shipped_qty': row.get('shipped_qty'),
    'shortage_qty': row.get('shortage_qty'),
    'remaining_qty': remaining,
    'unreserved_qty': unreserved,
    'warehouse_code': row.get('warehouse_code'),
    'shipment_status': row.get('shipment_status'),
    'allocated_at': row.get('allocated_at'),
    'delivery_due_at': row.get('delivery_due_at'),
    'shipped_at': row.get('shipped_at'),
    'delivered_at': row.get('delivered_at'),
    'exception_note': row.get('exception_note'),
   }
   lines.append(line_fact)
   raw_stage = row.get('shipment_status')
   stage = raw_stage.strip() if isinstance(raw_stage, str) else ''
   allowed_stages = {'ORDERED', 'ALLOCATED', 'PREPARING', 'PARTIALLY_SHIPPED', 'SHIPPED', 'SIGNED'}
   if stage not in allowed_stages:
    line_fact['shipment_status'] = None
    stage_valid = False
    add_issue('SHIPMENT_STATUS_UNKNOWN', f'订单 {order_no} 商品 {sku} 的发货进度状态无法识别。',
     order_no=order_no, sku_code=sku, received_value=raw_stage)
   else:
    line_fact['shipment_status'] = stage
   if stage in allowed_stages and valid:
    wrong_qty = (
     (shipped > 0 and stage not in {'PARTIALLY_SHIPPED', 'SHIPPED', 'SIGNED'}) or
     (shipped == 0 and stage in {'PARTIALLY_SHIPPED', 'SHIPPED', 'SIGNED'}) or
     (stage == 'SHIPPED' and shipped != q) or
     (stage == 'SIGNED' and (shipped != q or not row.get('delivered_at'))) or
     (stage == 'PARTIALLY_SHIPPED' and not (0 < shipped < q))
    )
    if wrong_qty:
     stage_valid = False
     stage_conflict = True
     add_issue('SHIPMENT_QTY_STATUS_CONFLICT',
      f'订单 {order_no} 商品 {sku} 的发货阶段与实际出库数量不一致，无法确认该行进度。',
      order_no=order_no, sku_code=sku)
   if row.get('exception_note'):
    add_issue(
     'ORDER_EXCEPTION',
     f"订单 {order_no} 商品 {sku or '未知'}：{str(row.get('exception_note'))}",
     order_no=order_no,
     sku_code=sku,
    )
   if valid and shortage > 0:
    warehouse_code = row.get('warehouse_code')
    sku_rows = product_by_sku.get(sku, [])
    local_supply = None
    production_context = []
    for supply in sku_rows:
     if (
      warehouse_code
      and supply.get('warehouse_code') == warehouse_code
     ):
      local_supply = supply
     # 只有上海/佛山的在产数据可作为其他仓供给补充；本仓供给由 local_supply 承载。
     try:
      active_production = float(supply.get('planned_qty') or 0) > 0
     except (TypeError, ValueError):
      active_production = False
     if active_production and supply.get('warehouse_code') in ('SH', 'FS'):
      production_context.append(supply)
    if not warehouse_code:
     add_issue(
      'WAREHOUSE_UNKNOWN',
      f'订单 {order_no} 商品 {sku} 暂时查不到发货仓，因此无法继续查看对应仓库的库存和补货情况。',
      order_no=order_no,
      sku_code=sku,
     )
    elif sku_rows and local_supply is None:
     add_issue(
      'LOCAL_SUPPLY_NOT_FOUND',
      f'订单 {order_no} 的发货仓为 {warehouse_code}，但未查询到商品 {sku} 在该仓的库存和补货信息。',
      order_no=order_no,
      sku_code=sku,
      warehouse_code=warehouse_code,
     )
    shortage_lines.append({
     'sku_code': sku,
     'product_name': row.get('product_name'),
     'shortage_qty': shortage,
     'unit_name': row.get('unit_name'),
     'warehouse_code': warehouse_code,
     'local_supply': local_supply,
     'production_context': production_context,
    })
  # 订单整体展示阶段：行级状态允许不同，不能把部分出库说成整单已发。
  line_stages = [x.get('shipment_status') or '' for x in lines]
  if not quantity_valid or stage_conflict:
   order_shipment_progress = 'UNKNOWN'
  elif has_any_shipped:
   order_shipment_progress = 'PARTIALLY_SHIPPED' if has_unshipped else (
    'SIGNED' if all(x == 'SIGNED' for x in line_stages) else 'SHIPPED')
  elif line_stages and all(x == 'PREPARING' for x in line_stages):
   order_shipment_progress = 'PREPARING'
  elif line_stages and all(x == 'ALLOCATED' for x in line_stages):
   order_shipment_progress = 'ALLOCATED'
  elif all(x in ('ALLOCATED', 'PREPARING') for x in line_stages):
   order_shipment_progress = 'MIXED_PRE_SHIPMENT'
  elif line_stages and all(x == 'ORDERED' for x in line_stages):
   order_shipment_progress = 'ORDERED'
  elif stage_valid:
   order_shipment_progress = 'MIXED_PRE_SHIPMENT'
  else:
   order_shipment_progress = 'UNKNOWN'
  # 数量、细分阶段、业务阻碍分别描述，不互相补造或全盘否定。
  if not quantity_valid or stage_conflict:
   dispatch_state = 'UNKNOWN'
  elif has_any_shipped:
   dispatch_state = 'PARTIALLY_SHIPPED' if has_unshipped else 'ALL_SHIPPED'
  else:
   dispatch_state = 'NOT_SHIPPED'
  t1_status = 'NOT_APPLICABLE'
  hours_since_allocated = None
  deadline_at = None
  t1_applicable = (
   quantity_valid
   and stage_valid
   and total_shortage == 0
   and all_remaining_reserved
   and has_unshipped
   and not has_any_shipped
   and order_status in ('ACTIVE', 'READY_TO_SHIP')
  )
  if t1_applicable:
   if any(x not in ('ALLOCATED','PREPARING') for x in line_stages):
    t1_status = 'ALLOCATION_STAGE_CONFLICT'
    add_issue('ALLOCATION_STAGE_CONFLICT',
     f'订单 {order_no} 已占用全部待出库数量，但行级发货阶段尚未完成分配确认，请核实进度。',
     order_no=order_no)
   elif len(allocation_times) > 1 or (allocation_times and allocation_missing_lines):
    t1_status = 'ALLOCATION_TIME_CONFLICT'
   elif not allocation_at:
    t1_status = 'ALLOCATION_TIME_UNKNOWN'
    add_issue('ALLOCATION_TIME_UNKNOWN',
     f'订单 {order_no} 尚无明确的分配成功时间，无法判断分配后是否超过24小时未发货。',
     order_no=order_no)
   else:
    try:
     allocated_dt = datetime.fromisoformat(str(allocation_at).replace('Z', '+00:00'))
     allocated_dt = allocated_dt.replace(tzinfo=cn_tz) if allocated_dt.tzinfo is None else allocated_dt.astimezone(cn_tz)
     order_dt = None
     if len(ordered_times) == 1:
      order_dt = datetime.fromisoformat(str(ordered_times[0]).replace('Z', '+00:00'))
      order_dt = order_dt.replace(tzinfo=cn_tz) if order_dt.tzinfo is None else order_dt.astimezone(cn_tz)
     if order_dt is not None and allocated_dt < order_dt:
      t1_status = 'ALLOCATION_TIME_INVALID'
      add_issue('ALLOCATION_TIME_INVALID',
       f'订单 {order_no} 的分配成功时间早于下单时间，无法判断发货时限。',order_no=order_no)
     elif allocated_dt > now:
      t1_status = 'ALLOCATION_TIME_INVALID'
      add_issue('ALLOCATION_TIME_INVALID',
       f'订单 {order_no} 的分配成功时间晚于当前查询时间，无法判断发货时限。',order_no=order_no)
     else:
      deadline = allocated_dt + timedelta(hours=24)
      deadline_at = deadline.strftime('%Y-%m-%d %H:%M:%S')
      hours_since_allocated = round((now - allocated_dt).total_seconds()/3600,2)
      if now >= deadline:
       t1_status = 'OVER_24H'
       chase_orders.append({
        'order_no':order_no,
        'allocated_at':allocated_dt.strftime('%Y-%m-%d %H:%M:%S'),
        'deadline_at':deadline_at,
        'hours_since_allocated':hours_since_allocated,
        'stage':order_shipment_progress,
       })
      else:
       t1_status = 'WITHIN_24H'
    except (ValueError, TypeError):
     t1_status = 'ALLOCATION_TIME_INVALID'
     add_issue('ALLOCATION_TIME_INVALID',
      f'订单 {order_no} 的分配成功时间或下单时间格式异常，无法判断发货时限。',order_no=order_no)
  if (quantity_valid and not stage_valid and not stage_conflict and all_remaining_reserved
      and not total_shortage and has_unshipped and not has_any_shipped
      and order_status in ('ACTIVE', 'READY_TO_SHIP')):
   t1_status = 'SHIPMENT_STAGE_UNKNOWN'
  # 历史发货单保留里程碑；时间倒挂时单独暴露，不覆盖实际出库数量判断。
  for line in lines:
   shipped_str = line.get('shipped_at')
   allocated_str = line.get('allocated_at')
   if not shipped_str or not allocated_str:
    continue
   try:
    ship_dt=datetime.fromisoformat(str(shipped_str).replace('Z','+00:00'))
    alloc_dt=datetime.fromisoformat(str(allocated_str).replace('Z','+00:00'))
    if ship_dt.tzinfo is None: ship_dt=ship_dt.replace(tzinfo=cn_tz)
    if alloc_dt.tzinfo is None: alloc_dt=alloc_dt.replace(tzinfo=cn_tz)
    if ship_dt < alloc_dt:
     add_issue('SHIPPING_TIMELINE_INVALID',
      f'订单 {order_no} 商品 {line.get("sku_code")} 的出库时间早于分配完成时间，时间记录需要核实。',
      order_no=order_no,sku_code=line.get('sku_code'))
   except (TypeError,ValueError):
    add_issue('SHIPPING_TIMELINE_INVALID',
     f'订单 {order_no} 存在无法解析的履约里程碑时间，需要核实。',order_no=order_no)
  if order_status == 'FROZEN':
   fulfillment_state = 'FROZEN'
  elif order_status == 'CANCELLED':
   fulfillment_state = 'CANCELLED'
  elif not quantity_valid or stage_conflict:
   fulfillment_state = 'DATA_INVALID'
  elif shortage_lines:
   fulfillment_state = 'SHORTAGE'
  elif not has_unshipped:
   signed = all(
    line.get('shipment_status') == 'SIGNED'
    or bool(line.get('delivered_at'))
    for line in lines
   )
   fulfillment_state = 'SIGNED' if signed else 'ALL_SHIPPED'
  elif has_any_shipped:
   fulfillment_state = 'PARTIALLY_SHIPPED'
  elif all_remaining_reserved and t1_status == 'OVER_24H':
   fulfillment_state = 'WAITING_OVER_24H'
  elif all_remaining_reserved and t1_status == 'WITHIN_24H':
   fulfillment_state = 'WAITING_WITHIN_24H'
  elif all_remaining_reserved:
   fulfillment_state = 'RESERVED_WAITING_SHIP'
  else:
   fulfillment_state = 'PENDING_RESERVATION'
  if fulfillment_state not in status_terms:
   status_terms.append(fulfillment_state)
  if order_shipment_progress not in status_terms:
   status_terms.append(order_shipment_progress)
  orders.append({
   'order_no': order_no,
   'query_status': 'FOUND',
   'order_status': order_status,
   'shipment_rule': shipment_rule,
   'fulfillment_state': fulfillment_state,
   'shortage_lines': shortage_lines,
   'all_remaining_reserved': all_remaining_reserved,
   'has_unshipped': has_unshipped,
   't1_status': t1_status,
   'order_shipment_progress': order_shipment_progress,
   'dispatch_state': dispatch_state,
   'allocated_at': allocation_at,
   'ordered_at': ordered_times[0] if len(ordered_times)==1 else None,
   'hours_since_allocated': hours_since_allocated,
   'deadline_at': deadline_at,
   'lines': lines,
  })
 shortage_skus = []
 for order in orders:
  for item in order.get('shortage_lines', []):
   sku = item.get('sku_code')
   if sku and sku not in shortage_skus:
    shortage_skus.append(sku)
 relevant_skus = []
 for sku in requested_skus + shortage_skus:
  if sku and sku not in relevant_skus:
   relevant_skus.append(sku)
 for sku in relevant_skus:
  rows = product_by_sku.get(sku, [])
  if not rows:
   products.append({
    'sku_code': sku,
    'query_status': 'NOT_FOUND',
    'direct_requested': sku in requested_skus,
    'shortage_triggered': sku in shortage_skus,
    'warehouse_records': [],
   })
   add_issue(
    'SKU_NOT_FOUND',
    f'未查询到商品 {sku} 的库存、在途或生产信息。',
    sku_code=sku,
   )
   continue
  # 默认只展开上海、佛山的供给；订单中本单履约仓额外保留。
  visible_wh = {'SH', 'FS'}
  for order in orders:
   for shortage_item in order.get('shortage_lines', []):
    if shortage_item.get('sku_code') == sku and shortage_item.get('warehouse_code'):
     visible_wh.add(shortage_item['warehouse_code'])
  visible_rows = [r for r in rows if r.get('warehouse_code') in visible_wh]
  if not visible_rows:
   products.append({
    'sku_code': sku, 'query_status': 'NO_ALLOWED_WAREHOUSE',
    'direct_requested': sku in requested_skus,
    'shortage_triggered': sku in shortage_skus,
    'warehouse_records': [],
   })
   add_issue('NO_ALLOWED_WAREHOUSE', f'商品 {sku} 在上海仓和佛山仓暂无对应供给记录。', sku_code=sku)
   continue
  products.append({
   'sku_code': sku,
   'query_status': 'FOUND',
   'direct_requested': sku in requested_skus,
   'shortage_triggered': sku in shortage_skus,
   'warehouse_records': visible_rows,
  })
  for row in visible_rows:
   try:
    allocatable = float(row.get('allocatable_stock'))
   except Exception:
    allocatable = None
   try:
    qc_pending = float(row.get('qc_pending_stock'))
   except Exception:
    qc_pending = None
   try:
    inbound = float(row.get('inbound_qty'))
   except Exception:
    inbound = None
   if allocatable == 0 and 'NO_ALLOCATABLE_STOCK' not in status_terms:
    status_terms.append('NO_ALLOCATABLE_STOCK')
   if qc_pending is not None and qc_pending > 0 and 'QC_PENDING' not in status_terms:
    status_terms.append('QC_PENDING')
   if inbound is not None and inbound > 0 and 'INBOUND' not in status_terms:
    status_terms.append('INBOUND')
   inbound_status = row.get('inbound_status')
   if (
    inbound_status in ('DELAYED', 'PARTLY_DELAYED')
    and inbound_status not in status_terms
   ):
    status_terms.append(inbound_status)
   try:
    has_production = float(row.get('planned_qty') or 0) > 0
   except (TypeError, ValueError):
    has_production = False
   if has_production and 'IN_PRODUCTION' not in status_terms:
    status_terms.append('IN_PRODUCTION')
 order_index = {
  x.get('order_no'): x
  for x in orders
  if x.get('query_status') == 'FOUND'
 }
 if requested_orders and requested_skus:
  for order_no in requested_orders:
   order = order_index.get(order_no)
   for sku in requested_skus:
    if order is None:
     belongs = None
     matched_lines = []
    else:
     matched_lines = [
      x
      for x in order.get('lines', [])
      if x.get('sku_code') == sku
     ]
     belongs = bool(matched_lines)
    relations.append({
     'order_no': order_no,
     'sku_code': sku,
     'belongs_to_order': belongs,
     'matched_lines': matched_lines,
    })
    if belongs is False:
     add_issue(
      'SKU_NOT_IN_ORDER',
      f'商品 {sku} 不在订单 {order_no} 中。',
      order_no=order_no,
      sku_code=sku,
     )
 # 商品供给快照契约：字段缺失不是0，正数量必须带对应日期。
 supply_numeric_fields = ('allocatable_stock', 'qc_pending_stock', 'planned_qty', 'inbound_qty')
 supply_time_pairs = (('qc_pending_stock','qc_expected_available_at'),
                      ('planned_qty','expected_complete_at'),('inbound_qty','inbound_eta_at'))
 for product in products:
  for supply in product.get('warehouse_records', []):
   scope = {'sku_code': product['sku_code'], 'warehouse_code': supply.get('warehouse_code')}
   for field in supply_numeric_fields:
    try:
     value = supply.get(field)
     if isinstance(value, bool):
      raise ValueError('Boolean不是数量')
     value = float(value)
     if not math.isfinite(value) or value < 0:
      raise ValueError('数量应为非负有限数')
     supply[field] = int(value) if value.is_integer() else value
    except (TypeError, ValueError, OverflowError):
     supply[field] = None
     add_issue('SUPPLY_QTY_INVALID', '该供给事项的数量未能确认。', field=field, **scope)
   for qty_field, time_field in supply_time_pairs:
    if supply.get(qty_field) is None or supply[qty_field] <= 0:
     continue
    value = supply.get(time_field)
    if not isinstance(value, str) or not value.strip():
     supply[time_field] = None
     add_issue('SUPPLY_TIME_UNKNOWN', '该供给事项的预计时间未能确认。', field=time_field, **scope)
    else:
     try:
      datetime.fromisoformat(value.replace('Z', '+00:00'))
     except (ValueError, TypeError):
      supply[time_field] = None
      add_issue('SUPPLY_TIME_INVALID', '该供给事项的预计时间未能确认。', field=time_field, **scope)
 unique_issues = []
 seen = set()
 for item in issues:
  key = json.dumps(item, ensure_ascii=False, sort_keys=True)
  if key not in seen:
   seen.add(key)
   unique_issues.append(item)
 issues = unique_issues
 # 诊断留在运行结果；客户回复门槛与细分阶段缺失分开。
 has_issue = any(item['blocks_customer_reply'] for item in issues)
 query_orders = [
  item
  for item in orders
  if item.get('query_status') == 'FOUND'
 ]
 direct_products = [
  item
  for item in products
  if (
   item.get('query_status') == 'FOUND'
   and item.get('direct_requested') is True
  )
 ]
 confirmed_relations = [
  item
  for item in relations
  if item.get('belongs_to_order') is True
 ]
 has_results = bool(query_orders or direct_products)
 empty_result_message = ''
 if not has_results:
  messages = []
  for item in issues:
   message = item.get('message')
   if isinstance(message, str) and message and message not in messages:
    messages.append(message)
  empty_result_message = '\n'.join(messages) or '本次未查询到对应的订单或商品记录。'
 customer_reply_requ = request.get('customer_reply_requ') is True
 need_human = request.get('need_human') is True
 can_generate_customer_reply = (
  has_results
  and not has_issue
  and not need_human
  and customer_reply_requ
 )
 if can_generate_customer_reply:
  rag_parts = ['B2B销售履约与商品供给客户沟通话术']
  if status_terms:
   rag_parts.append('业务状态：' + '、'.join(status_terms))
  rag_query = '；'.join(rag_parts)
 else:
  rag_query = ''
 need_chase = bool(chase_orders)
 chase_text = ''
 if chase_orders:
  chase_text = (
   '【物流催单提示】\n'
   + '\n'.join(
    f"订单 {x['order_no']} 的剩余需求已完成占用，"
    '自分配成功起已达到或超过24小时，但仍未发货。'
    '请物流核实发货安排。'
    for x in chase_orders
   )
   + '\n本Demo仅生成催单提示，未实际发送给物流。'
  )
 facts = {
  'as_of_time': now.strftime('%Y-%m-%d %H:%M:%S'),
  'request_context': {
   'order_nos': requested_orders,
   'sku_codes': requested_skus,
   'raw_user_focus': request.get('raw_user_focus') or '',
   'business_request': request.get('business_request') or '',
   'need_human': need_human,
   'handoff_summary': request.get('handoff_summary') or '',
   'customer_reply_requ': customer_reply_requ,
  },
  'orders': orders,
  'products': products,
  'product_in_orders': relations,
  'issues': issues,
  'status_terms': status_terms,
 }
 # 回复只读取这一份去重投影。原始诊断、重复供给嵌套不注入模型。
 order_keys = ('order_no','query_status','order_status','shipment_rule','fulfillment_state',
               'dispatch_state','order_shipment_progress','t1_status','allocated_at','ordered_at',
               'hours_since_allocated','deadline_at')
 line_keys = ('line_no','sku_code','product_name','unit_name','ordered_qty','reserved_qty',
              'shipped_qty','shortage_qty','remaining_qty','unreserved_qty','warehouse_code',
              'shipment_status','delivery_due_at','shipped_at','delivered_at')
 supply_keys = ('sku_code','product_name','warehouse_code','warehouse_name','unit_name',
                'allocatable_stock','qc_pending_stock','qc_expected_available_at',
                'planned_qty','expected_complete_at','inbound_qty','inbound_status','inbound_eta_at')
 reply_orders = []
 for order in orders:
  item = {key: order.get(key) for key in order_keys if key in order}
  item['lines'] = [{key: line.get(key) for key in line_keys} for line in order.get('lines', [])]
  reply_orders.append(item)
 reply_products = []
 for product in products:
  item = {key:product.get(key) for key in ('sku_code','query_status','direct_requested','shortage_triggered')}
  item['warehouse_records'] = [{key: row.get(key) for key in supply_keys}
                               for row in product.get('warehouse_records', [])]
  reply_products.append(item)
 # 一项限制只影响其对应结论；不把未知、数据冲突和业务状态混成“订单异常”。
 limitations = []
 for issue in issues:
  scope = {key:issue[key] for key in ('order_no','line_no','sku_code','warehouse_code','field') if key in issue}
  _, _, public_message = ISSUE_POLICY.get(issue['type'], (['business'], True, None))
  limitations.append({'scope':scope,'affects':issue['affected_facts'],
                      'message':public_message or issue['message']})
 query_facts = {
  'request_context':facts['request_context'],
  'orders':reply_orders,
  'products':reply_products,
  'product_in_orders':[
   {'order_no':r['order_no'],'sku_code':r['sku_code'],'belongs_to_order':r['belongs_to_order'],
    'matched_line_nos':[line.get('line_no') for line in r['matched_lines']]}
   for r in relations],
  'limitations':limitations,
 }
 return {
  'facts_json': dump_data(facts),
  'query_facts_json': dump_data(query_facts),
  'issues_json': dump_data({'issues': issues}),
  'has_results': has_results,
  'has_issue': has_issue,
  'empty_result_message': empty_result_message,
  'rag_query': rag_query,
  'need_chase': need_chase,
  'chase_text': chase_text,
 }
