import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { migrationsFolder, startPostgres } from './postgres.js';
import sharp from 'sharp';
import {
  activeLimitErrorSchema,
  itemSchema,
  itemListResponseSchema,
  moodTagSchema,
  moodTagsResponseSchema,
  recommendResponseSchema,
  settingsSchema,
} from '@hobby-track/shared';

void test('API workflows against disposable PostgreSQL', async (t) => {
  const { pool, env, cleanups } = await startPostgres(t);
  await migrate(drizzle(pool), { migrationsFolder });
  Object.assign(process.env, env);
  const password = env.APP_PASSWORD;
  const { buildApp } = await import('../src/app.js');
  const { db } = await import('../src/db/index.js');
  const base = await mkdtemp(path.join(tmpdir(), 'hobby-api-'));
  const uploadsDir = path.join(base, 'uploads');
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  await mkdir(uploadsDir);
  const app = await buildApp({ uploadsDir });
  cleanups.push(async () => {
    await app.close();
    await db.$client.end();
  });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });
  const token = login.cookies[0]?.value;
  assert.ok(token);
  const cookies = { auth_token: token };
  async function request(
    method: 'GET' | 'PATCH' | 'POST' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
    expected = 200,
  ) {
    const response = await app.inject({ method, url: '/api/' + url, cookies, payload });
    assert.equal(response.statusCode, expected, response.body);
    return expected === 204 ? undefined : response.json<unknown>();
  }

  await t.test(
    'settings, active limits, tags, recommendations and all four item types',
    async () => {
      await pool.query('INSERT INTO settings (id) VALUES (1)');
      await request('PATCH', 'settings', { theme: 'dark', activeLimitGame: 1 });
      const settings = settingsSchema.parse(await request('GET', 'settings'));
      assert.equal(settings.theme, 'dark');
      assert.equal(settings.activeLimitGame, 1);
      const tag = moodTagSchema.parse(await request('POST', 'mood-tags', { name: 'cozy' }));
      assert.deepEqual(await request('POST', 'mood-tags', { name: 'cozy' }), tag);
      assert.deepEqual(moodTagsResponseSchema.parse(await request('GET', 'mood-tags')).tags, [tag]);

      const types = ['game', 'anime', 'book', 'gunpla'];
      const ids: string[] = [];
      for (const [index, type] of types.entries()) {
        const item = itemSchema.parse(
          await request(
            'POST',
            'items',
            {
              type,
              title: 'Sample ' + type,
              status: type === 'book' ? 'paused' : 'active',
              priority: 5 - index,
              timeCommitment: 'short',
              mentalLoad: 'light',
              moodTagIds: [tag.id],
            },
            201,
          ),
        );
        ids.push(item.id);
        const list = itemListResponseSchema.parse(
          await request('GET', 'items?search=sample&type=' + type),
        );
        assert.equal(list.total, 1);
        assert.equal(list.items[0]?.id, item.id);
        assert.deepEqual(list.items[0].moodTags, [tag]);
      }
      const page = itemListResponseSchema.parse(
        await request('GET', 'items?sort=priority&limit=2&offset=1'),
      );
      assert.equal(page.total, 4);
      assert.deepEqual(
        page.items.map((item) => item.type),
        ['anime', 'book'],
      );
      const extra = { type: 'game', title: 'Another', status: 'active' };
      await request('POST', 'items', extra, 409);
      const forced = itemSchema.parse(await request('POST', 'items?force=true', extra, 201));
      await request('DELETE', 'items/' + forced.id, undefined, 204);

      const { results } = recommendResponseSchema.parse(
        await request('POST', 'recommend', { time: 'short', energy: 'light', mood: ['Cozy'] }),
      );
      assert.deepEqual(
        results.map(({ item }) => item.type),
        ['game', 'anime', 'gunpla'],
      );
      assert.equal(results[0]?.breakdown.moodFit, 5);
      for (const [index, id] of ids.entries()) {
        const url = 'items/' + id;
        const patch = { currentProgress: 'Halfway', ...(index === 0 ? { moodTagIds: [] } : {}) };
        assert.equal(
          (await app.inject({ method: 'PATCH', url: '/api/' + url, payload: patch })).statusCode,
          401,
        );
        assert.equal(itemSchema.parse(await request('GET', url)).currentProgress, null);
        await request('PATCH', url, patch);
        const updated = itemSchema.parse(await request('GET', url));
        assert.equal(updated.currentProgress, 'Halfway');
        assert.deepEqual(updated.moodTags, index === 0 ? [] : [tag]);
        await request('DELETE', url, undefined, 204);
        await request('GET', url, undefined, 404);
      }
      assert.equal((await pool.query('SELECT * FROM item_mood_tags')).rowCount, 0);
    },
  );

  await t.test(
    'blank tags cannot break the list and concurrent creation returns the same id',
    async () => {
      const before = await request('GET', 'mood-tags');
      for (const name of ['  ', '\t\n', '\u00a0\ufeff', '\0']) {
        await request('POST', 'mood-tags', { name }, 400);
      }
      await assert.rejects(pool.query('INSERT INTO mood_tags(name) VALUES ($1)', [' \t\u00a0']), {
        code: '23514',
      });
      assert.deepEqual(await request('GET', 'mood-tags'), before);
      const [a, b] = await Promise.all(
        ['  relaxed ', 'relaxed'].map((name) => request('POST', 'mood-tags', { name })),
      );
      assert.equal(moodTagSchema.parse(a).name, 'relaxed');
      assert.deepEqual(a, b);
    },
  );

  await t.test('missing tags roll back creates and edits, duplicate IDs resolve once', async () => {
    const tag = moodTagSchema.parse(await request('POST', 'mood-tags', { name: 'calm' }));
    const input = { title: 'New book', type: 'book' };
    const missing = 2147483647;
    await request('POST', 'items', { ...input, moodTagIds: [tag.id, missing] }, 400);
    await request('POST', 'items', { ...input, moodTagIds: [missing + 1] }, 400);
    assert.equal(
      (await pool.query('SELECT id FROM items WHERE title=$1', [input.title])).rowCount,
      0,
    );
    const item = itemSchema.parse(
      await request('POST', 'items', { ...input, moodTagIds: [tag.id, tag.id] }, 201),
    );
    assert.deepEqual(item.moodTags, [tag]);
    const url = 'items/' + item.id;
    await request('PATCH', url, { title: 'Should roll back', moodTagIds: [missing] }, 400);
    assert.deepEqual(await request('GET', url), item);
    const updated = itemSchema.parse(await request('PATCH', url, { moodTagIds: [tag.id, tag.id] }));
    assert.deepEqual(updated.moodTags, [tag]);
    await request('DELETE', url, undefined, 204);
  });

  await t.test(
    'active limit applies to the destination, including simultaneous admissions',
    async () => {
      await request('PATCH', 'settings', { activeLimitGame: 1, activeLimitBook: 2 });
      const responses = await Promise.all(
        ['A', 'B'].map((title) =>
          app.inject({
            method: 'POST',
            url: '/api/items',
            cookies,
            payload: { title, status: 'active', type: 'game' },
          }),
        ),
      );
      assert.deepEqual(responses.map((r) => r.statusCode).sort(), [201, 409]);
      const winner = responses.find((r) => r.statusCode === 201);
      assert.ok(winner);
      const game = itemSchema.parse(winner.json());
      await request('PATCH', 'items/' + game.id, { status: 'active', title: 'Renamed' });
      const book = itemSchema.parse(
        await request('POST', 'items', { type: 'book', title: 'Book', status: 'active' }, 201),
      );
      const url = 'items/' + book.id;
      for (const change of [{ type: 'game' }, { type: 'game', status: 'active' }]) {
        const error = activeLimitErrorSchema.parse(await request('PATCH', url, change, 409));
        assert.equal(error.error.details.type, 'game');
        assert.deepEqual(await request('GET', url), book);
      }
      await request('PATCH', url, { status: 'paused' });
      await request('PATCH', url, { type: 'game', status: 'active' }, 409);
      const forced = itemSchema.parse(
        await request('PATCH', url + '?force=true', { type: 'game', status: 'active' }),
      );
      assert.equal(forced.type, 'game');
      await request('PATCH', url, { type: 'book' });
      await request('DELETE', url, undefined, 204);
      await request('DELETE', 'items/' + game.id, undefined, 204);
    },
  );

  await t.test('cover lifecycle and failure recovery', async () => {
    async function create(title: string) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/items',
        cookies,
        payload: { title, type: 'gunpla' },
      });
      assert.equal(res.statusCode, 201, res.body);
      return itemSchema.parse(res.json()).id;
    }
    const id = await create('Test cover');
    const other = await create('Other item');
    const url = `/api/items/${id}`;
    const png = await sharp({ create: { width: 50, height: 40, channels: 3, background: 'blue' } })
      .png()
      .toBuffer();
    function upload(data: Buffer, fields = ['file'], mime = 'image/png') {
      const boundary = randomUUID();
      const payload = Buffer.concat([
        ...fields.flatMap((field) => [
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="image"\r\nContent-Type: ${mime}\r\n\r\n`,
          ),
          data,
          Buffer.from('\r\n'),
        ]),
        Buffer.from(`--${boundary}--\r\n`),
      ]);
      return app.inject({
        method: 'POST',
        url: url + '/cover',
        cookies,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload,
      });
    }
    const files = () => readdir(uploadsDir);
    const outside = path.join(base, 'keep.webp');
    await writeFile(outside, 'untouched');
    await pool.query('UPDATE items SET cover_url = $1 WHERE id = $2', [
      '/uploads/../keep.webp',
      id,
    ]);
    assert.equal((await upload(png, ['unexpected'])).statusCode, 400);
    assert.equal((await upload(png, ['file', 'cover'])).statusCode, 413);
    assert.equal((await upload(png, ['file'], 'image/jpeg')).statusCode, 400);
    assert.equal((await upload(Buffer.alloc(5 * 1024 * 1024 + 1))).statusCode, 413);
    assert.deepEqual(await files(), []);
    const first = await upload(png);
    assert.equal(first.statusCode, 200, first.body);
    const local = itemSchema.parse(first.json()).coverUrl;
    assert.ok(local);
    assert.equal(await readFile(outside, 'utf8'), 'untouched');
    const image = await app.inject(local);
    assert.equal(image.headers['content-type'], 'image/webp');
    assert.equal((await sharp(image.rawPayload).metadata()).format, 'webp');
    const failedEdit = await app.inject({
      method: 'PATCH',
      url,
      cookies,
      payload: { coverUrl: null, moodTagIds: [2147483647] },
    });
    assert.equal(failedEdit.statusCode, 400);
    assert.equal((await app.inject(local)).statusCode, 200);
    assert.equal(itemSchema.parse((await app.inject({ url, cookies })).json()).coverUrl, local);
    const echo = {
      method: 'PATCH',
      url,
      cookies,
      payload: { title: 'Edited', coverUrl: local },
    } as const;
    assert.equal((await app.inject(echo)).statusCode, 200);
    assert.equal((await app.inject({ ...echo, url: `/api/items/${other}` })).statusCode, 400);
    assert.equal((await app.inject({ method: 'DELETE', url })).statusCode, 401);

    const { getItem, replaceCover } = await import('../src/services/items.js');
    const stale = await getItem(id);
    assert.ok(stale);
    const second = await upload(png, ['cover']);
    assert.equal(second.statusCode, 200, second.body);
    assert.equal((await app.inject(local)).statusCode, 404);
    assert.equal((await files()).length, 1);
    const replacement = itemSchema.parse(second.json()).coverUrl;
    assert.ok(replacement);
    await assert.rejects(replaceCover(stale, image.rawPayload, uploadsDir), {
      code: 'COVER_CHANGED',
    });
    assert.deepEqual(await files(), [path.basename(replacement)]);
    // Legacy references must be respected even if another item drops its cover.
    await pool.query('UPDATE items SET cover_url = $1 WHERE id = $2', [replacement, other]);
    const clear = await app.inject({
      method: 'PATCH',
      url: `/api/items/${other}`,
      cookies,
      payload: { coverUrl: null },
    });
    assert.equal(clear.statusCode, 200);
    assert.equal((await app.inject(replacement)).statusCode, 200);
    // A database rejection after writing must leave only the previous file.
    await pool.query(
      'ALTER TABLE items ADD CONSTRAINT test_failure CHECK (cover_url IS NULL) NOT VALID',
    );
    assert.equal((await upload(png)).statusCode, 500);
    assert.deepEqual(await files(), [path.basename(replacement)]);
    assert.equal((await app.inject({ method: 'DELETE', url, cookies })).statusCode, 204);
    assert.deepEqual(await files(), []);
  });
});
