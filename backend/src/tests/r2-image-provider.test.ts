import assert from 'assert';
import { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { ImageService } from '../services/image/ImageService';
import { CloudflareR2StorageProvider } from '../services/image/CloudflareR2StorageProvider';
import { CloudinaryImageStorageProvider } from '../services/image/CloudinaryImageStorageProvider';
import { runCloudinaryToR2Sync } from '../scripts/syncCloudinaryToR2';
import { Product } from '../models/Product';
import { ContentBanner } from '../models/ContentBanner';
import { Order } from '../models/Order';
import { deleteImage } from '../controllers/uploadController';
import * as rbac from '../middleware/rbac';
import { Request, Response } from 'express';

let passed = 0;
let failed = 0;

function check(cond: boolean, desc: string): void {
  if (cond) {
    console.log(`  ✅ PASS: ${desc}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${desc}`);
    failed++;
  }
}

async function runR2ProviderTests(): Promise<void> {
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║  Cloudflare R2 Provider, Translation & Sync Test Suite         ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    IMAGE_PROVIDER: process.env.IMAGE_PROVIDER,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
    R2_PUBLIC_URL: process.env.R2_PUBLIC_URL,
    CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
  };

  try {
    // 1. Mocked S3 client for CloudflareR2StorageProvider
    const sentCommands: Array<{ type: string; input: any }> = [];
    const storedObjects = new Map<string, number>();

    const mockS3Client = {
      send: async (command: unknown) => {
        if (command instanceof PutObjectCommand) {
          sentCommands.push({ type: 'PutObject', input: command.input });
          storedObjects.set(command.input.Key!, command.input.ContentLength || 0);
          return {};
        }
        if (command instanceof HeadObjectCommand) {
          sentCommands.push({ type: 'HeadObject', input: command.input });
          if (!storedObjects.has(command.input.Key!)) {
            const err = new Error('NotFound') as Error & { name: string };
            err.name = 'NotFound';
            throw err;
          }
          return { ContentLength: storedObjects.get(command.input.Key!) };
        }
        if (command instanceof DeleteObjectCommand) {
          sentCommands.push({ type: 'DeleteObject', input: command.input });
          storedObjects.delete(command.input.Key!);
          return {};
        }
        return {};
      },
    } as unknown as S3Client;

    process.env.NODE_ENV = 'test';
    process.env.IMAGE_PROVIDER = 'r2';
    process.env.R2_ACCOUNT_ID = 'acct_test_123';
    process.env.R2_ACCESS_KEY_ID = 'key_test_123';
    process.env.R2_SECRET_ACCESS_KEY = 'secret_test_123';
    process.env.R2_BUCKET_NAME = 'test-bucket';
    process.env.R2_PUBLIC_URL = 'https://img.test-r2.invalid';

    // (a) IMAGE_PROVIDER=r2 routes product/banner/review uploads to R2
    ImageService.resetProvider();
    const resolvedR2 = ImageService.getProvider();
    check(resolvedR2 instanceof CloudflareR2StorageProvider, '1.1 IMAGE_PROVIDER=r2 selects CloudflareR2StorageProvider');

    const r2WithMock = new CloudflareR2StorageProvider({ client: mockS3Client });
    ImageService.setProvider(r2WithMock);

    // Valid minimal PNG magic bytes
    const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const prodRes = await ImageService.uploadProductImage(pngBuffer);
    const bannerRes = await ImageService.uploadCMSBanner(pngBuffer);
    const reviewRes = await ImageService.uploadReviewPhoto(pngBuffer);

    check(
      prodRes.provider === 'r2' && prodRes.url.startsWith('https://img.test-r2.invalid/samrat-fashion/products/'),
      '1.2 uploadProductImage routes to R2 and returns R2 public URL'
    );
    check(
      bannerRes.provider === 'r2' && bannerRes.url.startsWith('https://img.test-r2.invalid/samrat-fashion/banners/'),
      '1.3 uploadCMSBanner routes to R2 and returns R2 public URL'
    );
    check(
      reviewRes.provider === 'r2' && reviewRes.url.startsWith('https://img.test-r2.invalid/samrat-fashion/reviews/'),
      '1.4 uploadReviewPhoto routes to R2 and returns R2 public URL'
    );
    check(
      sentCommands.some((c) => c.type === 'PutObject' && c.input.CacheControl === 'public, max-age=86400'),
      '1.5 PutObjectCommand sets CacheControl public, max-age=86400'
    );

    // Custom artwork must NEVER use R2
    const artworkRes = await ImageService.uploadCustomArtwork(pngBuffer, 'user_1');
    check(
      artworkRes.provider !== 'r2' && !artworkRes.url.includes('test-r2.invalid'),
      '1.6 uploadCustomArtwork does NOT route to public R2 bucket'
    );

    // Development mode uses samrat-fashion/dev/* subfolders
    const origNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const devProdRes = await ImageService.uploadProductImage(pngBuffer);
      const devBannerRes = await ImageService.uploadCMSBanner(pngBuffer);
      const devReviewRes = await ImageService.uploadReviewPhoto(pngBuffer);
      check(
        devProdRes.url.startsWith('https://img.test-r2.invalid/samrat-fashion/dev/products/') &&
          devBannerRes.url.startsWith('https://img.test-r2.invalid/samrat-fashion/dev/banners/') &&
          devReviewRes.url.startsWith('https://img.test-r2.invalid/samrat-fashion/dev/reviews/'),
        '1.7 NODE_ENV=development routes uploads to samrat-fashion/dev/{products,banners,reviews}/'
      );
    } finally {
      if (origNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = origNodeEnv;
    }

    // (b) IMAGE_PROVIDER=cloudinary still routes to CloudinaryImageStorageProvider
    ImageService.resetProvider();
    process.env.IMAGE_PROVIDER = 'cloudinary';
    process.env.CLOUDINARY_CLOUD_NAME = 'test_cloud';
    process.env.CLOUDINARY_API_KEY = 'test_key';
    process.env.CLOUDINARY_API_SECRET = 'test_secret';
    const resolvedCld = ImageService.getProvider();
    check(resolvedCld instanceof CloudinaryImageStorageProvider, '2.1 IMAGE_PROVIDER=cloudinary selects CloudinaryImageStorageProvider');

    // (c) extractPublicId parses both Cloudinary (standard + transformed) and R2 URLs
    check(
      ImageService.extractPublicId('https://res.cloudinary.com/demo/image/upload/v170000/samrat-fashion/products/kurta.jpg') ===
        'samrat-fashion/products/kurta',
      '3.1 extractPublicId parses standard Cloudinary URL'
    );
    check(
      ImageService.extractPublicId('https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_600/v170000/samrat-fashion/banners/hero.png') ===
        'samrat-fashion/banners/hero',
      '3.2 extractPublicId parses transformed Cloudinary URL'
    );
    check(
      ImageService.extractPublicId('https://img.test-r2.invalid/samrat-fashion/products/kurta.jpg') ===
        'samrat-fashion/products/kurta.jpg',
      '3.3 extractPublicId parses R2 public URL'
    );

    // (d) Cloudinary -> R2 URL translator
    check(
      ImageService.translateCloudinaryUrlToR2(
        'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:good,w_600,c_limit/v1792953337/samrat-fashion/products/nehru.jpg'
      ) === 'https://img.test-r2.invalid/samrat-fashion/products/nehru.jpg',
      '4.1 translateCloudinaryUrlToR2 strips transforms and version segments'
    );
    check(
      ImageService.translateCloudinaryUrlToR2('https://images.unsplash.com/photo-123') === 'https://images.unsplash.com/photo-123',
      '4.2 translateCloudinaryUrlToR2 leaves non-Cloudinary URLs unchanged'
    );
    check(
      ImageService.translateCloudinaryUrlToR2('https://img.test-r2.invalid/samrat-fashion/reviews/r1.webp') ===
        'https://img.test-r2.invalid/samrat-fashion/reviews/r1.webp',
      '4.3 translateCloudinaryUrlToR2 leaves R2 URLs unchanged'
    );

    // (e) deleteImage() guard checks both Cloudinary and R2 forms
    const origResolvePerms = rbac.resolveEffectivePermissions;
    const origProductExists = Product.exists;
    const origBannerExists = ContentBanner.exists;
    const origOrderExists = Order.exists;
    try {
      (rbac as any).resolveEffectivePermissions = async () => ({ isSuperAdmin: true, permissions: {} });
      (ContentBanner as any).exists = async () => null;
      (Order as any).exists = async () => null;

      let capturedFilter: any = null;
      (Product as any).exists = async (filter: any) => {
        capturedFilter = filter;
        return { _id: 'prod_1' };
      };

      const req = {
        user: { id: 'admin_1', role: 'SUPER_ADMIN' },
        body: { url: 'https://img.test-r2.invalid/samrat-fashion/products/nehru.jpg' },
      } as unknown as Request;
      let statusCode = 200;
      let payload: any = null;
      const res = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(body: any) {
          payload = body;
          return this;
        },
      } as unknown as Response;

      await deleteImage(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(payload?.success, false);
      const inVals = capturedFilter?.$or?.[0]?.images?.$in || [];
      check(
        inVals.some((v: unknown) => v instanceof RegExp && v.test('https://res.cloudinary.com/demo/image/upload/v1/samrat-fashion/products/nehru.jpg')),
        '5.1 deleteImage guard matches Cloudinary URL in DB when delete target is R2 URL'
      );
    } finally {
      (rbac as any).resolveEffectivePermissions = origResolvePerms;
      (Product as any).exists = origProductExists;
      (ContentBanner as any).exists = origBannerExists;
      (Order as any).exists = origOrderExists;
    }

    // (f) Sync script dry-run with mocked Cloudinary resources
    let putCalled = false;
    const drySummary = await runCloudinaryToR2Sync(
      { live: false, confirm: false },
      {
        listCloudinaryResources: async () => [
          {
            public_id: 'samrat-fashion/products/p1',
            format: 'jpg',
            bytes: 2048,
            resource_type: 'image',
            type: 'upload',
            secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/samrat-fashion/products/p1.jpg',
          },
          {
            public_id: 'other-folder/ignore_me',
            format: 'png',
            bytes: 1024,
            resource_type: 'image',
            type: 'upload',
            secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/other-folder/ignore_me.png',
          },
        ],
        headR2Object: async () => ({ exists: false }),
        putR2Object: async () => {
          putCalled = true;
        },
        log: () => {},
      }
    );
    check(
      drySummary.dryRun === true && drySummary.totalListed === 1 && drySummary.totalBytes === 2048 && drySummary.copied === 1 && !putCalled,
      '6.1 sync script --dry-run counts eligible samrat-fashion/* assets and writes nothing to R2'
    );

    let refusedLiveWithoutConfirm = false;
    try {
      await runCloudinaryToR2Sync({ live: true, confirm: false }, { log: () => {} });
    } catch {
      refusedLiveWithoutConfirm = true;
    }
    check(refusedLiveWithoutConfirm, '6.2 sync script refuses --live without --confirm');
  } finally {
    ImageService.resetProvider();
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log('════════════════════════════════════════════════════════════════\n');
  if (failed > 0) process.exit(1);
}

runR2ProviderTests().catch((err) => {
  console.error('Fatal R2 provider test error:', err);
  process.exit(1);
});
