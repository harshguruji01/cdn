#!/usr/bin/env node
/**
 * Upload published packages with "storage": "r2" to Cloudflare R2 using Wrangler.
 * Wrangler supports single-object uploads up to 315 MB. For larger packages use
 * rclone or another S3-compatible client (see docs/SETUP_GUIDE.md).
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  ROOT, WRANGLER_UPLOAD_LIMIT, loadMetadata, isPublishedVersion, platformKey,
  downloadPath, contentTypeFor, sha256File, humanSize, resolvePackageFile
} from './lib/common.js';

const args = process.argv.slice(2);
let bucket = process.env.R2_BUCKET || 'guru-cdn-packages';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--bucket') bucket = args[++i] || bucket;
}

if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
  console.error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required for R2 uploads.');
  process.exit(2);
}

const { apps, versions } = loadMetadata(ROOT);
const appIds = new Set(apps.map((a) => a.id));
let uploaded = 0, skipped = 0;

for (const v of versions) {
  if (!appIds.has(v.appId) || !isPublishedVersion(v)) continue;
  for (const pkg of v.packages || []) {
    if (!pkg || pkg.storage !== 'r2') continue;
    const key = downloadPath(v.appId, v.version, pkg).replace(/^\/+/, '');
    const resolved = await resolvePackageFile({ root: ROOT, appId: v.appId, version: v.version, pkg, cacheDir: '.cache/packages', allowDownload: true, log: (m) => console.log(`[upload-r2] ${m}`) });
    if (!resolved.filePath) {
      console.error(`ERROR ${v.appId}@${v.version}/${pkg.filename}: package file unavailable (${resolved.downloadError || 'missing'})`);
      process.exit(1);
    }
    const stat = fs.statSync(resolved.filePath);
    if (stat.size !== pkg.size) {
      console.error(`ERROR ${v.appId}@${v.version}/${pkg.filename}: size changed before upload (${stat.size} != ${pkg.size})`);
      process.exit(1);
    }
    const digest = await sha256File(resolved.filePath);
    if (digest !== pkg.sha256) {
      console.error(`ERROR ${v.appId}@${v.version}/${pkg.filename}: checksum changed before upload`);
      process.exit(1);
    }
    if (stat.size > WRANGLER_UPLOAD_LIMIT) {
      console.error(`ERROR ${v.appId}@${v.version}/${pkg.filename} is ${humanSize(stat.size)}. Wrangler uploads only up to 300 MiB. Upload it with rclone to bucket "${bucket}" at key "${key}" (see docs/SETUP_GUIDE.md) and re-run verification.`);
      process.exit(1);
    }
    console.log(`[upload-r2] Uploading ${v.appId}@${v.version}/${platformKey(pkg.platform, pkg.architecture)}/${pkg.filename} (${humanSize(stat.size)}) -> ${bucket}/${key}`);
    const res = spawnSync('npx', ['--yes', 'wrangler@4', 'r2', 'object', 'put', `${bucket}/${key}`, '--file', resolved.filePath, '--remote', '--content-type', contentTypeFor(pkg.filename, pkg.contentType), '--cache-control', 'public, max-age=31536000, immutable'], {
      cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', env: process.env
    });
    if (res.status !== 0) {
      console.error(`ERROR R2 upload failed for ${key}`);
      process.exit(1);
    }
    uploaded++;
  }
}
console.log(`[upload-r2] Done: ${uploaded} object(s) uploaded to R2 bucket "${bucket}".`);
