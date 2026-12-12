import path from 'path';
import sharp from 'sharp';
import { IImageStorageProvider, ImageUploadResult, ImageTransformationOptions } from './IImageStorageProvider';
import { CloudinaryImageStorageProvider } from './CloudinaryImageStorageProvider';
import { CloudflareR2StorageProvider } from './CloudflareR2StorageProvider';
import { LocalImageStorageProvider } from './LocalImageStorageProvider';
import { isPrivateUploadId, normalizeUploadRelativePath } from '../../utils/uploadPathSecurity';
import { isStrictProductionOrStaging } from '../../config/env';
import {
  buildXmpWithDigitalSource,
  extractAllDigitalSourceUrisFromXmp,
  extractDigitalSourceUriFromXmp,
  getDigitalSourceUri,
  ImageSourceType,
} from '../../utils/contentProvenance';

const CLOUDINARY_SAMRAT_URL_REGEX =
  /^https?:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:(?:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|[a-zA-Z]_[^/]+),?\/)*(?:v\d+\/)?(samrat-fashion\/.+)$/i;

export class ImageService {
  private static providerInstance: IImageStorageProvider | null = null;
  private static hasInjectedProvider = false;

  public static getProvider(): IImageStorageProvider {
    if (!this.providerInstance) {
      const providerType = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();
      if (providerType === 'r2') {
        this.providerInstance = new CloudflareR2StorageProvider();
      } else if (providerType === 'cloudinary') {
        this.providerInstance = new CloudinaryImageStorageProvider();
      } else {
        this.providerInstance = new LocalImageStorageProvider();
      }
    }
    return this.providerInstance;
  }

  // Allow custom provider injection for automated testing
  public static setProvider(provider: IImageStorageProvider): void {
    this.providerInstance = provider;
    this.hasInjectedProvider = true;
  }

  public static resetProvider(): void {
    this.providerInstance = null;
    this.hasInjectedProvider = false;
  }

  /**
   * Resizes and compresses admin product/banner uploads before storing on R2 or Cloudinary.
   * Max dimension 1600px, WebP quality 80 (JPEG fallback if WebP encode fails).
   * Preserves existing metadata and embeds/verifies IPTC DigitalSourceType XMP when classified.
   */
  private static async optimizeAdminUpload(
    file: string | Buffer,
    imageSourceType?: ImageSourceType,
    allowOverwriteConflict = false
  ): Promise<{ buffer: string | Buffer; metadataVerified: boolean; digitalSourceTypeUri?: string }> {
    const expectedUri = getDigitalSourceUri(imageSourceType);
    if (!Buffer.isBuffer(file)) {
      return { buffer: file, metadataVerified: false, digitalSourceTypeUri: expectedUri };
    }

    try {
      const origMeta = await sharp(file).metadata();
      let pipeline = sharp(file)
        .rotate()
        .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
        .keepMetadata();

      if (expectedUri) {
        const xmpPacket = buildXmpWithDigitalSource(expectedUri, origMeta.xmp, {
          allowOverwriteConflict,
        });
        pipeline = pipeline.withXmp(xmpPacket);
      }

      let outBuf: Buffer;
      try {
        outBuf = await pipeline.clone().webp({ quality: 80 }).toBuffer();
      } catch {
        outBuf = await pipeline.clone().jpeg({ quality: 80 }).toBuffer();
      }

      const outMeta = await sharp(outBuf).metadata();
      const allUris = extractAllDigitalSourceUrisFromXmp(outMeta.xmp);
      const actualUri = allUris.length > 0 ? allUris[0] : null;
      let metadataVerified = allUris.length === 1;

      if (expectedUri) {
        if (allUris.length !== 1 || actualUri !== expectedUri) {
          throw new Error(
            `IPTC DigitalSourceType read-back verification failed: expected single ${expectedUri}, got [${allUris.join(', ')}]`
          );
        }
        metadataVerified = true;
      }

      return { buffer: outBuf, metadataVerified, digitalSourceTypeUri: actualUri || expectedUri };
    } catch (err) {
      if (expectedUri) {
        throw err;
      }
      return { buffer: file, metadataVerified: false };
    }
  }

  public static async verifyPublicImageMetadata(
    imageUrl: string,
    expectedSourceType?: ImageSourceType
  ): Promise<{ verified: boolean; actualUri: string | null; expectedUri?: string; bytes: number }> {
    const res = await fetch(imageUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch public image ${imageUrl}: HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    const actualUri = extractDigitalSourceUriFromXmp(meta.xmp);
    const expectedUri = getDigitalSourceUri(expectedSourceType);
    const verified = expectedUri ? actualUri === expectedUri : Boolean(actualUri);
    return { verified, actualUri, expectedUri, bytes: buf.length };
  }

  private static getAssetFolder(category: 'products' | 'banners' | 'reviews' | 'custom-designs'): string {
    const isDev = (process.env.NODE_ENV || '').trim().toLowerCase() === 'development';
    if (isDev && category !== 'custom-designs') {
      return `samrat-fashion/dev/${category}`;
    }
    return `samrat-fashion/${category}`;
  }

  public static async uploadProductImage(
    file: string | Buffer,
    productId?: string,
    options?: { imageSourceType?: ImageSourceType; allowOverwriteConflict?: boolean }
  ): Promise<ImageUploadResult> {
    const optimized = await this.optimizeAdminUpload(
      file,
      options?.imageSourceType,
      Boolean(options?.allowOverwriteConflict)
    );
    const optimizedFile = optimized.buffer;
    const folder = this.getAssetFolder('products');
    try {
      const provider = this.getProvider();
      const uploaded = await provider.upload(optimizedFile, {
        folder,
        tags: ['product', productId || 'general'].filter(Boolean),
      });
      return {
        ...uploaded,
        metadataVerified: optimized.metadataVerified,
        digitalSourceTypeUri: optimized.digitalSourceTypeUri,
        imageSourceType: options?.imageSourceType || 'unknown',
      };
    } catch (err: unknown) {
      const isStrict = isStrictProductionOrStaging();
      const providerType = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();
      if (isStrict || providerType === 'cloudinary' || providerType === 'r2') {
        throw err;
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      console.warn(`[ImageService] Primary provider failed (${errMessage}), falling back to LocalImageStorageProvider.`);
      const fallback = new LocalImageStorageProvider();
      const uploaded = await fallback.upload(optimizedFile, {
        folder,
        tags: ['product', productId || 'general'].filter(Boolean),
      });
      return {
        ...uploaded,
        metadataVerified: optimized.metadataVerified,
        digitalSourceTypeUri: optimized.digitalSourceTypeUri,
        imageSourceType: options?.imageSourceType || 'unknown',
      };
    }
  }

  public static async uploadCustomArtwork(
    file: string | Buffer,
    userId: string
  ): Promise<ImageUploadResult> {
    // Custom artwork is private customer media and MUST NOT be uploaded to the public R2 bucket.
    // Keep it on the existing Cloudinary/Local provider path until a private R2 bucket + presigned URL flow is built.
    const providerType = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();
    try {
      let provider: IImageStorageProvider;
      if (this.hasInjectedProvider && this.providerInstance && !(this.providerInstance instanceof CloudflareR2StorageProvider)) {
        provider = this.providerInstance;
      } else if (providerType === 'cloudinary') {
        provider = new CloudinaryImageStorageProvider();
      } else {
        provider = new LocalImageStorageProvider();
      }

      return await provider.upload(file, {
        folder: 'samrat-fashion/custom-designs',
        tags: ['custom-artwork', `user_${userId}`],
      });
    } catch (err: unknown) {
      const isStrict = isStrictProductionOrStaging();
      if (isStrict || providerType === 'cloudinary') {
        throw err;
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      console.warn(`[ImageService] Primary provider failed (${errMessage}), falling back to LocalImageStorageProvider.`);
      const fallback = new LocalImageStorageProvider();
      return await fallback.upload(file, {
        folder: 'samrat-fashion/custom-designs',
        tags: ['custom-artwork', `user_${userId}`],
      });
    }
  }

  public static async uploadReviewPhoto(
    file: string | Buffer,
    reviewId?: string
  ): Promise<ImageUploadResult> {
    // Review photos are already compressed client-side (1200px / 0.78 / WebP) — do not re-compress on server.
    const folder = this.getAssetFolder('reviews');
    try {
      const provider = this.getProvider();
      return await provider.upload(file, {
        folder,
        tags: ['review', reviewId || 'general'].filter(Boolean),
      });
    } catch (err: unknown) {
      const isStrict = isStrictProductionOrStaging();
      const providerType = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();
      if (isStrict || providerType === 'cloudinary' || providerType === 'r2') {
        throw err;
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      console.warn(`[ImageService] Primary provider failed (${errMessage}), falling back to LocalImageStorageProvider.`);
      const fallback = new LocalImageStorageProvider();
      return await fallback.upload(file, {
        folder,
        tags: ['review', reviewId || 'general'].filter(Boolean),
      });
    }
  }

  public static async uploadCMSBanner(
    file: string | Buffer,
    bannerId?: string
  ): Promise<ImageUploadResult> {
    const optimized = await this.optimizeAdminUpload(file);
    const optimizedFile = optimized.buffer;
    const folder = this.getAssetFolder('banners');
    try {
      const provider = this.getProvider();
      return await provider.upload(optimizedFile, {
        folder,
        tags: ['cms', 'banner', bannerId || 'general'].filter(Boolean),
      });
    } catch (err: unknown) {
      const isStrict = isStrictProductionOrStaging();
      const providerType = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();
      if (isStrict || providerType === 'cloudinary' || providerType === 'r2') {
        throw err;
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      console.warn(`[ImageService] Primary provider failed (${errMessage}), falling back to LocalImageStorageProvider.`);
      const fallback = new LocalImageStorageProvider();
      return await fallback.upload(optimizedFile, {
        folder,
        tags: ['cms', 'banner', bannerId || 'general'].filter(Boolean),
      });
    }
  }

  /**
   * Returns the absolute local path for a private artwork publicId, or null
   * when the id is malformed, traverses outside the uploads root, or does not
   * belong to a private artwork directory. Used only by the authenticated
   * retrieval controller.
   */
  public static resolvePrivateArtworkPath(publicId: string): string | null {
    const relative = normalizeUploadRelativePath(publicId);
    if (!relative || !isPrivateUploadId(relative)) return null;

    const uploadsRoot = path.resolve(__dirname, '../../../uploads');
    const absolutePath = path.resolve(uploadsRoot, relative);
    if (absolutePath === uploadsRoot || !absolutePath.startsWith(`${uploadsRoot}${path.sep}`)) {
      return null;
    }
    return absolutePath;
  }

  private static getNormalizedR2PublicUrl(): string {
    return (process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  }

  /**
   * Maps a stored Cloudinary URL (under samrat-fashion/*) to its R2 public URL,
   * stripping any Cloudinary transformation and version segments.
   * Returns non-Cloudinary URLs unchanged; returns original/null if unparseable.
   */
  public static translateCloudinaryUrlToR2(url?: string | null): string | null {
    if (!url || typeof url !== 'string') return url ?? null;
    const trimmed = url.trim();
    if (!trimmed) return trimmed;

    const r2PublicUrl = this.getNormalizedR2PublicUrl();
    if (!r2PublicUrl) {
      return trimmed;
    }

    if (trimmed.startsWith(`${r2PublicUrl}/`)) {
      return trimmed;
    }

    if (!trimmed.includes('res.cloudinary.com')) {
      return trimmed;
    }

    const match = trimmed.match(CLOUDINARY_SAMRAT_URL_REGEX);
    if (!match || !match[1]) {
      return trimmed;
    }

    const cleanKey = match[1].replace(/^\/+/, '');
    return `${r2PublicUrl}/${cleanKey}`;
  }

  /**
   * Extracts storage publicId/key from an image URL or identifier.
   * Handles R2 public URLs, full/transformed Cloudinary URLs, samrat-fashion/* keys, and local upload paths.
   */
  public static extractPublicId(urlOrId?: string): string | null {
    if (!urlOrId || typeof urlOrId !== 'string') return null;
    const trimmed = urlOrId.trim();
    if (!trimmed) return null;

    // 0. Cloudflare R2 public URL
    const r2PublicUrl = this.getNormalizedR2PublicUrl();
    if (r2PublicUrl && trimmed.startsWith(`${r2PublicUrl}/`)) {
      const key = trimmed.slice(r2PublicUrl.length + 1).replace(/^\/+/, '');
      return key || null;
    }

    // 1. Cloudinary full or transformed URL
    if (trimmed.includes('res.cloudinary.com')) {
      const match = trimmed.match(
        /\/image\/upload\/(?:(?:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|[a-zA-Z]_[^/]+),?\/)*(?:v\d+\/)?(.+?)(?:\.[a-zA-Z0-9]+)?$/
      );
      if (match && match[1]) {
        return match[1];
      }
    }

    // 2. Relative publicId starting with standard folder (samrat-fashion/...)
    if (trimmed.startsWith('samrat-fashion/')) {
      return trimmed.replace(/\.[a-zA-Z0-9]+$/, '');
    }

    // 3. Local storage upload path
    if (trimmed.includes('/uploads/')) {
      const parts = trimmed.split('/uploads/');
      if (parts[1]) {
        return parts[1];
      }
    }

    return null;
  }

  private static getDeleteProviderForTarget(urlOrId: string): IImageStorageProvider | null {
    if (this.hasInjectedProvider && this.providerInstance) {
      return this.providerInstance;
    }

    const trimmed = urlOrId.trim();
    const r2PublicUrl = this.getNormalizedR2PublicUrl();
    if (r2PublicUrl && trimmed.startsWith(`${r2PublicUrl}/`)) {
      return new CloudflareR2StorageProvider();
    }
    if (trimmed.includes('res.cloudinary.com')) {
      return new CloudinaryImageStorageProvider();
    }
    if (trimmed.includes('/uploads/')) {
      return new LocalImageStorageProvider();
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return null;
    }
    return this.getProvider();
  }

  /**
   * Deletes an asset by its publicId or URL, routing by URL host when a URL is provided.
   */
  public static async deleteAsset(publicIdOrUrl: string): Promise<boolean> {
    if (!publicIdOrUrl) return true;
    const provider = this.getDeleteProviderForTarget(publicIdOrUrl);
    if (!provider) return false;
    const publicId = this.extractPublicId(publicIdOrUrl) || publicIdOrUrl;
    return provider.delete(publicId);
  }

  /**
   * Deletes an asset by URL.
   */
  public static async deleteAssetByUrl(urlOrId?: string): Promise<boolean> {
    const publicId = this.extractPublicId(urlOrId);
    if (!publicId || !urlOrId) return false;
    return this.deleteAsset(urlOrId);
  }

  /**
   * Deletes multiple assets by their URLs or publicIds.
   * Deduplicates identifiers and ignores external non-storage URLs.
   */
  public static async deleteAssetsByUrls(urlsOrIds: (string | undefined | null)[]): Promise<number> {
    const uniqueTargets = new Map<string, string>();
    for (const item of urlsOrIds) {
      if (!item) continue;
      const extracted = this.extractPublicId(item);
      if (!extracted) continue;
      if (!uniqueTargets.has(extracted)) {
        uniqueTargets.set(extracted, item);
      }
    }

    let deletedCount = 0;
    await Promise.allSettled(
      Array.from(uniqueTargets.values()).map(async (target) => {
        try {
          const deleted = await this.deleteAsset(target);
          if (deleted) deletedCount++;
        } catch (err) {
          console.error(`[ImageService] Failed to delete asset ${target}:`, err);
        }
      })
    );

    return deletedCount;
  }

  public static getThumbnailUrl(publicId: string): string {
    const provider = this.getProvider();
    return provider.getUrl(publicId, {
      width: 300,
      height: 400,
      crop: 'fill',
      quality: 'auto',
      format: 'auto',
    });
  }

  public static getProductImageUrl(publicId: string, options?: ImageTransformationOptions): string {
    const provider = this.getProvider();
    return provider.getUrl(publicId, {
      width: options?.width || 800,
      height: options?.height || 1000,
      crop: options?.crop || 'fit',
      quality: options?.quality || 'auto',
      format: options?.format || 'auto',
    });
  }
}
