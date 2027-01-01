import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { itemSchema } from '@hobby-track/shared';
import journal from '../drizzle/meta/_journal.json' with { type: 'json' };
import { migrationsFolder, startPostgres } from './postgres.js';

void test('upgrade a populated 0000 database without losing mood tags', async (t) => {
  const { pool, env, cleanups } = await startPostgres(t);
  const db = drizzle(pool);
  const base = await mkdtemp(path.join(tmpdir(), 'hobby-migration-'));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  // Let Drizzle record the genuine 0000 hash and timestamp, then simulate an upgrade.
  await mkdir(path.join(base, 'meta'));
  await writeFile(
    path.join(base, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }),
  );
  const initial = '0000_daily_speed.sql';
  await copyFile(path.join(migrationsFolder, initial), path.join(base, initial));
  await migrate(db, { migrationsFolder: base });

  const insert = "INSERT INTO items(type,title,mood_tags) VALUES ('book',$1,$2) RETURNING id";
  const stars = '🌟'.repeat(25);
  const original = ['cozy', 'Cozy', 'cozy', 'custom tag', stars];
  const first = (await pool.query<{ id: string }>(insert, ['First', original])).rows[0];
  assert.ok(first);
  await pool.query(insert, ['Second', ['cozy', 'custom tag']]);
  await pool.query(insert, ['Empty', []]);
  await pool.query(insert, ['Absent', null]);
  const snapshot = async () =>
    (await pool.query<Record<string, unknown>>('SELECT * FROM items ORDER BY id')).rows;
  const before = await snapshot();

  await t.test(
    'invalid arrays abort all DDL and journal writes, preserving rows for retry',
    async () => {
      for (const [tags, reason] of [
        [[null], /Review legacy mood tags/],
        [[''], /Review legacy mood tags/],
        [[' \t'], /Review legacy mood tags/],
        [[' cozy'], /Review legacy mood tags/],
        [['cozy\u00a0'], /Review legacy mood tags/],
        [['\ufeffcozy'], /Review legacy mood tags/],
        [['x'.repeat(51)], /Review legacy mood tags/],
        [[stars + 'x'], /Review legacy mood tags/],
        [[['nested']], /one-dimensional/],
        [Array.from({ length: 21 }, (_, i) => String(i)), /more than 20/],
      ] as const) {
        await pool.query("UPDATE items SET mood_tags = $1 WHERE title = 'Empty'", [tags]);
        const invalid = await snapshot();
        await assert.rejects(migrate(db, { migrationsFolder }), (error: unknown) => {
          assert.ok(error instanceof Error && error.cause instanceof Error);
          assert.match(error.cause.message, reason);
          return true;
        });
        assert.deepEqual(await snapshot(), invalid);
        assert.equal((await pool.query('SELECT * FROM drizzle.__drizzle_migrations')).rowCount, 1);
        assert.deepEqual(
          (
            await pool.query(
              "SELECT to_regclass('public.mood_tags') AS tags, to_regclass('public.item_mood_tags') AS links",
            )
          ).rows,
          [{ tags: null, links: null }],
        );
      }
      await pool.query("UPDATE items SET mood_tags = '{}' WHERE title = 'Empty'");
    },
  );

  const child = { env: { PATH: process.env.PATH, ...env }, timeout: 30000 };
  const pairs = async () =>
    (
      await pool.query<{ title: string; name: string }>(`
    SELECT i.title, t.name FROM items i JOIN item_mood_tags l ON l.item_id=i.id
    JOIN mood_tags t ON t.id=l.tag_id ORDER BY i.title, t.name COLLATE "C"
  `)
    ).rows;
  await t.test(
    'Drizzle Kit transfers exact pairs, respects case and preserves original arrays',
    async () => {
      execFileSync(process.execPath, ['node_modules/drizzle-kit/bin.cjs', 'migrate'], child);
      assert.deepEqual(await snapshot(), before);
      assert.equal((await pool.query('SELECT * FROM mood_tags')).rowCount, 4);
      assert.deepEqual(await pairs(), [
        { title: 'First', name: 'Cozy' },
        { title: 'First', name: 'cozy' },
        { title: 'First', name: 'custom tag' },
        { title: 'First', name: stars },
        { title: 'Second', name: 'cozy' },
        { title: 'Second', name: 'custom tag' },
      ]);
      await assert.rejects(pool.query('INSERT INTO item_mood_tags VALUES ($1,-1)', [first.id]), {
        code: '23503',
      });
      await assert.rejects(
        pool.query(
          'INSERT INTO item_mood_tags SELECT gen_random_uuid(), id FROM mood_tags LIMIT 1',
        ),
        { code: '23503' },
      );
    },
  );

  await t.test(
    'repeated migration and seeding preserve links, settings and custom tags',
    async () => {
      const links = await pairs();
      const seed = () =>
        execFileSync(process.execPath, ['--import', 'tsx', 'src/db/seed.ts'], child);
      seed();
      await pool.query("UPDATE settings SET theme='dark' WHERE id=1");
      const tags = (await pool.query('SELECT * FROM mood_tags ORDER BY id')).rows;
      await migrate(db, { migrationsFolder });
      seed();
      assert.deepEqual((await pool.query('SELECT * FROM mood_tags ORDER BY id')).rows, tags);
      assert.deepEqual((await pool.query('SELECT theme FROM settings')).rows, [{ theme: 'dark' }]);
      assert.deepEqual(await snapshot(), before);
      assert.deepEqual(await pairs(), links);
      assert.equal(
        (await pool.query('SELECT * FROM drizzle.__drizzle_migrations')).rowCount,
        journal.entries.length,
      );
    },
  );

  await t.test(
    'API uses normalized links and never replays stale arrays over new edits',
    async () => {
      Object.assign(process.env, env);
      const { buildApp } = await import('../src/app.js');
      const { db: appDb } = await import('../src/db/index.js');
      cleanups.push(() => appDb.$client.end());
      const uploadsDir = path.join(base, 'uploads');
      await mkdir(uploadsDir);
      const app = await buildApp({ uploadsDir });
      cleanups.push(() => app.close());
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: env.APP_PASSWORD },
      });
      const token = login.cookies[0]?.value;
      assert.ok(token);
      const request = { url: '/api/items/' + first.id, cookies: { auth_token: token } };
      const response = await app.inject(request);
      assert.equal(response.statusCode, 200);
      assert.doesNotMatch(response.body, /legacyMoodTags/);
      const item = itemSchema.parse(response.json());
      assert.deepEqual(item.moodTags.map((tag) => tag.name).sort(), [
        'Cozy',
        'cozy',
        'custom tag',
        stars,
      ]);
      const tag = item.moodTags.find((tag) => tag.name === 'custom tag');
      assert.ok(tag);
      const updated = await app.inject({
        ...request,
        method: 'PATCH',
        payload: { moodTagIds: [tag.id] },
      });
      assert.equal(updated.statusCode, 200);
      await migrate(db, { migrationsFolder });
      assert.deepEqual(itemSchema.parse((await app.inject(request)).json()).moodTags, [tag]);
      assert.deepEqual(await snapshot(), before);
    },
  );
});

void test('an already normalized database keeps its links when 0002 restores the column', async (t) => {
  const { pool, cleanups } = await startPostgres(t);
  const db = drizzle(pool);
  // Model the old 0001 end state without ever executing the original column removal.
  const base = await mkdtemp(path.join(tmpdir(), 'hobby-normalized-'));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  await mkdir(path.join(base, 'meta'));
  await writeFile(
    path.join(base, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(1, 2) }),
  );
  await writeFile(
    path.join(base, '0001_brief_pyro.sql'),
    `
    CREATE TABLE items (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TABLE mood_tags (id serial PRIMARY KEY, name text UNIQUE);
    CREATE TABLE item_mood_tags (item_id uuid REFERENCES items, tag_id integer REFERENCES mood_tags);
    INSERT INTO items DEFAULT VALUES;
    INSERT INTO mood_tags (name) VALUES ('current');
    INSERT INTO item_mood_tags SELECT items.id, mood_tags.id FROM items CROSS JOIN mood_tags;
  `,
  );
  await migrate(db, { migrationsFolder: base });
  await t.test('0003 stops on existing blank names without changing tags or links', async () => {
    await pool.query("UPDATE mood_tags SET name = '   ' WHERE name = 'current'");
    await assert.rejects(migrate(db, { migrationsFolder }), (error: unknown) => {
      assert.ok(error instanceof Error && error.cause instanceof Error);
      assert.match(error.cause.message, /mood_tags_name_not_blank/);
      return true;
    });
    const { rows } = await pool.query(
      'SELECT t.name FROM mood_tags t JOIN item_mood_tags l ON l.tag_id = t.id',
    );
    assert.deepEqual(rows, [{ name: '   ' }]);
    assert.equal((await pool.query('SELECT * FROM drizzle.__drizzle_migrations')).rowCount, 1);
    // Simulate reviewing and correcting the test row before retrying.
    await pool.query("UPDATE mood_tags SET name = 'current' WHERE name = '   '");
  });
  await migrate(db, { migrationsFolder });
  const { rows } = await pool.query(`
    SELECT i.mood_tags, t.name FROM items i
    JOIN item_mood_tags l ON i.id=l.item_id JOIN mood_tags t ON t.id=l.tag_id
  `);
  assert.deepEqual(rows, [{ mood_tags: null, name: 'current' }]);
});
