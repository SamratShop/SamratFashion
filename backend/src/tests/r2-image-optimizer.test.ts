import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  makeSafeBackupFilename,
  runOptimizer,
  runRollback,
  sha256Hex,
  validateR2UrlAndKey,
  R2StorageLike,
} from '../scripts/optimizeOversizedR2Images';

async function makeLargeNoisyWebp(withAiXmp = true): Promise<Buffer> {
  // 1400x1400 high-entropy noise image so uncompressed/high-q exceeds threshold and q80 is much smaller
  const width = 800;
  const height = 800;
  const raw = crypto.randomBytes(width * height * 3);
  let pipeline = sharp(raw, { raw: { width, height, channels: 3 } });
  if (withAiXmp) {
    const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"><Iptc4xmpExt:DigitalSourceType>http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
    pipeline = pipeline.withXmp(xmp);
  }
  return pipeline.webp({ lossless: true }).toBuffer();
}

function createMockR2(initialObjects: Record<string, { Body: Buffer; ETag: string; ContentType?: string; CacheControl?: string; Metadata?: Record<string, string> }>) {
  const store = new Map<string, { Body: Buffer; ETag: string; ContentType: string; CacheControl?: string; Metadata?: Record<string, string> }>();
  for (const [k, v] of Object.entries(initialObjects)) {
    store.set(k, {
      Body: Buffer.from(v.Body),
      ETag: v.ETag,
      ContentType: v.ContentType || 'image/webp',
      CacheControl: v.CacheControl,
      Metadata: v.Metadata,
    });
  }

  let putCalls = 0;
  let etagSeq = 10;

  const storage: R2StorageLike = {
    async getObject({ Key }) {
      const item = store.get(Key);
      if (!item) throw new Error(`NoSuchKey: ${Key}`);
      return {
        Body: Buffer.from(item.Body),
        ETag: item.ETag,
        ContentType: item.ContentType,
        CacheControl: item.CacheControl,
        Metadata: item.Metadata,
      };
    },
    async headObject({ Key }) {
      const item = store.get(Key);
      if (!item) throw new Error(`NoSuchKey: ${Key}`);
      return {
        ETag: item.ETag,
        ContentLength: item.Body.length,
        ContentType: item.ContentType,
        CacheControl: item.CacheControl,
        Metadata: item.Metadata,
      };
    },
    async putObject({ Key, Body, ContentType, CacheControl, Metadata, IfMatch }) {
      putCalls++;
      const existing = store.get(Key);
      if (IfMatch && existing && existing.ETag !== IfMatch) {
        throw new Error(`PreconditionFailed: expected ${IfMatch}, found ${existing.ETag}`);
      }
      const nextETag = `"etag-${++etagSeq}"`;
      store.set(Key, {
        Body: Buffer.from(Body),
        ETag: nextETag,
        ContentType,
        CacheControl,
        Metadata,
      });
      return { ETag: nextETag };
    },
  };

  return {
    storage,
    store,
    getPutCalls: () => putCalls,
  };
}

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'r2-opt-test-'));
  try {
    // 1. URL & Key Allowlist Validation
    assert.throws(() => validateR2UrlAndKey('http://pub-123.r2.dev/samrat-fashion/products/a.webp'));
    assert.throws(() => validateR2UrlAndKey('https://evil.example.com/samrat-fashion/products/a.webp'));
    assert.throws(() => validateR2UrlAndKey('https://pub-123.r2.dev/samrat-fashion/products/../secret.webp'));
    assert.throws(() => validateR2UrlAndKey('https://pub-123.r2.dev/other-prefix/a.webp'));
    assert.equal(
      validateR2UrlAndKey('https://pub-123.r2.dev/samrat-fashion/products/a.webp'),
      'samrat-fashion/products/a.webp'
    );

    // 2. Collision-free backup names
    assert.notEqual(
      makeSafeBackupFilename('samrat-fashion/products/a/hero.webp'),
      makeSafeBackupFilename('samrat-fashion/products/b/hero.webp')
    );

    const largeAiWebp = await makeLargeNoisyWebp(true);
    const key1 = 'samrat-fashion/products/ai-jacket-1.webp';
    const url1 = `https://pub-test.r2.dev/${key1}`;
    const thresholdBytes = Math.min(400 * 1024, Math.floor(largeAiWebp.length * 0.6));

    // 3. Dry-run never calls putObject
    {
      const drySummary = await runOptimizer(
        {
          apply: false,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes,
          backupDir: path.join(tmpRoot, 'dry'),
        },
        {
          fetchUrls: async () => [url1],
          fetchPublicImage: async () => ({ buffer: largeAiWebp, headLength: largeAiWebp.length }),
        }
      );
      assert.equal(drySummary.oversizedCount, 1);
      assert.equal(drySummary.errorCount, 0, drySummary.results[0]?.error || 'unexpected error');
      assert.equal(drySummary.results[0].status, 'would-optimize');
      assert.equal(drySummary.results[0].digitalSourceValue, 'trainedAlgorithmicMedia');
      assert.equal(drySummary.results[0].preservedDigitalSource, true);
      assert.equal(drySummary.manifestPath, undefined);
      console.log('PASS: 1. Dry-run mode is read-only and preserves DigitalSourceType');
    }

    // 4. Apply mode: authoritative R2 read, backup integrity, manifest, idempotency
    {
      const mock = createMockR2({
        [key1]: {
          Body: largeAiWebp,
          ETag: '"orig-etag-1"',
          ContentType: 'image/webp',
          CacheControl: 'public, max-age=86400',
          Metadata: { origin: 'test' },
        },
      });
      const backupDir = path.join(tmpRoot, 'apply-1');
      const applySummary = await runOptimizer(
        {
          apply: true,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes,
          backupDir,
          bucket: 'test-bucket',
        },
        {
          storage: mock.storage,
          fetchUrls: async () => [url1],
          fetchPublicImage: async () => {
            throw new Error('Must not fetch public CDN in apply mode');
          },
        }
      );

      assert.equal(applySummary.errorCount, 0);
      assert.equal(applySummary.results[0].status, 'optimized');
      assert.equal(applySummary.results[0].preservedDigitalSource, true);
      assert.equal(mock.getPutCalls(), 1);
      assert.ok(applySummary.manifestPath && fs.existsSync(applySummary.manifestPath));
      assert.deepEqual(applySummary.cdnPurgeRequiredUrls, [url1]);

      const manifest = JSON.parse(fs.readFileSync(applySummary.manifestPath!, 'utf8'));
      assert.equal(manifest.length, 1);
      assert.equal(manifest[0].status, 'applied');
      assert.equal(manifest[0].originalETag, '"orig-etag-1"');
      assert.equal(manifest[0].sha256Original, sha256Hex(largeAiWebp));

      // Idempotent second run skips now-optimized object
      const secondRun = await runOptimizer(
        {
          apply: true,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes: largeAiWebp.length - 1000,
          backupDir: path.join(tmpRoot, 'apply-2'),
          bucket: 'test-bucket',
        },
        {
          storage: mock.storage,
          fetchUrls: async () => [url1],
        }
      );
      assert.equal(secondRun.oversizedCount, 0);
      assert.equal(mock.getPutCalls(), 1);
      console.log('PASS: 2. Apply mode uses authoritative R2 read, verifies backup/ETag, and is idempotent');

      // 5. Conditional rollback refuses independently modified object, succeeds when ETag matches
      const storedObj = mock.store.get(key1)!;
      const savedETag = storedObj.ETag;
      storedObj.ETag = '"external-concurrent-edit"';
      const refusedRollback = await runRollback(applySummary.manifestPath!, mock.storage, 'test-bucket', false);
      assert.equal(refusedRollback.failed, 1);
      assert.equal(refusedRollback.restored, 0);

      // Reset status to applied and restore matching optimized ETag -> rollback succeeds
      const m2 = JSON.parse(fs.readFileSync(applySummary.manifestPath!, 'utf8'));
      m2[0].status = 'applied';
      fs.writeFileSync(applySummary.manifestPath!, JSON.stringify(m2, null, 2));
      storedObj.ETag = savedETag;
      const okRollback = await runRollback(applySummary.manifestPath!, mock.storage, 'test-bucket', false);
      assert.equal(okRollback.restored, 1);
      assert.equal(okRollback.failed, 0);
      assert.equal(sha256Hex(mock.store.get(key1)!.Body), sha256Hex(largeAiWebp));
      assert.equal(mock.store.get(key1)!.CacheControl, 'public, max-age=86400');
      console.log('PASS: 3. Conditional rollback refuses concurrent edits and cleanly restores matching objects');
    }

    // 6. Fail-closed on missing ETag & concurrent PutObject modification
    {
      const key2 = 'samrat-fashion/products/concurrent-2.webp';
      const url2 = `https://pub-test.r2.dev/${key2}`;
      const mock = createMockR2({
        [key2]: { Body: largeAiWebp, ETag: '"orig-etag-2"' },
      });
      const racingStorage: R2StorageLike = {
        ...mock.storage,
        async getObject(params) {
          const res = await mock.storage.getObject(params);
          // Simulate concurrent writer mutating object right after getObject read
          mock.store.get(key2)!.ETag = '"mutated-by-other-worker"';
          return res;
        },
      };
      const backupDir = path.join(tmpRoot, 'race');
      const raceSummary = await runOptimizer(
        {
          apply: true,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes,
          backupDir,
          bucket: 'test-bucket',
        },
        {
          storage: racingStorage,
          fetchUrls: async () => [url2],
        }
      );
      assert.equal(raceSummary.errorCount, 1);
      assert.equal(raceSummary.results[0].status, 'error');
      assert.match(raceSummary.results[0].error || '', /PreconditionFailed/);
      const manifest = JSON.parse(fs.readFileSync(raceSummary.manifestPath!, 'utf8'));
      assert.equal(manifest[0].status, 'failed');
      console.log('PASS: 4. Concurrent modification caught by IfMatch and recorded in durable manifest');
    }

    // 7. Refuse reuse of backup directory with existing rollback-manifest.json
    {
      const reuseDir = path.join(tmpRoot, 'reuse-guard');
      fs.mkdirSync(reuseDir, { recursive: true });
      fs.writeFileSync(path.join(reuseDir, 'rollback-manifest.json'), '[]');
      const mock = createMockR2({ [key1]: { Body: largeAiWebp, ETag: '"orig-etag-reuse"' } });
      await assert.rejects(
        () =>
          runOptimizer(
            {
              apply: true,
              feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
              thresholdBytes,
              backupDir: reuseDir,
              bucket: 'test-bucket',
            },
            { storage: mock.storage, fetchUrls: async () => [url1] }
          ),
        /Refusing to reuse backup directory/
      );
      console.log('PASS: 5. Refuses reuse of backup directory containing existing rollback-manifest.json');
    }

    // 8. Pending entry without optimizedETag & ambiguous failed entry (PutObject succeeded before post-write headObject failed)
    {
      const key3 = 'samrat-fashion/products/ambiguous-3.webp';
      const url3 = `https://pub-test.r2.dev/${key3}`;
      const mock = createMockR2({
        [key3]: { Body: largeAiWebp, ETag: '"orig-etag-3"', CacheControl: 'public, max-age=3600' },
      });
      let headCalls = 0;
      const flakyPostHeadStorage: R2StorageLike = {
        ...mock.storage,
        async headObject(params) {
          headCalls++;
          if (headCalls === 1) {
            throw new Error('Transient post-write HeadObject failure');
          }
          return mock.storage.headObject(params);
        },
      };

      const ambigDir = path.join(tmpRoot, 'ambiguous');
      const ambigSummary = await runOptimizer(
        {
          apply: true,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes,
          backupDir: ambigDir,
          bucket: 'test-bucket',
        },
        { storage: flakyPostHeadStorage, fetchUrls: async () => [url3] }
      );
      assert.equal(ambigSummary.errorCount, 1);
      const ambigManifest = JSON.parse(fs.readFileSync(ambigSummary.manifestPath!, 'utf8'));
      assert.equal(ambigManifest[0].status, 'failed');
      assert.equal(ambigManifest[0].optimizedETag, undefined);

      // Recovery via rollback succeeds because current R2 Body SHA-256 matches sha256Optimized
      const recovered = await runRollback(ambigSummary.manifestPath!, mock.storage, 'test-bucket', false);
      assert.equal(recovered.restored, 1);
      assert.equal(recovered.failed, 0);
      assert.equal(sha256Hex(mock.store.get(key3)!.Body), sha256Hex(largeAiWebp));

      // Also test pending entry without optimizedETag where remote object was replaced with unknown third-party bytes
      const pendingDir = path.join(tmpRoot, 'pending-unknown');
      fs.mkdirSync(pendingDir, { recursive: true });
      const backupFile = path.join(pendingDir, 'backup.webp');
      fs.writeFileSync(backupFile, largeAiWebp);
      const pendingManifestPath = path.join(pendingDir, 'rollback-manifest.json');
      fs.writeFileSync(
        pendingManifestPath,
        JSON.stringify([
          {
            key: key3,
            url: url3,
            backupFile,
            sha256Original: sha256Hex(largeAiWebp),
            sha256Optimized: ambigManifest[0].sha256Optimized,
            originalETag: '"orig-etag-3"',
            originalHeaders: { contentType: 'image/webp' },
            status: 'pending',
          },
        ])
      );
      mock.store.set(key3, {
        Body: Buffer.from('third-party-untracked-upload'),
        ETag: '"unknown-etag"',
        ContentType: 'image/webp',
      });
      const refusedUnknown = await runRollback(pendingManifestPath, mock.storage, 'test-bucket', false);
      assert.equal(refusedUnknown.failed, 1);
      assert.equal(refusedUnknown.restored, 0);
      console.log('PASS: 6. Recovers ambiguous failed/pending writes via SHA-256 and refuses unknown remote hashes');
    }

    // 9. Single-pass provenanceMap metadata embedding on <= thresholdBytes image (lossless/q92 without unnecessary lossy recompression)
    {
      const smallKey = 'samrat-fashion/products/small-no-xmp.webp';
      const smallUrl = `https://pub-test.r2.dev/${smallKey}`;
      const smallRaw = Buffer.alloc(64 * 64 * 3, 128);
      const smallWebp = await sharp(smallRaw, { raw: { width: 64, height: 64, channels: 3 } })
        .webp({ lossless: true })
        .toBuffer();
      assert.ok(smallWebp.length < thresholdBytes, 'fixture must be <= thresholdBytes');

      const mock = createMockR2({
        [smallKey]: { Body: smallWebp, ETag: '"orig-small-etag"', CacheControl: 'public, max-age=3600' },
      });
      const provDir = path.join(tmpRoot, 'prov-small');
      const provSummary = await runOptimizer(
        {
          apply: true,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes,
          backupDir: provDir,
          bucket: 'test-bucket',
          provenanceMap: { [smallUrl]: 'ai_model_real_product' },
        },
        { storage: mock.storage, fetchUrls: async () => [smallUrl] }
      );
      assert.equal(provSummary.errorCount, 0);
      assert.equal(provSummary.results.length, 1);
      assert.equal(provSummary.results[0].status, 'optimized');
      const updated = mock.store.get(smallKey)!;
      assert.ok(updated.Body.length <= thresholdBytes, 'updated small image stays within threshold');
      const updatedMeta = await sharp(updated.Body).metadata();
      assert.equal(updatedMeta.width, 64);
      assert.equal(updatedMeta.height, 64);
      const xmpStr = updatedMeta.xmp ? updatedMeta.xmp.toString('utf8') : '';
      assert.ok(
        xmpStr.includes('http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia'),
        'expected IPTC trainedAlgorithmicMedia DigitalSourceType in XMP'
      );
      const rb = await runRollback(provSummary.manifestPath!, mock.storage, 'test-bucket', false);
      assert.equal(rb.restored, 1);
      assert.equal(sha256Hex(mock.store.get(smallKey)!.Body), sha256Hex(smallWebp));
      console.log('PASS: 7. Single-pass provenanceMap metadata embedding on <= threshold image');

      // 10. Dry-run & apply parity for <= thresholdBytes metadata-only update, shared-key dedup, and provenanceMap validation
      const dryRunParitySummary = await runOptimizer(
        {
          apply: false,
          feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
          thresholdBytes,
          backupDir: path.join(tmpRoot, 'prov-dry-parity'),
          provenanceMap: { [smallUrl]: 'ai_model_real_product' },
        },
        {
          fetchUrls: async () => [smallUrl, `${smallUrl}?v=2`], // same R2 key twice
          fetchPublicImage: async () => ({ buffer: smallWebp, headLength: smallWebp.length }),
        }
      );
      assert.equal(dryRunParitySummary.errorCount, 0);
      assert.equal(dryRunParitySummary.results.length, 1, 'shared object key must be processed once');
      assert.equal(dryRunParitySummary.results[0].status, 'would-optimize');
      assert.equal(dryRunParitySummary.results[0].key, smallKey);

      await assert.rejects(
        () =>
          runOptimizer(
            {
              apply: false,
              feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
              thresholdBytes,
              backupDir: path.join(tmpRoot, 'prov-invalid'),
              provenanceMap: { [smallUrl]: 'not_a_valid_source' as any },
            },
            { fetchUrls: async () => [smallUrl] }
          ),
        /Invalid provenanceMap sourceType/
      );

      await assert.rejects(
        () =>
          runOptimizer(
            {
              apply: false,
              feedUrl: 'https://virasatclub.com/feeds/google-merchant.xml',
              thresholdBytes,
              backupDir: path.join(tmpRoot, 'prov-conflict'),
              provenanceMap: {
                [smallUrl]: 'original_photo',
                [`${smallUrl}?v=2`]: 'ai_model_real_product',
              },
            },
            { fetchUrls: async () => [smallUrl] }
          ),
        /Conflicting provenanceMap classifications/
      );
      console.log('PASS: 8. Dry-run/apply parity for <= threshold metadata updates, shared-key dedup, and fail-closed provenanceMap validation');
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
