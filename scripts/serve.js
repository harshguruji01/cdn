#!/usr/bin/env node
/**
 * Local development server that emulates the production CDN:
 *  - serves dist/ static files and generated app/version pages
 *  - handles /downloads/* exactly like cloudflare/worker.js
 *  - optional local R2 folder .r2/ (keys like downloads/<app>/<ver>/<platform>/<file>)
 *
 * Usage: node scripts/serve.js [--port 8788] [--dir dist]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { ROOT, EXTENSION_TYPES, CDN_BASE } from './lib/common.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function parseArgs(argv) {
  const out = { port: 8788, dir: 'dist', baseUrl: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') out.port = Number(argv[++i]) || 8788;
    else if (argv[i] === '--dir') out.dir = argv[++i] || 'dist';
    else if (argv[i] === '--base-url') out.baseUrl = argv[++i] || '';
  }
  return out;
}

export async function startServer(opts = {}) {
  const root = opts.root || ROOT;
  const dist = path.resolve(root, opts.dir || 'dist');
  const r2Dir = path.join(root, '.r2');
  const port = opts.port ?? 8788;
  const baseUrl = (opts.baseUrl || process.env.CDN_BASE_URL || CDN_BASE).replace(/\/+$/, '');
  if (!fs.existsSync(dist)) throw new Error(`dist/ not found at ${dist}. Run "npm run build" first.`);

  const readCatalog = () => JSON.parse(fs.readFileSync(path.join(dist, 'catalog.json'), 'utf8'));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = url.pathname;
      let decoded;
      try { decoded = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
      if (decoded.includes('..')) { res.writeHead(400); return res.end('Bad request'); }

      if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, service: 'harshguruji-cdn-local' }));
      }

      if (pathname.startsWith('/downloads/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
          return res.end('Method not allowed. Use GET or HEAD.\n');
        }
        const catalog = readCatalog();
        let pkg = null;
        let appName = '', version = '';
        for (const app of catalog.apps) {
          for (const v of app.versions) {
            for (const p of v.packages) {
              if (p.downloadPath === pathname) { pkg = p; appName = app.name; version = v.version; }
            }
          }
        }
        if (!pkg) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end('Download not found. This link is invalid or the release is no longer published.\n');
        }
        const key = pathname.replace(/^\/+/, '');
        const candidates = [path.join(r2Dir, key), path.join(dist, key)].filter((p) => fs.existsSync(p) && fs.statSync(p).isFile());
        if (candidates.length === 0) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(`Package not found: ${pkg.filename}. This release is not published or the file is missing from storage.\n`);
        }
        const filePath = candidates[0];
        const stat = fs.statSync(filePath);
        const headers = {
          'Content-Type': pkg.contentType || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${pkg.filename}"; filename*=UTF-8''${encodeURIComponent(pkg.filename)}`,
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Accept-Ranges': 'bytes',
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
          'X-CDN-App-Id': pkg.appId || catalog.apps.find((a) => a.versions.some((v) => v.packages.includes(pkg)))?.id || '',
          'X-CDN-Version': version,
          'X-CDN-Platform': pkg.platformKey,
          'X-CDN-Architecture': pkg.architecture,
          'X-CDN-Filename': pkg.filename,
          'X-CDN-File-Size': String(pkg.size),
          'X-CDN-Sha256': pkg.sha256,
          ETag: `"${pkg.sha256.slice(0, 16)}"`
        };
        let status = 200, start = 0, end = stat.size - 1;
        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
          if (!m || (m[1] === '' && m[2] === '')) {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
            return res.end();
          }
          if (m[1] === '') {
            const suffix = Number(m[2]);
            start = Math.max(0, stat.size - suffix);
          } else {
            start = Number(m[1]);
            end = m[2] === '' ? stat.size - 1 : Math.min(Number(m[2]), stat.size - 1);
          }
          if (!Number.isFinite(start) || start > end || start >= stat.size) {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
            return res.end();
          }
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
        }
        headers['Content-Length'] = String(end - start + 1);
        res.writeHead(status, headers);
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }

      // Static site
      let rel = decoded.replace(/^\/+/, '');
      let filePath = path.join(dist, rel);
      if (!filePath.startsWith(dist)) { res.writeHead(403); return res.end('Forbidden'); }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        // clean URL: /apps/foo -> /apps/foo/index.html already handled; otherwise 404 page
        const notFound = path.join(dist, '404.html');
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return fs.existsSync(notFound) ? fs.createReadStream(notFound).pipe(res) : res.end('Not found');
      }
      const ext = path.extname(filePath).toLowerCase();
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' };
      if (ext === '.html') headers['Cache-Control'] = 'no-cache';
      if (pathname === '/catalog.json') { headers['Access-Control-Allow-Origin'] = '*'; headers['Cache-Control'] = 'public, max-age=60'; }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Local CDN server error: ' + e.message);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { server, port: server.address().port, dist, baseUrl };
}

const isCli = process.argv[1] && /serve\.js$/i.test(process.argv[1]);
if (isCli) {
  const args = parseArgs(process.argv.slice(2));
  const { port, dist } = await startServer(args);
  console.log(`HarshGuruJi CDN local server: http://127.0.0.1:${port}/`);
  console.log(`Serving ${dist} (downloads use the same headers as cloudflare/worker.js)`);
}
