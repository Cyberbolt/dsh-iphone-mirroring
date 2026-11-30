#!/usr/bin/env node
/**
 * Static checks on the published package shape.
 *
 * These are the things a unit test cannot see: the manifest's own fields, the
 * file list, locale parity between English and Chinese, the detail documents
 * and their single image, the icon, and the bundle patch. Run by `pnpm check`
 * after `pnpm build`, so `dist/` is expected to exist.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const failures = [];
const notes = [];

function fail(message) {
  failures.push(message);
}

function note(message) {
  notes.push(message);
}

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

function exists(relative) {
  return fs.existsSync(path.join(root, relative));
}

const manifest = JSON.parse(read('package.json'));

// ── manifest ───────────────────────────────────────────────────────────────
if (manifest.name !== 'dsh-iphone-mirroring') fail(`package name is ${manifest.name}`);
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(String(manifest.version))) {
  fail(`version ${manifest.version} is not semver`);
}
if (manifest.type !== 'module') fail('package must be type: module');
if (manifest.license !== 'MIT') fail('license must be MIT');
if (manifest.engines?.node === undefined) fail('engines.node is missing');
if (manifest.engines?.dsh === undefined) fail('engines.dsh is missing');
if (manifest.publishConfig?.access !== 'public') fail('publishConfig.access must be public');
if (manifest.dependencies !== undefined && Object.keys(manifest.dependencies).length > 0) {
  fail('the plugin must stay runtime-dependency free (dependencies present)');
}
if (manifest.peerDependencies !== undefined && Object.keys(manifest.peerDependencies).length > 0) {
  fail('peerDependencies would be installed into every profile; keep the plugin dependency free');
}
if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml')
  fail('dsh.bundle.patch must point at ./cordis.patch.yml');
if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web');
if (!Array.isArray(manifest.dsh?.client?.inject))
  fail('dsh.client.inject must list the client services');

// ── exports and files ──────────────────────────────────────────────────────
const exportsMap = manifest.exports ?? {};
for (const [key, value] of Object.entries(exportsMap)) {
  const target = typeof value === 'string' ? value : (value.default ?? value.types);
  if (key.includes('*')) {
    const pattern = target.replace('*', '');
    if (!pattern.includes('/')) continue;
    continue;
  }
  if (typeof target === 'string' && !exists(target))
    fail(`export ${key} points at missing ${target}`);
}
for (const entry of manifest.files ?? []) {
  if (entry.includes('*')) {
    note(`files entry has a glob (checked by hand): ${entry}`);
    continue;
  }
  if (!exists(entry)) fail(`files entry does not exist: ${entry}`);
}
for (const required of ['dist/index.js', 'dist/index.d.ts', 'client/client.js']) {
  if (!exists(required)) fail(`missing build artifact or client file: ${required}`);
}

// ── locale parity ──────────────────────────────────────────────────────────
function shape(value, prefix = '') {
  const keys = [];
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const next = prefix === '' ? key : `${prefix}.${key}`;
      keys.push(next, ...shape(child, next));
    }
  }
  return keys;
}

const localeFiles = fs
  .readdirSync(path.join(root, 'locale'))
  .filter((file) => file.endsWith('.json'));
if (!localeFiles.includes('en.json')) fail('locale/en.json is missing');
if (!localeFiles.includes('zh.json')) fail('locale/zh.json is missing');

const locales = {};
for (const file of localeFiles) {
  locales[file] = JSON.parse(read(`locale/${file}`));
  if (typeof locales[file].meta?.title !== 'string') fail(`${file}: meta.title is missing`);
  if (typeof locales[file].meta?.description !== 'string')
    fail(`${file}: meta.description is missing`);
  if (locales[file].meta?.description.length < 120) fail(`${file}: meta.description is too short`);
  const detail = locales[file].meta?.detail;
  if (typeof detail !== 'string') {
    fail(`${file}: meta.detail is missing`);
    continue;
  }
  if (!detail.startsWith('docs/') || !detail.endsWith('.md'))
    fail(`${file}: meta.detail must point at docs/*.md`);
  if (!exists(detail)) {
    fail(`${file}: meta.detail ${detail} does not exist`);
    continue;
  }
  const document = read(detail).trim();
  const imageLines = document.split('\n').filter((line) => line.trim() !== '');
  if (imageLines.length !== 1) fail(`${detail} must contain exactly one image line`);
  if (!/^!\[[^\]]+\]\([^)]+\)$/.test(imageLines[0] ?? ''))
    fail(`${detail} must be one markdown image with alt text`);
  const imagePath = /\(([^)]+)\)/.exec(imageLines[0] ?? '')?.[1];
  if (imagePath !== undefined && !exists(path.posix.join(path.posix.dirname(detail), imagePath))) {
    fail(`${detail} references a missing image ${imagePath}`);
  }
}
if (locales['en.json'] !== undefined && locales['zh.json'] !== undefined) {
  const en = shape(locales['en.json']).sort();
  const zh = shape(locales['zh.json']).sort();
  if (JSON.stringify(en) !== JSON.stringify(zh))
    fail('locale/en.json and locale/zh.json do not have the same keys');
}

// ── icon and preview ───────────────────────────────────────────────────────
function checkSvg(relative, { maxBytes, viewBox }) {
  if (!exists(relative)) {
    fail(`${relative} is missing`);
    return;
  }
  const bytes = fs.statSync(path.join(root, relative)).size;
  if (bytes > maxBytes) fail(`${relative} is ${bytes} bytes, over the ${maxBytes} byte limit`);
  const text = read(relative);
  if (!/<svg[\s>]/.test(text)) fail(`${relative} is not an SVG`);
  if (/<script|<foreignObject|<text/.test(text))
    fail(`${relative} must not contain script, foreignObject or text`);
  if (viewBox !== undefined && !text.includes(viewBox))
    fail(`${relative} must declare viewBox="${viewBox}"`);
}

checkSvg('icon.svg', { maxBytes: 256 * 1024 });
checkSvg('docs/preview.svg', { maxBytes: 1024 * 1024, viewBox: '0 0 640 300' });

// ── bundle patch ───────────────────────────────────────────────────────────
const patch = read('cordis.patch.yml');
if (!patch.includes('id: iphone-mirroring'))
  fail('cordis.patch.yml is missing the iphone-mirroring row');
if (!patch.includes("'dsh-iphone-mirroring'"))
  fail('cordis.patch.yml must reference the package by name');

// ── docs ───────────────────────────────────────────────────────────────────
for (const file of [
  'README.md',
  'README.zh.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'THIRD_PARTY_NOTICES.zh.md',
]) {
  if (!exists(file)) fail(`${file} is missing`);
}
for (const phrase of ['iphone_tap', 'mirroir-mcp', 'cordis.patch.yml']) {
  if (!read('README.md').includes(phrase)) fail(`README.md does not mention ${phrase}`);
}
if (!read('LICENSE').includes('MIT License')) fail('LICENSE is not the MIT text');

// ── source hygiene ─────────────────────────────────────────────────────────
const SKIP = new Set(['node_modules', 'dist', '.git', '.pnpm-store', '.pnpm-state', 'coverage']);
function walk(relative, visit) {
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const next = relative === '' ? entry.name : path.join(relative, entry.name);
    if (entry.isDirectory()) walk(next, visit);
    else visit(next);
  }
}

let skillSeen = false;
walk('', (file) => {
  if (!/\.(ts|js|mjs|md|yml|json)$/.test(file)) return;
  if (file === 'docs/upstream-tools.json') return;
  // This file names the markers it looks for.
  if (file === 'scripts/check-package.mjs') return;
  const text = read(file);
  if (/\b(TODO|FIXME|XXX)\b/.test(text)) fail(`${file} still contains a TODO/FIXME marker`);
  if (file === 'src/plugin/skill-manual.ts') skillSeen = text.length > 3000;
});
if (!skillSeen) fail('the bundled skill manual looks too small');

// ── report ─────────────────────────────────────────────────────────────────
for (const message of notes) console.log(`note: ${message}`);
if (failures.length > 0) {
  for (const message of failures) console.error(`check-package: ${message}`);
  process.exit(1);
}
console.log(
  `check-package: ok (${manifest.name}@${manifest.version}, ${localeFiles.length} locales, detail documents, icon, patch, docs)`,
);
