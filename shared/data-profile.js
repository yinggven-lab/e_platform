// One published demonstration dataset; dates and identity are shared by UI and server.
export const DATA_PROFILE = Object.freeze({
  version: 'zhiying-demo-2026-10-28-v5', schema: 3, seed: 20261031,
  start: '2024-11-01', asOf: '2026-10-28',
  regions: ['华东', '华南', '华北', '西南'],
});
// Physical sources for the existing read-only business catalog.
export const catalogTables = {
  products:'dim_product', warehouses:'dim_warehouse', customers:'customers', orders:'orders',
  shipments:'shipments', allocations:'allocations', deliveries:'delivery_receipts',
  inventory:'inventory_lots', inbound:'inbound_plans', sales:'fact_sales', expenses:'expense_entries',
};
