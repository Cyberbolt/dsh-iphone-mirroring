#!/usr/bin/env node
/**
 * Vendor the pinned mirroir-mcp release into `vendor/`.
 *
 * The binary is deliberately not committed: `engine.pin.json` records the
 * release, the asset and both checksums, and this script downloads that exact
 * asset, verifies it against the pin and against the release's `SHA256SUMS`,
 * extracts the single member and writes the manifest the packaging checks and
 * the plugin panel read (`vendor/engine.json`). A cache hit costs one hash and
 * no network, so `prepack` can call it on every pack.
 *
 * Usage:
 *   node scripts/vendor-engine.mjs                 download if needed, verify, write the manifest
 *   node scripts/vendor-engine.mjs --verify        offline: fail unless vendor/ matches the pin
 *   node scripts/vendor-engine.mjs --bump <ver>    retarget the pin at a release, then vendor it
 *   node scripts/vendor-engine.mjs --check-latest  exit 1 when upstream has a newer release
 *
 * `--verify` (alias `--require-vendor`) is what `prepack` and the publishing
 * check use: a package that ships without the engine is worse than a failed
 * build. `--json` prints machine-readable output for the update workflow.
 *
 * Exit codes: 0 success, 1 failure.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const PIN_PATH = path.join(root, 'engine.pin.json');
const USER_AGENT = 'dsh-iphone-mirroring-vendor-engine';
const NETWORK_TIMEOUT_MS = 120_000;

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (flag) => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};

const verifyOnly = has('--verify') || has('--require-vendor');
const bumpTo = valueOf('--bump');
const checkLatest = has('--check-latest');
const asJson = has('--json');

/**
 * Progress goes to stderr: `prepack` runs this script before `npm pack`, and
 * anything on stdout would corrupt `npm pack --json` for the release workflow.
 * `--json` output is the one thing that does use stdout.
 */
function log(message) {
  if (!asJson) process.stderr.write(`${message}\n`);
}

function note(message) {
  if (!asJson) process.stderr.write(`vendor-engine: ${message}\n`);
}

class VendorError extends Error {}

function fail(message) {
  throw new VendorError(message);
}

function readJson(filePath, what) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    fail(`${what} is missing (${path.relative(root, filePath)}).`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${what} is not valid JSON: ${error.message}`);
  }
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function short(hex) {
  return String(hex).slice(0, 12);
}

function pinFile() {
  const pin = readJson(PIN_PATH, 'engine.pin.json');
  // The plugin supports Apple Silicon Macs only, and the host gate refuses
  // anything else before the engine runs. A pin for another platform would ship
  // a binary the plugin cannot use, so re-pinning is allowed only for arm64.
  if (pin.platform !== 'darwin' || pin.arch !== 'arm64') {
    fail(
      `engine.pin.json pins ${pin.platform}/${pin.arch}; this plugin supports Apple Silicon (darwin/arm64) only.`,
    );
  }
  return pin;
}

function binaryPath(pin) {
  return path.resolve(root, pin.vendoredTo);
}

function manifestPath(pin) {
  return path.resolve(root, pin.manifest);
}

function authHeaders() {
  const token = process.env['GITHUB_TOKEN'] ?? process.env['GH_TOKEN'];
  return {
    'user-agent': USER_AGENT,
    ...(token === undefined || token === '' ? {} : { authorization: `Bearer ${token}` }),
  };
}

async function fetchOrFail(url, what) {
  let response;
  try {
    response = await fetch(url, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    });
  } catch (error) {
    fail(`could not reach ${url} for ${what}: ${error.message}`);
  }
  if (!response.ok) fail(`${what}: ${url} answered HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

/** Parse `sha256sum` output into a name → digest map. */
function parseSums(text) {
  const sums = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (match !== null) sums.set(match[2], match[1]);
  }
  return sums;
}

/** The digest the release publishes for the pinned asset. */
async function publishedDigest(pin) {
  const url = pin.sha256sumsUrl;
  const sums = parseSums((await fetchOrFail(url, 'SHA256SUMS')).toString('utf8'));
  const digest = sums.get(pin.asset);
  if (digest === undefined) {
    fail(
      `${pin.asset} is not listed in SHA256SUMS (found: ${[...sums.keys()].join(', ') || 'nothing'}).`,
    );
  }
  return digest;
}

/** Same lookup, but a release whose SHA256SUMS cannot be read is not fatal. */
async function publishedDigestOrUndefined(pin) {
  try {
    return await publishedDigest(pin);
  } catch (error) {
    note(`${error.message} Continuing with the pin's checksum only.`);
    return undefined;
  }
}

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const next = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(next));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

/** Extract the single member the pin names out of the release tarball. */
function extractMember(archive, pin) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirroir-engine-'));
  try {
    const file = path.join(workDir, path.basename(pin.asset));
    fs.writeFileSync(file, archive);
    try {
      execFileSync('tar', ['-xzf', file, '-C', workDir], { stdio: 'pipe' });
    } catch (error) {
      fail(`could not extract ${pin.asset}: ${error.message}`);
    }
    const expected = path.join(workDir, pin.member);
    if (fs.existsSync(expected) && fs.statSync(expected).isFile()) {
      return fs.readFileSync(expected);
    }
    // Some upstream archives wrap the member in a directory; accept exactly one file.
    const found = listFiles(workDir).filter((entry) => path.basename(entry) === pin.member);
    if (found.length === 1) return fs.readFileSync(String(found[0]));
    fail(`${pin.asset} does not contain a single member named ${pin.member}.`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  return Buffer.alloc(0);
}

/** GitHub's contents API answers with base64 JSON; a raw fetch answers with text. */
function decodeContents(buffer) {
  const text = buffer.toString('utf8');
  if (!text.trimStart().startsWith('{')) return text;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    fail(`could not parse the contents API answer: ${error.message}`);
  }
  if (parsed.encoding !== 'base64' || typeof parsed.content !== 'string') {
    fail('the contents API answer carried neither raw text nor base64 content.');
  }
  return Buffer.from(parsed.content, 'base64').toString('utf8');
}

/** Ensure the upstream licence text is next to the binary; returns its digest. */
async function ensureLicense(pin, { refresh = false } = {}) {
  const file = path.resolve(root, pin.license.file);
  if (!refresh && fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes('Apache License') && text.includes('Version 2.0')) return sha256File(file);
    note(`${pin.license.file} does not look like the Apache-2.0 text; fetching it again.`);
  }
  const text = decodeContents(await fetchOrFail(pin.license.url, 'the upstream LICENSE'));
  if (!text.includes('Apache License') || !text.includes('Version 2.0')) {
    fail(`${pin.license.url} did not return the Apache-2.0 text.`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  log(`license: wrote ${pin.license.file} (${Buffer.byteLength(text)} bytes, Apache-2.0)`);
  return sha256File(file);
}

/** What a verified vendor tree looks like, or every reason it is not one. */
function inspect(pin) {
  const problems = [];
  const binary = binaryPath(pin);
  if (!fs.existsSync(binary)) {
    problems.push(`${path.relative(root, binary)} is missing`);
  } else {
    const stat = fs.statSync(binary);
    if (stat.size !== pin.binaryBytes) {
      problems.push(
        `${path.relative(root, binary)} is ${stat.size} bytes, the pin says ${pin.binaryBytes}`,
      );
    }
    const digest = sha256File(binary);
    if (digest !== pin.binarySha256) {
      problems.push(
        `${path.relative(root, binary)} sha256 is ${short(digest)}, the pin says ${short(pin.binarySha256)}`,
      );
    }
  }
  const manifest = manifestPath(pin);
  if (!fs.existsSync(manifest)) {
    problems.push(`${path.relative(root, manifest)} is missing`);
  } else {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    } catch {
      parsed = undefined;
      problems.push(`${path.relative(root, manifest)} is not valid JSON`);
    }
    if (parsed !== undefined) {
      if (parsed.version !== pin.version) {
        problems.push(`the manifest names ${parsed.version}, the pin names ${pin.version}`);
      }
      if (parsed.binarySha256 !== pin.binarySha256) {
        problems.push('the manifest binarySha256 does not match the pin');
      }
      if (parsed.bytes !== pin.binaryBytes)
        problems.push('the manifest bytes do not match the pin');
    }
  }
  const license = path.resolve(root, pin.license.file);
  if (!fs.existsSync(license)) {
    problems.push(`${pin.license.file} is missing`);
  } else {
    const text = fs.readFileSync(license, 'utf8');
    if (!text.includes('Apache License') || !text.includes('Version 2.0')) {
      problems.push(`${pin.license.file} does not contain the Apache-2.0 text`);
    }
  }
  return problems;
}

function writeManifest(pin) {
  const manifest = {
    name: pin.name,
    version: pin.version,
    release: pin.release,
    platform: pin.platform,
    arch: pin.arch,
    asset: pin.asset,
    url: pin.url,
    tarballSha256: pin.tarballSha256,
    binarySha256: pin.binarySha256,
    bytes: pin.binaryBytes,
    license: { spdx: pin.license.spdx, file: pin.license.file },
    vendoredBy: 'scripts/vendor-engine.mjs',
    vendoredAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(manifestPath(pin)), { recursive: true });
  fs.writeFileSync(manifestPath(pin), `${JSON.stringify(manifest, null, 2)}\n`);
}

function writeBinary(pin, bytes) {
  const target = binaryPath(pin);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(temp, bytes, { mode: 0o755 });
  fs.chmodSync(temp, 0o755);
  fs.renameSync(temp, target);
}

/** Download, verify and install the pinned release. */
async function vendor(pin) {
  log(`vendor: mirroir-mcp ${pin.version} ← ${pin.url}`);
  const archive = await fetchOrFail(pin.url, pin.asset);
  const archiveDigest = sha256(archive);
  if (archiveDigest !== pin.tarballSha256) {
    fail(`${pin.asset} sha256 is ${archiveDigest}, the pin says ${pin.tarballSha256}.`);
  }
  const published = await publishedDigestOrUndefined(pin);
  if (published !== undefined && published !== archiveDigest) {
    fail(`the release publishes ${published} for ${pin.asset}, the download is ${archiveDigest}.`);
  }
  const binary = extractMember(archive, pin);
  const digest = sha256(binary);
  if (digest !== pin.binarySha256 || binary.length !== pin.binaryBytes) {
    fail(
      `${pin.member} is ${binary.length} bytes / ${digest}, the pin says ${pin.binaryBytes} bytes / ${pin.binarySha256}.`,
    );
  }
  writeBinary(pin, binary);
  writeManifest(pin);
  const licenseDigest = await ensureLicense(pin);
  if (pin.license.sha256 !== '' && pin.license.sha256 !== licenseDigest) {
    note(
      `${pin.license.file} sha256 is ${short(licenseDigest)}, the pin says ${short(pin.license.sha256)}; the licence text may have been refreshed upstream.`,
    );
  }
  return digest;
}

/** Candidate pin fields for a release, before the binary is downloaded. */
function skeleton(version, tarballSha256) {
  const previous = pinFile();
  const owner = previous.repository.replace(/^https:\/\/github\.com\//, '');
  const release = `v${version}`;
  const base = `${previous.repository}/releases/download/${release}`;
  const asset = `${previous.name}-${previous.platform}-${previous.arch}.tar.gz`;
  return {
    name: previous.name,
    version,
    repository: previous.repository,
    release,
    platform: previous.platform,
    arch: previous.arch,
    asset,
    url: `${base}/${asset}`,
    sha256sumsUrl: `${base}/SHA256SUMS`,
    tarballSha256,
    member: previous.member,
    vendoredTo: previous.vendoredTo,
    manifest: previous.manifest,
    binarySha256: '',
    binaryBytes: 0,
    license: {
      spdx: previous.license.spdx,
      file: previous.license.file,
      url: `https://api.github.com/repos/${owner}/contents/LICENSE?ref=${release}`,
      sha256: '',
    },
  };
}

async function bump(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(version)) {
    fail(`--bump needs a version like 0.54.0, got "${version}".`);
  }
  const draft = skeleton(version, '');
  const tarballSha256 = await publishedDigest(draft);
  const pin = skeleton(version, tarballSha256);
  log(`bump: mirroir-mcp ${pin.version} (${pin.asset}, ${short(tarballSha256)})`);
  const archive = await fetchOrFail(pin.url, pin.asset);
  if (sha256(archive) !== tarballSha256)
    fail(`${pin.asset} does not match the published SHA256SUMS.`);
  const binary = extractMember(archive, pin);
  pin.binarySha256 = sha256(binary);
  pin.binaryBytes = binary.length;
  pin.license.sha256 = await ensureLicense(pin, { refresh: true });
  fs.writeFileSync(PIN_PATH, `${JSON.stringify(pin, null, 2)}\n`);
  writeBinary(pin, binary);
  writeManifest(pin);
  log(
    `bump: pinned ${pin.version} — binary ${pin.binaryBytes} bytes ${short(pin.binarySha256)}, licence ${short(pin.license.sha256)}`,
  );
}

function isNewer(left, right) {
  const parse = (value) => value.split('-')[0].split('.').map(Number);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function latest() {
  const pinned = pinFile();
  const api = pinned.repository.replace('https://github.com/', 'https://api.github.com/repos/');
  const body = await fetchOrFail(`${api}/releases/latest`, 'the latest release');
  let release;
  try {
    release = JSON.parse(body.toString('utf8'));
  } catch (error) {
    fail(`could not parse the latest release: ${error.message}`);
  }
  const tag = String(release.tag_name ?? '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+/.test(tag)) {
    fail(`the latest release tag is not a version: "${release.tag_name}"`);
  }
  const behind = tag !== pinned.version && isNewer(tag, pinned.version);
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ latest: tag, pinned: pinned.version, behind })}\n`);
  } else {
    log(`upstream ${tag}, pinned ${pinned.version}${behind ? ' (behind)' : ' (current)'}`);
  }
  return behind ? 1 : 0;
}

async function main() {
  if (checkLatest) return latest();
  if (bumpTo !== undefined) {
    await bump(bumpTo);
    return 0;
  }
  const pin = pinFile();
  if (verifyOnly) {
    const problems = inspect(pin);
    if (problems.length > 0) {
      for (const problem of problems) note(problem);
      fail('the bundled engine is not in place; run `pnpm vendor:engine`.');
    }
    log(
      `vendor-engine: ok (mirroir-mcp ${pin.version}, ${pin.binaryBytes} bytes, sha256 ${short(pin.binarySha256)})`,
    );
    return 0;
  }
  const problems = inspect(pin);
  if (problems.length === 0) {
    log(
      `vendor-engine: up to date (mirroir-mcp ${pin.version}, sha256 ${short(pin.binarySha256)})`,
    );
    return 0;
  }
  await vendor(pin);
  const remaining = inspect(pin);
  if (remaining.length > 0) fail(`vendor finished but the tree still looks wrong: ${remaining[0]}`);
  log(
    `vendor-engine: vendored mirroir-mcp ${pin.version} (${pin.binaryBytes} bytes, sha256 ${short(pin.binarySha256)}) to ${pin.vendoredTo}`,
  );
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(
    `vendor-engine: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
