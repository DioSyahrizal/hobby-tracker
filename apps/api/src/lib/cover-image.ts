import sharp from 'sharp';
import { AppError } from './errors.js';

// Sharp's loader policy is process-wide. Covers are the only image inputs.
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer', 'VipsForeignLoadWebpBuffer'],
});

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');

function detectFormat(data: Buffer) {
  if (data.subarray(0, 3).equals(JPEG)) return 'jpeg';
  if (data.subarray(0, 8).equals(PNG)) return 'png';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    return 'webp';
  }
  return undefined;
}

export async function convertCover(data: Buffer, mime: string) {
  const format = detectFormat(data);
  if (!format || mime !== `image/${format}`) {
    throw new AppError('INVALID_FILE_TYPE', 'Expected a matching JPEG, PNG or WebP image.', 400);
  }

  try {
    const image = sharp(data, { limitInputPixels: 16_000_000, failOn: 'warning' });
    const meta = await image.metadata();
    if (
      meta.format !== format ||
      meta.width > 8192 ||
      meta.height > 8192 ||
      (meta.pages ?? 1) > 1
    ) {
      throw new AppError(
        'INVALID_IMAGE',
        'Expected a single image up to 8192px per side and 16 MP.',
        400,
      );
    }
    return await image
      .resize({ width: 1200, withoutEnlargement: true })
      .webp({ quality: 85 })
      .timeout({ seconds: 10 })
      .toBuffer();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('IMAGE_PROCESSING_ERROR', 'Invalid, truncated or oversized image.', 400);
  }
}
