import fastifyMultipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

export const MAX_COVER_BYTES = 5 * 1024 * 1024;

export const multipartPlugin = fp(async (app: FastifyInstance) => {
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: MAX_COVER_BYTES,
      files: 1,
      fields: 2,
      parts: 3,
      fieldSize: 1024,
      headerPairs: 16,
    },
  });
});
