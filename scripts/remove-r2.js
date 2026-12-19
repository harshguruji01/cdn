#!/usr/bin/env node
/**
 * Manually delete R2 objects for an app version (unpublishing a release only
 * removes it from listings/pages/catalog; existing R2 objects are kept for
 * rollback safety until this script is run).
 *
 * Usage: node scripts/remove-r2.js <appId> <version> [--bucket guru-cdn-packages] [--dry-run]
 */
import { spawnSync } from 'node:child_process';
import { ROOT, loadMetadata, downloadPath } from './lib/common.js';

const args = process.argv.slice(2);
const appId = args[0];
const version = args[1];
const bucketIdx = args.indexOf('--bucket');
const bucket = bucketIdx >= 0 ? args[bucketIdx + 1] : (process.env.R2_BUCKET || 'guru-cdn-packages');
const dryRun = args.includes('--dry-run');
if (!appId || !version) {
  console.error('Usage: node scripts/remove-r2.js <appId> <version> [--bucket name] [--dry-run]');
  process.exit(2);
}
const { versions } = loadMetadata(ROOT);
const v = versions.find((x) => x.appId === appId && x.version === version);
if (!v) {
  console.error(`Version manifest not found: metadata/versions/${appId}/${version}.json`);
  process.exit(1);
}
const keys = (v.packages || []).filter((p) => p.storage === 'r2').map((p) => downloadPath(appId, version, p).replace(/^\/+/, ''));
if (keys.length === 0) {
  console.log('No R2 packages listed for this version.');
  process.exit(0);
}
for (const key of keys) {
  console.log(`${dryRun ? '[dry-run] would delete' : 'Deleting'} ${bucket}/${key}`);
  if (dryRun) continue;
  const res = spawnSync('npx', ['--yes', 'wrangler@4', 'r2', 'object', 'delete', `${bucket}/${key}`, '--remote'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', env: process.env });
  if (res.status !== 0) { console.error(`Failed to delete ${key}`); process.exit(1); }
}
