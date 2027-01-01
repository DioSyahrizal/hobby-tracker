import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { checkNode, collect, decision } from './security-policy.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const baseline = json('.github/security-baseline.json');
const node = readFileSync('.nvmrc', 'utf8').trim();
const pin = json('package.json').packageManager;
const version = /^pnpm@(\d+\.\d+\.\d+)\+sha512\.[a-f0-9]{128}$/.exec(pin)?.[1];
assert(version, 'Pin pnpm with the Corepack SHA-512 digest');
const lock = parse(readFileSync('pnpm-lock.yaml', 'utf8'));
const packages = Object.keys(lock.packages);
assert(packages.length && Object.keys(lock.importers).length >= 4, 'Incomplete workspace lock');

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  assert(response.ok, url + ' returned ' + response.status);
  return response.json();
}

async function advisories(repo) {
  const rows = [];
  for (let page = 1; ; page++) {
    const batch = await download(
      'https://api.github.com/repos/' + repo + '/security-advisories?per_page=100&page=' + page,
    );
    assert(Array.isArray(batch), 'Invalid advisory feed for ' + repo);
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
}

function scan() {
  // Isolate the two inputs from project ignore rules. The pnpm executable isn't a lockfile dependency.
  const cwd = mkdtempSync(join(tmpdir(), 'hobby-osv-'));
  try {
    copyFileSync('pnpm-lock.yaml', join(cwd, 'pnpm-lock.yaml'));
    writeFileSync(
      join(cwd, 'package-lock.json'),
      JSON.stringify({
        name: 'toolchain',
        lockfileVersion: 3,
        packages: { '': { dependencies: { pnpm: version } }, 'node_modules/pnpm': { version } },
      }),
    );
    const run = spawnSync(
      'osv-scanner',
      [
        'scan',
        'source',
        '--offline',
        '--download-offline-databases',
        '--all-packages',
        '--format',
        'json',
        '--output-file',
        'report.json',
        '-L',
        'pnpm-lock.yaml',
        '-L',
        'package-lock.json',
      ],
      {
        cwd,
        stdio: 'inherit',
        env: { ...process.env, OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY: join(cwd, 'osv') },
      },
    );
    if (run.error) throw run.error;
    assert([0, 1].includes(run.status), 'OSV Scanner failed');
    const report = json(join(cwd, 'report.json'));
    if (run.status === 1) {
      assert(
        report.results.some((r) => r.packages.some((p) => p.vulnerabilities?.length)),
        'Unexpected scanner failure',
      );
    }
    return report;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const report = scan();
const vendors = [];
for (const repo of [
  'pnpm/pnpm',
  'isaacs/node-glob',
  'fastify/fastify',
  'fastify/fastify-jwt',
  'nearform/fast-jwt',
  'fastify/fastify-multipart',
  'fastify/fastify-static',
  'lovell/sharp',
]) {
  vendors.push(...(await advisories(repo)));
}

const matches = collect(report, packages, 'pnpm@' + version, vendors);
console.log(
  'Checked %d lockfile versions, pnpm %s, %d supplemental records. %d matches.',
  packages.length,
  version,
  vendors.length,
  matches.length,
);
for (const finding of matches) {
  const result = decision(finding, baseline, today);
  console.log(JSON.stringify({ ...finding, result }));
  if (result === 'block') process.exitCode = 1;
}
checkNode(
  node,
  await download('https://nodejs.org/dist/index.json'),
  await download('https://raw.githubusercontent.com/nodejs/Release/main/schedule.json'),
  today,
);
console.log('Node %s passed release-line and security update checks.', node);
