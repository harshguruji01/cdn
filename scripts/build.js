#!/usr/bin/env node
/**
 * Build the static CDN site into dist/:
 *  - copies src/ and public/
 *  - copies repository-stored packages to dist/downloads/...
 *  - generates application + version pages with SEO metadata and JSON-LD
 *  - generates catalog.json, sitemap.xml and the deployment-ready dist tree
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT, CDN_BASE, PLATFORMS, appPagePath, versionPagePath, appPageUrl, versionPageUrl,
  downloadPath, downloadUrl, humanSize, contentTypeFor, extensionOf, semverCompare,
  loadMetadata, isPublishedVersion, resolvePackageFile
} from './lib/common.js';
import { validateProject } from './validate.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function absUrl(base, url) {
  if (/^https?:\/\//i.test(url || '')) return url;
  return `${base}${url || ''}`;
}

async function copyDir(src, dest, skip = () => false) {
  if (!fs.existsSync(src)) return;
  await fsp.mkdir(dest, { recursive: true });
  for (const entry of await fsp.readdir(src, { withFileTypes: true })) {
    const rel = path.join(path.relative(src, entry.name ? src : src), entry.name);
    if (skip(entry.name, rel)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(s, d, skip);
    else if (entry.isFile()) await fsp.copyFile(s, d);
  }
}

function buildCatalog(root, baseUrl, validation) {
  const { apps, versions } = loadMetadata(root);
  const appById = new Map(apps.map((a) => [a.id, a]));
  const versionsByApp = new Map();
  for (const v of versions) {
    if (!isPublishedVersion(v)) continue;
    if (!versionsByApp.has(v.appId)) versionsByApp.set(v.appId, []);
    versionsByApp.get(v.appId).push(v);
  }
  const pkgReportMap = new Map((validation.packages || []).map((p) => [`${p.appId}/${p.version}/${p.platformKey}`, p]));

  const catalogApps = [];
  for (const [appId, list] of versionsByApp.entries()) {
    const app = appById.get(appId);
    if (!app) continue;
    const sorted = list.slice().sort((a, b) => {
      if ((b.latest === true) - (a.latest === true) !== 0) return (b.latest === true) - (a.latest === true);
      return semverCompare(b.version, a.version);
    });
    const catVersions = sorted.map((v) => {
      const packages = (v.packages || []).map((pkg) => {
        const pkey = `${pkg.platform}-${pkg.architecture}`;
        const bundleKey = `${appId}/${v.version}/${pkey}`;
        const report = pkgReportMap.get(bundleKey);
        const dPath = downloadPath(appId, v.version, pkg);
        return {
          platform: pkg.platform,
          platformLabel: PLATFORMS[pkg.platform]?.label || pkg.platform,
          architecture: pkg.architecture,
          platformKey: pkey,
          filename: pkg.filename,
          extension: extensionOf(pkg.filename),
          contentType: contentTypeFor(pkg.filename, pkg.contentType),
          size: pkg.size,
          sizeLabel: humanSize(pkg.size),
          sha256: pkg.sha256,
          storage: pkg.storage,
          minimumOs: pkg.minimumOs || null,
          downloadPath: dPath,
          directDownloadUrl: `${baseUrl}${dPath}`,
          versionPageUrl: versionPageUrl(appId, v.version, baseUrl),
          appPageUrl: appPageUrl(appId, baseUrl),
          scanStatus: report ? report.scanStatus : 'clean'
        };
      });
      return {
        version: v.version,
        releaseDate: v.releaseDate,
        latest: v.latest === true,
        published: true,
        changelog: v.changelog || [],
        pageUrl: versionPageUrl(appId, v.version, baseUrl),
        pagePath: versionPagePath(appId, v.version),
        packages
      };
    });
    const latestVersion = catVersions.find((v) => v.latest)?.version || catVersions[0]?.version || null;
    const allPackages = catVersions.flatMap((v) => v.packages.map((p) => ({ ...p, version: v.version })));
    const latestPkgs = catVersions.find((v) => v.version === latestVersion)?.packages || [];
    catalogApps.push({
      id: app.id,
      name: app.name,
      type: app.type,
      category: app.category,
      tags: app.tags || [],
      tagline: app.tagline || '',
      description: app.description,
      developer: app.developer,
      icon: app.icon,
      screenshots: app.screenshots || [],
      featured: app.featured === true,
      guruStoreUrl: app.guruStoreUrl || null,
      latestVersion,
      latestReleaseDate: catVersions[0]?.releaseDate || null,
      updatedAt: catVersions.map((v) => v.releaseDate).sort().slice(-1)[0] || null,
      appPageUrl: appPageUrl(app.id, baseUrl),
      appPagePath: appPagePath(app.id),
      platforms: [...new Set(latestPkgs.map((p) => p.platform))],
      packageCount: allPackages.length,
      latestSize: latestPkgs.reduce((sum, p) => sum + (p.size || 0), 0),
      versions: catVersions
    });
  }
  catalogApps.sort((a, b) => (Number(b.featured) - Number(a.featured)) || String(a.name).localeCompare(String(b.name)));
  return {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    cdnBaseUrl: baseUrl,
    brand: {
      name: 'HarshGuruJi CDN',
      storeName: 'GuruStore',
      publisher: 'HarshGuruJi',
      siteUrl: `${baseUrl}/`,
      tagline: 'Fast, verified downloads for GuruStore.'
    },
    apps: catalogApps
  };
}

function renderPrerender(app, version, baseUrl) {
  const latest = version;
  return `
      <div class="prerender">
        <nav class="breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span>${version ? `<a href="${esc(appPageUrl(app.id, baseUrl))}">${esc(app.name)}</a><span>/</span><span>v${esc(version.version)}</span>` : `<span>${esc(app.name)}</span>`}</nav>
        <div class="hero-card">
          <img src="${esc(absUrl(baseUrl, app.icon))}" alt="${esc(app.name)} icon" width="96" height="96">
          <div>
            <h1>${esc(app.name)}</h1>
            <p>${esc(app.description)}</p>
            <p><strong>Version:</strong> ${esc(version.version)} &middot; <strong>Developer:</strong> ${esc(app.developer)}</p>
            <ul>${version.packages.map((p) => `<li><a href="${esc(p.directDownloadUrl)}">Download ${esc(p.platformKey)} — ${esc(p.filename)} (${esc(humanSize(p.size))})</a></li>`).join('')}</ul>
          </div>
        </div>
      </div>`;
}

function buildAppTemplate(template, { app, version, isVersionPage, baseUrl, catalogEntry }) {
  const title = isVersionPage
    ? `${app.name} ${version.version} Download — HarshGuruJi CDN`
    : `${app.name} — Download APK & Desktop Packages | HarshGuruJi CDN`;
  const description = (isVersionPage
    ? `Download ${app.name} ${version.version} for ${version.packages.map((p) => PLATFORMS[p.platform]?.label || p.platform).join(', ')}. Size ${version.packages.map((p) => humanSize(p.size)).join(' / ')}. SHA-256 verified.`
    : app.description
  ).slice(0, 180);
  const canonical = isVersionPage ? versionPageUrl(app.id, version.version, baseUrl) : appPageUrl(app.id, baseUrl);
  const ogImage = absUrl(baseUrl, app.icon?.startsWith('/') ? app.icon : '/assets/og-cover.svg');
  const pageCtx = { appId: app.id, version: isVersionPage ? version.version : null };
  const downloadPkg = version.packages[0];
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: app.name,
    description: app.description,
    applicationCategory: app.type === 'game' ? 'GameApplication' : 'UtilitiesApplication',
    operatingSystem: version.packages.map((p) => PLATFORMS[p.platform]?.label || p.platform).join(', '),
    softwareVersion: version.version,
    fileSize: humanSize(version.packages[0]?.size || 0),
    downloadUrl: downloadPkg?.directDownloadUrl,
    image: absUrl(baseUrl, app.icon),
    author: { '@type': 'Organization', name: app.developer || 'HarshGuruJi' },
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
  };
  let html = template;
  const tokens = {
    '{{TITLE}}': esc(title),
    '{{DESCRIPTION}}': esc(description),
    '{{CANONICAL}}': esc(canonical),
    '{{OG_IMAGE}}': esc(ogImage),
    '{{PRERENDER}}': renderPrerender(app, version, baseUrl),
    '{{PAGE_JSON}}': JSON.stringify(pageCtx).replace(/</g, '\\u003c'),
    '{{JSON_LD}}': JSON.stringify(jsonLd).replace(/</g, '\\u003c')
  };
  for (const [k, v] of Object.entries(tokens)) html = html.split(k).join(v);
  return html;
}

export async function buildProject(opts = {}) {
  const root = opts.root || ROOT;
  const baseUrl = (opts.baseUrl || process.env.CDN_BASE_URL || CDN_BASE).replace(/\/+$/, '');
  const validation = await validateProject({ root, baseRef: opts.baseRef || '', allowDownload: opts.allowDownload !== false, log: opts.log });
  if (!validation.ok) {
    const err = new Error(`Build blocked: validation failed with ${validation.errors.length} error(s).`);
    err.validation = validation;
    throw err;
  }
  const dist = path.join(root, 'dist');
  await fsp.rm(dist, { recursive: true, force: true });
  await fsp.mkdir(dist, { recursive: true });

  // Copy src (skip template) and public
  await copyDir(path.join(root, 'src'), dist, (name) => name === 'template-app.html');
  await copyDir(path.join(root, 'public'), dist);

  const catalog = buildCatalog(root, baseUrl, validation);
  const template = await fsp.readFile(path.join(root, 'src', 'template-app.html'), 'utf8');
  const { apps } = loadMetadata(root);
  const appById = new Map(apps.map((a) => [a.id, a]));

  // Copy repo packages + generate pages
  let copied = 0;
  for (const catApp of catalog.apps) {
    const app = appById.get(catApp.id);
    for (const ver of catApp.versions) {
      const versionManifest = loadMetadata(root).versions.find((v) => v.appId === catApp.id && v.version === ver.version);
      for (const pkg of ver.packages) {
        if (pkg.storage !== 'repo') continue;
        const manifestPkg = versionManifest.packages.find((p) => `${p.platform}-${p.architecture}` === pkg.platformKey);
        const resolved = await resolvePackageFile({ root, appId: catApp.id, version: ver.version, pkg: manifestPkg, allowDownload: false });
        if (!resolved.filePath) throw new Error(`Missing repo package ${pkg.downloadPath}`);
        const dest = path.join(dist, pkg.downloadPath.replace(/^\/+/, ''));
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.copyFile(resolved.filePath, dest);
        copied++;
      }
      // Version page
      const vDir = path.join(dist, 'apps', catApp.id, ver.version);
      await fsp.mkdir(vDir, { recursive: true });
      await fsp.writeFile(path.join(vDir, 'index.html'), buildAppTemplate(template, { app, version: versionManifest, isVersionPage: true, baseUrl, catalogEntry: catApp }), 'utf8');
    }
    // App page (uses latest published version)
    const latestVer = catApp.versions.find((v) => v.version === catApp.latestVersion);
    const latestManifest = loadMetadata(root).versions.find((v) => v.appId === catApp.id && v.version === latestVer.version);
    const aDir = path.join(dist, 'apps', catApp.id);
    await fsp.mkdir(aDir, { recursive: true });
    await fsp.writeFile(path.join(aDir, 'index.html'), buildAppTemplate(template, { app, version: latestManifest, isVersionPage: false, baseUrl, catalogEntry: catApp }), 'utf8');
  }

  await fsp.writeFile(path.join(dist, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n', 'utf8');

  // Sitemap
  const urls = [`${baseUrl}/`];
  for (const app of catalog.apps) {
    urls.push(app.appPageUrl);
    for (const v of app.versions) urls.push(v.pageUrl);
  }
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join('\n')}\n</urlset>\n`;
  await fsp.writeFile(path.join(dist, 'sitemap.xml'), sitemap, 'utf8');
  await fsp.writeFile(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${baseUrl}/sitemap.xml\n`, 'utf8');

  // Deployment artifact metadata (not linked from UI)
  await fsp.mkdir(path.join(dist, '_meta'), { recursive: true });
  await fsp.writeFile(path.join(dist, '_meta', 'validation-report.json'), JSON.stringify(validation, null, 2) + '\n', 'utf8');

  const fileCount = await countFiles(dist);
  return { dist, catalog, validation, copiedPackages: copied, fileCount, urlCount: urls.length };
}

async function countFiles(dir) {
  let n = 0;
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += await countFiles(path.join(dir, e.name));
    else n++;
  }
  return n;
}

const isCli = process.argv[1] && /build\.js$/i.test(process.argv[1]);
if (isCli) {
  const args = process.argv.slice(2);
  let baseRef = '';
  for (let i = 0; i < args.length; i++) if (args[i] === '--base-ref') baseRef = args[++i] || '';
  try {
    const res = await buildProject({ baseRef, log: (m) => console.log(`[prepare] ${m}`) });
    for (const w of res.validation.warnings) console.log(`WARN  ${w}`);
    console.log(`Build complete: ${res.catalog.apps.length} app(s), ${res.catalog.apps.reduce((n, a) => n + a.versions.length, 0)} published version(s), ${res.copiedPackages} bundled package(s), ${res.fileCount} files in dist/`);
    for (const app of res.catalog.apps) {
      console.log(`  ${app.name} v${app.latestVersion} -> ${app.appPageUrl}`);
      for (const p of app.versions.find((v) => v.version === app.latestVersion)?.packages || []) {
        console.log(`    ${p.platformKey}: ${p.directDownloadUrl} (${p.storage}, ${p.sizeLabel})`);
      }
    }
  } catch (e) {
    if (e.validation) {
      for (const w of e.validation.warnings) console.log(`WARN  ${w}`);
      for (const err of e.validation.errors) console.log(`ERROR ${err}`);
    }
    console.error(e.message);
    process.exit(1);
  }
}
