import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ImageService } from '../services/image/ImageService';
import { IImageStorageProvider, ImageUploadResult } from '../services/image/IImageStorageProvider';
import {
  buildXmpWithDigitalSource,
  extractDigitalSourceUriFromXmp,
  IPTC_DIGITAL_SOURCE_URIS,
} from '../utils/contentProvenance';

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

    // 5. buildXmpWithDigitalSource replaces existing DigitalSourceType cleanly
    const updated = buildXmpWithDigitalSource(
      IPTC_DIGITAL_SOURCE_URIS.ai_edited_composite,
      Buffer.from(buildXmpWithDigitalSource(IPTC_DIGITAL_SOURCE_URIS.original_photo), 'utf8')
    );
    assert.equal(extractDigitalSourceUriFromXmp(Buffer.from(updated, 'utf8')), IPTC_DIGITAL_SOURCE_URIS.ai_edited_composite);
    console.log('PASS: 5. XMP DigitalSourceType updates cleanly without duplication');
  } finally {
    ImageService.resetProvider();
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
