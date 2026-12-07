import fs from 'fs';
import crypto from 'crypto';
import sharp from 'sharp';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import {
  IImageStorageProvider,
  ImageUploadOptions,
  ImageUploadResult,
  ImageTransformationOptions,
} from './IImageStorageProvider';

function isPlaceholderValue(value: string): boolean {
  const lower = value.toLowerCase();
  return !lower || lower.includes('your_') || lower.includes('example');
}

function detectRasterImageKind(buffer: Buffer): 'jpeg' | 'png' | 'webp' | null {
  if (buffer.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // WebP: RIFF .... WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  return null;
}

const MIME_BY_KIND: Record<'jpeg' | 'png' | 'webp', string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const EXT_BY_KIND: Record<'jpeg' | 'png' | 'webp', string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
};

function isNotFoundS3Error(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  const code = e.name || e.Code || '';
  return (
    code === 'NotFound' ||
    code === 'NoSuchKey' ||
    e.$metadata?.httpStatusCode === 404
  );
}

export class CloudflareR2StorageProvider implements IImageStorageProvider {
  private client: S3Client;
  private bucketName: string;
  private publicUrl: string;

  constructor(options?: { client?: S3Client }) {
    const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
    const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
    const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
    this.bucketName = (process.env.R2_BUCKET_NAME || '').trim();
    this.publicUrl = (process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');

    const providerEnv = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();

    if (providerEnv === 'r2') {
      const invalidVars: string[] = [];
      if (isPlaceholderValue(accountId)) invalidVars.push('R2_ACCOUNT_ID');
      if (isPlaceholderValue(accessKeyId)) invalidVars.push('R2_ACCESS_KEY_ID');
      if (isPlaceholderValue(secretAccessKey)) invalidVars.push('R2_SECRET_ACCESS_KEY');
      if (isPlaceholderValue(this.bucketName)) invalidVars.push('R2_BUCKET_NAME');
      if (isPlaceholderValue(this.publicUrl) || !this.publicUrl.startsWith('https://')) {
        invalidVars.push('R2_PUBLIC_URL');
      }

      if (invalidVars.length > 0) {
        throw new Error(
          `IMAGE_PROVIDER_CONFIG_ERROR: Missing or invalid Cloudflare R2 configuration (${invalidVars.join(', ')}).`
        );
      }
    }

    if (options?.client) {
      this.client = options.client;
    } else {
      const endpoint = accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined;
      this.client = new S3Client({
        endpoint,
        region: 'auto',
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
        forcePathStyle: false,
      });
    }
  }

  private resolveBuffer(fileBufferOrPathOrBase64: string | Buffer): Buffer {
    if (Buffer.isBuffer(fileBufferOrPathOrBase64)) {
      return fileBufferOrPathOrBase64;
    }
    if (typeof fileBufferOrPathOrBase64 === 'string') {
      if (fileBufferOrPathOrBase64.startsWith('data:')) {
        const matches = fileBufferOrPathOrBase64.match(/^data:[a-zA-Z0-9+\-/]+;base64,(.+)$/);
        if (matches?.[1]) {
          return Buffer.from(matches[1], 'base64');
        }
      }
      if (fs.existsSync(fileBufferOrPathOrBase64)) {
        return fs.readFileSync(fileBufferOrPathOrBase64);
      }
    }
    throw new Error('Invalid file format provided for R2 image upload');
  }

  async upload(
    fileBufferOrPathOrBase64: string | Buffer,
    options?: ImageUploadOptions
  ): Promise<ImageUploadResult> {
    const buffer = this.resolveBuffer(fileBufferOrPathOrBase64);
    const kind = detectRasterImageKind(buffer);
    if (!kind) {
      throw new Error('Unsupported image format for R2 upload: expected JPEG, PNG, or WebP');
    }

    const folder = (options?.folder || 'samrat-fashion/general').replace(/^\/+|\/+$/g, '');
    const timestamp = Date.now();
    const random = crypto.randomBytes(6).toString('hex');
    const ext = EXT_BY_KIND[kind];
    const key = `${folder}/${timestamp}_${random}.${ext}`;

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: buffer,
        ContentType: MIME_BY_KIND[kind],
        CacheControl: 'public, max-age=86400',
        ContentLength: buffer.length,
      })
    );

    let width: number | undefined;
    let height: number | undefined;
    try {
      const meta = await sharp(buffer).metadata();
      if (typeof meta.width === 'number' && meta.width > 0) width = meta.width;
      if (typeof meta.height === 'number' && meta.height > 0) height = meta.height;
    } catch {
      // Leave width/height undefined if metadata inspection fails
    }

    const url = this.getUrl(key);
    return {
      provider: 'r2',
      publicId: key,
      url,
      secureUrl: url,
      width,
      height,
      format: kind,
      bytes: buffer.length,
    };
  }

  async delete(publicId: string): Promise<boolean> {
    const key = publicId.replace(/^\/+/, '');
    if (!key) return false;
    try {
      const exists = await this.exists(key);
      if (!exists) return false;
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucketName,
          Key: key,
        })
      );
      return true;
    } catch (err) {
      if (isNotFoundS3Error(err)) {
        return false;
      }
      console.error(`Failed to delete R2 asset ${key}:`, err);
      return false;
    }
  }

  getUrl(publicId: string, _options?: ImageTransformationOptions): string {
    if (publicId.startsWith('http://') || publicId.startsWith('https://')) {
      return publicId;
    }
    const cleanKey = publicId.replace(/^\/+/, '');
    if (!this.publicUrl) {
      return cleanKey;
    }
    return `${this.publicUrl}/${cleanKey}`;
  }

  transform(publicId: string, options?: ImageTransformationOptions): string {
    return this.getUrl(publicId, options);
  }

  async exists(publicId: string): Promise<boolean> {
    const key = publicId.replace(/^\/+/, '');
    if (!key) return false;
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucketName,
          Key: key,
        })
      );
      return true;
    } catch (err) {
      if (isNotFoundS3Error(err)) {
        return false;
      }
      console.error(`Failed to check R2 asset ${key}:`, err);
      return false;
    }
  }
}
