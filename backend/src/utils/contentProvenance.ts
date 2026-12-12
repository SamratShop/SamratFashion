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

export const IPTC_EXT_NAMESPACE_URI = 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/';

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

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findIptcExtPrefixes(xmp: string): string[] {
  const prefixes = new Set<string>(['Iptc4xmpExt']);
  const nsRegex = /xmlns:([A-Za-z0-9_-]+)\s*=\s*["']http:\/\/iptc\.org\/std\/Iptc4xmpExt\/2008-02-29\/["']/gi;
  let m: RegExpExecArray | null;
  while ((m = nsRegex.exec(xmp)) !== null) {
    if (m[1]) prefixes.add(m[1]);
  }
  return [...prefixes];
}

/**
 * Extracts all Iptc4xmpExt:DigitalSourceType URIs from an XMP buffer,
 * supporting custom namespace prefixes bound to Iptc4xmpExt, element values,
 * rdf:resource attributes, and inline attribute syntax.
 */
export function extractAllDigitalSourceUrisFromXmp(xmpBuffer?: Buffer): string[] {
  if (!xmpBuffer) return [];
  const xmp = xmpBuffer.toString('utf8');
  const prefixes = findIptcExtPrefixes(xmp);
  const found: string[] = [];

  for (const prefix of prefixes) {
    const p = escapeRegex(prefix);
    const elemRegex = new RegExp(`<${p}:DigitalSourceType[^>]*>([^<]+)<\\/${p}:DigitalSourceType>`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = elemRegex.exec(xmp)) !== null) {
      if (m[1]?.trim()) found.push(m[1].trim());
    }

    const rdfResRegex = new RegExp(`<${p}:DigitalSourceType[^>]*rdf:resource\\s*=\\s*["']([^"']+)["'][^>]*\\/?>`, 'gi');
    while ((m = rdfResRegex.exec(xmp)) !== null) {
      if (m[1]?.trim()) found.push(m[1].trim());
    }

    const attrRegex = new RegExp(`${p}:DigitalSourceType\\s*=\\s*["']([^"']+)["']`, 'gi');
    while ((m = attrRegex.exec(xmp)) !== null) {
      if (m[1]?.trim()) found.push(m[1].trim());
    }
  }

  return found;
}

export function extractDigitalSourceUriFromXmp(xmpBuffer?: Buffer): string | null {
  const all = extractAllDigitalSourceUrisFromXmp(xmpBuffer);
  return all.length > 0 ? all[0] : null;
}

/**
 * Merges Iptc4xmpExt:DigitalSourceType into an existing XMP packet (preserving unrelated tags)
 * or builds a clean Adobe XMP packet if none exists.
 * Fails closed when existing XMP declares a conflicting DigitalSourceType unless allowOverwriteConflict is true.
 */
export function buildXmpWithDigitalSource(
  digitalSourceUri: string,
  existingXmp?: Buffer,
  options?: { allowOverwriteConflict?: boolean }
): string {
  if (existingXmp) {
    const raw = existingXmp.toString('utf8');
    const existingUris = extractAllDigitalSourceUrisFromXmp(existingXmp);
    const conflicting = existingUris.find((u) => u !== digitalSourceUri);
    if (conflicting && !options?.allowOverwriteConflict) {
      throw new Error(
        `Conflicting existing IPTC DigitalSourceType (${conflicting}) conflicts with requested (${digitalSourceUri})`
      );
    }

    const prefixes = findIptcExtPrefixes(raw);
    let cleaned = raw;
    for (const prefix of prefixes) {
      const p = escapeRegex(prefix);
      cleaned = cleaned
        .replace(new RegExp(`<${p}:DigitalSourceType[^>]*>[^<]*<\\/${p}:DigitalSourceType>`, 'gi'), '')
        .replace(new RegExp(`<${p}:DigitalSourceType[^>]*\\/>`, 'gi'), '')
        .replace(new RegExp(`\\s+${p}:DigitalSourceType\\s*=\\s*["'][^"']*["']`, 'gi'), '');
    }

    if (/<\/rdf:RDF>/i.test(cleaned)) {
      const injectedDesc = `  <rdf:Description rdf:about="" xmlns:Iptc4xmpExt="${IPTC_EXT_NAMESPACE_URI}">\n   <Iptc4xmpExt:DigitalSourceType>${digitalSourceUri}</Iptc4xmpExt:DigitalSourceType>\n  </rdf:Description>\n </rdf:RDF>`;
      return cleaned.replace(/<\/rdf:RDF>/i, injectedDesc);
    }
  }

  return [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    `  <rdf:Description rdf:about="" xmlns:Iptc4xmpExt="${IPTC_EXT_NAMESPACE_URI}">`,
    `   <Iptc4xmpExt:DigitalSourceType>${digitalSourceUri}</Iptc4xmpExt:DigitalSourceType>`,
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>',
  ].join('\n');
}
