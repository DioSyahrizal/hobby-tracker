import { localCoverUrlSchema } from '@hobby-track/shared';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Absolute path to the `uploads/` directory at the monorepo root.
 * Computed from this file's location so it's correct for both
 * `tsx` dev (source path) and compiled `dist/` output.
 *
 * apps/api/src/lib/uploads.ts
 *   ↑ lib/ → src/ → api/ → apps/ → project root
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOADS_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'uploads');

/** URL prefix used in cover_url values for locally-stored images. */
export const UPLOADS_URL_PREFIX = '/uploads/';

function coverPath(root: string, url: string): string | undefined {
  if (!localCoverUrlSchema.safeParse(url).success) return;
  const directory = path.resolve(root);
  const candidate = path.resolve(directory, url.slice(UPLOADS_URL_PREFIX.length));
  return path.dirname(candidate) === directory ? candidate : undefined;
}

export async function openCover(root: string, filename: string) {
  const target = coverPath(root, UPLOADS_URL_PREFIX + filename);
  if (!target || !(await lstat(root)).isDirectory()) return;
  try {
    const file = await open(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      if ((await file.stat()).isFile()) return file.createReadStream();
    } catch (error) {
      await file.close();
      throw error;
    }
    await file.close();
  } catch (error) {
    if (!['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return undefined;
}

export async function saveCover(root: string, data: Buffer): Promise<string> {
  const url = `${UPLOADS_URL_PREFIX}${randomUUID()}.webp`;
  const target = coverPath(root, url);
  if (!target || !(await lstat(root)).isDirectory()) throw new Error('Invalid uploads directory');
  const file = await open(target, 'wx', 0o600);
  try {
    await file.writeFile(data);
  } catch (error) {
    await unlink(target).catch(() => undefined);
    throw error;
  } finally {
    await file.close();
  }
  return url;
}

export async function removeCover(root: string, url: string) {
  const target = coverPath(root, url);
  if (!target || !(await lstat(root)).isDirectory()) return;
  try {
    if ((await lstat(target)).isFile()) await unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
