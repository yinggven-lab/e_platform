export { metrics, SEMANTIC_VERSION } from '../../shared/metrics.js';
import { products as sourceProducts, warehouses as sourceWarehouses } from '../data/repository.js';
import { demoQuestions } from '../../shared/demo-questions.js';
export { DATA_VERSION } from '../data/paths.js';
export const QUERY_CONTRACT_VERSION = 'ask-v7-unified-response';
export { AS_OF } from '../../shared/dates.js';
export { START as DATA_START } from '../../shared/dates.js';
export const products = sourceProducts.map(p => ({ id: p.id, name: p.name, line: p.category, aliases: p.aliases }));
export const warehouses = sourceWarehouses;
export const dimensions = { region: '区域', product: '商品', sku: '商品编码', warehouse: '仓库', product_line: '类目', month: '月份' };
export const allowedDimensions = { sales: ['region', 'product', 'sku', 'product_line', 'month'], inventory: ['region', 'product', 'sku', 'warehouse', 'product_line'], finance: ['region', 'product_line', 'month'] };
export const examples = Object.values(demoQuestions);
export function emptyPlan() { return { domain: null, metrics: [], dimensions: [], filters: { region: null, product: null, warehouse: null, product_line: null }, time: { start: null, end: null }, methods: {}, intent: 'query', issue: '', confidence: null, analysis: null }; }
