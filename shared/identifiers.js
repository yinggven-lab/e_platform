export const SKU_PREFIXES = ['010401','010411','010412','010413','010414','010415'];
export const skuCode = index => SKU_PREFIXES[index%SKU_PREFIXES.length]+String(1001+index).padStart(4,'0');
export const orderNumber = serial => (serial%4===0?'OUBWJ':'HRXC')+String(serial).padStart(10,'0');
export const validSkuCode = value => /^(?:010401|010411|010412|010413|010414|010415)\d{4}$/.test(value);
export const validOrderNumber = value => /^(?:HRXC|OUBWJ)\d+$/.test(value);
