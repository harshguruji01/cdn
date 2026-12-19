#!/usr/bin/env node
/**
 * Scaffold a new application manifest.
 * Usage:
 *   node scripts/new-app.js --id my-app --name "My App" --type app --category utility \
 *     --description "..." --developer "HarshGuruJi" --icon /assets/icons/my-app.svg \
 *     --screenshots /assets/screenshots/my-app-1.svg --tags "tool,utility" --featured
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ID_RE, APP_TYPES, CATEGORY_RE } from './lib/common.js';

function parseArgs(argv) {
  const args = { id: '', name: '', type: 'app', category: 'utility', description: '', developer: 'HarshGuruJi', icon: '', screenshots: [], tags: [], featured: false, guruStoreUrl: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--id') args.id = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--type') args.type = argv[++i];
    else if (a === '--category') args.category = argv[++i];
    else if (a === '--description') args.description = argv[++i];
    else if (a === '--developer') args.developer = argv[++i];
    else if (a === '--icon') args.icon = argv[++i];
    else if (a === '--screenshots') args.screenshots = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--tags') args.tags = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--featured') args.featured = true;
    else if (a === '--guru-store-url') args.guruStoreUrl = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.id || !ID_RE.test(args.id)) { console.error('Invalid or missing --id'); process.exit(2); }
if (!args.name || args.name.length < 2) { console.error('Invalid or missing --name'); process.exit(2); }
if (!APP_TYPES.includes(args.type)) { console.error(`--type must be one of: ${APP_TYPES.join(', ')}`); process.exit(2); }
if (!CATEGORY_RE.test(args.category)) { console.error('Invalid --category'); process.exit(2); }
if (!args.description || args.description.length < 10) { console.error('Invalid or missing --description'); process.exit(2); }
if (!args.icon) args.icon = `/assets/icons/${args.id}.svg`;

const manifestPath = path.join(ROOT, 'metadata', 'apps', `${args.id}.json`);
if (fs.existsSync(manifestPath)) { console.error(`App already exists: ${manifestPath}`); process.exit(1); }

const manifest = {
  id: args.id, name: args.name, type: args.type, category: args.category,
  tagline: args.description.slice(0, 90), description: args.description,
  developer: args.developer, icon: args.icon, screenshots: args.screenshots,
  tags: args.tags, featured: args.featured
};
if (args.guruStoreUrl) manifest.guruStoreUrl = args.guruStoreUrl;

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const appDir = path.join(ROOT, 'apps', args.id);
fs.mkdirSync(appDir, { recursive: true });
fs.writeFileSync(path.join(appDir, 'README.md'), `# ${args.name}\n\nApplication ID: \`${args.id}\`\n`, 'utf8');

console.log(`Created app manifest: ${path.relative(ROOT, manifestPath)}`);
console.log(`Next: add a package with "npm run new-release -- --app ${args.id} --version 1.0.0 --file <package> --platform android"`);
