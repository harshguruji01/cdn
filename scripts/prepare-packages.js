#!/usr/bin/env node
/**
 * Download GitHub Release assets for R2-stored packages into .cache/packages
 * before validation. Local packages/ files are used as-is.
 */
import path from 'node:path';
import { ROOT, loadMetadata, resolvePackageFile, isPublishedVersion, platformKey, packageRepoPath } from './lib/common.js';

const log = (m) => console.log(`[prepare-packages] ${m}`);
const { apps, versions } = loadMetadata();
const appIds = new Set(apps.map((a) => a.id));
let downloaded = 0;
let cached = 0;
let local = 0;
let failed = 0;
let total = 0;

for (const v of versions) {
  if (!appIds.has(v.appId)) continue;
  for (const pkg of v.packages || []) {
    if (!pkg || !pkg.filename || pkg.storage !== 'r2') continue;
    total++;
    const label = `${v.appId}@${v.version}/${platformKey(pkg.platform, pkg.architecture)}/${pkg.filename}`;
    const res = await resolvePackageFile({ root: ROOT, appId: v.appId, version: v.version, pkg, cacheDir: '.cache/packages', allowDownload: true, log });
    if (!res.filePath) {
      failed++;
      console.error(`ERROR ${label}: ${res.downloadError || `missing package file. Add packages/${packageRepoPath(v.appId, v.version, pkg)} for local builds or configure a GitHub Release source.`}`);
    } else if (res.source === 'repo') local++;
    else if (res.source === 'cache') cached++;
    else downloaded++;
    if (res.filePath) log(`${res.source === 'repo' ? 'local' : res.source === 'cache' ? 'cached' : 'downloaded'}: ${label}${isPublishedVersion(v) ? '' : ' (unpublished version)'} -> ${path.relative(ROOT, res.filePath)}`);
  }
}

log(`Done: ${total} R2 package(s): ${local} local, ${cached} cached, ${downloaded} downloaded, ${failed} failed.`);
process.exit(failed ? 1 : 0);
