import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ImageService } from '../services/image/ImageService';
import { IImageStorageProvider, ImageUploadResult } from '../services/image/IImageStorageProvider';
import {
  buildXmpWithDigitalSource,
  extractAllDigitalSourceUrisFromXmp,
  extractDigitalSourceUriFromXmp,
  IPTC_DIGITAL_SOURCE_URIS,
} from '../utils/contentProvenance';
import { analyzeProductCompliance } from '../scripts/auditCatalogCompliance';

async function makeTestPngBuffer(withExistingXmp = false): Promise<Buffer> {
  let p = sharp({
    create: { width: 400, height: 500, channels: 3, background: { r: 120, g: 120, b: 120 } },
  });
  if (withExistingXmp) {
    p = p.withXmp(
      `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Virasat Studio</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
    );
  }
  return p.png().toBuffer();
}

async function runTests() {
  const uploadedPayloads: Buffer[] = [];
  const mockProvider: IImageStorageProvider = {
    async upload(buf) {
      if (Buffer.isBuffer(buf)) uploadedPayloads.push(buf);
      const res: ImageUploadResult = {
        provider: 'r2',
        publicId: 'samrat-fashion/products/test.webp',
        url: 'https://cdn.virasatclub.com/samrat-fashion/products/test.webp',
        secureUrl: 'https://cdn.virasatclub.com/samrat-fashion/products/test.webp',
        width: 400,
        height: 500,
        format: 'webp',
      };
      return res;
    },
    async delete() {
      return true;
    },
    getUrl(id) {
      return `https://cdn.virasatclub.com/${id}`;
    },
    transform(id) {
      return `https://cdn.virasatclub.com/${id}`;
    },
    async exists() {
      return true;
    },
  };

  ImageService.setProvider(mockProvider);
  try {
    // 1. Original photograph -> digitalCapture URI verified via Sharp read-back
    const pngWithXmp = await makeTestPngBuffer(true);
    const origRes = await ImageService.uploadProductImage(pngWithXmp, undefined, {
      imageSourceType: 'original_photo',
    });
    assert.equal(origRes.metadataVerified, true);
    assert.equal(origRes.digitalSourceTypeUri, IPTC_DIGITAL_SOURCE_URIS.original_photo);
    const outMeta1 = await sharp(uploadedPayloads[0]).metadata();
    assert.equal(extractDigitalSourceUriFromXmp(outMeta1.xmp), IPTC_DIGITAL_SOURCE_URIS.original_photo);
    assert.ok(outMeta1.xmp?.toString('utf8').includes('Virasat Studio'), 'Existing XMP tags must be preserved');
    console.log('PASS: 1. Original photo embeds digitalCapture and preserves existing XMP');

    // 2. AI-generated model wearing real product -> trainedAlgorithmicMedia
    const plainPng = await makeTestPngBuffer(false);
    const aiModelRes = await ImageService.uploadProductImage(plainPng, undefined, {
      imageSourceType: 'ai_model_real_product',
    });
    assert.equal(aiModelRes.metadataVerified, true);
    assert.equal(aiModelRes.digitalSourceTypeUri, IPTC_DIGITAL_SOURCE_URIS.ai_model_real_product);
    const outMeta2 = await sharp(uploadedPayloads[1]).metadata();
    assert.equal(extractDigitalSourceUriFromXmp(outMeta2.xmp), IPTC_DIGITAL_SOURCE_URIS.ai_model_real_product);
    console.log('PASS: 2. AI-generated model photo embeds trainedAlgorithmicMedia');

    // 3. AI-edited composite -> compositeWithTrainedAlgorithmicMedia
    const compRes = await ImageService.uploadProductImage(plainPng, undefined, {
      imageSourceType: 'ai_edited_composite',
    });
    assert.equal(compRes.metadataVerified, true);
    assert.equal(compRes.digitalSourceTypeUri, IPTC_DIGITAL_SOURCE_URIS.ai_edited_composite);
    console.log('PASS: 3. AI-edited composite embeds compositeWithTrainedAlgorithmicMedia');

    // 4. Unclassified ('unknown') -> does NOT inject AI metadata
    const unknownRes = await ImageService.uploadProductImage(plainPng, undefined, {
      imageSourceType: 'unknown',
    });
    assert.equal(unknownRes.metadataVerified, false);
    assert.equal(unknownRes.digitalSourceTypeUri, undefined);
    const outMeta4 = await sharp(uploadedPayloads[3]).metadata();
    assert.equal(extractDigitalSourceUriFromXmp(outMeta4.xmp), null);
    console.log('PASS: 4. Unclassified upload does not fabricate DigitalSourceType');

    // 5. buildXmpWithDigitalSource fails closed on conflicting DigitalSourceType unless allowOverwriteConflict=true
    const origXmpBuf = Buffer.from(buildXmpWithDigitalSource(IPTC_DIGITAL_SOURCE_URIS.original_photo), 'utf8');
    assert.throws(
      () => buildXmpWithDigitalSource(IPTC_DIGITAL_SOURCE_URIS.ai_edited_composite, origXmpBuf),
      /Conflicting existing IPTC DigitalSourceType/
    );
    const updated = buildXmpWithDigitalSource(
      IPTC_DIGITAL_SOURCE_URIS.ai_edited_composite,
      origXmpBuf,
      { allowOverwriteConflict: true }
    );
    const urisAfterUpdate = extractAllDigitalSourceUrisFromXmp(Buffer.from(updated, 'utf8'));
    assert.equal(urisAfterUpdate.length, 1);
    assert.equal(urisAfterUpdate[0], IPTC_DIGITAL_SOURCE_URIS.ai_edited_composite);
    console.log('PASS: 5. Conflicting XMP fails closed by default and deduplicates when explicitly overwritten');

    // 6. Namespace-aware XMP parsing (custom prefix + rdf:resource) & uploadProductImage fail-closed conflict
    const customNsXmp = Buffer.from(
      `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:iptcX="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"><iptcX:DigitalSourceType rdf:resource="${IPTC_DIGITAL_SOURCE_URIS.original_photo}"/></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`,
      'utf8'
    );
    assert.equal(extractDigitalSourceUriFromXmp(customNsXmp), IPTC_DIGITAL_SOURCE_URIS.original_photo);
    const conflictPng = await sharp({
      create: { width: 200, height: 200, channels: 3, background: { r: 50, g: 50, b: 50 } },
    })
      .withXmp(customNsXmp.toString('utf8'))
      .png()
      .toBuffer();
    await assert.rejects(
      () =>
        ImageService.uploadProductImage(conflictPng, undefined, {
          imageSourceType: 'ai_model_real_product',
        }),
      /Conflicting existing IPTC DigitalSourceType/
    );
    console.log('PASS: 6. Namespace-aware XMP parsing & uploadProductImage fail-closed conflict guard');

    // 7. analyzeProductCompliance catches variant unclassified, duplicate, stale, and conflicting records
    const report = analyzeProductCompliance(
      {
        slug: 'comp-test',
        name: 'Compliance Test',
        images: ['https://cdn.example.com/p1.webp'],
        imageProvenance: [
          { url: 'https://cdn.example.com/p1.webp', sourceType: 'original_photo', digitalSourceTypeUri: IPTC_DIGITAL_SOURCE_URIS.original_photo },
          { url: 'https://cdn.example.com/p1.webp', sourceType: 'original_photo' },
          { url: 'https://cdn.example.com/stale.webp', sourceType: 'unknown', metadataVerified: true },
        ],
        variants: [
          {
            images: ['https://cdn.example.com/v1.webp'],
            imageProvenance: [
              { url: 'https://cdn.example.com/p1.webp', sourceType: 'ai_model_real_product' },
            ],
          },
        ],
      },
      [
        { url: 'https://cdn.example.com/p1.webp', kb: 80, digitalSourceUri: IPTC_DIGITAL_SOURCE_URIS.ai_model_real_product },
        { url: 'https://cdn.example.com/v1.webp', kb: 70, digitalSourceUri: null },
      ]
    );
    assert.equal(report.totalUniqueImages, 2);
    assert.equal(report.unclassifiedImages, 1);
    assert.equal(report.missingDigitalSourceMetadataImages, 1);
    assert.equal(report.duplicateProvenanceCount, 1);
    assert.equal(report.staleProvenanceCount, 1);
    assert.ok(report.conflictingClassifications.length >= 2);
    console.log('PASS: 7. analyzeProductCompliance detects variant, duplicate, stale, and conflicting records');
  } finally {
    ImageService.resetProvider();
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
