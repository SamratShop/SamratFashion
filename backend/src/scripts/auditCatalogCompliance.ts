import sharp from 'sharp';
import { extractAllDigitalSourceUrisFromXmp, getDigitalSourceUri, ImageSourceType } from '../utils/contentProvenance';

const DEFAULT_CATALOG_API = 'https://virasatclub.com/api/catalog/merchant-feed';
const DEFAULT_FEED_XML = 'https://virasatclub.com/feeds/google-merchant.xml';

export interface ComplianceProductReport {
  slug: string;
  name: string;
  titleSourceType: string;
  descriptionSourceType: string;
  productAccuracyVerified: boolean;
  missingGender: boolean;
  missingMaterial: boolean;
  missingGoogleCategory: boolean;
  totalUniqueImages: number;
  unclassifiedImages: number;
  missingDigitalSourceMetadataImages: number;
  duplicateProvenanceCount: number;
  staleProvenanceCount: number;
  conflictingClassifications: string[];
}

export function analyzeProductCompliance(
  p: any,
  imageDetails: { url: string; kb: number; digitalSourceUri: string | null }[]
): ComplianceProductReport {
  const productImages: string[] = Array.isArray(p.images) ? p.images.filter(Boolean) : [];
  const variantImages: string[] = (Array.isArray(p.variants) ? p.variants : []).flatMap((v: any) =>
    Array.isArray(v.images) ? v.images.filter(Boolean) : []
  );
  const allUniqueImages = [...new Set([...productImages, ...variantImages])];

  const prodProvList: any[] = Array.isArray(p.imageProvenance) ? p.imageProvenance : [];
  const variantProvLists: any[][] = (Array.isArray(p.variants) ? p.variants : []).map((v: any) =>
    Array.isArray(v.imageProvenance) ? v.imageProvenance : []
  );
  const allProvEntries: any[] = [...prodProvList, ...variantProvLists.flat()];

  let duplicateProvenanceCount = 0;
  const checkDupes = (list: any[]) => {
    const seen = new Set<string>();
    for (const item of list) {
      if (seen.has(item.url)) duplicateProvenanceCount++;
      seen.add(item.url);
    }
  };
  checkDupes(prodProvList);
  for (const vList of variantProvLists) checkDupes(vList);

  const staleProvenanceCount = allProvEntries.filter((prov) => !allUniqueImages.includes(prov.url)).length;

  const byUrl = new Map<string, any>();
  const conflicts: string[] = [];

  for (const prov of allProvEntries) {
    const existing = byUrl.get(prov.url);
    if (existing && existing.sourceType !== prov.sourceType) {
      conflicts.push(
        `Image ${prov.url.split('/').pop()} has conflicting classifications (${existing.sourceType} vs ${prov.sourceType})`
      );
    }
    byUrl.set(prov.url, prov);

    const expectedUri = getDigitalSourceUri(prov.sourceType as ImageSourceType);
    if (prov.digitalSourceTypeUri && expectedUri && prov.digitalSourceTypeUri !== expectedUri) {
      conflicts.push(
        `Image ${prov.url.split('/').pop()} has stored URI ${prov.digitalSourceTypeUri} mismatching ${prov.sourceType}`
      );
    }
    if (prov.sourceType === 'unknown' && prov.metadataVerified) {
      conflicts.push(`Image ${prov.url.split('/').pop()} is unclassified but marked metadataVerified=true`);
    }

    const d = imageDetails.find((x) => x.url === prov.url);
    if (d?.digitalSourceUri && expectedUri && d.digitalSourceUri !== expectedUri) {
      conflicts.push(
        `Image ${prov.url.split('/').pop()} has embedded ${d.digitalSourceUri} conflicting with admin ${expectedUri}`
      );
    }
  }

  const hasAnyAiImage = allProvEntries.some(
    (x) => x.sourceType === 'ai_model_real_product' || x.sourceType === 'ai_edited_composite'
  );
  const hasAnyOriginalImage = allProvEntries.some((x) => x.sourceType === 'original_photo');
  if (p.aiGeneratedImages && hasAnyOriginalImage && !hasAnyAiImage) {
    conflicts.push('Product has aiGeneratedImages=true while all classified images are original_photo');
  }
  if (!p.aiGeneratedImages && hasAnyAiImage) {
    conflicts.push('Product has aiGeneratedImages=false while some images are classified as AI-generated/composite');
  }

  const unclassifiedImages = allUniqueImages.filter((u) => {
    const prov = byUrl.get(u);
    return !prov || !prov.sourceType || prov.sourceType === 'unknown';
  }).length;

  const missingDigitalSourceMetadataImages = allUniqueImages.filter((u) => {
    const d = imageDetails.find((x) => x.url === u);
    return !d?.digitalSourceUri;
  }).length;

  return {
    slug: p.slug,
    name: p.name,
    titleSourceType: p.titleSourceType || 'unknown',
    descriptionSourceType: p.descriptionSourceType || 'unknown',
    productAccuracyVerified: Boolean(p.productAccuracyVerified),
    missingGender: !p.gender || p.gender === 'UNISEX',
    missingMaterial: !p.material && !p.fabric,
    missingGoogleCategory: !p.googleProductCategory && !p.categoryId?.googleProductCategory,
    totalUniqueImages: allUniqueImages.length,
    unclassifiedImages,
    missingDigitalSourceMetadataImages,
    duplicateProvenanceCount,
    staleProvenanceCount,
    conflictingClassifications: [...new Set(conflicts)],
  };
}

export async function runLiveReadOnlyComplianceAudit(
  catalogUrl = DEFAULT_CATALOG_API,
  feedXmlUrl = DEFAULT_FEED_XML
) {
  const [catRes, xmlRes] = await Promise.all([fetch(catalogUrl), fetch(feedXmlUrl)]);
  if (!catRes.ok) throw new Error(`Catalog API HTTP ${catRes.status}`);
  if (!xmlRes.ok) throw new Error(`Feed XML HTTP ${xmlRes.status}`);

  const catJson = (await catRes.json()) as { data?: { items?: any[] } };
  const products = catJson.data?.items || [];
  const xml = await xmlRes.text();
  const xmlItems = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)];
  const imgUrls = [
    ...new Set(
      [...xml.matchAll(/<g:(?:additional_)?image_link>([\s\S]*?)<\/g:(?:additional_)?image_link>/g)].map(
        (m) => m[1].trim()
      )
    ),
  ];

  let oversizedCount = 0;
  let missingDigitalSourceCount = 0;
  const imageDetails: { url: string; kb: number; digitalSourceUri: string | null }[] = [];

  for (const url of imgUrls) {
    const r = await fetch(url);
    const buf = Buffer.from(await r.arrayBuffer());
    const meta = await sharp(buf).metadata();
    const uris = extractAllDigitalSourceUrisFromXmp(meta.xmp);
    const uri = uris.length > 0 ? uris[0] : null;
    if (buf.length > 400 * 1024) oversizedCount++;
    if (!uri) missingDigitalSourceCount++;
    imageDetails.push({ url, kb: Math.round(buf.length / 1024), digitalSourceUri: uri });
  }

  const productReports = products.map((p: any) => analyzeProductCompliance(p, imageDetails));

  return {
    productCount: products.length,
    variantCount: xmlItems.length,
    uniqueImageCount: imgUrls.length,
    oversizedImagesOver400KB: oversizedCount,
    imagesMissingDigitalSourceMetadata: missingDigitalSourceCount,
    unclassifiedTitleCount: productReports.filter((r) => r.titleSourceType === 'unknown').length,
    humanTitleCount: productReports.filter((r) => r.titleSourceType === 'human').length,
    aiTitleCount: productReports.filter((r) => r.titleSourceType === 'ai_generated').length,
    unclassifiedDescriptionCount: productReports.filter((r) => r.descriptionSourceType === 'unknown').length,
    humanDescriptionCount: productReports.filter((r) => r.descriptionSourceType === 'human').length,
    aiDescriptionCount: productReports.filter((r) => r.descriptionSourceType === 'ai_generated').length,
    productsAwaitingAccuracyVerification: productReports.filter((r) => !r.productAccuracyVerified).length,
    productReports,
  };
}

if (require.main === module) {
  runLiveReadOnlyComplianceAudit()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
