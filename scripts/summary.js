#!/usr/bin/env node
/**
 * Print a Markdown deployment summary for GitHub Actions $GITHUB_STEP_SUMMARY.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/common.js';

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }

function parseArgs(argv) {
  const args = { report: '', catalog: 'dist/catalog.json', deployStatus: 'not-run' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--report') args.report = argv[++i] || args.report;
    else if (argv[i] === '--catalog') args.catalog = argv[++i] || args.catalog;
    else if (argv[i] === '--deploy-status') args.deployStatus = argv[++i] || args.deployStatus;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const validation = args.report ? readJson(path.resolve(args.report)) : null;
const catalog = readJson(path.resolve(args.catalog));
const base = (catalog && catalog.cdnBaseUrl) || process.env.CDN_BASE_URL || 'https://cdn.webguruji.online';

const lines = [];
lines.push('## HarshGuruJi CDN deployment summary');
lines.push('');
lines.push(`- **CDN base URL:** ${base}`);
lines.push(`- **Deployment status:** ${args.deployStatus}`);
lines.push(`- **Validation:** ${validation ? (validation.ok ? '✅ passed' : `❌ failed (${validation.errors.length} error(s))`) : 'not available'}`);
if (validation) {
  lines.push(`- **Apps:** ${validation.apps.length}  |  **Versions:** ${validation.versions.length}  |  **Packages:** ${validation.packages.length}`);
  if (validation.errors.length) {
    lines.push('');
    lines.push('### Validation errors');
    for (const e of validation.errors) lines.push(`- ${e}`);
  }
  if (validation.warnings.length) {
    lines.push('');
    lines.push('### Warnings');
    for (const w of validation.warnings) lines.push(`- ${w}`);
  }
}
lines.push('');
lines.push('### Published releases');
lines.push('');
lines.push('| Application | Version | Public page | Direct download | Scan |');
lines.push('|---|---|---|---|---|');
const apps = (catalog && catalog.apps) || (validation && validation.apps) || [];
for (const app of apps) {
  const pkgs = (app.packages || []).filter((p) => p.published !== false);
  if (pkgs.length === 0) {
    lines.push(`| ${app.name} (${app.id}) | ${app.latestVersion || '—'} | [page](${app.pageUrl}) | — | — |`);
    continue;
  }
  for (const p of pkgs) {
    lines.push(`| ${app.name} (${app.id}) | ${p.version} | [page](${p.pageUrl || app.pageUrl}) | [${p.filename}](${p.directDownloadUrl}) | ${p.scanStatus || '—'} |`);
  }
}
lines.push('');
console.log(lines.join('\n'));
