import sharp from 'sharp';
import { extractDigitalSourceUriFromXmp } from '../utils/contentProvenance';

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
  unclassifiedImages: number;
  missingDigitalSourceMetadataImages: number;
  conflictingClassifications: string[];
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
    const uri = extractDigitalSourceUriFromXmp(meta.xmp);
    if (buf.length > 400 * 1024) oversizedCount++;
    if (!uri) missingDigitalSourceCount++;
    imageDetails.push({ url, kb: Math.round(buf.length / 1024), digitalSourceUri: uri });
  }

  const productReports: ComplianceProductReport[] = products.map((p: any) => {
    const provList: any[] = Array.isArray(p.imageProvenance) ? p.imageProvenance : [];
    const allProductImages: string[] = Array.isArray(p.images) ? p.images : [];
    const unclassifiedImages = allProductImages.filter(
      (u) => !provList.find((x) => x.url === u && x.sourceType && x.sourceType !== 'unknown')
    ).length;

    const conflicts: string[] = [];
    if (p.aiGeneratedImages && provList.some((x) => x.sourceType === 'original_photo')) {
      conflicts.push('Product has aiGeneratedImages=true while some images are marked original_photo');
    }
    for (const prov of provList) {
      const d = imageDetails.find((x) => x.url === prov.url);
      if (
        d?.digitalSourceUri &&
        prov.digitalSourceTypeUri &&
        d.digitalSourceUri !== prov.digitalSourceTypeUri
      ) {
        conflicts.push(
          `Image ${prov.url.split('/').pop()} has embedded ${d.digitalSourceUri} conflicting with admin ${prov.digitalSourceTypeUri}`
        );
      }
    }

    return {
      slug: p.slug,
      name: p.name,
      titleSourceType: p.titleSourceType || 'unknown',
      descriptionSourceType: p.descriptionSourceType || 'unknown',
      productAccuracyVerified: Boolean(p.productAccuracyVerified),
      missingGender: !p.gender || p.gender === 'UNISEX',
      missingMaterial: !p.material && !p.fabric,
      missingGoogleCategory: !p.googleProductCategory && !p.categoryId?.googleProductCategory,
      unclassifiedImages,
      missingDigitalSourceMetadataImages: allProductImages.filter((u) => {
        const d = imageDetails.find((x) => x.url === u);
        return !d?.digitalSourceUri;
      }).length,
      conflictingClassifications: conflicts,
    };
  });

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
