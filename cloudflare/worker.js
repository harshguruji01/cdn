/**
 * HarshGuruJi CDN — Cloudflare Worker for direct package downloads.
 *
 * Runs first only for /downloads/* (see wrangler.toml run_worker_first).
 * All other pages, assets and catalog.json are served directly from the
 * static assets binding (dist/).
 *
 * Download flow:
 *  1. Look up the requested path in /catalog.json (published packages only).
 *     Unknown or unpublished paths return a plain-text 404 — never the homepage.
 *  2. Serve from R2 binding PACKAGES when the object exists (supports Range).
 *  3. Otherwise fall back to a bundled static asset in dist/downloads/... (<= 25 MiB).
 *  4. Attach correct Content-Type, Content-Disposition, checksum and no-sniff headers.
 */

const CORS_EXPOSE = [
  'Content-Disposition', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag',
  'X-CDN-App-Id', 'X-CDN-Version', 'X-CDN-Platform', 'X-CDN-Architecture',
  'X-CDN-Filename', 'X-CDN-File-Size', 'X-CDN-Sha256'
].join(', ');

function textResponse(status, text, extra = {}) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      ...extra
    }
  });
}

function contentDisposition(filename) {
  const ascii = String(filename).replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(String(header).trim());
  if (!m) return { invalid: true };
  const [, s, e] = m;
  if (s === '' && e === '') return { invalid: true };
  if (s === '') {
    const suffix = Number(e);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const start = Number(s);
  let end = e === '' ? size - 1 : Number(e);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return { invalid: true };
  if (end >= size) end = size - 1;
  return { start, end };
}

function packageHeaders(pkg, extra = {}) {
  return {
    'Content-Type': pkg.contentType || 'application/octet-stream',
    'Content-Disposition': contentDisposition(pkg.filename),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': CORS_EXPOSE,
    'X-CDN-App-Id': pkg.appId || '',
    'X-CDN-Version': pkg.version || '',
    'X-CDN-Platform': pkg.platformKey || '',
    'X-CDN-Architecture': pkg.architecture || '',
    'X-CDN-Filename': pkg.filename || '',
    'X-CDN-File-Size': String(pkg.size || 0),
    'X-CDN-Sha256': pkg.sha256 || '',
    ...extra
  };
}

async function loadCatalog(env, url) {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') return null;
  const res = await env.ASSETS.fetch(new Request(new URL('/catalog.json', url.origin).toString(), { method: 'GET' }));
  if (!res || !res.ok) return null;
  return await res.json();
}

function findPackage(catalog, pathname) {
  if (!catalog || !Array.isArray(catalog.apps)) return null;
  for (const app of catalog.apps) {
    for (const version of app.versions || []) {
      for (const pkg of version.packages || []) {
        if (pkg.downloadPath === pathname) {
          return {
            ...pkg,
            appId: app.id,
            appName: app.name,
            version: version.version,
            releaseDate: version.releaseDate,
            appPageUrl: app.appPageUrl,
            versionPageUrl: version.pageUrl
          };
        }
      }
    }
  }
  return null;
}

async function serveFromR2(env, key, pkg, request, rangeHeader) {
  if (!env.PACKAGES || typeof env.PACKAGES.head !== 'function') return null;
  const head = await env.PACKAGES.head(key);
  if (!head) return null;
  const size = Number(head.size);
  const range = parseRange(rangeHeader, size);
  const baseHeaders = packageHeaders(pkg, {
    ETag: head.httpEtag || head.etag || '',
    'Accept-Ranges': 'bytes'
  });
  if (rangeHeader && range?.invalid) {
    return textResponse(416, 'Requested range not satisfiable.\n', { 'Content-Range': `bytes */${size}` });
  }
  const headers = { ...baseHeaders, 'Content-Length': String(range ? range.end - range.start + 1 : size) };
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
  const status = range ? 206 : 200;
  if (request.method === 'HEAD') return new Response(null, { status, headers });
  let obj;
  if (range) obj = await env.PACKAGES.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } });
  else obj = await env.PACKAGES.get(key);
  if (!obj) return null;
  if (obj.etag) headers.ETag = obj.etag;
  return new Response(obj.body, { status, headers });
}

async function serveFromAssets(env, url, pkg, request, rangeHeader) {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') return textResponse(404, `Package not found: ${pkg.filename}\n`);
  const headersIn = {};
  if (rangeHeader) headersIn.Range = rangeHeader;
  const assetReq = new Request(url.toString(), { method: request.method, headers: headersIn });
  const res = await env.ASSETS.fetch(assetReq);
  if (res.status === 416) {
    const headers = packageHeaders(pkg, { 'Content-Range': res.headers.get('Content-Range') || 'bytes */0' });
    return new Response(request.method === 'HEAD' ? null : res.body, { status: 416, headers });
  }
  if (!res || !res.ok) {
    return textResponse(404, `Package not found: ${pkg.filename}. This release is not published or the file is missing from storage.\n`);
  }
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(packageHeaders(pkg))) headers.set(k, v);
  // Keep upstream length/range/etag if present
  headers.set('Accept-Ranges', res.headers.get('Accept-Ranges') || 'bytes');
  if (res.headers.get('Content-Length')) headers.set('Content-Length', res.headers.get('Content-Length'));
  if (res.headers.get('Content-Range')) headers.set('Content-Range', res.headers.get('Content-Range'));
  return new Response(request.method === 'HEAD' ? null : res.body, { status: res.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/downloads/')) {
      // When run_worker_first is not active (e.g. local dev/tests), pass other URLs to static assets.
      if (env.ASSETS && typeof env.ASSETS.fetch === 'function') return env.ASSETS.fetch(request);
      return textResponse(404, 'Not found.\n');
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range',
          'Access-Control-Expose-Headers': CORS_EXPOSE,
          'Access-Control-Max-Age': '86400'
        }
      });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return textResponse(405, 'Method not allowed. Use GET or HEAD.\n', { Allow: 'GET, HEAD, OPTIONS' });
    }

    // Reject encoded traversal or malformed paths before any lookup.
    let decoded;
    try { decoded = decodeURIComponent(url.pathname); } catch { return textResponse(400, 'Malformed download URL.\n'); }
    if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0')) {
      return textResponse(400, 'Malformed download URL.\n');
    }

    let catalog;
    try { catalog = await loadCatalog(env, url); }
    catch { return textResponse(503, 'Download catalog is temporarily unavailable. Try again shortly.\n'); }
    if (!catalog) return textResponse(503, 'Download catalog is temporarily unavailable. Try again shortly.\n');

    const pkg = findPackage(catalog, url.pathname);
    if (!pkg) {
      return textResponse(404, 'Download not found. This link is invalid or the release is no longer published. Open the application page for current versions.\n');
    }

    const key = url.pathname.replace(/^\/+/, '');
    const rangeHeader = request.headers.get('Range');

    try {
      // R2-backed objects first (large packages), then static assets (small repo packages).
      let res = null;
      if (pkg.storage === 'r2') {
        res = await serveFromR2(env, key, pkg, request, rangeHeader);
        if (!res) res = await serveFromAssets(env, url, pkg, request, rangeHeader);
      } else {
        res = await serveFromAssets(env, url, pkg, request, rangeHeader);
        if (res.status === 404) {
          const r2 = await serveFromR2(env, key, pkg, request, rangeHeader);
          if (r2) res = r2;
        }
      }
      return res;
    } catch (e) {
      return textResponse(502, `Download is temporarily unavailable (${pkg.filename}). Try again shortly.\n`);
    }
  }
};
