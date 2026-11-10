export { metrics, SEMANTIC_VERSION } from '../../shared/metrics.js';
import { products as sourceProducts, warehouses as sourceWarehouses } from '../data/repository.js';
export { DATA_VERSION } from '../data/paths.js';
export const QUERY_CONTRACT_VERSION = 'ask-v7-unified-response';
export { AS_OF } from '../../shared/dates.js';
export { START as DATA_START } from '../../shared/dates.js';
export const products = sourceProducts.map(p => ({ id: p.id, name: p.name, line: p.category, aliases: p.aliases }));
export const warehouses = sourceWarehouses;
export const dimensions = { region: '区域', product: '商品', sku: '商品编码', warehouse: '仓库', product_line: '类目', month: '月份' };
export const allowedDimensions = { sales: ['region', 'product', 'sku', 'product_line', 'month'], inventory: ['region', 'product', 'sku', 'warehouse', 'product_line'], finance: ['region', 'product_line', 'month'] };
export const examples = [
  { label: '经营指标与明细', question: '上月华东各类目的销售额和毛利率是多少？' },
  { label: '低置信度澄清', question: '查华东仓蛋奶油的未占用库存' },
  { label: '订单履约与供给', question: '查询订单 OUBWJ0000031176 的发货进度' },
  { label: '业务规则与依据', question: '给老客户留的货还能卖给别人吗？' },
];
export function emptyPlan() { return { domain: null, metrics: [], dimensions: [], filters: { region: null, product: null, warehouse: null, product_line: null }, time: { start: null, end: null }, methods: {}, intent: 'query', issue: '', confidence: null, analysis: null }; }
