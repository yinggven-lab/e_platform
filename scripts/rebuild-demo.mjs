import { renameSync, existsSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { seedDatabase } from '../server/data/database.js';
import { operationsPath } from '../server/data/paths.js';
import { verifyDataset } from '../server/data/verify.js';

// Run with the application stopped. Validation failure never replaces the active data.
const staging=operationsPath+'.'+randomUUID()+'.staging';
try {
  console.log('生成可重复的演示单据及每日快照…');
  seedDatabase(staging);
  const report=verifyDataset(staging);
  if(!report.passed)throw new Error(JSON.stringify(report.checks.filter(c=>!c.passed)));
  renameSync(staging,operationsPath);
  console.log(JSON.stringify({dataVersion:report.dataVersion,from:report.from,asOf:report.asOf,counts:report.counts,checks:report.checks.length},null,2));
} finally { if(existsSync(staging))rmSync(staging); }
