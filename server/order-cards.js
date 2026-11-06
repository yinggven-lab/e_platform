const stages = ['ORDERED', 'ALLOCATED', 'PREPARING', 'SHIPPED', 'SIGNED'];
const labels = ['订单已创建', '已成功分配', '仓库备货', '已发货', '已送达'];
const stageLabels = {
  ORDERED: '订单已创建', ALLOCATED: '已成功分配', PREPARING: '仓库备货中',
  PARTIALLY_SHIPPED: '部分发货', SHIPPED: '已发货', SIGNED: '已送达',
  MIXED_PRE_SHIPMENT: '分阶段处理中', UNKNOWN: '履约进度待核实',
};
const warehouseNames = { SH: '上海仓', FS: '佛山仓' };

// Coze database timestamps without an offset use China Standard Time.
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.test(value)) return null;
  const iso = value.replace(' ', 'T');
  const date = new Date(/(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}+08:00`);
  return Number.isFinite(date.getTime()) ? date : null;
}

function displayTime(value, now) {
  const date = timestamp(value);
  if (!date || date > now) return null;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date).replaceAll('/', '-');
}

function completedTime(lines, field, now) {
  const times = lines.map(line => timestamp(line[field]));
  if (!times.length || times.some(date => !date || date > now)) return null;
  return displayTime(new Date(Math.max(...times.map(date => date.getTime()))).toISOString(), now);
}

export function buildOrderCards(facts, now = new Date()) {
  if (!facts || !Array.isArray(facts.orders) || !Array.isArray(facts.limitations)) throw new Error('Invalid query facts');
  return facts.orders.filter(order => order.query_status === 'FOUND').map(order => {
    if (typeof order.order_no !== 'string' || !Array.isArray(order.lines) || !order.lines.length) throw new Error('Invalid order facts');
    const { lines } = order;
    const progress = order.order_shipment_progress;
    const restrictions = facts.limitations.filter(item => item.scope?.order_no === order.order_no);
    const affected = new Set(restrictions.flatMap(item => item.affects || []));
    const invalidProgress = progress === 'UNKNOWN' || !stageLabels[progress] || affected.has('dispatch');
    const ranks = lines.map(line => line.shipment_status === 'PARTIALLY_SHIPPED' ? 2 : stages.indexOf(line.shipment_status));
    const knownRanks = ranks.length && ranks.every(rank => rank >= 0);
    const rank = invalidProgress || !knownRanks ? 0 : Math.min(...ranks);
    const partial = progress === 'PARTIALLY_SHIPPED';
    const paused = ['FROZEN', 'CANCELLED'].includes(order.order_status);
    const times = [
      displayTime(order.ordered_at, now),
      affected.has('allocation_sla') ? null : displayTime(order.allocated_at, now),
      null,
      affected.has('timeline') ? null : completedTime(lines, 'shipped_at', now),
      affected.has('timeline') ? null : completedTime(lines, 'delivered_at', now),
    ];
    const steps = labels.map((label, index) => {
      const state = index === 0 || (!invalidProgress && index < rank) || (rank === 4 && index === 4)
        ? 'complete' : !partial && !paused && !invalidProgress && index === rank ? 'current' : 'pending';
      return { label: partial && index === 3 ? '部分发货' : label,
        state: partial && index === 3 && !paused ? 'current' : state,
        time: state === 'complete' || state === 'current' ? times[index] : null };
    });
    let note = null;
    let tone = 'normal';
    if (order.t1_status === 'WITHIN_24H' && !paused) note = '正常流程：分配成功后 24 小时内发货';
    else if (order.t1_status === 'OVER_24H' && !paused) {
      note = '已超过分配后 24 小时的正常发货时效';
      tone = 'attention';
    } else if (!paused && ['ALLOCATED', 'PREPARING'].includes(progress) && order.fulfillment_state === 'RESERVED_WAITING_SHIP') {
      note = '正常流程：分配成功后 24 小时内发货';
    }
    const status = { FROZEN: '订单已冻结', CANCELLED: '订单已取消' }[order.order_status]
      || (order.fulfillment_state === 'SHORTAGE' ? '部分商品缺货' : stageLabels[progress] || stageLabels.UNKNOWN);
    if (paused || invalidProgress || order.fulfillment_state === 'SHORTAGE') tone = 'attention';
    const warehouses = [...new Set(lines.map(line => line.warehouse_code).filter(Boolean))]
      .map(code => warehouseNames[code] || code);
    return { orderNo: order.order_no, status, tone, steps, note, warehouses,
      items: lines.map(line => ({
        name: line.product_name || line.sku_code || '商品',
        quantity: typeof line.ordered_qty === 'number' && Number.isFinite(line.ordered_qty) ? line.ordered_qty : null,
        unit: line.unit_name || '',
      })),
    };
  });
}
