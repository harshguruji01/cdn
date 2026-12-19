import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { validateProject } from '../scripts/validate.js';
import { scanPackage } from '../scripts/scan.js';
import { ROOT, sha256File } from '../scripts/lib/common.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('validate: sample project passes', async () => {
  const result = await validateProject({ root: ROOT, baseRef: '', allowDownload: true });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.apps.length, 2);
  assert.equal(result.packages.length, 4);
});

test('validate: detects tampered checksum', async () => {
  const tmp = path.join(os.tmpdir(), 'cdn-tmp-validate-' + Date.now());
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(ROOT, tmp, { recursive: true });
  // tamper
  const manifestPath = path.join(tmp, 'metadata', 'versions', 'guru-quiz', '1.0.0.json');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  m.packages[0].sha256 = '0'.repeat(64);
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
  const result = await validateProject({ root: tmp, baseRef: '', allowDownload: true });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => /SHA-256 mismatch/.test(e)), result.errors.join('\n'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('validate: detects duplicate download path', async () => {
  const tmp = path.join(os.tmpdir(), 'cdn-tmp-dup-' + Date.now());
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(ROOT, tmp, { recursive: true });
  const manifestPath = path.join(tmp, 'metadata', 'versions', 'guru-quiz', '1.0.0.json');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  // duplicate guru-study's android package path by changing appId/version? Instead duplicate platform within same version
  m.packages.push({ ...m.packages[0] });
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
  const result = await validateProject({ root: tmp, baseRef: '', allowDownload: true });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => /duplicate/i.test(e)), result.errors.join('\n'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('validate: base ref immutability blocks changing published file', async () => {
  // requires git; skip if not a git repo
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    // init a temp git repo
    const { spawnSync } = await import('node:child_process');
    const tmp = path.join(os.tmpdir(), 'cdn-tmp-git-' + Date.now());
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.cpSync(ROOT, tmp, { recursive: true });
    spawnSync('git', ['init'], { cwd: tmp });
    spawnSync('git', ['config', 'user.email', 't@t.com'], { cwd: tmp });
    spawnSync('git', ['config', 'user.name', 't'], { cwd: tmp });
    spawnSync('git', ['add', '-A'], { cwd: tmp });
    spawnSync('git', ['commit', '-m', 'base'], { cwd: tmp });
    const baseRef = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: tmp, encoding: 'utf8' }).stdout.trim();
    // tamper published package sha (and file)
    const pkgPath = path.join(tmp, 'packages', 'guru-quiz', '1.0.0', 'android', 'guru-quiz.apk');
    fs.appendFileSync(pkgPath, '\n');
    const manifestPath = path.join(tmp, 'metadata', 'versions', 'guru-quiz', '1.0.0.json');
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    m.packages[0].size = fs.statSync(pkgPath).size;
    m.packages[0].sha256 = await sha256File(pkgPath);
    fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
    const result = await validateProject({ root: tmp, baseRef, allowDownload: true });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => /immutable/i.test(e)), result.errors.join('\n'));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scanner: flags EICAR signature', async () => {
  const tmp = path.join(os.tmpdir(), 'cdn-eicar.zip');
  fs.writeFileSync(tmp, 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
  const r = await scanPackage({ filePath: tmp, filename: 'eicar.zip' });
  assert.equal(r.status, 'review');
  assert.ok(r.flags.some((f) => /EICAR/i.test(f)));
  fs.rmSync(tmp, { force: true });
});

test('scanner: clean sample apk', async () => {
  const p = path.join(ROOT, 'packages', 'guru-quiz', '1.0.0', 'android', 'guru-quiz.apk');
  const r = await scanPackage({ filePath: p, filename: 'guru-quiz.apk' });
  assert.equal(r.status, 'clean');
});

test('worker: serves repo package with correct headers (unit via import)', async () => {
  // Build dist first
  const { spawnSync } = await import('node:child_process');
  spawnSync('node', ['scripts/build.js'], { cwd: ROOT, stdio: 'ignore' });
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'catalog.json'), 'utf8'));
  const pkg = catalog.apps.find((a) => a.id === 'guru-quiz').versions[0].packages[0];
  const worker = (await import('../cloudflare/worker.js')).default;
  const env = { ASSETS: { fetch: async (req) => {
    const u = new URL(req.url);
    const fsPath = path.join(ROOT, 'dist', u.pathname.replace(/^\/+/, ''));
    if (fs.existsSync(fsPath) && fs.statSync(fsPath).isFile()) {
      const buf = fs.readFileSync(fsPath);
      const range = req.headers.get('Range');
      if (range) {
        const m = range.match(/bytes=(\d+)-(\d*)/);
        const start = m ? Number(m[1]) : 0;
        const end = m && m[2] ? Number(m[2]) : buf.length - 1;
        const slice = buf.subarray(start, end + 1);
        return new Response(slice, { status: 206, headers: { 'content-type': 'application/octet-stream', 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': String(slice.length), 'accept-ranges': 'bytes' } });
      }
      return new Response(buf, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(buf.length), 'accept-ranges': 'bytes' } });
    }
    return new Response('not found', { status: 404 });
  } } };
  // valid download
  const req = new Request(`https://cdn.webguruji.online${pkg.downloadPath}`, { method: 'GET', headers: { Range: 'bytes=0-0' } });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 206);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  assert.match(res.headers.get('content-disposition') || '', new RegExp(pkg.filename));
  assert.equal(res.headers.get('x-cdn-sha256'), pkg.sha256);
  // missing file -> 404 no redirect
  const missing = await worker.fetch(new Request('https://cdn.webguruji.online/downloads/nope/0.0.0/none/x.bin', { method: 'GET' }), env);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('location'), null);
  // method not allowed
  const post = await worker.fetch(new Request(`https://cdn.webguruji.online${pkg.downloadPath}`, { method: 'POST' }), env);
  assert.equal(post.status, 405);
});
