import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_CDN_BASE = 'https://cdn.webguruji.online';
export const CDN_BASE = (process.env.CDN_BASE_URL || DEFAULT_CDN_BASE).replace(/\/+$/, '');
export const MAX_REPO_PACKAGE_BYTES = 25 * 1024 * 1024;
export const WRANGLER_UPLOAD_LIMIT = 300 * 1024 * 1024;
export const NEXT_RELEASE_DATE = new Date().toISOString().slice(0, 10);

export const PLATFORMS = {
  android: { label: 'Android', icon: '🤖' },
  windows: { label: 'Windows', icon: '🪟' },
  macos: { label: 'macOS', icon: '🍎' },
  linux: { label: 'Linux', icon: '🐧' },
  ios: { label: 'iOS', icon: '📱' },
  web: { label: 'Web', icon: '🌐' }
};

export const EXTENSION_TYPES = {
  apk: 'application/vnd.android.package-archive',
  xapk: 'application/zip',
  apks: 'application/zip',
  aab: 'application/octet-stream',
  exe: 'application/vnd.microsoft.portable-executable',
  msi: 'application/x-msi',
  zip: 'application/zip',
  dmg: 'application/x-apple-diskimage',
  pkg: 'application/x-newton-compatible-pkg',
  deb: 'application/vnd.debian.binary-package',
  rpm: 'application/x-rpm',
  appimage: 'application/octet-stream',
  'tar.gz': 'application/gzip',
  '7z': 'application/x-7z-compressed',
  ipa: 'application/octet-stream'
};

export const APP_TYPES = ['app', 'game'];
export const ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const ARCH_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const CATEGORY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SHA256_RE = /^[a-f0-9]{64}$/;

export function extensionOf(filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.tar.gz')) return 'tar.gz';
  const i = lower.lastIndexOf('.');
  return i > 0 ? lower.slice(i + 1) : '';
}

export function contentTypeFor(filename, override) {
  if (override && /^[\w.+-]+\/[\w.+-]+$/.test(override)) return override;
  return EXTENSION_TYPES[extensionOf(filename)] || 'application/octet-stream';
}

export function platformKey(platform, architecture) {
  const p = String(platform || '').toLowerCase();
  const a = String(architecture || 'universal').toLowerCase();
  if (!a || ['universal', 'any', 'all'].includes(a)) return p;
  return `${p}-${a}`;
}

export function downloadPath(appId, version, pkg) {
  return `/downloads/${appId}/${version}/${platformKey(pkg.platform, pkg.architecture)}/${pkg.filename}`;
}

export function downloadUrl(appId, version, pkg, base = CDN_BASE) {
  return `${base.replace(/\/+$/, '')}${downloadPath(appId, version, pkg)}`;
}

export function appPagePath(appId) { return `/apps/${appId}/`; }
export function versionPagePath(appId, version) { return `/apps/${appId}/${version}/`; }
export function appPageUrl(appId, base = CDN_BASE) { return `${base.replace(/\/+$/, '')}${appPagePath(appId)}`; }
export function versionPageUrl(appId, version, base = CDN_BASE) { return `${base.replace(/\/+$/, '')}${versionPagePath(appId, version)}`; }

export function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function sha256File(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function readJsonSafe(filePath, fallback = null) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return fallback; }
}

export async function writeJson(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function isPublishedVersion(v) {
  return v && v.published !== false;
}

export function semverCompare(a, b) {
  const pa = String(a).split('-')[0].split('.').map(Number);
  const pb = String(b).split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  const preA = String(a).includes('-');
  const preB = String(b).includes('-');
  if (preA && !preB) return -1;
  if (!preA && preB) return 1;
  return String(a).localeCompare(String(b));
}

/** Load app manifests and version manifests from metadata/. */
export function loadMetadata(root = ROOT) {
  const errors = [];
  const apps = [];
  const versions = [];
  const appsDir = path.join(root, 'metadata', 'apps');
  const versionsDir = path.join(root, 'metadata', 'versions');

  if (fs.existsSync(appsDir)) {
    for (const file of fs.readdirSync(appsDir).filter((f) => f.endsWith('.json')).sort()) {
      const abs = path.join(appsDir, file);
      try {
        const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
        apps.push({ ...data, _file: `metadata/apps/${file}`, _filename: file });
      } catch (e) {
        errors.push(`metadata/apps/${file}: invalid JSON (${e.message})`);
      }
    }
  }

  if (fs.existsSync(versionsDir)) {
    for (const appFolder of fs.readdirSync(versionsDir).sort()) {
      const folder = path.join(versionsDir, appFolder);
      if (!fs.statSync(folder).isDirectory()) continue;
      for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.json')).sort()) {
        const rel = `metadata/versions/${appFolder}/${file}`;
        try {
          const data = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
          versions.push({ ...data, _file: rel, _filename: file, _folderAppId: appFolder, _folderVersion: file.replace(/\.json$/, '') });
        } catch (e) {
          errors.push(`${rel}: invalid JSON (${e.message})`);
        }
      }
    }
  }

  const reviews = readJsonSafe(path.join(root, 'metadata', 'scan-reviews.json'), {}) || {};
  return { apps, versions, reviews, errors };
}

export function packageRepoPath(appId, version, pkg) {
  return path.join('packages', appId, version, platformKey(pkg.platform, pkg.architecture), pkg.filename);
}

export function packageCachePath(appId, version, pkg, root = ROOT, cacheDir = '.cache/packages') {
  const base = path.isAbsolute(cacheDir) ? cacheDir : path.join(root, cacheDir);
  return path.join(base, appId, version, platformKey(pkg.platform, pkg.architecture), pkg.filename);
}

async function downloadGithubReleaseAsset(root, appId, version, pkg, destPath, log) {
  const src = pkg.source || {};
  let url;
  let headers = { 'User-Agent': 'harshguruji-cdn-pipeline' };
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (src.type === 'github-release') {
    const repo = src.repo || process.env.GITHUB_REPOSITORY || 'harshguruji01/cdn';
    const tag = src.tag;
    const apiHeaders = { ...headers, Accept: 'application/vnd.github+json' };
    if (token) apiHeaders.Authorization = `Bearer ${token}`;
    log?.(`Resolving GitHub release asset ${repo}@${tag}/${src.asset} ...`);
    const relRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers: apiHeaders });
    if (!relRes.ok) throw new Error(`GitHub release lookup failed (${relRes.status}) for ${repo}@${tag}`);
    const release = await relRes.json();
    const asset = (release.assets || []).find((a) => a.name === src.asset);
    if (!asset) throw new Error(`Release asset "${src.asset}" not found in ${repo}@${tag}`);
    if (asset.size && Number(asset.size) !== Number(pkg.size)) {
      throw new Error(`Release asset size mismatch for ${src.asset}: GitHub says ${asset.size}, manifest says ${pkg.size}`);
    }
    url = asset.url;
    headers = { ...headers, Accept: 'application/octet-stream' };
    if (token) headers.Authorization = `Bearer ${token}`;
  } else if (src.type === 'url') {
    if (!/^https:\/\//i.test(src.url || '')) throw new Error('source.url must use https');
    url = src.url;
  } else {
    throw new Error('Package file is not in repository and has no supported source (github-release or url)');
  }
  log?.(`Downloading ${pkg.filename} to cache ...`);
  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error(`Release asset download failed (${res.status})`);
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(destPath, buf);
  return { filePath: destPath, source: 'downloaded' };
}

/**
 * Find the local package file. Checks packages/, then cache. For R2 packages
 * with a release-asset source, downloads it into the cache when allowed.
 */
export async function resolvePackageFile({ root = ROOT, appId, version, pkg, cacheDir = '.cache/packages', allowDownload = true, log = null }) {
  const repoFile = path.join(root, packageRepoPath(appId, version, pkg));
  if (fs.existsSync(repoFile)) return { filePath: repoFile, source: 'repo' };
  const cacheFile = packageCachePath(appId, version, pkg, root, cacheDir);
  if (fs.existsSync(cacheFile)) return { filePath: cacheFile, source: 'cache' };
  if (allowDownload && pkg.storage === 'r2' && pkg.source) {
    try {
      return await downloadGithubReleaseAsset(root, appId, version, pkg, cacheFile, log);
    } catch (e) {
      return { filePath: null, source: 'missing', downloadError: e.message };
    }
  }
  return { filePath: null, source: 'missing' };
}

export function git(root, args, optional = false) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0 && !optional) {
    throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  }
  return r.status === 0 ? r.stdout : null;
}

export function isValidGitRef(root, ref) {
  if (!ref) return false;
  if (/^0+$/.test(ref)) return false;
  try { return git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], true) !== null; }
  catch { return false; }
}

export function gitShowJson(root, ref, relPath) {
  const out = git(root, ['show', `${ref}:${relPath}`], true);
  if (out == null) return null;
  try { return JSON.parse(out); } catch { return null; }
}

export function gitListFiles(root, ref, dirs = ['metadata/apps', 'metadata/versions']) {
  const out = git(root, ['ls-tree', '-r', '--name-only', ref, '--', ...dirs], true);
  return out ? out.split('\n').map((s) => s.trim()).filter(Boolean) : [];
}

export function stableJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}
