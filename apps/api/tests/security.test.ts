import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { itemCreateSchema, itemUpdateSchema } from '@hobby-track/shared';
import sharp from 'sharp';
import { convertCover } from '../src/lib/cover-image.js';
import { openCover, removeCover, saveCover } from '../src/lib/uploads.js';

const password = randomBytes(16).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test',
  APP_PASSWORD: password,
  JWT_SECRET: randomBytes(32).toString('hex'),
  DATABASE_URL: 'postgresql://127.0.0.1:1/unused',
});
const { buildApp } = await import('../src/app.js');

const login = { method: 'POST', url: '/api/auth/login', payload: { password } } as const;
const id = randomUUID();

void test('owner login, 30-day cookie, logout and protected endpoints', async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  assert.equal((await app.inject('/api/health')).statusCode, 200);
  assert.equal((await app.inject({ ...login, payload: { password: 'wrong' } })).statusCode, 401);
  const response = await app.inject(login);
  assert.equal(response.statusCode, 200);
  const cookie = response.cookies[0];
  assert.ok(cookie);
  assert.equal(cookie.name, 'auth_token');
  assert.equal(cookie.maxAge, 2592000);
  assert.ok(cookie.httpOnly);
  assert.equal(cookie.sameSite, 'Strict');
  const cookies = { auth_token: cookie.value };
  assert.equal((await app.inject({ url: '/api/auth/me', cookies })).statusCode, 200);
  const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies });
  assert.equal(logout.statusCode, 200);
  assert.equal(logout.cookies[0]?.value, '');
  for (const url of [
    '/api/auth/me',
    '/api/items',
    '/api/settings',
    '/api/mood-tags',
    '/api/search/books?q=book',
  ]) {
    assert.equal((await app.inject(url)).statusCode, 401, url);
  }
  for (const url of ['/api/items', '/api/recommend', '/api/mood-tags', `/api/items/${id}/cover`]) {
    assert.equal((await app.inject({ url, method: 'POST' })).statusCode, 401, url);
  }
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/items/${id}` })).statusCode, 401);
});

void test('reject missing or invalid claims, expiry, wrong algorithm and tampering', async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  const exp = Math.floor(Date.now() / 1000) + 60;
  const valid = app.jwt.sign({ sub: 'owner' }, { expiresIn: '1m' });
  for (const token of [
    `${valid}tampered`,
    app.jwt.sign({ sub: 'owner' }),
    app.jwt.sign({ sub: 'owner' }, { expiresIn: '-1s' }),
    app.jwt.sign({ sub: 'owner' }, { algorithm: 'HS512', expiresIn: '1m' }),
    app.jwt.sign({ sub: 'guest', exp } as unknown as { sub: 'owner' }),
    app.jwt.sign({ exp } as unknown as { sub: 'owner' }),
  ]) {
    const res = await app.inject({ url: '/api/auth/me', cookies: { auth_token: token } });
    assert.equal(res.statusCode, 401);
  }
});

void test('origin checks, finite timeouts, login body limit and per-peer throttling', async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  assert.equal(app.server.requestTimeout, 60_000);
  assert.equal(app.server.timeout, 30_000);
  const host = 'localhost:5173';
  const headers = { host, origin: 'http://localhost:5173' };
  assert.equal((await app.inject({ ...login, headers })).statusCode, 200);
  for (const origin of ['null', 'http://other.test', 'http://localhost:51730']) {
    assert.equal((await app.inject({ ...login, headers: { host, origin } })).statusCode, 403);
  }
  assert.equal(
    (await app.inject({ ...login, payload: { password: 'a'.repeat(9000) } })).statusCode,
    413,
  );
  for (let i = 0; i < 6; i++) {
    const res = await app.inject({
      ...login,
      remoteAddress: '192.0.2.1',
      headers: { 'x-forwarded-for': `192.0.2.${String(i)}` },
      payload: { password: 'wrong' },
    });
    assert.equal(res.statusCode, i === 5 ? 429 : 401);
    if (i === 5) assert.ok(res.headers['retry-after']);
  }
  assert.equal((await app.inject({ ...login, remoteAddress: '192.0.2.2' })).statusCode, 200);
});

void test('only the configured local tunnel separates visitor quotas', async (t) => {
  const tunnel = await buildApp({ cloudflareTunnel: true });
  const direct = await buildApp({ cloudflareTunnel: false });
  t.after(() => Promise.all([tunnel.close(), direct.close()]).then(() => undefined));
  function attempt(app: typeof tunnel, peer: string, visitor: string, forwarded = '192.0.2.80') {
    return app.inject({
      ...login,
      remoteAddress: peer,
      headers: { 'cf-connecting-ip': visitor, 'x-forwarded-for': forwarded },
    });
  }

  for (let i = 1; i <= 6; i++) {
    const visitor = '192.0.2.' + String(i);
    assert.equal((await attempt(tunnel, '127.0.0.1', visitor)).statusCode, 200);
    const expected = i === 6 ? 429 : 200;
    assert.equal((await attempt(direct, '127.0.0.1', visitor)).statusCode, expected);
    assert.equal((await attempt(tunnel, '198.51.100.1', visitor)).statusCode, expected);
    assert.equal(
      (await attempt(tunnel, '127.0.0.1', visitor + ', 192.0.2.99', visitor)).statusCode,
      expected,
    );
    // The plugin groups IPv6 addresses from the same /64.
    assert.equal(
      (await attempt(tunnel, '127.0.0.1', '2001:db8::' + String(i), visitor)).statusCode,
      expected,
    );
  }
  assert.equal((await attempt(tunnel, '127.0.0.1', '2001:db8:1::1')).statusCode, 200);
});

void test('generic writes reject unsafe URLs, and cleanup cannot cross the uploads root', async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), 'covers-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'uploads');
  await mkdir(root);
  const name = `${id}.webp`;
  const outside = path.join(base, name);
  await writeFile(outside, 'unchanged');
  const input = { title: 'Example', type: 'game' };
  for (const url of [
    `/uploads/../${name}`,
    `/uploads/%2e%2e%2f${name}`,
    `/uploads/..\\${name}`,
    '/uploads/other.webp',
    '//example.com/cover',
    'data:image/png,test',
    'file:///tmp/test',
    'javascript:void(0)',
  ]) {
    assert.equal(itemUpdateSchema.safeParse({ coverUrl: url }).success, false);
    await removeCover(root, url);
  }
  const local = `/uploads/${name}`;
  assert.equal(itemCreateSchema.safeParse({ ...input, coverUrl: local }).success, false);
  assert.ok(
    itemCreateSchema.safeParse({ ...input, coverUrl: 'https://example.com/a.jpg' }).success,
  );
  await symlink(outside, path.join(root, name));
  assert.equal(await openCover(root, name), undefined);
  await removeCover(root, local);
  assert.equal(await readFile(outside, 'utf8'), 'unchanged');
  const saved = await saveCover(root, Buffer.from('test'));
  await removeCover(root, saved);
  assert.equal(await openCover(root, path.basename(saved)), undefined);
});

void test('JPEG, PNG, WebP conversion and rejection of mismatched, oversized or truncated images', async () => {
  const create = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: 'red' } });
  for (const format of ['png', 'jpeg', 'webp'] as const) {
    const bytes = await create(1400, 700).toFormat(format).toBuffer();
    const output = await convertCover(bytes, `image/${format}`);
    const meta = await sharp(output).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 1200, 600]);
    await assert.rejects(convertCover(bytes.subarray(0, 20), `image/${format}`));
  }
  await assert.rejects(convertCover(Buffer.from('<svg/>'), 'image/png'));
  await assert.rejects(convertCover(await create(10, 10).webp().toBuffer(), 'image/jpeg'));
  await assert.rejects(convertCover(await create(8193, 1).png().toBuffer(), 'image/png'));
  await assert.rejects(convertCover(await create(4001, 4000).png().toBuffer(), 'image/png'));
});

void test('upstream deadlines include reading the response and errors omit credentials', async (t) => {
  const { fetchJson } = await import('../src/lib/http.js');
  const url = 'https://example.test/?key=synthetic';
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener('abort', () => {
              controller.error(new Error(url));
            });
          },
        }),
      ),
  );
  await assert.rejects(fetchJson(url, { upstream: 'Example', timeoutMs: 20 }), {
    message: 'Example timed out',
    statusCode: 502,
  });
  fetchMock.mock.mockImplementation(async () => {
    throw new Error(url);
  });
  await assert.rejects(fetchJson(url, { upstream: 'Example' }), {
    message: 'Example request failed',
  });
});
