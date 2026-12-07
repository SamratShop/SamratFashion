import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import { v2 as cloudinary } from 'cloudinary';
import { S3Client, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export interface CloudinaryResourceItem {
  public_id: string;
  format?: string;
  bytes: number;
  resource_type?: string;
  type?: string;
  secure_url?: string;
  url?: string;
}

export interface SyncOptions {
  live: boolean;
  confirm: boolean;
  prefix?: string;
}

export interface SyncDependencies {
  listCloudinaryResources?: (prefix: string) => Promise<CloudinaryResourceItem[]>;
  downloadAsset?: (url: string) => Promise<Buffer>;
  headR2Object?: (key: string) => Promise<{ exists: boolean; contentLength?: number }>;
  putR2Object?: (key: string, body: Buffer, contentType: string) => Promise<void>;
  log?: (msg: string) => void;
}

export interface SyncSummary {
  totalListed: number;
  totalBytes: number;
  copied: number;
  skipped: number;
  unmappable: number;
  failedKeys: string[];
  dryRun: boolean;
}

const MIME_BY_FORMAT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

function isPlaceholder(val?: string): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  const lower = trimmed.toLowerCase();
  return !trimmed || lower.includes('your_') || lower.includes('example');
}

export function buildR2KeyFromCloudinaryResource(resource: CloudinaryResourceItem): string | null {
  const publicId = (resource.public_id || '').trim().replace(/^\/+/, '');
  const format = (resource.format || '').trim().toLowerCase();
  if (!publicId.startsWith('samrat-fashion/') || !format) {
    return null;
  }
  if (publicId.toLowerCase().endsWith(`.${format}`)) {
    return publicId;
  }
  return `${publicId}.${format}`;
}

export function parseSyncFlags(argv: string[]): SyncOptions {
  const hasLive = argv.includes('--live');
  const hasConfirm = argv.includes('--confirm');
  return {
    live: hasLive,
    confirm: hasConfirm,
    prefix: 'samrat-fashion/',
  };
}

function createR2ClientFromEnv(): { client: S3Client; bucket: string } {
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = (process.env.R2_BUCKET_NAME || '').trim();

  if (isPlaceholder(accountId) || isPlaceholder(accessKeyId) || isPlaceholder(secretAccessKey) || isPlaceholder(bucket)) {
    throw new Error('Missing or placeholder R2 credentials (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME).');
  }

  const client = new S3Client({
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    region: 'auto',
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: false,
  });

  return { client, bucket };
}

async function listAllCloudinaryAssets(prefix: string): Promise<CloudinaryResourceItem[]> {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

  if (isPlaceholder(cloudName) || isPlaceholder(apiKey) || isPlaceholder(apiSecret)) {
    throw new Error('Missing or placeholder Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET).');
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  const resources: CloudinaryResourceItem[] = [];
  let nextCursor: string | undefined;

  do {
    const response = (await cloudinary.api.resources({
      type: 'upload',
      resource_type: 'image',
      prefix,
      max_results: 500,
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    })) as { resources?: CloudinaryResourceItem[]; next_cursor?: string };

    if (Array.isArray(response.resources)) {
      resources.push(...response.resources);
    }
    nextCursor = response.next_cursor;
  } while (nextCursor);

  return resources;
}

export async function runCloudinaryToR2Sync(
  options: SyncOptions,
  deps: SyncDependencies = {}
): Promise<SyncSummary> {
  const log = deps.log || console.log;

  if (options.live && !options.confirm) {
    throw new Error('Refusing --live sync without explicit --confirm flag. Pass both --live and --confirm to write to R2.');
  }

  const dryRun = !options.live;
  const prefix = options.prefix || 'samrat-fashion/';

  let r2Ctx: { client: S3Client; bucket: string } | null = null;
  if (!deps.headR2Object || !deps.putR2Object) {
    if (!dryRun) {
      r2Ctx = createR2ClientFromEnv();
    } else {
      try {
        r2Ctx = createR2ClientFromEnv();
      } catch {
        r2Ctx = null;
      }
    }
  }

  const headR2 =
    deps.headR2Object ||
    (r2Ctx
      ? async (key: string) => {
          try {
            const head = await r2Ctx!.client.send(
              new HeadObjectCommand({ Bucket: r2Ctx!.bucket, Key: key })
            );
            return { exists: true, contentLength: head.ContentLength };
          } catch (err: unknown) {
            const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
            if (e?.name === 'NotFound' || e?.Code === 'NotFound' || e?.$metadata?.httpStatusCode === 404) {
              return { exists: false };
            }
            throw err;
          }
        }
      : async () => ({ exists: false }));

  const putR2 =
    deps.putR2Object ||
    (async (key: string, body: Buffer, contentType: string) => {
      if (!r2Ctx) throw new Error('R2 client is not configured');
      await r2Ctx.client.send(
        new PutObjectCommand({
          Bucket: r2Ctx.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'public, max-age=86400',
          ContentLength: body.length,
        })
      );
    });

  const downloadAsset =
    deps.downloadAsset ||
    (async (url: string) => {
      const response = await axios.get<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        timeout: 60000,
      });
      return Buffer.from(response.data);
    });

  const listResources = deps.listCloudinaryResources || listAllCloudinaryAssets;
  const allListed = await listResources(prefix);

  const eligible: CloudinaryResourceItem[] = [];
  let skippedOutsideScope = 0;

  for (const item of allListed) {
    const publicId = (item.public_id || '').trim();
    const resType = (item.resource_type || 'image').toLowerCase();
    const uploadType = (item.type || 'upload').toLowerCase();

    if (!publicId.startsWith('samrat-fashion/') || resType !== 'image' || uploadType !== 'upload') {
      skippedOutsideScope++;
      log(`[SKIP-SCOPE] ${publicId || '<unknown>'} (resource_type=${resType}, type=${uploadType})`);
      continue;
    }
    eligible.push(item);
  }

  const totalBytes = eligible.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
  log(
    `[${dryRun ? 'DRY-RUN' : 'LIVE'}] Found ${eligible.length} eligible assets under ${prefix} (${totalBytes} bytes total; ${skippedOutsideScope} out-of-scope skipped).`
  );

  let copied = 0;
  let skipped = skippedOutsideScope;
  let unmappable = 0;
  const failedKeys: string[] = [];

  for (const item of eligible) {
    const key = buildR2KeyFromCloudinaryResource(item);
    const sourceUrl = item.secure_url || item.url || '';
    if (!key || !sourceUrl) {
      unmappable++;
      log(`[UNMAPPABLE] public_id=${item.public_id} format=${item.format || 'missing'} url=${sourceUrl ? 'present' : 'missing'}`);
      continue;
    }

    try {
      const existing = await headR2(key);
      if (existing.exists && existing.contentLength === item.bytes) {
        skipped++;
        log(`[SKIP] ${key} (already exists in R2 with matching size ${item.bytes} bytes)`);
        continue;
      }

      if (dryRun) {
        copied++;
        log(`[WOULD-COPY] ${key} (${item.bytes} bytes)`);
        continue;
      }

      const buffer = await downloadAsset(sourceUrl);
      const format = (item.format || '').toLowerCase();
      const contentType = MIME_BY_FORMAT[format] || 'application/octet-stream';
      await putR2(key, buffer, contentType);
      copied++;
      log(`[COPIED] ${key} (${buffer.length} bytes)`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      failedKeys.push(key);
      log(`[FAILED] ${key}: ${msg}`);
    }
  }

  log(
    `\nSummary (${dryRun ? 'DRY-RUN' : 'LIVE'}): total=${eligible.length}, bytes=${totalBytes}, ${dryRun ? 'wouldCopy' : 'copied'}=${copied}, skipped=${skipped}, unmappable=${unmappable}, failed=${failedKeys.length}`
  );
  if (failedKeys.length > 0) {
    log(`Failed keys:\n  - ${failedKeys.join('\n  - ')}`);
  }

  return {
    totalListed: eligible.length,
    totalBytes,
    copied,
    skipped,
    unmappable,
    failedKeys,
    dryRun,
  };
}

if (require.main === module) {
  const opts = parseSyncFlags(process.argv.slice(2));
  runCloudinaryToR2Sync(opts)
    .then((summary) => {
      if (summary.failedKeys.length > 0) {
        process.exit(1);
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error('Sync failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
