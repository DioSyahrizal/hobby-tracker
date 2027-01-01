import fastifyRateLimit, { normalizeIP } from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { AppError } from './lib/errors.js';
import { openCover, UPLOADS_DIR } from './lib/uploads.js';
import { authPlugin } from './plugins/auth.js';
import { multipartPlugin } from './plugins/multipart.js';
import { authRoutes } from './routes/auth.js';
import { coverRoutes } from './routes/cover.js';
import { itemsRoutes } from './routes/items.js';
import { moodTagsRoutes } from './routes/mood-tags.js';
import { recommendRoutes } from './routes/recommend.js';
import { searchRoutes } from './routes/search.js';
import { settingsRoutes } from './routes/settings.js';

/**
 * Absolute path to the Vite SPA build output (apps/web/dist).
 * Computed from this file's compiled location (apps/api/dist/app.js)
 * so it resolves correctly in both `tsx` dev and compiled production.
 *
 *   apps/api/dist/app.js  →  ../../web/dist  →  apps/web/dist
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(__dirname, '..', '..', 'web', 'dist');

const reservedPath = /^\/(api|uploads)(\/|$)/;

export async function buildApp({
  uploadsDir = UPLOADS_DIR,
  webDist = WEB_DIST,
  cloudflareTunnel = env.CLOUDFLARE_TUNNEL,
} = {}) {
  const app = Fastify({
    requestTimeout: 60_000,
    connectionTimeout: 30_000,
    bodyLimit: 1024 * 1024,
    logger:
      env.NODE_ENV === 'test'
        ? false
        : {
            redact: [
              'req.headers.cookie',
              'req.headers.authorization',
              'res.headers["set-cookie"]',
            ],
            level: env.NODE_ENV === 'development' ? 'debug' : 'info',
            transport:
              env.NODE_ENV === 'development'
                ? { target: 'pino-pretty', options: { colorize: true } }
                : undefined,
          },
  }).withTypeProvider<ZodTypeProvider>();

  app.decorate('uploadsDir', uploadsDir);
  await app.register(fastifyRateLimit, {
    global: false,
    cache: 1000,
    // Only the same-host tunnel may supply visitor identity. Do not change
    // Fastify's global proxy trust or accept arbitrary forwarding chains.
    keyGenerator: (req) => {
      const peer = req.socket.remoteAddress ?? req.ip;
      const visitor = req.headers['cf-connecting-ip'];
      if (
        cloudflareTunnel &&
        peer === '127.0.0.1' &&
        typeof visitor === 'string' &&
        !visitor.includes('%') &&
        isIP(visitor) !== 0
      ) {
        return normalizeIP(visitor);
      }
      return normalizeIP(peer);
    },
    errorResponseBuilder: () =>
      new AppError('RATE_LIMITED', 'Too many requests. Try again later.', 429),
  });

  app.setValidatorCompiler(validatorCompiler);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- upstream type uses $ZodType from zod/v4/core which typescript-eslint can't fully resolve; tsc accepts it
  app.setSerializerCompiler(serializerCompiler);

  // Standardize error response shape: { error: { code, message, details? } }
  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request failed validation',
          details: error.validation,
        },
      });
    }

    // Intentional, typed errors thrown by services (e.g. UPSTREAM_ERROR from
    // an external-API client). Expose code+message verbatim, even at 5xx —
    // the AppError contract is "this is meant to be seen by the client."
    if (error instanceof AppError) {
      if (error.statusCode >= 500) req.log.warn(error);
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }

    const statusCode = error.statusCode ?? 500;
    if (statusCode >= 500) {
      req.log.error(error);
      return reply.code(500).send({
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
      });
    }

    return reply.code(statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
  });

  // ── Static file serving ────────────────────────────────────────────────────

  if (env.NODE_ENV === 'production') {
    await app.register(fastifyStatic, {
      root: webDist,
      dotfiles: 'deny',
      allowedPath: (pathname) => !reservedPath.test(pathname),
    });
  }

  // Only generated WebP covers are public. Never expose the uploads tree.
  app.get<{ Params: { filename: string } }>('/uploads/:filename', async (req, reply) => {
    const file = await openCover(uploadsDir, req.params.filename);
    if (!file) throw new AppError('NOT_FOUND', 'Cover not found', 404);
    return reply.type('image/webp').header('X-Content-Type-Options', 'nosniff').send(file);
  });

  // ── API routes ─────────────────────────────────────────────────────────────

  await app.register(authPlugin);
  await app.register(multipartPlugin);
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(itemsRoutes, { prefix: '/api/items' });
  await app.register(coverRoutes, { prefix: '/api/items' });
  await app.register(searchRoutes, { prefix: '/api/search' });
  await app.register(settingsRoutes, { prefix: '/api/settings' });
  await app.register(moodTagsRoutes, { prefix: '/api/mood-tags' });
  await app.register(recommendRoutes, { prefix: '/api/recommend' });

  app.get('/api/health', async () => ({ status: 'ok' }));

  app.setNotFoundHandler((req, reply) => {
    const pathname = req.url.split('?')[0] ?? '';
    if (
      env.NODE_ENV === 'production' &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !reservedPath.test(pathname)
    ) {
      void reply.sendFile('index.html');
      return;
    }
    void reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  return app;
}
