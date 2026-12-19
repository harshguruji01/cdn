#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { sha256File, humanSize, extensionOf, contentTypeFor } from './lib/common.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/checksum.js <package-file>');
  process.exit(2);
}
const abs = path.resolve(file);
if (!fs.existsSync(abs)) {
  console.error(`File not found: ${abs}`);
  process.exit(1);
}
const stat = fs.statSync(abs);
const hash = await sha256File(abs);
const filename = path.basename(abs);
console.log(JSON.stringify({
  filename,
  extension: extensionOf(filename),
  size: stat.size,
  sizeHuman: humanSize(stat.size),
  sha256: hash,
  contentType: contentTypeFor(filename)
}, null, 2));
