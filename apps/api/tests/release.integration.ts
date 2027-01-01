import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import journal from '../drizzle/meta/_journal.json' with { type: 'json' };
import { migrationsFolder, startPostgres } from './postgres.js';

void test('release checks the candidate journal and seed before changing live files', async (t) => {
  const { pool, env, cleanups } = await startPostgres(t);
  const root = await mkdtemp(path.join(tmpdir(), 'hobby-release-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const api = path.join(root, 'apps/api');
  const bin = path.join(root, 'bin');
  await mkdir(bin);
  await mkdir(path.join(api, 'node_modules'), { recursive: true });
  await symlink(new URL('../node_modules/pg', import.meta.url), path.join(api, 'node_modules/pg'));
  await writeFile(path.join(api, '.env'), 'DATABASE_URL=' + env.DATABASE_URL, { mode: 0o600 });
  const script = await readFile(new URL('../../../scripts/release.sh', import.meta.url), 'utf8');
  const sha = 'a'.repeat(40);

  // Closed PATH. Only Node and mkdir are real. The probe uses the temporary database.
  await symlink(process.execPath, path.join(bin, 'node'));
  await symlink('/bin/mkdir', path.join(bin, 'mkdir'));
  async function stub(name: string, body: string) {
    await writeFile(path.join(bin, name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o700 });
  }
  await stub(
    'git',
    `
    case "$*" in
      'branch --show-current') echo main ;;
      'diff --quiet'|'diff --cached --quiet'|fetch*|merge-base*) ;;
      'rev-parse HEAD'|'rev-parse FETCH_HEAD') echo "$SHA" ;;
      "show $SHA:.nvmrc") echo "$NODE_VERSION" ;;
      "show $SHA:apps/api/drizzle/meta/_journal.json") echo "$JOURNAL" ;;
      "merge --ff-only $SHA") echo MUTATE-checkout ;;
      *) exit 1 ;;
    esac
  `,
  );
  await stub('corepack', 'echo MUTATE-"$2"');
  await stub('pm2', 'echo MUTATE-pm2');
  await stub('curl', `echo '{"status":"ok"}'`);

  function release(candidate = journal) {
    const run = spawnSync('/bin/bash', ['-se', '--', root, sha], {
      cwd: root,
      env: {
        PATH: bin,
        SHA: sha,
        JOURNAL: JSON.stringify(candidate),
        NODE_VERSION: process.versions.node,
      },
      input: script,
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.ifError(run.error);
    return run;
  }
  function expectBlocked(candidate = journal) {
    const run = release(candidate);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Database readiness check failed/);
    assert.doesNotMatch(run.stdout, /MUTATE/);
  }
  expectBlocked();
  await migrate(drizzle(pool), { migrationsFolder });
  expectBlocked();
  await pool.query('INSERT INTO settings (id) VALUES (1)');
  expectBlocked({ ...journal, entries: journal.entries.slice(0, -1) });
  const ready = release();
  assert.equal(ready.status, 0, ready.stderr);
  assert.deepEqual(ready.stdout.match(/MUTATE-\w+/g), [
    'MUTATE-checkout',
    'MUTATE-install',
    'MUTATE-build',
    'MUTATE-pm2',
  ]);
  assert.match(ready.stdout, /Health check passed/);
});
