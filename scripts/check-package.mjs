#!/usr/bin/env node
/**
 * Static checks on the published package shape.
 *
 * These are the things a unit test cannot see: the manifest's own fields, the
 * file list, locale parity between English and Chinese, the detail documents
 * and their single image, the icon, and the bundle patch. Run by `pnpm check`
 * after `pnpm build`, so `dist/` is expected to exist.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const failures = [];
const notes = [];

/** Publishing must refuse a package without its engine; a dev checkout may not have one. */
const requireVendor = process.argv.includes('--require-vendor');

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
if (JSON.stringify(manifest.os) !== JSON.stringify(['darwin']))
  fail('package.json must declare os: ["darwin"] (Apple Silicon Macs only)');
if (JSON.stringify(manifest.cpu) !== JSON.stringify(['arm64']))
  fail('package.json must declare cpu: ["arm64"] (Apple Silicon Macs only)');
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
if (!(manifest.files ?? []).includes('vendor'))
  fail('files must list vendor, or the published package ships without its engine');
for (const entry of manifest.files ?? []) {
  if (entry.includes('*')) {
    note(`files entry has a glob (checked by hand): ${entry}`);
    continue;
  }
  if (entry === 'vendor') {
    if (!exists('vendor')) {
      if (requireVendor) fail('vendor/ is empty: run `pnpm vendor:engine` before packing');
      else note('vendor/ is absent in this checkout, so no engine is bundled here');
    }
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

// ── bundled engine ─────────────────────────────────────────────────────────
function sha256Of(relative) {
  return createHash('sha256')
    .update(fs.readFileSync(path.join(root, relative)))
    .digest('hex');
}

const pin = JSON.parse(read('engine.pin.json'));
for (const key of [
  'name',
  'version',
  'repository',
  'release',
  'asset',
  'url',
  'tarballSha256',
  'binarySha256',
  'binaryBytes',
  'vendoredTo',
  'manifest',
]) {
  if (pin[key] === undefined || pin[key] === '') fail(`engine.pin.json is missing ${key}`);
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(String(pin.version)))
  fail(`engine.pin.json version ${pin.version} is not semver`);
if (pin.release !== `v${pin.version}`)
  fail(`engine.pin.json release ${pin.release} does not tag ${pin.version}`);
if (pin.platform !== 'darwin' || pin.arch !== 'arm64')
  fail(
    `engine.pin.json pins ${pin.platform}/${pin.arch}; this plugin supports Apple Silicon (darwin/arm64) only`,
  );
if (!String(pin.url).startsWith(`${pin.repository}/releases/download/${pin.release}/`))
  fail('engine.pin.json url does not point into the pinned release');
if (!/^[0-9a-f]{64}$/.test(String(pin.tarballSha256)))
  fail('engine.pin.json tarballSha256 is not a digest');
if (!/^[0-9a-f]{64}$/.test(String(pin.binarySha256)))
  fail('engine.pin.json binarySha256 is not a digest');
if (pin.license?.spdx !== 'Apache-2.0') fail('engine.pin.json license.spdx must be Apache-2.0');
if (!(manifest.files ?? []).includes('engine.pin.json'))
  fail('files must list engine.pin.json so the provenance ships with the package');

const baseline = JSON.parse(read('docs/upstream-tools.json'));
if (baseline.server?.version !== pin.version) {
  fail(
    `docs/upstream-tools.json was generated from mirroir-mcp ${baseline.server?.version ?? '?'}, the pin is ${pin.version}; run \`pnpm sync:upstream\``,
  );
}
if (!read('src/engine/bundled.ts').includes(`BUNDLED_VERSION = '${pin.version}'`)) {
  fail(`src/engine/bundled.ts does not pin BUNDLED_VERSION = '${pin.version}'`);
}
if (!read('src/engine/bin.ts').includes('BUNDLED_VERSION')) {
  fail('src/engine/bin.ts must re-export BUNDLED_VERSION');
}

if (!exists(pin.license.file)) {
  fail(`${pin.license.file} is missing: the Apache-2.0 text must ship with the binary`);
} else {
  const license = read(pin.license.file);
  if (!license.includes('Apache License') || !license.includes('Version 2.0'))
    fail(`${pin.license.file} is not the Apache-2.0 text`);
}

if (exists(pin.manifest) && exists(pin.vendoredTo)) {
  const vendored = JSON.parse(read(pin.manifest));
  if (vendored.version !== pin.version)
    fail(`${pin.manifest} names ${vendored.version}, the pin names ${pin.version}`);
  if (vendored.binarySha256 !== pin.binarySha256)
    fail(`${pin.manifest} binarySha256 does not match engine.pin.json`);
  if (vendored.bytes !== pin.binaryBytes)
    fail(`${pin.manifest} bytes do not match engine.pin.json`);
  const bytes = fs.statSync(path.join(root, pin.vendoredTo)).size;
  if (bytes !== pin.binaryBytes)
    fail(`${pin.vendoredTo} is ${bytes} bytes, the pin says ${pin.binaryBytes}`);
  const digest = sha256Of(pin.vendoredTo);
  if (digest !== pin.binarySha256)
    fail(`${pin.vendoredTo} sha256 is ${digest}, the pin says ${pin.binarySha256}`);
} else if (requireVendor) {
  fail(`the bundled engine is missing (${pin.vendoredTo}); run \`pnpm vendor:engine\``);
} else {
  note('no vendored engine in this checkout: its checksum was not verified');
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
for (const phrase of [
  'iphone_tap',
  'mirroir-mcp',
  'cordis.patch.yml',
  'bundled',
  'vendor/',
  'Apple Silicon',
]) {
  if (!read('README.md').includes(phrase)) fail(`README.md does not mention ${phrase}`);
}
const notices = `${read('THIRD_PARTY_NOTICES.md')}\n${read('THIRD_PARTY_NOTICES.zh.md')}`;
if (!/redistribut/i.test(notices))
  fail('THIRD_PARTY_NOTICES must state that the engine binary is redistributed');
if (!notices.includes('Apache-2.0')) fail('THIRD_PARTY_NOTICES must name the Apache-2.0 licence');
if (!notices.includes(pin.version))
  fail(`THIRD_PARTY_NOTICES must name the redistributed version ${pin.version}`);
if (!notices.includes(pin.binarySha256))
  fail('THIRD_PARTY_NOTICES must name the redistributed binary sha256');
if (!read('LICENSE').includes('MIT License')) fail('LICENSE is not the MIT text');

// ── source hygiene ─────────────────────────────────────────────────────────
const SKIP = new Set([
  'node_modules',
  'dist',
  '.git',
  '.pnpm-store',
  '.pnpm-state',
  'coverage',
  'vendor',
]);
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
