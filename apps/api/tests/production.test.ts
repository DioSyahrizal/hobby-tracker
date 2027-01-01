import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

void test('production SPA fallback, API 404s, public covers and HTTPS origin', async (t) => {
  const password = randomBytes(24).toString('hex');
  Object.assign(process.env, {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://127.0.0.1:1/unused',
    APP_PASSWORD: password,
    JWT_SECRET: randomBytes(32).toString('hex'),
  });
  const { buildApp } = await import('../src/app.js');
  const root = await mkdtemp(path.join(tmpdir(), 'spa-'));
  const webDist = path.join(root, 'dist');
  const uploadsDir = path.join(root, 'uploads');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(webDist);
  await mkdir(uploadsDir);
  await mkdir(path.join(webDist, 'api'));
  await writeFile(path.join(webDist, 'api', 'unknown'), 'not an API response');
  await writeFile(path.join(webDist, 'index.html'), '<html>SPA</html>');
  await writeFile(path.join(uploadsDir, 'other.txt'), 'private');
  const app = await buildApp({ uploadsDir, webDist });
  app.log.level = 'silent';
  t.after(() => app.close());

  assert.equal((await app.inject('/items')).body, '<html>SPA</html>');
  for (const url of [
    '/api/unknown?query=abc',
    '/api',
    '/uploads/other.txt',
    '/uploads/no/such/file',
  ]) {
    const res = await app.inject(url);
    assert.equal(res.statusCode, 404, url);
    assert.match(res.headers['content-type'] ?? '', /application\/json/);
  }
  const host = 'example.test';
  const login = { method: 'POST', url: '/api/auth/login', payload: { password } } as const;
  const res = await app.inject({ ...login, headers: { host, origin: 'https://example.test' } });
  assert.equal(res.statusCode, 200);
  assert.ok(res.cookies[0]?.secure);
  assert.equal(
    (await app.inject({ ...login, headers: { host, origin: 'http://example.test' } })).statusCode,
    403,
  );
});
