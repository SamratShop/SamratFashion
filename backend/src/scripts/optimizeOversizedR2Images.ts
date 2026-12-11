import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { S3Client, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

const DEFAULT_FEED_URL = 'https://virasatclub.com/feeds/google-merchant.xml';

interface ImageAuditResult {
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
  status: 'would-optimize' | 'optimized' | 'skipped-already-small' | 'error';
  error?: string;
}

function inspectDigitalSource(meta: sharp.Metadata): string | null {
  const combined =
    (meta.xmp ? meta.xmp.toString('utf8') : '') +
    (meta.iptc ? meta.iptc.toString('latin1') : '');
  const match = combined.match(
    /(?:trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|digitalCapture|algorithmicMedia)/i
  );
  return match ? match[0] : null;
}

function parseArgs(argv: string[]) {
  const args = new Set(argv);
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : undefined;
  };
  return {
    apply: args.has('--apply'),
    rollbackPath: getVal('--rollback'),
    feedUrl: getVal('--feed-url') || DEFAULT_FEED_URL,
    thresholdBytes: Number(getVal('--threshold-kb') || 400) * 1024,
    backupDir: getVal('--backup-dir') || path.resolve(process.cwd(), 'backups', `r2-opt-${Date.now()}`),
    samplesDir: getVal('--save-samples-dir'),
  };
}

function extractR2Key(imageUrl: string): string {
  const u = new URL(imageUrl);
  return u.pathname.replace(/^\/+/, '');
}

function getR2Client(): { client: S3Client; bucket: string } {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME;
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error('Missing R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, or R2_BUCKET_NAME');
  }
  return {
    bucket,
    client: new S3Client({
      region: 'auto',
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}

async function fetchFeedImageUrls(feedUrl: string): Promise<string[]> {
  const res = await fetch(feedUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch feed ${feedUrl}: HTTP ${res.status}`);
  }
  const xml = await res.text();
  const matches = [...xml.matchAll(/<g:(?:additional_)?image_link>([\s\S]*?)<\/g:(?:additional_)?image_link>/g)];
  return [...new Set(matches.map((m) => m[1].trim()).filter(Boolean))];
}

async function runRollback(manifestPath: string) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const entries: { key: string; backupFile: string; contentType: string }[] = JSON.parse(raw);
  const { client, bucket } = getR2Client();

  for (const entry of entries) {
    const body = fs.readFileSync(entry.backupFile);
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: entry.key,
        Body: body,
        ContentType: entry.contentType || 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    console.log(`[ROLLBACK RESTORED] ${entry.key} (${body.length} bytes)`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.rollbackPath) {
    await runRollback(opts.rollbackPath);
    return;
  }

  console.log(`[R2 OPTIMIZER] Mode: ${opts.apply ? 'APPLY (WRITES ENABLED)' : 'DRY-RUN (READ-ONLY)'}`);
  console.log(`[R2 OPTIMIZER] Feed: ${opts.feedUrl} | Threshold: ${Math.round(opts.thresholdBytes / 1024)} KB`);

  const urls = await fetchFeedImageUrls(opts.feedUrl);
  const results: ImageAuditResult[] = [];
  const rollbackManifest: { key: string; backupFile: string; contentType: string }[] = [];

  let r2: { client: S3Client; bucket: string } | null = null;
  if (opts.apply) {
    r2 = getR2Client();
    fs.mkdirSync(opts.backupDir, { recursive: true });
  }

  for (const url of urls) {
    const key = extractR2Key(url);
    try {
      const head = await fetch(url, { method: 'HEAD' });
      const contentLength = Number(head.headers.get('content-length') || 0);
      if (contentLength > 0 && contentLength <= opts.thresholdBytes) {
        continue;
      }

      const imgRes = await fetch(url);
      if (!imgRes.ok) {
        throw new Error(`HTTP ${imgRes.status}`);
      }
      const originalBuf = Buffer.from(await imgRes.arrayBuffer());
      if (originalBuf.length <= opts.thresholdBytes) {
        continue;
      }

      const origMeta = await sharp(originalBuf).metadata();
      const hadXmpOrIptc = Boolean(origMeta.xmp || origMeta.iptc || origMeta.exif);
      const digitalSourceValue = inspectDigitalSource(origMeta);
      const sha256Original = crypto.createHash('sha256').update(originalBuf).digest('hex');

      // Mirrors ImageService.optimizeAdminUpload exactly
      const optimizedBuf = await sharp(originalBuf)
        .rotate()
        .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
        .keepMetadata()
        .webp({ quality: 80 })
        .toBuffer();

      const optMeta = await sharp(optimizedBuf).metadata();
      const preservedXmpOrIptc = !hadXmpOrIptc || Boolean(optMeta.xmp || optMeta.iptc || optMeta.exif);
      const optDigitalSource = inspectDigitalSource(optMeta);
      const preservedDigitalSource = !digitalSourceValue || optDigitalSource === digitalSourceValue;

      if (opts.samplesDir) {
        fs.mkdirSync(opts.samplesDir, { recursive: true });
        const base = path.basename(key, path.extname(key));
        fs.writeFileSync(path.join(opts.samplesDir, `${base}.original.webp`), originalBuf);
        fs.writeFileSync(path.join(opts.samplesDir, `${base}.optimized.webp`), optimizedBuf);
      }

      if (opts.apply && r2) {
        const preHead = await r2.client.send(new HeadObjectCommand({ Bucket: r2.bucket, Key: key }));
        const backupFile = path.join(opts.backupDir, path.basename(key));
        fs.writeFileSync(backupFile, originalBuf);
        const backupHash = crypto.createHash('sha256').update(fs.readFileSync(backupFile)).digest('hex');
        if (backupHash !== sha256Original) {
          throw new Error(`Backup integrity check failed for ${key}`);
        }
        rollbackManifest.push({
          key,
          backupFile,
          contentType: imgRes.headers.get('content-type') || 'image/webp',
        });

        await r2.client.send(
          new PutObjectCommand({
            Bucket: r2.bucket,
            Key: key,
            Body: optimizedBuf,
            ContentType: 'image/webp',
            CacheControl: 'public, max-age=31536000, immutable',
            ...(preHead.ETag ? { IfMatch: preHead.ETag } : {}),
          })
        );
        await r2.client.send(new HeadObjectCommand({ Bucket: r2.bucket, Key: key }));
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
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (opts.apply && rollbackManifest.length > 0) {
    const manifestPath = path.join(opts.backupDir, 'rollback-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(rollbackManifest, null, 2));
    console.log(`[R2 OPTIMIZER] Backup manifest written: ${manifestPath}`);
  }

  const totalOrig = results.reduce((s, r) => s + r.originalBytes, 0);
  const totalOpt = results.reduce((s, r) => s + r.optimizedBytes, 0);
  console.log(
    JSON.stringify(
      {
        totalFeedUrlsChecked: urls.length,
        oversizedCount: results.length,
        totalOriginalKB: Math.round(totalOrig / 1024),
        totalOptimizedKB: Math.round(totalOpt / 1024),
        totalSavedKB: Math.round((totalOrig - totalOpt) / 1024),
        results,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
