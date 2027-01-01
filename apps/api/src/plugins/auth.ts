import fastifyCookie from '@fastify/cookie';
import fastifyJwt from '@fastify/jwt';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

export const AUTH_COOKIE = 'auth_token';

export const authPlugin = fp(async (app: FastifyInstance) => {
  await app.register(fastifyCookie);
  await app.register(fastifyJwt, {
    secret: env.JWT_SECRET,
    sign: { algorithm: 'HS256' },
    verify: {
      algorithms: ['HS256'],
      allowedSub: 'owner',
      requiredClaims: ['sub', 'exp'],
    },
    cookie: { cookieName: AUTH_COOKIE, signed: false },
  });

  app.addHook('onRequest', async (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;

    // Production TLS terminates at the proxy. Preserve Host through both
    // proxies and never trust client-supplied forwarding headers.
    const origin = req.headers.origin;
    const protocol = env.NODE_ENV === 'production' ? 'https' : req.protocol;
    if (
      req.headers['sec-fetch-site'] === 'cross-site' ||
      (origin !== undefined && origin !== `${protocol}://${req.host}`)
    ) {
      throw new AppError('FORBIDDEN_ORIGIN', 'Cross-origin request denied', 403);
    }
  });

  app.decorate('authenticate', async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
    } catch {
      throw new AppError('UNAUTHORIZED', 'Not authenticated', 401);
    }
  });
});
