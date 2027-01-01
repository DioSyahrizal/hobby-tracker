import { errorResponseSchema, idParamSchema, itemSchema } from '@hobby-track/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { convertCover } from '../lib/cover-image.js';
import { AppError } from '../lib/errors.js';
import { serializeItem } from '../lib/serialize.js';
import { MAX_COVER_BYTES } from '../plugins/multipart.js';
import { getItem, replaceCover } from '../services/items.js';

async function readCover(req: FastifyRequest) {
  let upload: { data: Buffer; mime: string } | undefined;
  try {
    // Read through the final boundary before committing any side effects.
    for await (const part of req.parts()) {
      if (part.type === 'field') {
        if (part.valueTruncated || part.fieldnameTruncated) {
          throw new AppError('FIELD_TOO_LARGE', 'Multipart field too large.', 413);
        }
        continue;
      }
      const data = await part.toBuffer();
      if (part.file.truncated || data.length > MAX_COVER_BYTES) {
        throw new AppError('FILE_TOO_LARGE', 'File exceeds the 5 MB limit.', 413);
      }
      if (upload || !['cover', 'file'].includes(part.fieldname)) {
        throw new AppError('INVALID_FILE_FIELD', 'Send one file named "cover" or "file".', 400);
      }
      upload = { data, mime: part.mimetype };
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    const errors = req.server.multipartErrors;
    if (error instanceof errors.RequestFileTooLargeError) {
      throw new AppError('FILE_TOO_LARGE', 'File exceeds the 5 MB limit.', 413);
    }
    if (
      error instanceof errors.PartsLimitError ||
      error instanceof errors.FilesLimitError ||
      error instanceof errors.FieldsLimitError
    ) {
      throw new AppError('MULTIPART_LIMIT', 'Too many multipart fields or files.', 413);
    }
    throw new AppError('INVALID_MULTIPART', 'Invalid multipart upload.', 400);
  }
  if (!upload) throw new AppError('MISSING_FILE', 'No cover file uploaded.', 400);
  return convertCover(upload.data, upload.mime);
}

export const coverRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  // Bound concurrent buffering and native decodes on the single PM2 worker.
  let activeUploads = 0;
  app.post(
    '/:id/cover',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        params: idParamSchema,
        response: {
          200: itemSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          413: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (req) => {
      if (activeUploads >= 2) throw new AppError('UPLOAD_BUSY', 'Retry the upload shortly.', 429);
      activeUploads++;
      try {
        const existing = await getItem(req.params.id);
        if (!existing) throw new AppError('NOT_FOUND', 'Item not found', 404);
        const image = await readCover(req);
        return serializeItem(await replaceCover(existing, image, app.uploadsDir));
      } finally {
        activeUploads--;
      }
    },
  );
};
