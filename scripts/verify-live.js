#!/usr/bin/env node
/**
 * Verify that a deployed release is actually reachable on the CDN.
 * Checks app pages, version pages and every direct-download URL.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadMetadata } from './lib/common.js';

function parseArgs(argv) {
  const args = { base: process.env.CDN_BASE_URL || 'https://cdn.webguruji.online', catalog: 'dist/catalog.json', report: '', retries: 6, delay: 5000, timeout: 30000 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') args.base = argv[++i] || args.base;
    else if (argv[i] === '--catalog') args.catalog = argv[++i] || args.catalog;
    else if (argv[i] === '--report') args.report = argv[++i] || args.report;
    else if (argv[i] === '--retries') args.retries = Number(argv[++i]) || args.retries;
    else if (argv[i] === '--delay') args.delay = Number(argv[++i]) || args.delay;
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, init, retries, delay) {
  let last;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { ...init, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (res.status < 500) return res;
      last = new Error(`HTTP ${res.status}`);
    } catch (e) { last = e; }
    if (i < retries - 1) await sleep(delay);
  }
  throw last || new Error('request failed');
}

async function checkPage(url, mustContain) {
  const res = await fetchWithRetry(url, { method: 'GET' }, 1, 0);
  const text = await res.text();
  const ok = res.status === 200 && (!mustContain || text.includes(mustContain));
  return { url, status: res.status, ok, detail: ok ? 'page OK' : `page returned ${res.status}` };
}

async function checkDownload(url, pkg) {
  // Range request to avoid downloading the whole file.
  const res = await fetchWithRetry(url, { method: 'GET', headers: { Range: 'bytes=0-0' } }, 6, 5000);
  const cd = res.headers.get('content-disposition') || '';
  const ct = res.headers.get('content-type') || '';
  const cr = res.headers.get('content-range') || '';
  const cl = res.headers.get('content-length') || '';
  const sha = res.headers.get('x-cdn-sha256') || '';
  const total = cr ? Number((cr.split('/')[1] || '').trim()) : Number(cl);
  const problems = [];
  if (!(res.status === 206 || res.status === 200)) problems.push(`HTTP ${res.status}`);
  if (ct.toLowerCase().includes('text/html')) problems.push('content-type is text/html');
  if (!/attachment/i.test(cd)) problems.push('missing Content-Disposition: attachment');
  if (pkg && pkg.filename && !cd.includes(pkg.filename)) problems.push(`filename mismatch (got ${cd})`);
  if (pkg && pkg.size && total && total !== pkg.size) problems.push(`size mismatch (expected ${pkg.size}, got ${total})`);
  if (pkg && pkg.sha256 && sha && sha.toLowerCase() !== String(pkg.sha256).toLowerCase()) problems.push('sha256 header mismatch');
  // Missing-file guard: must not redirect to homepage.
  if (res.redirected) problems.push('unexpected redirect');
  return { url, status: res.status, ok: problems.length === 0, problems, contentType: ct, contentDisposition: cd, size: total || null };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.base.replace(/\/+$/, '');
  const catalogPath = path.resolve(args.catalog);
  if (!fs.existsSync(catalogPath)) {
    console.error(`Catalog not found: ${catalogPath}. Run "npm run build" first.`);
    process.exit(2);
  }
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const results = [];
  const failures = [];

  for (const app of catalog.apps || []) {
    // app page
    const appRes = await checkPage(`${base}/apps/${app.id}/`, app.name);
    results.push({ type: 'app-page', ...appRes });
    if (!appRes.ok) failures.push(appRes);

    // version pages + downloads
    for (const v of (app.versions || [])) {
      const vRes = await checkPage(`${base}/apps/${app.id}/${v.version}/`, app.name);
      results.push({ type: 'version-page', ...vRes });
      if (!vRes.ok) failures.push(vRes);
    }
    for (const pkg of (app.packages || []).filter((p) => p.published !== false)) {
      const r = await checkDownload(pkg.directDownloadUrl, pkg);
      results.push({ type: 'download', ...r });
      if (!r.ok) failures.push(r);
    }
  }

  // catalog itself
  const catRes = await checkPage(`${base}/catalog.json`);
  // catalog is JSON, just ensure 200
  const catHttp = await fetchWithRetry(`${base}/catalog.json`, { method: 'GET' }, 3, 2000);
  results.push({ type: 'catalog', url: `${base}/catalog.json`, status: catHttp.status, ok: catHttp.status === 200, detail: catHttp.status === 200 ? 'catalog OK' : `catalog HTTP ${catHttp.status}` });
  if (catHttp.status !== 200) failures.push({ url: `${base}/catalog.json`, status: catHttp.status });

  // Missing file must return 404 without redirect
  const missingUrl = `${base}/downloads/__verify__/0.0.0/none/missing.bin`;
  const missingRes = await fetch(missingUrl, { method: 'GET', redirect: 'manual' });
  const missingOk = missingRes.status === 404 && !missingRes.headers.get('location');
  results.push({ type: 'missing-file', url: missingUrl, status: missingRes.status, ok: missingOk, detail: missingOk ? '404 without redirect' : `expected 404, got ${missingRes.status}` });
  if (!missingOk) failures.push({ url: missingUrl, status: missingRes.status });

  if (args.report) {
    const dir = path.dirname(path.resolve(args.report));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(args.report, JSON.stringify({ base, generatedAt: new Date().toISOString(), ok: failures.length === 0, total: results.length, failures: failures.length, results }, null, 2) + '\n', 'utf8');
  }

  console.log(`Live verification ${failures.length === 0 ? 'PASSED' : 'FAILED'}: ${results.length} checks, ${failures.length} failure(s).`);
  for (const f of failures) console.log(`  FAIL ${f.url} (${f.status || ''}) ${Array.isArray(f.problems) ? f.problems.join('; ') : ''}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
