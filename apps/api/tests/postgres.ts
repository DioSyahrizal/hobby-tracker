import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const migrationsFolder = fileURLToPath(new URL('../drizzle/', import.meta.url));

function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

// Never use the developer's DATABASE_URL, credentials, uploads or existing volumes.
export async function startPostgres(t: TestContext) {
  const password = randomBytes(24).toString('hex');
  const name = `hobby-test-${randomUUID()}`;
  docker(
    'run',
    '--rm',
    '-d',
    '--name',
    name,
    '--tmpfs',
    '/var/lib/postgresql/data',
    '-p',
    '127.0.0.1::5432',
    '-e',
    `POSTGRES_PASSWORD=${password}`,
    'postgres:16-alpine',
  );
  const cleanups: (() => Promise<void>)[] = [];
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      docker('stop', '-t', '1', name);
    }
  });
  const binding = docker('port', name, '5432/tcp');
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const connectionString = `postgresql://postgres:${password}@${binding}/postgres`;
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 1000 });
  cleanups.push(() => pool.end());
  for (let i = 0; ; i++) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (error) {
      if (i >= 40) throw error;
      await delay(250);
    }
  }
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: connectionString,
    APP_PASSWORD: randomBytes(16).toString('hex'),
    JWT_SECRET: randomBytes(32).toString('hex'),
  };
  return { pool, env, cleanups };
}
