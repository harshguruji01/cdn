#!/usr/bin/env node
/**
 * Package scanner — flags suspicious files for manual review before publication.
 * No external dependencies. Detects:
 *  - extension / magic-byte mismatch
 *  - double extensions (invoice.pdf.exe)
 *  - EICAR anti-malware test signature
 *  - ZIP-family entries with path traversal or dangerous nested executables/scripts
 *  - empty files
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { extensionOf } from './lib/common.js';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const ZIP_EXTS = new Set(['apk', 'xapk', 'apks', 'aab', 'zip', 'ipa']);
const DANGEROUS_NESTED = /\.(exe|scr|bat|cmd|com|pif|ps1|vbs|js|jse|wsf|lnk|hta|msi|reg|dll)$/i;
const DOUBLE_EXT = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|jpg|jpeg|png|gif|txt|mp3|mp4|mov|zip|rar|csv)\.(exe|scr|bat|cmd|com|pif|vbs|js|ps1|msi|apk)$/i;

async function scanEicar(filePath) {
  const needle = Buffer.from(EICAR, 'utf8');
  const fh = await fsp.open(filePath, 'r');
  try {
    const chunkSize = 512 * 1024;
    const buf = Buffer.alloc(chunkSize + needle.length);
    let pos = 0;
    let carry = 0;
    while (true) {
      const { bytesRead } = await fh.read(buf, carry, chunkSize, pos);
      if (bytesRead <= 0) break;
      const total = carry + bytesRead;
      if (buf.subarray(0, total).includes(needle)) return true;
      carry = Math.min(needle.length - 1, total);
      buf.copy(buf, 0, total - carry, total);
      pos += bytesRead;
    }
    return false;
  } finally {
    await fh.close();
  }
}

function readUInt64LE(buf, off) {
  return Number(buf.readBigUInt64LE(off));
}

/** Parse ZIP central directory entries without extracting. */
async function scanZipEntries(filePath) {
  const entries = [];
  const fh = await fsp.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const tailSize = Math.min(stat.size, 128 * 1024);
    const tail = Buffer.alloc(tailSize);
    await fh.read(tail, 0, tailSize, stat.size - tailSize);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return { valid: false, entries };
    const totalEntries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdSize === 0 || cdOffset === 0xffffffff || cdSize === 0xffffffff) return { valid: true, entries };
    if (cdSize > 8 * 1024 * 1024) return { valid: true, entries };
    if (cdOffset + cdSize > stat.size) return { valid: false, entries };
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    let p = 0;
    for (let i = 0; i < totalEntries && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString('utf8');
      entries.push(name);
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { valid: true, entries };
  } finally {
    await fh.close();
  }
}

async function readHead(filePath, n = 512) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

async function readTail(filePath, n = 1024) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const size = Math.min(n, stat.size);
    const buf = Buffer.alloc(size);
    await fh.read(buf, 0, size, stat.size - size);
    return buf;
  } finally { await fh.close(); }
}

function magicCheck(ext, head, tail) {
  const hex = (buf, n) => buf.subarray(0, n).toString('hex');
  switch (ext) {
    case 'apk': case 'xapk': case 'apks': case 'aab': case 'zip': case 'ipa': {
      const sig = hex(head, 4);
      return ['504b0304', '504b0506', '504b0708'].includes(sig);
    }
    case 'exe': return hex(head, 2) === '4d5a';
    case 'msi': return hex(head, 8) === 'd0cf11e0a1b11ae1';
    case 'dmg': return tail.includes(Buffer.from('koly')) || hex(head, 4) === '627a30' || hex(head, 3) === '425a68';
    case 'pkg': return head.subarray(0, 4).toString('latin1') === 'xar!';
    case 'deb': return head.subarray(0, 8).toString('latin1') === '!<arch>\n';
    case 'rpm': return hex(head, 4) === 'edabeedb';
    case '7z': return hex(head, 6) === '377abcaf271c';
    case 'appimage': return hex(head, 4) === '7f454c46';
    case 'tar.gz': return hex(head, 2) === '1f8b';
    default: return true;
  }
}

/**
 * Scan a package file.
 * @returns {Promise<{status:'clean'|'review', flags:string[], notes:string[]}>}
 */
export async function scanPackage({ filePath, filename }) {
  const flags = [];
  const notes = [];
  const ext = extensionOf(filename);
  const stat = await fsp.stat(filePath);
  if (stat.size === 0) flags.push('File is empty (0 bytes).');
  const head = await readHead(filePath);
  const tail = await readTail(filePath);

  if (DOUBLE_EXT.test(filename)) flags.push(`Filename uses a risky double extension: ${filename}`);
  if (!magicCheck(ext, head, tail)) flags.push(`File signature does not match the .${ext} extension (possible extension spoofing).`);

  if (await scanEicar(filePath)) flags.push('EICAR anti-malware test signature detected.');

  if (ZIP_EXTS.has(ext) && magicCheck(ext, head, tail)) {
    const zip = await scanZipEntries(filePath);
    if (!zip.valid) {
      notes.push('ZIP central directory could not be parsed fully; archive may be truncated or unusual.');
    } else {
      for (const name of zip.entries) {
        const normalized = name.replace(/\\/g, '/');
        if (normalized.startsWith('/') || normalized.split('/').includes('..') || /^[A-Za-z]:/.test(normalized)) {
          flags.push(`Archive entry has unsafe path traversal: ${name}`);
        }
        if (DANGEROUS_NESTED.test(normalized)) {
          flags.push(`Archive contains nested executable/script: ${name}`);
        }
      }
      if (zip.entries.length === 0) notes.push('Archive has no readable entries (empty or unsupported ZIP variant).');
    }
    if (ext === 'apk' && zip.valid && zip.entries.length > 0) {
      const hasManifest = zip.entries.some((n) => n === 'AndroidManifest.xml');
      if (!hasManifest) notes.push('APK archive does not contain AndroidManifest.xml at the root; verify this is a real APK.');
    }
  }

  return { status: flags.length ? 'review' : 'clean', flags, notes };
}

// CLI
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('scan.js')) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/scan.js <package-file>');
    process.exit(2);
  }
  const result = await scanPackage({ filePath: file, filename: file.split(/[\\/]/).pop() });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'clean' ? 0 : 1);
}
