import {
  SITE_CONFIG,
  SITE_URL,
  buildVariantUrl,
  computeEffectiveMerchantPricing,
} from "./seo.ts";
import { translateCloudinaryUrlToR2 } from "./imageUtils.ts";
import type { ImageProvenanceEntry, ImageSourceType, TextSourceType } from "./contentProvenance.ts";

export interface MerchantFeedCategory {
  _id?: string;
  name?: string;
  slug?: string;
  googleProductCategory?: string;
  defaultGender?: string;
  defaultAgeGroup?: string;
}

export interface MerchantFeedVariant {
  _id?: string;
  sku?: string;
  gtin?: string;
  mpn?: string;
  weightGrams?: number;
  color?: string;
  size?: string;
  stock?: number;
  additionalPrice?: number;
  images?: string[];
  imageProvenance?: ImageProvenanceEntry[];
  isAvailable?: boolean;
}

export interface MerchantFeedProduct {
  _id?: string;
  name: string;
  slug: string;
  description?: string;
  images?: string[];
  categoryId?: MerchantFeedCategory | null;
  basePrice: number;
  mrp?: number;
  discount?: number;
  status?: string;
  freeDelivery?: boolean;
  fabric?: string;
  material?: string;
  pattern?: string;
  brand?: string;
  gender?: string;
  ageGroup?: string;
  condition?: string;
  sizeSystem?: string;
  sizeType?: string;
  googleProductCategory?: string;
  productType?: string;
  weightGrams?: number;
  titleSourceType?: TextSourceType;
  descriptionSourceType?: TextSourceType;
  defaultImageSourceType?: ImageSourceType;
  imageProvenance?: ImageProvenanceEntry[];
  productAccuracyVerified?: boolean;
  variants?: MerchantFeedVariant[];
}

export interface MerchantShippingConfig {
  freeShippingThreshold: number;
  standardShippingFee: number;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function formatInrPrice(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `${safe.toFixed(2)} INR`;
}

/**
 * Validates GS1 GTIN-8, GTIN-12 (UPC), GTIN-13 (EAN), and GTIN-14 check digits.
 */
export function isValidGtin(gtin?: string): boolean {
  if (!gtin) return false;
  const trimmed = gtin.trim();
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(trimmed)) return false;
  const digits = trimmed.split("").map(Number);
  const checkDigit = digits[digits.length - 1];
  let sum = 0;
  for (let i = digits.length - 2, pos = 0; i >= 0; i--, pos++) {
    sum += digits[i] * (pos % 2 === 0 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  return checkDigit === expected;
}

export function mapGenderForMerchant(gender?: string): "male" | "female" | "unisex" {
  const g = (gender || "").trim().toUpperCase();
  if (g === "MEN" || g === "MALE") return "male";
  if (g === "WOMEN" || g === "FEMALE") return "female";
  return "unisex";
}

const VALID_AGE_GROUPS = new Set(["adult", "kids", "toddler", "infant", "newborn"]);

export function mapAgeGroupForMerchant(ageGroup?: string): string {
  const normalized = (ageGroup || "").trim().toLowerCase();
  return VALID_AGE_GROUPS.has(normalized) ? normalized : "adult";
}

export function formatMerchantColor(color?: string): string {
  const trimmed = (color || "").trim();
  if (!trimmed) return "";
  return trimmed
    .split(/\s+/)
    .map((word) =>
      word
        .split("-")
        .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase() : ""))
        .join("-")
    )
    .join(" ");
}

function normalizeImageUrl(url: string): string | null {
  const translated = translateCloudinaryUrlToR2(url).trim();
  if (!translated) return null;
  if (translated.startsWith("https://")) return translated;
  if (translated.startsWith("/")) return `${SITE_URL}${translated}`;
  return null;
}

function stripHtmlForFeed(html?: string): string {
  if (!html) return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface MerchantFeedBuildResult {
  xml: string;
  itemCount: number;
  skippedCount: number;
}

export function buildGoogleMerchantXml(
  products: MerchantFeedProduct[],
  shipping: MerchantShippingConfig
): MerchantFeedBuildResult {
  const itemsXml: string[] = [];
  let skippedCount = 0;

  for (const product of products) {
    if (!product || !product.slug || !product.name) {
      skippedCount++;
      continue;
    }
    if (product.status && product.status !== "ACTIVE") {
      skippedCount++;
      continue;
    }
    if (product.slug === "testing-product" || product.slug.startsWith("test-")) {
      skippedCount++;
      continue;
    }

    const variants = Array.isArray(product.variants) ? product.variants : [];
    if (variants.length === 0) {
      skippedCount++;
      continue;
    }

    const groupId = product._id ? String(product._id) : product.slug;
    const baseDescription = stripHtmlForFeed(product.description) || product.name;
    const brandName = product.brand?.trim() || SITE_CONFIG.name;
    const material = product.material?.trim() || product.fabric?.trim();
    const pattern = product.pattern?.trim();
    const condition = ["new", "refurbished", "used"].includes((product.condition || "").toLowerCase())
      ? product.condition!.toLowerCase()
      : "new";
    const gender = mapGenderForMerchant(product.gender || product.categoryId?.defaultGender);
    const ageGroup = mapAgeGroupForMerchant(product.ageGroup || product.categoryId?.defaultAgeGroup);
    const productType = product.productType?.trim() || product.categoryId?.name?.trim();
    const googleCategory =
      product.googleProductCategory?.trim() || product.categoryId?.googleProductCategory?.trim();
    const sizeSystem = product.sizeSystem?.trim() || "IN";
    const sizeType = product.sizeType?.trim() || "regular";

    const productFallbackImages = (Array.isArray(product.images) ? product.images : [])
      .map(normalizeImageUrl)
      .filter((u): u is string => Boolean(u));

    for (const variant of variants) {
      const sku = variant.sku?.trim();
      if (!sku) {
        skippedCount++;
        continue;
      }

      const variantImages = (Array.isArray(variant.images) ? variant.images : [])
        .map(normalizeImageUrl)
        .filter((u): u is string => Boolean(u));
      const allImages = variantImages.length > 0 ? variantImages : productFallbackImages;
      const primaryImage = allImages[0];
      if (!primaryImage) {
        skippedCount++;
        continue;
      }
      const additionalImages = allImages.slice(1, 11);

      const pricing = computeEffectiveMerchantPricing({
        basePrice: product.basePrice,
        additionalPrice: variant.additionalPrice || 0,
        discount: product.discount || 0,
        mrp: product.mrp,
      });
      const sellingPrice = pricing.sellingPrice;
      if (sellingPrice <= 0) {
        skippedCount++;
        continue;
      }

      const hasSaleDiscount = pricing.hasSaleDiscount;
      const inStock =
        variant.isAvailable !== false &&
        typeof variant.stock === "number" &&
        variant.stock > 0;
      const availability = inStock ? "in_stock" : "out_of_stock";

      const formattedColor = formatMerchantColor(variant.color);
      const variantTitleParts = [product.name.trim()];
      if (formattedColor) variantTitleParts.push(formattedColor);
      if (variant.size?.trim()) variantTitleParts.push(variant.size.trim());
      const itemTitle = variantTitleParts.join(" - ").slice(0, 150);

      const link = buildVariantUrl(product.slug, variant.color, variant.size);
      const shippingCost =
        product.freeDelivery === true ||
        shipping.freeShippingThreshold <= 0 ||
        sellingPrice >= shipping.freeShippingThreshold
          ? 0
          : Math.max(0, shipping.standardShippingFee);

      const weightGrams = variant.weightGrams || product.weightGrams;
      const rawGtin = variant.gtin?.trim();
      const gtin = rawGtin && isValidGtin(rawGtin) ? rawGtin : undefined;
      const mpn = variant.mpn?.trim();
      const identifierExists = Boolean(gtin || mpn) ? "yes" : "no";

      const isAiTitle = product.titleSourceType === "ai_generated";
      const isAiDescription = product.descriptionSourceType === "ai_generated";
      const titleLines = isAiTitle
        ? [
            "      <g:structured_title>",
            "        <g:digital_source_type>trained_algorithmic_media</g:digital_source_type>",
            `        <g:content>${escapeXml(itemTitle)}</g:content>`,
            "      </g:structured_title>",
          ]
        : [`      <g:title>${escapeXml(itemTitle)}</g:title>`];
      const descriptionLines = isAiDescription
        ? [
            "      <g:structured_description>",
            "        <g:digital_source_type>trained_algorithmic_media</g:digital_source_type>",
            `        <g:content>${escapeXml(baseDescription.slice(0, 5000))}</g:content>`,
            "      </g:structured_description>",
          ]
        : [`      <g:description>${escapeXml(baseDescription.slice(0, 5000))}</g:description>`];

      const lines: string[] = [
        "    <item>",
        `      <g:id>${escapeXml(sku)}</g:id>`,
        `      <g:item_group_id>${escapeXml(groupId)}</g:item_group_id>`,
        ...titleLines,
        ...descriptionLines,
        `      <g:link>${escapeXml(link)}</g:link>`,
        `      <g:image_link>${escapeXml(primaryImage)}</g:image_link>`,
        ...additionalImages.map(
          (img) => `      <g:additional_image_link>${escapeXml(img)}</g:additional_image_link>`
        ),
        `      <g:availability>${availability}</g:availability>`,
        `      <g:price>${escapeXml(formatInrPrice(hasSaleDiscount ? pricing.rawPrice : sellingPrice))}</g:price>`,
        ...(hasSaleDiscount
          ? [`      <g:sale_price>${escapeXml(formatInrPrice(sellingPrice))}</g:sale_price>`]
          : []),
        ...(pricing.hasMaximumRetailPrice
          ? [
              `      <g:maximum_retail_price>${escapeXml(
                formatInrPrice(pricing.mrpPrice)
              )}</g:maximum_retail_price>`,
            ]
          : []),
        `      <g:brand>${escapeXml(brandName)}</g:brand>`,
        `      <g:condition>${escapeXml(condition)}</g:condition>`,
        ...(formattedColor
          ? [`      <g:color>${escapeXml(formattedColor.slice(0, 100))}</g:color>`]
          : []),
        ...(variant.size?.trim()
          ? [`      <g:size>${escapeXml(variant.size.trim().slice(0, 100))}</g:size>`]
          : []),
        `      <g:size_system>${escapeXml(sizeSystem)}</g:size_system>`,
        `      <g:size_type>${escapeXml(sizeType)}</g:size_type>`,
        `      <g:gender>${escapeXml(gender)}</g:gender>`,
        `      <g:age_group>${escapeXml(ageGroup)}</g:age_group>`,
        ...(material ? [`      <g:material>${escapeXml(material.slice(0, 200))}</g:material>`] : []),
        ...(pattern ? [`      <g:pattern>${escapeXml(pattern.slice(0, 100))}</g:pattern>`] : []),
        ...(productType
          ? [`      <g:product_type>${escapeXml(productType.slice(0, 750))}</g:product_type>`]
          : []),
        ...(googleCategory
          ? [
              `      <g:google_product_category>${escapeXml(
                googleCategory
              )}</g:google_product_category>`,
            ]
          : []),
        ...(gtin ? [`      <g:gtin>${escapeXml(gtin)}</g:gtin>`] : []),
        ...(mpn ? [`      <g:mpn>${escapeXml(mpn)}</g:mpn>`] : []),
        `      <g:identifier_exists>${identifierExists}</g:identifier_exists>`,
        "      <g:shipping>",
        "        <g:country>IN</g:country>",
        "        <g:service>Standard Express</g:service>",
        `        <g:price>${escapeXml(formatInrPrice(shippingCost))}</g:price>`,
        "      </g:shipping>",
        ...(typeof weightGrams === "number" && weightGrams > 0
          ? [`      <g:shipping_weight>${weightGrams} g</g:shipping_weight>`]
          : []),
        "    </item>",
      ];

      itemsXml.push(lines.join("\n"));
    }
  }

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss xmlns:g="http://base.google.com/ns/1.0" version="2.0">',
    "  <channel>",
    `    <title>${escapeXml(SITE_CONFIG.name)} - Product Feed</title>`,
    `    <link>${escapeXml(SITE_URL)}</link>`,
    `    <description>${escapeXml(SITE_CONFIG.description)}</description>`,
    ...itemsXml,
    "  </channel>",
    "</rss>",
  ].join("\n");

  return {
    xml,
    itemCount: itemsXml.length,
    skippedCount,
  };
}
