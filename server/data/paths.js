import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
export const dataRoot = process.env.ZHIYING_DATA_DIR ? resolve(projectRoot, process.env.ZHIYING_DATA_DIR) : join(projectRoot, 'data');
export const operationsPath = join(dataRoot, 'warehouse', 'operations.sqlite');
export const runtimePath = join(dataRoot, 'runtime', 'ask.sqlite');
import { DATA_PROFILE } from '../../shared/data-profile.js';
export const DATA_VERSION = DATA_PROFILE.version;
export const SCHEMA_VERSION = DATA_PROFILE.schema;
