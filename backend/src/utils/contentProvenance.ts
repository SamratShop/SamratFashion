export type TextSourceType = 'unknown' | 'human' | 'ai_generated';

export type ImageSourceType =
  | 'unknown'
  | 'original_photo'
  | 'ai_model_real_product'
  | 'ai_edited_composite';

export interface ImageProvenanceEntry {
  url: string;
  sourceType: ImageSourceType;
  digitalSourceTypeUri?: string;
  metadataVerified?: boolean;
  productAccuracyVerified?: boolean;
  verifiedAt?: string;
}

export const TEXT_SOURCE_TYPES: readonly TextSourceType[] = ['unknown', 'human', 'ai_generated'];

export const IMAGE_SOURCE_TYPES: readonly ImageSourceType[] = [
  'unknown',
  'original_photo',
  'ai_model_real_product',
  'ai_edited_composite',
];

export const IPTC_DIGITAL_SOURCE_URIS: Record<Exclude<ImageSourceType, 'unknown'>, string> = {
  original_photo: 'http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture',
  ai_model_real_product: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
  ai_edited_composite:
    'http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia',
};

export function getDigitalSourceUri(sourceType?: ImageSourceType): string | undefined {
  if (!sourceType || sourceType === 'unknown') return undefined;
  return IPTC_DIGITAL_SOURCE_URIS[sourceType];
}

export function extractDigitalSourceUriFromXmp(xmpBuffer?: Buffer): string | null {
  if (!xmpBuffer) return null;
  const xmp = xmpBuffer.toString('utf8');
  const tagMatch = xmp.match(
    /<Iptc4xmpExt:DigitalSourceType[^>]*>([^<]+)<\/Iptc4xmpExt:DigitalSourceType>/i
  );
  if (tagMatch?.[1]) return tagMatch[1].trim();
  const attrMatch = xmp.match(/Iptc4xmpExt:DigitalSourceType="([^"]+)"/i);
  if (attrMatch?.[1]) return attrMatch[1].trim();
  const uriMatch = xmp.match(
    /http:\/\/cv\.iptc\.org\/newscodes\/digitalsourcetype\/(?:digitalCapture|trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia)/i
  );
  return uriMatch ? uriMatch[0] : null;
}

/**
 * Merges Iptc4xmpExt:DigitalSourceType into an existing XMP packet (preserving unrelated tags)
 * or builds a clean Adobe XMP packet if none exists.
 */
export function buildXmpWithDigitalSource(
  digitalSourceUri: string,
  existingXmp?: Buffer
): string {
  if (existingXmp) {
    const raw = existingXmp.toString('utf8');
    if (/<Iptc4xmpExt:DigitalSourceType[^>]*>[^<]*<\/Iptc4xmpExt:DigitalSourceType>/i.test(raw)) {
      return raw.replace(
        /<Iptc4xmpExt:DigitalSourceType[^>]*>[^<]*<\/Iptc4xmpExt:DigitalSourceType>/i,
        `<Iptc4xmpExt:DigitalSourceType>${digitalSourceUri}</Iptc4xmpExt:DigitalSourceType>`
      );
    }
    if (/<\/rdf:RDF>/i.test(raw)) {
      const injectedDesc = `  <rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">\n   <Iptc4xmpExt:DigitalSourceType>${digitalSourceUri}</Iptc4xmpExt:DigitalSourceType>\n  </rdf:Description>\n </rdf:RDF>`;
      return raw.replace(/<\/rdf:RDF>/i, injectedDesc);
    }
  }

  return [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">',
    `   <Iptc4xmpExt:DigitalSourceType>${digitalSourceUri}</Iptc4xmpExt:DigitalSourceType>`,
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>',
  ].join('\n');
}
