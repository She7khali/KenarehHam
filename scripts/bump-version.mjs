#!/usr/bin/env node
// Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--dry]
// Sets the same version in the root package.json and every workspace package.json.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dry = args.includes('--dry');
const target = args.find((a) => a !== '--dry');

if (!target) {
  console.error('Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--dry]');
  process.exit(1);
}

const files = [join(root, 'package.json')];
for (const dir of ['apps', 'packages']) {
  const base = join(root, dir);
  if (!existsSync(base)) continue;
  for (const name of readdirSync(base, { withFileTypes: true })) {
    const p = join(base, name.name, 'package.json');
    if (name.isDirectory() && existsSync(p)) files.push(p);
  }
}

const current = JSON.parse(readFileSync(files[0], 'utf8')).version;
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
if (!m) {
  console.error(`Root version "${current}" is not X.Y.Z`);
  process.exit(1);
}
const [maj, min, pat] = m.slice(1).map(Number);

let next;
if (target === 'patch') next = `${maj}.${min}.${pat + 1}`;
else if (target === 'minor') next = `${maj}.${min + 1}.0`;
else if (target === 'major') next = `${maj + 1}.0.0`;
else if (/^\d+\.\d+\.\d+$/.test(target)) next = target;
else {
  console.error(`Invalid bump "${target}"`);
  process.exit(1);
}

console.log(`${current} -> ${next}${dry ? ' (dry run)' : ''}`);
for (const f of files) {
  const raw = readFileSync(f, 'utf8');
  const updated = raw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`);
  console.log(`  ${f.slice(root.length + 1)}`);
  if (!dry) writeFileSync(f, updated);
}
