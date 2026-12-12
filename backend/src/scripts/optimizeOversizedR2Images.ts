import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import {
  buildXmpWithDigitalSource,
  extractAllDigitalSourceUrisFromXmp,
  getDigitalSourceUri,
  IMAGE_SOURCE_TYPES,
  ImageSourceType,
} from '../utils/contentProvenance';

const DEFAULT_FEED_URL = 'https://virasatclub.com/feeds/google-merchant.xml';
const ALLOWED_KEY_PREFIXES = ['samrat-fashion/products/', 'samrat-fashion/banners/'];
const ALLOWED_HOST_SUFFIXES = ['.r2.dev', 'virasatclub.com'];

export interface R2StorageLike {
  getObject(params: { Bucket: string; Key: string }): Promise<{
    Body: Buffer;
    ETag?: string;
    ContentType?: string;
    CacheControl?: string;
    Metadata?: Record<string, string>;
  }>;
  headObject(params: { Bucket: string; Key: string }): Promise<{
    ETag?: string;
    ContentLength?: number;
    ContentType?: string;
    CacheControl?: string;
    Metadata?: Record<string, string>;
  }>;
  putObject(params: {
    Bucket: string;
    Key: string;
    Body: Buffer;
    ContentType: string;
    CacheControl?: string;
    Metadata?: Record<string, string>;
    IfMatch?: string;
  }): Promise<{ ETag?: string }>;
}

export interface RollbackManifestEntry {
  key: string;
  url: string;
  backupFile: string;
  sha256Original: string;
  sha256Optimized?: string;
  originalETag: string;
  optimizedETag?: string;
  originalHeaders: {
    contentType: string;
    cacheControl?: string;
    metadata?: Record<string, string>;
  };
  status: 'pending' | 'applied' | 'rolled_back' | 'failed';
  error?: string;
}

export interface ImageAuditResult {
  url: string;
  key: string;
  originalBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  originalDimensions: string;
  optimizedDimensions: string;
  hadXmpOrIptc: boolean;
  preservedXmpOrIptc: boolean;
  digitalSourceValue: string | null;
  preservedDigitalSource: boolean;
  sha256Original: string;
  sha256Optimized: string;
  originalETag?: string;
  optimizedETag?: string;
  status: 'would-optimize' | 'optimized' | 'skipped-already-small' | 'error';
  error?: string;
}

export interface OptimizerOptions {
  apply: boolean;
  rollbackPath?: string;
  forceRollback?: boolean;
  feedUrl: string;
  thresholdBytes: number;
  backupDir: string;
  samplesDir?: string;
  bucket?: string;
  allowedHosts?: string[];
  allowedPrefixes?: string[];
  provenanceMap?: Record<string, ImageSourceType>;
  allowOverwriteConflict?: boolean;
}

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function inspectDigitalSource(meta: sharp.Metadata): string | null {
  const combined =
    (meta.xmp ? meta.xmp.toString('utf8') : '') +
    (meta.iptc ? meta.iptc.toString('latin1') : '');
  const match = combined.match(
    /(?:trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|digitalCapture|algorithmicMedia)/i
  );
  return match ? match[0] : null;
}

export function validateR2UrlAndKey(
  imageUrl: string,
  allowedHosts: string[] = [],
  allowedPrefixes: string[] = ALLOWED_KEY_PREFIXES
): string {
  const u = new URL(imageUrl);
  if (u.protocol !== 'https:') {
    throw new Error(`Disallowed URL protocol for ${imageUrl}`);
  }
  const host = u.hostname.toLowerCase();
  const hostAllowed =
    allowedHosts.some((h) => h.toLowerCase() === host) ||
    ALLOWED_HOST_SUFFIXES.some((suffix) =>
      suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix || host.endsWith(`.${suffix}`)
    );
  if (!hostAllowed) {
    throw new Error(`Disallowed R2 hostname: ${host}`);
  }
  const decodedKey = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (!decodedKey || decodedKey.includes('..') || decodedKey.includes('\\')) {
    throw new Error(`Invalid object key path: ${decodedKey}`);
  }
  if (!allowedPrefixes.some((p) => decodedKey.startsWith(p))) {
    throw new Error(`Object key outside allowed prefixes: ${decodedKey}`);
  }
  return decodedKey;
}

export function makeSafeBackupFilename(key: string): string {
  const keyHash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
  const sanitized = key.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${keyHash}__${sanitized}`;
}

function flushManifest(manifestPath: string, entries: RollbackManifestEntry[]): void {
  const tmpPath = `${manifestPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(entries, null, 2));
  fs.renameSync(tmpPath, manifestPath);
}

async function streamToBuffer(body: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body && typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === 'function') {
    const arr = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return Buffer.from(arr);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function createAwsR2Adapter(): { storage: R2StorageLike; bucket: string; publicHost?: string } {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME;
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error('Missing R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, or R2_BUCKET_NAME');
  }
  const client = new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
  });
  let publicHost: string | undefined;
  if (process.env.R2_PUBLIC_URL) {
    try {
      publicHost = new URL(process.env.R2_PUBLIC_URL).hostname;
    } catch {
      // ignore invalid optional public url
    }
  }
  return {
    bucket,
    publicHost,
    storage: {
      async getObject({ Bucket, Key }) {
        const res = await client.send(new GetObjectCommand({ Bucket, Key }));
        if (!res.Body) throw new Error(`Empty R2 body for ${Key}`);
        return {
          Body: await streamToBuffer(res.Body),
          ETag: res.ETag,
          ContentType: res.ContentType,
          CacheControl: res.CacheControl,
          Metadata: res.Metadata,
        };
      },
      async headObject({ Bucket, Key }) {
        const res = await client.send(new HeadObjectCommand({ Bucket, Key }));
        return {
          ETag: res.ETag,
          ContentLength: res.ContentLength,
          ContentType: res.ContentType,
          CacheControl: res.CacheControl,
          Metadata: res.Metadata,
        };
      },
      async putObject({ Bucket, Key, Body, ContentType, CacheControl, Metadata, IfMatch }) {
        const res = await client.send(
          new PutObjectCommand({
            Bucket,
            Key,
            Body,
            ContentType,
            CacheControl,
            Metadata,
            IfMatch,
          })
        );
        return { ETag: res.ETag };
      },
    },
  };
}

export async function runRollback(
  manifestPath: string,
  storage: R2StorageLike,
  bucket: string,
  forceRollback = false
): Promise<{ restored: number; skipped: number; failed: number }> {
  const entries: RollbackManifestEntry[] = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  let restored = 0;
  let skipped = 0;
  let failed = 0;

  for (const entry of entries) {
    if (entry.status === 'rolled_back') {
      skipped++;
      continue;
    }
    try {
      const body = fs.readFileSync(entry.backupFile);
      const actualBackupHash = sha256Hex(body);
      if (actualBackupHash !== entry.sha256Original) {
        throw new Error(`Backup SHA-256 mismatch for ${entry.key}`);
      }

      const currentObj = await storage.getObject({ Bucket: bucket, Key: entry.key });
      if (!currentObj.ETag) {
        throw new Error(`Missing remote ETag during rollback for ${entry.key}`);
      }
      const currentHash = sha256Hex(currentObj.Body);

      if (currentHash === entry.sha256Original && currentObj.ETag === entry.originalETag) {
        entry.status = 'rolled_back';
        flushManifest(manifestPath, entries);
        skipped++;
        continue;
      }

      const matchesOptimizedHash = Boolean(entry.sha256Optimized && currentHash === entry.sha256Optimized);
      if (!matchesOptimizedHash && currentHash !== entry.sha256Original && !forceRollback) {
        throw new Error(
          `Refusing rollback for ${entry.key}: remote object SHA-256 (${currentHash}) matches neither original nor optimized hash`
        );
      }

      if (entry.optimizedETag && currentObj.ETag !== entry.optimizedETag && !forceRollback) {
        throw new Error(
          `Refusing rollback for ${entry.key}: remote ETag ${currentObj.ETag} differs from optimized ETag ${entry.optimizedETag} (independently modified)`
        );
      }

      const putRes = await storage.putObject({
        Bucket: bucket,
        Key: entry.key,
        Body: body,
        ContentType: entry.originalHeaders.contentType || 'image/webp',
        CacheControl: entry.originalHeaders.cacheControl,
        Metadata: entry.originalHeaders.metadata,
        IfMatch: currentObj.ETag,
      });

      const postHead = await storage.headObject({ Bucket: bucket, Key: entry.key });
      if (postHead.ContentLength !== undefined && postHead.ContentLength !== body.length) {
        throw new Error(`Post-rollback length mismatch for ${entry.key}`);
      }
      if (putRes.ETag && postHead.ETag && putRes.ETag !== postHead.ETag) {
        throw new Error(`Post-rollback ETag mismatch for ${entry.key}`);
      }

      entry.status = 'rolled_back';
      flushManifest(manifestPath, entries);
      restored++;
    } catch (err: unknown) {
      entry.status = 'failed';
      entry.error = err instanceof Error ? err.message : String(err);
      flushManifest(manifestPath, entries);
      failed++;
    }
  }

  return { restored, skipped, failed };
}

export async function runOptimizer(
  opts: OptimizerOptions,
  deps?: {
    storage?: R2StorageLike;
    fetchUrls?: (feedUrl: string) => Promise<string[]>;
    fetchPublicImage?: (url: string) => Promise<{ buffer: Buffer; headLength: number }>;
  }
) {
  const fetchUrls =
    deps?.fetchUrls ||
    (async (feedUrl: string) => {
      const res = await fetch(feedUrl);
      if (!res.ok) throw new Error(`Failed to fetch feed ${feedUrl}: HTTP ${res.status}`);
      const xml = await res.text();
      const matches = [
        ...xml.matchAll(/<g:(?:additional_)?image_link>([\s\S]*?)<\/g:(?:additional_)?image_link>/g),
      ];
      return [...new Set(matches.map((m) => m[1].trim()).filter(Boolean))];
    });

  const urls = await fetchUrls(opts.feedUrl);
  const results: ImageAuditResult[] = [];
  const manifestEntries: RollbackManifestEntry[] = [];
  const manifestPath = path.join(opts.backupDir, 'rollback-manifest.json');
  const cdnPurgeRequiredUrls: string[] = [];

  // Validate provenanceMap values and detect conflicting classifications across URLs sharing a key
  const keyProvenance = new Map<string, ImageSourceType>();
  if (opts.provenanceMap) {
    for (const [mapUrl, rawSource] of Object.entries(opts.provenanceMap)) {
      if (!IMAGE_SOURCE_TYPES.includes(rawSource)) {
        throw new Error(`Invalid provenanceMap sourceType "${String(rawSource)}" for ${mapUrl}`);
      }
      const mapKey = validateR2UrlAndKey(mapUrl, opts.allowedHosts, opts.allowedPrefixes);
      const existing = keyProvenance.get(mapKey);
      if (existing && existing !== 'unknown' && rawSource !== 'unknown' && existing !== rawSource) {
        throw new Error(
          `Conflicting provenanceMap classifications for shared key ${mapKey}: "${existing}" vs "${rawSource}"`
        );
      }
      if (!existing || existing === 'unknown') {
        keyProvenance.set(mapKey, rawSource);
      }
    }
  }

  if (opts.apply) {
    if (!deps?.storage || !opts.bucket) {
      throw new Error('Authenticated R2 storage adapter and bucket are required in --apply mode');
    }
    fs.mkdirSync(opts.backupDir, { recursive: true });
    if (fs.existsSync(manifestPath)) {
      throw new Error(`Refusing to reuse backup directory containing existing manifest: ${manifestPath}`);
    }
  }

  const seenKeys = new Set<string>();
  for (const url of urls) {
    let key = '';
    try {
      key = validateR2UrlAndKey(url, opts.allowedHosts, opts.allowedPrefixes);
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);

      const confirmedSource = opts.provenanceMap?.[url] ?? keyProvenance.get(key);
      const expectedConfirmedUri = getDigitalSourceUri(confirmedSource);

      let originalBuf: Buffer;
      let originalETag: string | undefined;
      let originalContentType = 'image/webp';
      let originalCacheControl: string | undefined;
      let originalMetadata: Record<string, string> | undefined;

      if (opts.apply && deps?.storage && opts.bucket) {
        // Authoritative authenticated R2 read (never stale public CDN)
        const obj = await deps.storage.getObject({ Bucket: opts.bucket, Key: key });
        if (!obj.ETag) {
          throw new Error(`Missing ETag from R2 GetObject for ${key}; failing closed`);
        }
        originalBuf = obj.Body;
        originalETag = obj.ETag;
        originalContentType = obj.ContentType || 'image/webp';
        originalCacheControl = obj.CacheControl;
        originalMetadata = obj.Metadata;
      } else {
        if (deps?.fetchPublicImage) {
          const fetched = await deps.fetchPublicImage(url);
          if (!expectedConfirmedUri && fetched.headLength > 0 && fetched.headLength <= opts.thresholdBytes) continue;
          originalBuf = fetched.buffer;
        } else {
          if (!expectedConfirmedUri) {
            const head = await fetch(url, { method: 'HEAD' });
            const contentLength = Number(head.headers.get('content-length') || 0);
            if (contentLength > 0 && contentLength <= opts.thresholdBytes) continue;
          }
          const imgRes = await fetch(url);
          if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`);
          originalBuf = Buffer.from(await imgRes.arrayBuffer());
        }
      }

      const isOversized = originalBuf.length > opts.thresholdBytes;

      if (!isOversized && !expectedConfirmedUri) {
        continue;
      }

      const origMeta = await sharp(originalBuf).metadata();
      const hadXmpOrIptc = Boolean(origMeta.xmp || origMeta.iptc || origMeta.exif);
      const digitalSourceValue = inspectDigitalSource(origMeta);
      const existingUris = extractAllDigitalSourceUrisFromXmp(origMeta.xmp);
      const alreadyHasExactConfirmedUri =
        Boolean(expectedConfirmedUri) &&
        existingUris.length === 1 &&
        existingUris[0] === expectedConfirmedUri;

      if (!isOversized && alreadyHasExactConfirmedUri) {
        continue;
      }

      const sha256Original = sha256Hex(originalBuf);

      let pipeline = sharp(originalBuf)
        .rotate()
        .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
        .keepMetadata();

      if (expectedConfirmedUri) {
        const xmpPacket = buildXmpWithDigitalSource(expectedConfirmedUri, origMeta.xmp, {
          allowOverwriteConflict: opts.allowOverwriteConflict,
        });
        pipeline = pipeline.withXmp(xmpPacket);
      }

      // Single-pass encode: quality 80 for oversized, lossless (or q92 fallback if inflated) for already-small metadata-only updates
      let optimizedBuf: Buffer;
      if (isOversized) {
        optimizedBuf = await pipeline.clone().webp({ quality: 80 }).toBuffer();
      } else {
        const losslessBuf = await pipeline.clone().webp({ lossless: true }).toBuffer();
        optimizedBuf =
          losslessBuf.length <= opts.thresholdBytes
            ? losslessBuf
            : await pipeline.clone().webp({ quality: 92 }).toBuffer();
      }

      const optMeta = await sharp(optimizedBuf).metadata();
      const preservedXmpOrIptc = !hadXmpOrIptc || Boolean(optMeta.xmp || optMeta.iptc || optMeta.exif);
      const optUris = extractAllDigitalSourceUrisFromXmp(optMeta.xmp);
      const optDigitalSource = inspectDigitalSource(optMeta);
      const preservedDigitalSource = expectedConfirmedUri
        ? optUris.length === 1 && optUris[0] === expectedConfirmedUri
        : !digitalSourceValue || optDigitalSource === digitalSourceValue;
      const sha256Optimized = sha256Hex(optimizedBuf);

      // Safety gates before any write
      if (!preservedXmpOrIptc || !preservedDigitalSource) {
        throw new Error(`Required metadata/DigitalSourceType lost or unverified for ${key}`);
      }
      if (isOversized && optimizedBuf.length >= originalBuf.length) {
        throw new Error(
          `Optimized image (${optimizedBuf.length}B) is not smaller than original (${originalBuf.length}B) for ${key}`
        );
      }
      if (!origMeta.width || !origMeta.height || !optMeta.width || !optMeta.height) {
        throw new Error(`Missing image dimensions for ${key}`);
      }
      if (
        origMeta.width <= 1600 &&
        origMeta.height <= 1600 &&
        (optMeta.width !== origMeta.width || optMeta.height !== origMeta.height)
      ) {
        throw new Error(
          `Unexpected dimension change for ${key}: ${origMeta.width}x${origMeta.height} -> ${optMeta.width}x${optMeta.height}`
        );
      }

      if (opts.samplesDir) {
        fs.mkdirSync(opts.samplesDir, { recursive: true });
        const safeBase = makeSafeBackupFilename(key);
        fs.writeFileSync(path.join(opts.samplesDir, `${safeBase}.original.webp`), originalBuf);
        fs.writeFileSync(path.join(opts.samplesDir, `${safeBase}.optimized.webp`), optimizedBuf);
      }

      let optimizedETag: string | undefined;
      if (opts.apply && deps?.storage && opts.bucket && originalETag) {
        const backupFile = path.join(opts.backupDir, makeSafeBackupFilename(key));
        fs.writeFileSync(backupFile, originalBuf);
        if (sha256Hex(fs.readFileSync(backupFile)) !== sha256Original) {
          throw new Error(`Backup integrity check failed for ${key}`);
        }

        const entry: RollbackManifestEntry = {
          key,
          url,
          backupFile,
          sha256Original,
          sha256Optimized,
          originalETag,
          originalHeaders: {
            contentType: originalContentType,
            cacheControl: originalCacheControl,
            metadata: originalMetadata,
          },
          status: 'pending',
        };
        manifestEntries.push(entry);
        // Persist durable manifest BEFORE destructive write
        flushManifest(manifestPath, manifestEntries);

        try {
          const putRes = await deps.storage.putObject({
            Bucket: opts.bucket,
            Key: key,
            Body: optimizedBuf,
            ContentType: 'image/webp',
            CacheControl: originalCacheControl || 'public, max-age=31536000, immutable',
            Metadata: originalMetadata,
            IfMatch: originalETag,
          });

          const postHead = await deps.storage.headObject({ Bucket: opts.bucket, Key: key });
          if (postHead.ContentLength !== undefined && postHead.ContentLength !== optimizedBuf.length) {
            throw new Error(`Post-write length verification failed for ${key}`);
          }
          if (putRes.ETag && postHead.ETag && putRes.ETag !== postHead.ETag) {
            throw new Error(`Post-write ETag verification failed for ${key}`);
          }

          optimizedETag = putRes.ETag || postHead.ETag;
          entry.optimizedETag = optimizedETag;
          entry.status = 'applied';
          flushManifest(manifestPath, manifestEntries);
          cdnPurgeRequiredUrls.push(url);
        } catch (writeErr: unknown) {
          entry.status = 'failed';
          entry.error = writeErr instanceof Error ? writeErr.message : String(writeErr);
          flushManifest(manifestPath, manifestEntries);
          throw writeErr;
        }
      }

      results.push({
        url,
        key,
        originalBytes: originalBuf.length,
        optimizedBytes: optimizedBuf.length,
        savedBytes: originalBuf.length - optimizedBuf.length,
        originalDimensions: `${origMeta.width}x${origMeta.height}`,
        optimizedDimensions: `${optMeta.width}x${optMeta.height}`,
        hadXmpOrIptc,
        preservedXmpOrIptc,
        digitalSourceValue,
        preservedDigitalSource,
        sha256Original,
        sha256Optimized,
        originalETag,
        optimizedETag,
        status: opts.apply ? 'optimized' : 'would-optimize',
      });
    } catch (err: unknown) {
      results.push({
        url,
        key,
        originalBytes: 0,
        optimizedBytes: 0,
        savedBytes: 0,
        originalDimensions: 'unknown',
        optimizedDimensions: 'unknown',
        hadXmpOrIptc: false,
        preservedXmpOrIptc: false,
        digitalSourceValue: null,
        preservedDigitalSource: false,
        sha256Original: '',
        sha256Optimized: '',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const totalOrig = results.reduce((s, r) => s + r.originalBytes, 0);
  const totalOpt = results.reduce((s, r) => s + r.optimizedBytes, 0);
  const errorCount = results.filter((r) => r.status === 'error').length;

  return {
    totalFeedUrlsChecked: urls.length,
    oversizedCount: results.length,
    errorCount,
    totalOriginalKB: Math.round(totalOrig / 1024),
    totalOptimizedKB: Math.round(totalOpt / 1024),
    totalSavedKB: Math.round((totalOrig - totalOpt) / 1024),
    manifestPath: opts.apply && manifestEntries.length > 0 ? manifestPath : undefined,
    cdnPurgeRequiredUrls,
    results,
  };
}

function parseArgs(argv: string[]): OptimizerOptions {
  const args = new Set(argv);
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : undefined;
  };
  return {
    apply: args.has('--apply'),
    rollbackPath: getVal('--rollback'),
    forceRollback: args.has('--force'),
    feedUrl: getVal('--feed-url') || DEFAULT_FEED_URL,
    thresholdBytes: Number(getVal('--threshold-kb') || 400) * 1024,
    backupDir: getVal('--backup-dir') || path.resolve(process.cwd(), 'backups', `r2-opt-${Date.now()}`),
    samplesDir: getVal('--save-samples-dir'),
    allowOverwriteConflict: args.has('--allow-overwrite-conflict'),
    provenanceMap: getVal('--provenance-map')
      ? JSON.parse(fs.readFileSync(getVal('--provenance-map')!, 'utf8'))
      : undefined,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.rollbackPath) {
    const r2 = createAwsR2Adapter();
    const summary = await runRollback(opts.rollbackPath, r2.storage, r2.bucket, opts.forceRollback);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failed > 0) process.exitCode = 1;
    return;
  }

  console.log(`[R2 OPTIMIZER] Mode: ${opts.apply ? 'APPLY (AUTHENTICATED R2)' : 'DRY-RUN (READ-ONLY)'}`);
  console.log(`[R2 OPTIMIZER] Feed: ${opts.feedUrl} | Threshold: ${Math.round(opts.thresholdBytes / 1024)} KB`);

  let storage: R2StorageLike | undefined;
  let bucket: string | undefined;
  let allowedHosts: string[] = [];
  if (opts.apply) {
    const r2 = createAwsR2Adapter();
    storage = r2.storage;
    bucket = r2.bucket;
    if (r2.publicHost) allowedHosts = [r2.publicHost];
  }

  const summary = await runOptimizer(
    { ...opts, bucket, allowedHosts },
    storage ? { storage } : undefined
  );
  console.log(JSON.stringify(summary, null, 2));
  if (summary.errorCount > 0) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
