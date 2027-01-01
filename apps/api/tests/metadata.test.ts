import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { searchResponseSchema } from '@hobby-track/shared';

const password = randomBytes(16).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test',
  APP_PASSWORD: password,
  JWT_SECRET: randomBytes(32).toString('hex'),
  DATABASE_URL: 'postgresql://127.0.0.1:1/unused',
  RAWG_API_KEY: 'test-rawg',
  GOOGLE_BOOKS_API_KEY: 'test-books',
});
const { buildApp } = await import('../src/app.js');

async function authenticatedApp() {
  const app = await buildApp();
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });
  const token = login.cookies[0]?.value;
  assert.ok(token);
  return { app, cookies: { auth_token: token } };
}

void test('search proxies authenticate, normalize provider data and cache successful results', async (t) => {
  const { app, cookies } = await authenticatedApp();
  t.after(() => app.close());
  const requests: URL[] = [];
  const cover = 'https://example.org/cover.jpg';
  t.mock.method(globalThis, 'fetch', (url: string) => {
    const target = new URL(url);
    requests.push(target);
    switch (target.hostname) {
      case 'api.rawg.io':
        return Response.json({ results: [{ id: 1, name: 'Game', background_image: cover }] });
      case 'api.jikan.moe':
        return Response.json({
          data: [
            {
              mal_id: 2,
              title: 'Original',
              title_english: 'Anime',
              images: { jpg: { large_image_url: cover } },
            },
          ],
        });
      case 'www.googleapis.com':
        return Response.json({
          items: [
            {
              id: '3',
              volumeInfo: {
                title: 'Book',
                imageLinks: { thumbnail: 'http://example.org/cover.jpg' },
              },
            },
          ],
        });
      default:
        throw new Error('Unexpected upstream');
    }
  });
  for (const [route, source, id, title, query, limit, key] of [
    ['games', 'rawg', '1', 'Game', 'search', 'page_size', 'test-rawg'],
    ['anime', 'jikan', '2', 'Anime', 'q', 'limit', null],
    ['books', 'gbooks', '3', 'Book', 'q', 'maxResults', 'test-books'],
  ] as const) {
    const url = '/api/search/' + route + '?q=Ice%20%26%20Fire&limit=2';
    assert.equal((await app.inject(url)).statusCode, 401);
    for (const cached of [false, true]) {
      const response = await app.inject({ url, cookies });
      assert.equal(response.statusCode, 200, response.body);
      const result = searchResponseSchema.parse(response.json());
      assert.equal(result.cached, cached);
      const item = result.results[0];
      assert.ok(item);
      assert.equal(item.title, title);
      assert.equal(item.source, source);
      assert.equal(item.externalId, id);
      assert.equal(item.coverUrl, cover);
    }
    assert.equal(requests.length, 1);
    const params = requests.pop()?.searchParams;
    assert.equal(params?.get(query), 'Ice & Fire');
    assert.equal(params.get(limit), '2');
    assert.equal(params.get('key'), key);
  }
});

void test('search failures are safe 502s and do not poison the cache', async (t) => {
  const { app, cookies } = await authenticatedApp();
  t.after(() => app.close());
  const replies = [
    new Response('private', { status: 429 }),
    new Response('private'),
    Response.json({ items: 'private' }),
    // Valid provider shape, invalid normalized result. Never cache a serialization error.
    Response.json({ items: [{ id: 'private', volumeInfo: { title: '' } }] }),
    Response.json({}),
  ];
  t.mock.method(globalThis, 'fetch', () => replies.shift());
  const request = { url: '/api/search/books?q=failure', cookies };
  const failures = replies.length - 1;
  for (let i = 0; i < failures; i++) {
    const res = await app.inject(request);
    assert.equal(res.statusCode, 502, res.body);
    assert.equal(res.json<{ error: { code: string } }>().error.code, 'UPSTREAM_ERROR');
    assert.doesNotMatch(res.body, /private|test-books/);
  }
  assert.deepEqual((await app.inject(request)).json(), { results: [], cached: false });
});
