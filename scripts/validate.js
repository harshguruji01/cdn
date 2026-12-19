#!/usr/bin/env node
/**
 * Validate metadata manifests, package files, checksums, scan results,
 * duplicate download paths and release immutability against a base ref.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT, CDN_BASE, MAX_REPO_PACKAGE_BYTES, PLATFORMS, APP_TYPES, ID_RE, VERSION_RE, ARCH_RE,
  FILENAME_RE, CATEGORY_RE, SHA256_RE, EXTENSION_TYPES, extensionOf, contentTypeFor,
  platformKey, downloadPath, downloadUrl, appPageUrl, versionPageUrl, humanSize,
  sha256File, loadMetadata, isPublishedVersion, resolvePackageFile, isValidGitRef,
  gitListFiles, gitShowJson, packageRepoPath
} from './lib/common.js';
import { scanPackage } from './scan.js';

function isHttpsUrl(v) {
  try { const u = new URL(v); return u.protocol === 'https:'; } catch { return false; }
}

function isValidDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function publicFileExists(root, publicPath) {
  if (typeof publicPath !== 'string' || !publicPath.startsWith('/')) return false;
  const clean = publicPath.split('?')[0].split('#')[0];
  const candidates = [
    path.join(root, 'public', clean.replace(/^\/+/, '')),
    path.join(root, 'public', 'assets', clean.replace(/^\/assets\//, '').replace(/^\/+/, ''))
  ];
  return candidates.some((p) => fs.existsSync(p) && fs.statSync(p).isFile());
}

/**
 * @param {{root?:string, baseRef?:string, cacheDir?:string, allowDownload?:boolean, baseUrl?:string, log?:(s:string)=>void}} opts
 */
export async function validateProject(opts = {}) {
  const root = opts.root || ROOT;
  const baseUrl = (opts.baseUrl || process.env.CDN_BASE_URL || CDN_BASE).replace(/\/+$/, '');
  const cacheDir = opts.cacheDir || '.cache/packages';
  const errors = [];
  const warnings = [];
  const log = opts.log || (() => {});
  const { apps, versions, reviews, errors: loadErrors } = loadMetadata(root);
  errors.push(...loadErrors);

  // ---------- App manifests ----------
  const appsById = new Map();
  for (const app of apps) {
    const f = app._file;
    const req = (cond, msg) => { if (!cond) errors.push(`${f}: ${msg}`); };
    if (app._filename !== `${app.id}.json`) errors.push(`${f}: filename must match app id (${app.id}.json)`);
    req(typeof app.id === 'string' && ID_RE.test(app.id), 'id must be lowercase letters, digits and hyphens (2-49 chars)');
    req(typeof app.name === 'string' && app.name.trim().length >= 2, 'name is required');
    req(APP_TYPES.includes(app.type), `type must be one of: ${APP_TYPES.join(', ')}`);
    req(typeof app.category === 'string' && CATEGORY_RE.test(app.category), 'category must be a lowercase slug (e.g. education, utility, games)');
    req(typeof app.description === 'string' && app.description.trim().length >= 10, 'description is required (min 10 chars)');
    req(typeof app.developer === 'string' && app.developer.trim().length >= 2, 'developer is required');
    const iconOk = isHttpsUrl(app.icon) || (typeof app.icon === 'string' && app.icon.startsWith('/') && publicFileExists(root, app.icon));
    req(iconOk, 'icon must be an https URL or an existing root-relative path under public/');
    if (typeof app.icon === 'string' && app.icon.startsWith('/') && !publicFileExists(root, app.icon)) {
      errors.push(`${f}: icon file not found in public/: ${app.icon}`);
    }
    if (app.screenshots !== undefined) {
      req(Array.isArray(app.screenshots), 'screenshots must be an array');
      for (const s of app.screenshots || []) {
        const shotOk = isHttpsUrl(s) || (typeof s === 'string' && s.startsWith('/') && publicFileExists(root, s));
        if (!shotOk) errors.push(`${f}: screenshot must be an https URL or an existing root-relative path under public/`);
        if (typeof s === 'string' && s.startsWith('/') && !publicFileExists(root, s)) errors.push(`${f}: screenshot file not found in public/: ${s}`);
      }
    }
    if (app.guruStoreUrl !== undefined && app.guruStoreUrl !== null && app.guruStoreUrl !== '') {
      req(isHttpsUrl(app.guruStoreUrl), 'guruStoreUrl must be an https URL');
    }
    if (app.tags !== undefined) req(Array.isArray(app.tags), 'tags must be an array');
    if (appsById.has(app.id)) errors.push(`${f}: duplicate app id "${app.id}"`);
    else appsById.set(app.id, app);
  }

  // ---------- Version manifests ----------
  const versionFilesByPath = new Map();
  const downloadPathOwner = new Map();
  const platformOwner = new Map();
  const versionsByApp = new Map();
  const packageReports = [];
  const versionReports = [];

  for (const v of versions) {
    const f = v._file;
    const req = (cond, msg) => { if (!cond) errors.push(`${f}: ${msg}`); };
    const app = appsById.get(v.appId);
    req(Boolean(app), `app "${v.appId}" not found in metadata/apps/`);
    req(v._folderAppId === v.appId, 'folder name must match appId');
    req(typeof v.version === 'string' && VERSION_RE.test(v.version), 'version must be semver (e.g. 1.0.0)');
    req(v._folderVersion === v.version, 'filename must match version number');
    req(isValidDate(v.releaseDate), 'releaseDate must be YYYY-MM-DD');
    req(Array.isArray(v.changelog) && v.changelog.length > 0 && v.changelog.every((c) => typeof c === 'string' && c.trim()), 'changelog must be a non-empty array of strings');
    req(Array.isArray(v.packages) && v.packages.length > 0, 'packages must be a non-empty array');
    if (v.published !== undefined) req(typeof v.published === 'boolean', 'published must be boolean');
    if (v.latest !== undefined) req(typeof v.latest === 'boolean', 'latest must be boolean');
    versionFilesByPath.set(`${v.appId}/${v.version}`, v);

    if (!Array.isArray(v.packages)) continue;
    if (!versionsByApp.has(v.appId)) versionsByApp.set(v.appId, []);
    versionsByApp.get(v.appId).push(v);
    versionReports.push({ appId: v.appId, version: v.version, published: isPublishedVersion(v), latest: v.latest === true, file: f });

    v.packages.forEach((pkg, idx) => {
      const pf = `${f} packages[${idx}]`;
      const preq = (cond, msg) => { if (!cond) errors.push(`${pf}: ${msg}`); };
      if (!pkg || typeof pkg !== 'object') { errors.push(`${pf}: package must be an object`); return; }
      preq(typeof pkg.platform === 'string' && Object.hasOwn(PLATFORMS, pkg.platform), `platform must be one of: ${Object.keys(PLATFORMS).join(', ')}`);
      preq(typeof pkg.architecture === 'string' && ARCH_RE.test(pkg.architecture), 'architecture is required (lowercase, e.g. universal, x64, arm64)');
      preq(typeof pkg.filename === 'string' && FILENAME_RE.test(pkg.filename), 'filename is required and must be path-safe');
      const ext = extensionOf(pkg.filename);
      preq(Object.hasOwn(EXTENSION_TYPES, ext), `unsupported package extension ".${ext}"`);
      if (pkg.extension !== undefined) preq(String(pkg.extension).toLowerCase() === ext, `extension field must equal "${ext}"`);
      preq(pkg.storage === 'repo' || pkg.storage === 'r2', 'storage must be "repo" or "r2"');
      preq(Number.isInteger(pkg.size) && pkg.size > 0, 'size must be a positive integer (bytes)');
      preq(typeof pkg.sha256 === 'string' && SHA256_RE.test(pkg.sha256), 'sha256 must be 64 lowercase hex characters');
      if (pkg.minimumOs !== undefined) preq(typeof pkg.minimumOs === 'string' && pkg.minimumOs.length >= 2, 'minimumOs must be a string');
      if (pkg.contentType !== undefined) preq(/^[\w.+-]+\/[\w.+-]+$/.test(pkg.contentType), 'contentType must be a valid MIME type');

      const pkey = platformKey(pkg.platform, pkg.architecture);
      const pOwnerKey = `${v.appId}/${v.version}/${pkey}`;
      if (platformOwner.has(pOwnerKey)) {
        errors.push(`${pf}: duplicate version path — platform/architecture "${pkey}" already defined in ${platformOwner.get(pOwnerKey)}`);
      } else platformOwner.set(pOwnerKey, pf);

      const expectedPath = downloadPath(v.appId, v.version, pkg);
      const expectedUrl = `${baseUrl}${expectedPath}`;
      if (pkg.directDownloadUrl !== undefined) {
        preq(pkg.directDownloadUrl === expectedUrl, `directDownloadUrl must be "${expectedUrl}"`);
      }
      if (pkg.guruStoreUrl !== undefined && pkg.guruStoreUrl !== null && pkg.guruStoreUrl !== '') {
        preq(isHttpsUrl(pkg.guruStoreUrl), 'guruStoreUrl must be an https URL');
      }
      if (downloadPathOwner.has(expectedPath)) {
        errors.push(`${pf}: duplicate download path ${expectedPath} already used by ${downloadPathOwner.get(expectedPath)}`);
      } else downloadPathOwner.set(expectedPath, pf);

      if (pkg.storage === 'repo') {
        const repoRel = packageRepoPath(v.appId, v.version, pkg);
        const repoAbs = path.join(root, repoRel);
        if (!fs.existsSync(repoAbs)) {
          errors.push(`${pf}: missing package file packages/${v.appId}/${v.version}/${pkey}/${pkg.filename}`);
        }
      } else if (pkg.storage === 'r2') {
        const src = pkg.source;
        if (src !== undefined) {
          preq(src && typeof src === 'object', 'source must be an object');
          if (src) {
            const okType = src.type === 'github-release' || src.type === 'url';
            preq(okType, 'source.type must be "github-release" or "url"');
            if (src.type === 'github-release') {
              preq(typeof src.tag === 'string' && src.tag.length > 0, 'source.tag is required for github-release');
              preq(typeof src.asset === 'string' && src.asset.length > 0, 'source.asset is required for github-release');
            }
            if (src.type === 'url') preq(isHttpsUrl(src.url), 'source.url must be an https URL');
          }
        }
      }
    });
  }

  // Latest version rules
  for (const [appId, list] of versionsByApp.entries()) {
    const published = list.filter(isPublishedVersion);
    if (published.length === 0) continue;
    const latest = published.filter((v) => v.latest === true);
    if (latest.length !== 1) {
      errors.push(`metadata/versions/${appId}/: exactly one published version must have "latest": true (found ${latest.length})`);
    }
  }

  // ---------- Package files: existence, size, checksum, scanning ----------
  for (const v of versions) {
    if (!Array.isArray(v.packages)) continue;
    for (const pkg of v.packages) {
      if (!pkg || !pkg.filename || !pkg.platform) continue;
      const pkey = platformKey(pkg.platform, pkg.architecture);
      const label = `${v.appId}@${v.version}/${pkg.filename}`;
      const resolved = await resolvePackageFile({ root, appId: v.appId, version: v.version, pkg, cacheDir, allowDownload: opts.allowDownload !== false, log });
      const report = {
        appId: v.appId, version: v.version, platformKey: pkey, filename: pkg.filename,
        storage: pkg.storage, declaredSize: pkg.size, actualSize: null, declaredSha256: pkg.sha256,
        actualSha256: null, filePath: resolved.filePath || null, fileSource: resolved.source,
        scanStatus: 'not-run', scanFlags: [], scanNotes: [], approvedByReview: false,
        downloadPath: downloadPath(v.appId, v.version, pkg),
        directDownloadUrl: `${baseUrl}${downloadPath(v.appId, v.version, pkg)}`,
        pageUrl: versionPageUrl(v.appId, v.version, baseUrl), appPageUrl: appPageUrl(v.appId, baseUrl),
        contentType: contentTypeFor(pkg.filename, pkg.contentType), published: isPublishedVersion(v)
      };
      if (!resolved.filePath) {
        errors.push(`${label}: package file not found (${resolved.downloadError || 'add it under packages/ or a github-release source'})`);
        packageReports.push(report);
        continue;
      }
      const stat = await fsp.stat(resolved.filePath);
      report.actualSize = stat.size;
      if (stat.size !== pkg.size) errors.push(`${label}: size mismatch (manifest ${pkg.size}, file ${stat.size})`);
      if (pkg.storage === 'repo' && stat.size > MAX_REPO_PACKAGE_BYTES) {
        errors.push(`${label}: repository package is ${humanSize(stat.size)} — static asset limit is 25 MiB. Use "storage": "r2" with a GitHub Release asset source.`);
      }
      const digest = await sha256File(resolved.filePath);
      report.actualSha256 = digest;
      if (digest !== pkg.sha256) errors.push(`${label}: SHA-256 mismatch (manifest ${pkg.sha256}, file ${digest})`);

      const scan = await scanPackage({ filePath: resolved.filePath, filename: pkg.filename });
      report.scanFlags = scan.flags;
      report.scanNotes = scan.notes;
      if (scan.status === 'review') {
        const review = reviews && reviews[pkg.sha256];
        if (review && review.approved === true && review.reviewedBy && review.date && review.reason) {
          report.scanStatus = 'approved';
          report.approvedByReview = true;
          warnings.push(`${label}: scanner flags approved by manual review (${review.reviewedBy}, ${review.date}): ${scan.flags.join('; ')}`);
        } else {
          report.scanStatus = 'needs-review';
          errors.push(`${label}: scan flagged for manual review — ${scan.flags.join(' ')} If safe, add metadata/scan-reviews.json entry for sha256 ${pkg.sha256} with approved:true, reviewedBy, date and reason.`);
        }
      } else {
        report.scanStatus = 'clean';
      }
      for (const note of scan.notes) warnings.push(`${label}: ${note}`);
      packageReports.push(report);
    }
  }

  // ---------- Immutability against base ref ----------
  if (opts.baseRef) {
    if (!isValidGitRef(root, opts.baseRef)) {
      errors.push(`base ref "${opts.baseRef}" is not a valid git commit; cannot verify release immutability`);
    } else {
      const baseFiles = gitListFiles(root, opts.baseRef);
      for (const rel of baseFiles) {
        if (rel.startsWith('metadata/versions/')) {
          const m = rel.match(/^metadata\/versions\/([^/]+)\/([^/]+)\.json$/);
          if (!m) continue;
          const [, baseAppId, baseVersion] = m;
          const current = versionFilesByPath.get(`${baseAppId}/${baseVersion}`);
          if (!current) {
            errors.push(`${rel}: previously published version was deleted. Keep the version manifest and set "published": false to remove it from listings.`);
            continue;
          }
          const baseManifest = gitShowJson(root, opts.baseRef, rel);
          if (!baseManifest || !Array.isArray(baseManifest.packages)) continue;
          for (const basePkg of baseManifest.packages) {
            const currentPkg = (current.packages || []).find((p) => p && platformKey(p.platform, p.architecture) === platformKey(basePkg.platform, basePkg.architecture));
            if (!currentPkg) {
              errors.push(`${rel}: package for "${platformKey(basePkg.platform, basePkg.architecture)}" was removed from an existing version. Publish a new version instead.`);
              continue;
            }
            if (currentPkg.sha256 !== basePkg.sha256 || currentPkg.size !== basePkg.size || currentPkg.filename !== basePkg.filename) {
              errors.push(`${rel}: published files are immutable — "${platformKey(basePkg.platform, basePkg.architecture)}" was changed from ${basePkg.filename} (${basePkg.sha256.slice(0, 12)}…) to ${currentPkg.filename} (${String(currentPkg.sha256).slice(0, 12)}…). Publish a new version number so existing GuruStore links stay valid.`);
            }
          }
          for (const currentPkg of current.packages || []) {
            const existed = baseManifest.packages.some((p) => platformKey(p.platform, p.architecture) === platformKey(currentPkg.platform, currentPkg.architecture));
            if (!existed) {
              errors.push(`${rel}: new package "${platformKey(currentPkg.platform, currentPkg.architecture)}" was added to an existing version. Publish it under a new version number instead.`);
            }
          }
        } else if (rel.startsWith('metadata/apps/')) {
          const m = rel.match(/^metadata\/apps\/([^/]+)\.json$/);
          if (m && !appsById.has(m[1])) {
            errors.push(`${rel}: previously published application manifest was deleted. Keep the manifest; hide releases with "published": false.`);
          }
        }
      }
    }
  }

  // ---------- Summaries for deployment summary ----------
  const summaryApps = [];
  for (const app of appsById.values()) {
    const appVersions = (versionsByApp.get(app.id) || []).filter(isPublishedVersion).sort((a, b) => (b.latest === true) - (a.latest === true));
    const latest = appVersions.find((v) => v.latest === true) || appVersions[0] || null;
    summaryApps.push({
      id: app.id, name: app.name, developer: app.developer, type: app.type, category: app.category,
      pageUrl: appPageUrl(app.id, baseUrl),
      latestVersion: latest ? latest.version : null,
      versions: appVersions.map((v) => ({ version: v.version, pageUrl: versionPageUrl(app.id, v.version, baseUrl) })),
      packages: packageReports.filter((p) => p.appId === app.id && p.published).map((p) => ({
        version: p.version, platformKey: p.platformKey, filename: p.filename, size: p.declaredSize,
        sha256: p.declaredSha256, directDownloadUrl: p.directDownloadUrl, pageUrl: p.pageUrl, storage: p.storage, scanStatus: p.scanStatus
      }))
    });
  }

  const result = {
    ok: errors.length === 0,
    generatedAt: new Date().toISOString(),
    cdnBaseUrl: baseUrl,
    baseRef: opts.baseRef || null,
    errors, warnings,
    apps: summaryApps,
    versions: versionReports,
    packages: packageReports
  };
  return result;
}

function parseArgs(argv) {
  const args = { baseRef: '', report: '', json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base-ref') args.baseRef = argv[++i] || '';
    else if (argv[i] === '--report') args.report = argv[++i] || '';
    else if (argv[i] === '--json') args.json = true;
    else if (argv[i] === '--no-download') args.allowDownload = false;
  }
  return args;
}

const isCli = process.argv[1] && /validate\.js$/i.test(process.argv[1]);
if (isCli) {
  const args = parseArgs(process.argv.slice(2));
  const result = await validateProject({ baseRef: args.baseRef, allowDownload: args.allowDownload !== false, log: (m) => console.log(`[prepare] ${m}`) });
  if (args.report) {
    await fsp.mkdir(path.dirname(path.resolve(args.report)), { recursive: true });
    await fsp.writeFile(args.report, JSON.stringify(result, null, 2) + '\n', 'utf8');
  }
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const w of result.warnings) console.log(`WARN  ${w}`);
    for (const e of result.errors) console.log(`ERROR ${e}`);
    const clean = result.packages.filter((p) => p.scanStatus === 'clean' || p.scanStatus === 'approved').length;
    console.log(`Validation ${result.ok ? 'PASSED' : 'FAILED'}: ${result.apps.length} app(s), ${result.versions.length} version(s), ${result.packages.length} package(s), ${clean} scan-clean, ${result.warnings.length} warning(s), ${result.errors.length} error(s)`);
    for (const app of result.apps) {
      if (!app.latestVersion) continue;
      console.log(`  ${app.name} (${app.id}) v${app.latestVersion}: ${app.pageUrl}`);
      for (const p of app.packages.filter((x) => x.version === app.latestVersion)) console.log(`    ${p.platformKey} -> ${p.directDownloadUrl}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}
