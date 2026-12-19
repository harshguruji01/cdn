#!/usr/bin/env node
/**
 * Publish a new version (or add a platform to an unpublished version).
 *
 * Usage:
 *   node scripts/new-release.js --app guru-study --version 1.2.0 --file ./guru-study.apk \
 *     --platform android --arch universal --minimum-os "Android 8.0" \
 *     --changelog "Added X|Fixed Y" [--latest] [--storage repo|r2] [--release-tag v1.2.0 --release-asset guru-study.apk]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, ID_RE, VERSION_RE, ARCH_RE, FILENAME_RE, sha256File, humanSize, extensionOf, contentTypeFor, platformKey, downloadPath, loadMetadata } from './lib/common.js';

function parseArgs(argv) {
  const args = { app: '', version: '', file: '', platform: '', arch: 'universal', minimumOs: '', changelog: '', latest: true, storage: '', releaseTag: '', releaseAsset: '', published: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--app') args.app = argv[++i];
    else if (a === '--version') args.version = argv[++i];
    else if (a === '--file') args.file = argv[++i];
    else if (a === '--platform') args.platform = argv[++i];
    else if (a === '--arch') args.arch = argv[++i];
    else if (a === '--minimum-os') args.minimumOs = argv[++i];
    else if (a === '--changelog') args.changelog = argv[++i];
    else if (a === '--latest') args.latest = true;
    else if (a === '--no-latest') args.latest = false;
    else if (a === '--storage') args.storage = argv[++i];
    else if (a === '--release-tag') args.releaseTag = argv[++i];
    else if (a === '--release-asset') args.releaseAsset = argv[++i];
    else if (a === '--draft') args.published = false;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.app || !ID_RE.test(args.app)) { console.error('Invalid --app'); process.exit(2); }
if (!args.version || !VERSION_RE.test(args.version)) { console.error('Invalid --version'); process.exit(2); }
if (!args.file) { console.error('Missing --file'); process.exit(2); }
if (!args.platform) { console.error('Missing --platform'); process.exit(2); }
if (!args.arch || !ARCH_RE.test(args.arch)) { console.error('Invalid --arch'); process.exit(2); }

const { apps } = loadMetadata(ROOT);
if (!apps.some((a) => a.id === args.app)) { console.error(`Unknown app: ${args.app}`); process.exit(1); }

const filePath = path.resolve(args.file);
if (!fs.existsSync(filePath)) { console.error(`File not found: ${filePath}`); process.exit(1); }
const stat = fs.statSync(filePath);
const filename = path.basename(filePath);
const ext = extensionOf(filename);
if (!FILENAME_RE.test(filename)) { console.error('Unsafe filename'); process.exit(1); }

const digest = await sha256File(filePath);
const storage = args.storage || (stat.size > 25 * 1024 * 1024 ? 'r2' : 'repo');
if (!['repo', 'r2'].includes(storage)) { console.error('storage must be repo or r2'); process.exit(2); }

let source;
if (storage === 'r2') {
  if (args.releaseTag && args.releaseAsset) {
    source = { type: 'github-release', tag: args.releaseTag, asset: args.releaseAsset, repo: process.env.GITHUB_REPOSITORY || 'harshguruji01/cdn' };
  } else if (stat.size <= 25 * 1024 * 1024) {
    // small file: allow repo storage instead of requiring a release asset
  } else {
    console.error('R2 packages larger than 25 MiB require --release-tag and --release-asset (GitHub Release) or --storage repo for small files.');
    process.exit(2);
  }
}

// Copy file into repo (repo storage) or cache (r2 storage).
let targetRel;
if (storage === 'repo') {
  targetRel = path.join('packages', args.app, args.version, platformKey(args.platform, args.arch), filename);
  const targetAbs = path.join(ROOT, targetRel);
  fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
  fs.copyFileSync(filePath, targetAbs);
} else {
  targetRel = path.join('.cache', 'packages', args.app, args.version, platformKey(args.platform, args.arch), filename);
  const targetAbs = path.join(ROOT, targetRel);
  fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
  fs.copyFileSync(filePath, targetAbs);
}

const manifestPath = path.join(ROOT, 'metadata', 'versions', args.app, `${args.version}.json`);
const existing = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;

// If version already published in git history? We only check local manifest; validate.js enforces immutability.
const changelog = args.changelog ? args.changelog.split('|').map((s) => s.trim()).filter(Boolean) : ['Release ' + args.version];
if (changelog.length === 0) changelog.push('Release ' + args.version);

const pkg = {
  platform: args.platform,
  architecture: args.arch,
  filename,
  extension: ext,
  storage,
  size: stat.size,
  sha256: digest,
  minimumOs: args.minimumOs || undefined,
  directDownloadUrl: `https://cdn.webguruji.online/downloads/${args.app}/${args.version}/${platformKey(args.platform, args.arch)}/${filename}`
};
if (source) pkg.source = source;
if (pkg.minimumOs === undefined) delete pkg.minimumOs;

const manifest = existing ? { ...existing } : {
  appId: args.app, version: args.version,
  releaseDate: new Date().toISOString().slice(0, 10),
  published: args.published, latest: args.latest,
  changelog, packages: []
};
if (!existing) {
  manifest.published = args.published;
  manifest.latest = args.latest;
  manifest.changelog = changelog;
  manifest.packages = [];
}
// merge package
const idx = manifest.packages.findIndex((p) => platformKey(p.platform, p.architecture) === platformKey(args.platform, args.arch));
if (idx >= 0) manifest.packages[idx] = pkg; else manifest.packages.push(pkg);

// latest handling: if this release is latest, unset latest on other published versions for this app
if (args.latest) {
  const versionsDir = path.join(ROOT, 'metadata', 'versions', args.app);
  if (fs.existsSync(versionsDir)) {
    for (const f of fs.readdirSync(versionsDir).filter((x) => x.endsWith('.json'))) {
      const otherPath = path.join(versionsDir, f);
      if (otherPath === manifestPath) continue;
      try {
        const other = JSON.parse(fs.readFileSync(otherPath, 'utf8'));
        if (other.latest === true) {
          other.latest = false;
          fs.writeFileSync(otherPath, JSON.stringify(other, null, 2) + '\n', 'utf8');
        }
      } catch {}
    }
  }
  manifest.latest = true;
} else if (existing) {
  // keep existing latest flag unless explicitly changed
}

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`Published ${args.app}@${args.version} (${platformKey(args.platform, args.arch)})`);
console.log(`  file: ${filename} (${humanSize(stat.size)})`);
console.log(`  sha256: ${digest}`);
console.log(`  storage: ${storage}`);
console.log(`  direct download URL: ${pkg.directDownloadUrl}`);
console.log(`  app page: https://cdn.webguruji.online/apps/${args.app}/`);
console.log(`  version page: https://cdn.webguruji.online/apps/${args.app}/${args.version}/`);
console.log('');
console.log('Next steps:');
console.log('  1. git add packages metadata && git commit -m "release: ' + args.app + ' ' + args.version + '"');
console.log('  2. git push origin main');
console.log('  3. Copy the direct download URL above into the GuruStore listing (Validate URL first).');
