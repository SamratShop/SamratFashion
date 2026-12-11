import { translateCloudinaryUrlToR2 } from "./imageUtils.ts";

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") || "https://virasatclub.com";

export const SITE_CONFIG = {
  name: "Virasat Club",
  brandName: "Virasat Club",
  fullBrand: "Virasat Club",
  legalName: "Virasat Club",
  url: SITE_URL,
  description:
    "Shop tailored Indian menswear, classic Nehru jackets, Safari-style Modi vests, and coti for festive & formal dressing. Express Pan-India delivery & secure Razorpay checkout.",
  defaultTitle: "Virasat Club | Premium Indian Menswear & Apparel",
  titleTemplate: "%s | Virasat Club",
  telephone: "+91-93691-00487",
  email: "support@virasatclub.com",
  geo: {
    region: "IN-UP",
    placename: "Raebareli, Lucknow, Uttar Pradesh, India",
    latitude: 26.2345,
    longitude: 81.2409,
    position: "26.2345;81.2409",
    icbm: "26.2345, 81.2409",
    postalCode: "229402",
    country: "IN",
    countryName: "India",
  },
  social: {
    instagram: "https://instagram.com/virasatclub",
    facebook: "https://facebook.com/virasatclub",
    twitter: "https://twitter.com/virasatclub",
  },
};

export const GEO_METADATA_OTHER = {
  "geo.region": SITE_CONFIG.geo.region,
  "geo.placename": SITE_CONFIG.geo.placename,
  "geo.position": SITE_CONFIG.geo.position,
  ICBM: SITE_CONFIG.geo.icbm,
  "target-country": SITE_CONFIG.geo.country,
  "revisit-after": "1 days",
  "rating": "general",
  "distribution": "global",
};

export function buildMerchantReturnPolicy() {
  return {
    "@type": "MerchantReturnPolicy",
    applicableCountry: SITE_CONFIG.geo.country,
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: 7,
    returnMethod: "https://schema.org/ReturnByMail",
    returnFees: "https://schema.org/FreeReturn",
  };
}

export function buildShippingDetails(options?: {
  price?: number;
  freeDelivery?: boolean;
  freeShippingThreshold?: number;
  standardShippingFee?: number;
}) {
  const threshold = options?.freeShippingThreshold ?? 999;
  const standardFee = options?.standardShippingFee ?? 100;
  const isFree =
    options?.freeDelivery === true ||
    threshold <= 0 ||
    (typeof options?.price === "number" && options.price >= threshold);

  return {
    "@type": "OfferShippingDetails",
    shippingRate: {
      "@type": "MonetaryAmount",
      value: String(isFree ? 0 : standardFee),
      currency: "INR",
    },
    shippingDestination: {
      "@type": "DefinedRegion",
      addressCountry: SITE_CONFIG.geo.country,
    },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      handlingTime: {
        "@type": "QuantitativeValue",
        minValue: 1,
        maxValue: 2,
        unitCode: "d",
      },
      transitTime: {
        "@type": "QuantitativeValue",
        minValue: 2,
        maxValue: 5,
        unitCode: "d",
      },
    },
  };
}

function buildSellerOrganization() {
  return {
    "@type": "Organization",
    "@id": `${SITE_URL}/#organization`,
    name: SITE_CONFIG.name,
    url: SITE_URL,
    logo: `${SITE_URL}/logo.png`,
  };
}

export function computeEffectiveSellingPrice(
  basePrice: number,
  additionalPrice = 0,
  discount = 0
): number {
  const raw = Math.round(Number(basePrice || 0)) + Math.round(Number(additionalPrice || 0));
  const pct = Number(discount || 0);
  if (pct > 0 && pct <= 100) {
    return Math.max(0, Math.round(raw * (1 - pct / 100)));
  }
  return Math.max(0, raw);
}

export interface MerchantPricingBreakdown {
  rawPrice: number;
  sellingPrice: number;
  mrpPrice: number;
  hasSaleDiscount: boolean;
  hasMaximumRetailPrice: boolean;
}

/**
 * Computes consistent regular vs selling vs MRP pricing across storefront, JSON-LD, and Google Merchant Feed (India).
 * - `rawPrice` is the regular selling price (`basePrice + additionalPrice`).
 * - `hasSaleDiscount` is true ONLY when `discount > 0` genuinely reduces `sellingPrice` below `rawPrice`.
 * - `hasMaximumRetailPrice` is true when a valid printed `mrp` (`>= sellingPrice` and `> 0`) is configured.
 *   Per Google Merchant Center India policy, MRP is emitted via `g:maximum_retail_price`, never as an inflated `g:price`.
 */
export function computeEffectiveMerchantPricing(params: {
  basePrice: number;
  additionalPrice?: number;
  discount?: number;
  mrp?: number;
}): MerchantPricingBreakdown {
  const rawPrice = Math.max(
    0,
    Math.round(Number(params.basePrice || 0)) + Math.round(Number(params.additionalPrice || 0))
  );
  const sellingPrice = computeEffectiveSellingPrice(
    params.basePrice,
    params.additionalPrice || 0,
    params.discount || 0
  );
  const pct = Number(params.discount || 0);
  const hasSaleDiscount = pct > 0 && pct <= 100 && sellingPrice > 0 && sellingPrice < rawPrice;

  const parsedMrp = Number(params.mrp || 0);
  const mrpPrice = Number.isFinite(parsedMrp) && parsedMrp > 0 ? Math.round(parsedMrp) : 0;
  const hasMaximumRetailPrice = mrpPrice > 0 && mrpPrice >= sellingPrice && mrpPrice > rawPrice;

  return {
    rawPrice,
    sellingPrice,
    mrpPrice,
    hasSaleDiscount,
    hasMaximumRetailPrice,
  };
}

export function buildVariantUrl(slug: string, color?: string, size?: string): string {
  const base = `${SITE_URL}/shop/${slug}`;
  const params = new URLSearchParams();
  if (color && color.trim()) params.set("color", color.trim());
  if (size && size.trim()) params.set("size", size.trim());
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildProductImageAlt(params: {
  productName: string;
  brand?: string;
  color?: string;
  angle?: string;
  index?: number;
}): string {
  const brandPrefix = params.brand?.trim() || SITE_CONFIG.name;
  const baseName = params.productName.trim();
  const hasBrand = baseName.toLowerCase().includes(brandPrefix.toLowerCase());
  const titlePart = hasBrand ? baseName : `${brandPrefix} ${baseName}`;
  const colorPart = params.color?.trim() ? ` in ${params.color.trim()}` : "";
  const anglePart = params.angle?.trim()
    ? `, ${params.angle.trim()}`
    : typeof params.index === "number" && params.index > 0
      ? `, view ${params.index + 1}`
      : "";
  return `${titlePart}${colorPart}${anglePart}`;
}

/**
 * Returns Schema.org JSON-LD for Organization & Local/Online Clothing Store.
 * Establishes Google Knowledge Graph entity and Indian geo-location trust.
 */
export function getOrganizationJsonLd(
  products?: Array<{ basePrice?: number; salePrice?: number; price?: number }>
) {
  return {
    "@context": "https://schema.org",
    "@type": ["ClothingStore", "OnlineStore"],
    "@id": `${SITE_URL}/#organization`,
    name: SITE_CONFIG.name,
    alternateName: SITE_CONFIG.fullBrand,
    url: SITE_URL,
    logo: `${SITE_URL}/logo.png`,
    image: `${SITE_URL}/og-image.jpg`,
    description: SITE_CONFIG.description,
    telephone: SITE_CONFIG.telephone,
    email: SITE_CONFIG.email,
    priceRange: formatPriceRangeFromProducts(products || []),
    currenciesAccepted: "INR",
    paymentAccepted: "UPI, Credit Card, Debit Card, Net Banking, Wallets, Razorpay",
    address: {
      "@type": "PostalAddress",
      streetAddress: "Virasat Club Distribution Hub",
      addressLocality: "Raebareli",
      addressRegion: "Uttar Pradesh",
      postalCode: SITE_CONFIG.geo.postalCode,
      addressCountry: SITE_CONFIG.geo.country,
    },
    geo: {
      "@type": "GeoCoordinates",
      latitude: SITE_CONFIG.geo.latitude,
      longitude: SITE_CONFIG.geo.longitude,
    },
    areaServed: {
      "@type": "Country",
      name: SITE_CONFIG.geo.countryName,
    },
    contactPoint: {
      "@type": "ContactPoint",
      telephone: SITE_CONFIG.telephone,
      contactType: "customer service",
      areaServed: SITE_CONFIG.geo.country,
      availableLanguage: ["en", "hi"],
    },
    hasMerchantReturnPolicy: buildMerchantReturnPolicy(),
    shippingDetails: buildShippingDetails({ price: 0, freeDelivery: true }),
    sameAs: [
      SITE_CONFIG.social.instagram,
      SITE_CONFIG.social.facebook,
      SITE_CONFIG.social.twitter,
    ],
  };
}

/**
 * Returns Schema.org JSON-LD for WebSite with Sitelinks SearchBox for Google Indexing.
 */
export function getWebSiteJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    url: SITE_URL,
    name: SITE_CONFIG.name,
    alternateName: SITE_CONFIG.brandName,
    description: SITE_CONFIG.description,
    inLanguage: "en-IN",
    publisher: {
      "@id": `${SITE_URL}/#organization`,
    },
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${SITE_URL}/shop?search={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
    speakable: {
      "@type": "SpeakableSpecification",
      cssSelector: [
        "#homepage-main-heading",
        "#homepage-lead-summary",
        "#shop-main-heading",
        "#coti-definition-text",
        "#pdp-main-heading",
        "#pdp-lead-summary",
        "#offers-main-heading",
        "#offers-lead-summary",
        "#account-main-heading",
        "#account-lead-summary",
        ".faq-answer-snippet",
      ],
    },
  };
}

/**
 * Returns Schema.org JSON-LD for BreadcrumbList.
 */
export function getBreadcrumbJsonLd(items: Array<{ name: string; url: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url.startsWith("http") ? item.url : `${SITE_URL}${item.url.startsWith("/") ? "" : "/"}${item.url}`,
    })),
  };
}

export interface ProductVariantJsonLdInput {
  _id?: string;
  sku?: string;
  gtin?: string;
  mpn?: string;
  color?: string;
  size?: string;
  stock?: number;
  additionalPrice?: number;
  images?: string[];
  isAvailable?: boolean;
}

export interface ProductJsonLdParams {
  productGroupId?: string;
  name: string;
  slug: string;
  description?: string;
  images?: string[];
  basePrice: number;
  mrp?: number;
  discount?: number;
  sku?: string;
  gtin?: string;
  mpn?: string;
  brand?: string;
  material?: string;
  pattern?: string;
  gender?: string;
  ageGroup?: string;
  condition?: "new" | "refurbished" | "used";
  categoryName?: string;
  averageRating?: number;
  reviewCount?: number;
  isAvailable?: boolean;
  freeDelivery?: boolean;
  freeShippingThreshold?: number;
  standardShippingFee?: number;
  variants?: ProductVariantJsonLdInput[];
}

function mapConditionToSchemaUrl(condition?: string): string {
  if (condition === "refurbished") return "https://schema.org/RefurbishedCondition";
  if (condition === "used") return "https://schema.org/UsedCondition";
  return "https://schema.org/NewCondition";
}

function mapGenderToSchema(gender?: string): string | undefined {
  const g = (gender || "").toUpperCase();
  if (g === "MEN" || g === "MALE") return "https://schema.org/Male";
  if (g === "WOMEN" || g === "FEMALE") return "https://schema.org/Female";
  if (g === "UNISEX") return "unisex";
  return undefined;
}

function buildAudience(gender?: string, ageGroup?: string) {
  const mappedGender = mapGenderToSchema(gender);
  if (!mappedGender && !ageGroup) return undefined;
  return {
    "@type": "PeopleAudience",
    ...(mappedGender ? { suggestedGender: mappedGender } : {}),
    ...(ageGroup ? { suggestedAgeGroup: ageGroup } : {}),
  };
}

/**
 * Returns Schema.org JSON-LD for ProductGroup (when multiple variants exist)
 * or standalone Product & Offer for single-SKU/no-variant products.
 */
export function getProductJsonLd(product: ProductJsonLdParams) {
  const productUrl = `${SITE_URL}/shop/${product.slug}`;
  const cleanDescription = (product.description || product.name)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const productImages =
    product.images && product.images.length > 0
      ? product.images.map((img) => translateCloudinaryUrlToR2(img))
      : [`${SITE_URL}/og-image.jpg`];

  const brandName = product.brand?.trim() || SITE_CONFIG.fullBrand;
  const conditionUrl = mapConditionToSchemaUrl(product.condition);
  const audience = buildAudience(product.gender, product.ageGroup);
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const hasMultipleVariants = variants.length > 1;

  const aggregateRating =
    typeof product.averageRating === "number" &&
    product.averageRating > 0 &&
    typeof product.reviewCount === "number" &&
    product.reviewCount > 0
      ? {
          "@type": "AggregateRating",
          ratingValue: product.averageRating,
          reviewCount: product.reviewCount,
          bestRating: 5,
          worstRating: 1,
        }
      : undefined;

  if (hasMultipleVariants) {
    const groupId = product.productGroupId || product.slug;
    const distinctColors = new Set(variants.map((v) => v.color?.trim().toLowerCase()).filter(Boolean));
    const distinctSizes = new Set(variants.map((v) => v.size?.trim().toLowerCase()).filter(Boolean));
    const variesBy: string[] = [];
    if (distinctColors.size > 1 || (distinctColors.size === 1 && distinctSizes.size <= 1)) {
      variesBy.push("https://schema.org/color");
    }
    if (distinctSizes.size > 1 || (distinctSizes.size === 1 && distinctColors.size <= 1)) {
      variesBy.push("https://schema.org/size");
    }
    if (variesBy.length === 0) {
      variesBy.push("https://schema.org/size");
    }

    const hasVariant = variants.map((v) => {
      const variantUrl = buildVariantUrl(product.slug, v.color, v.size);
      const effectivePrice = computeEffectiveSellingPrice(
        product.basePrice,
        v.additionalPrice || 0,
        product.discount || 0
      );
      const variantInStock =
        product.isAvailable !== false &&
        v.isAvailable !== false &&
        typeof v.stock === "number" &&
        v.stock > 0;
      const variantImages =
        Array.isArray(v.images) && v.images.length > 0
          ? v.images.map((img) => translateCloudinaryUrlToR2(img))
          : productImages;

      const variantNameParts = [product.name];
      if (v.color?.trim()) variantNameParts.push(v.color.trim());
      if (v.size?.trim()) variantNameParts.push(v.size.trim());

      const variantNode: Record<string, unknown> = {
        "@type": "Product",
        "@id": `${variantUrl}#product`,
        name: variantNameParts.join(" - "),
        description: cleanDescription,
        image: variantImages,
        brand: {
          "@type": "Brand",
          name: brandName,
        },
        inProductGroupWithID: groupId,
        isVariantOf: {
          "@id": `${productUrl}#product-group`,
        },
        offers: {
          "@type": "Offer",
          url: variantUrl,
          priceCurrency: "INR",
          price: effectivePrice,
          itemCondition: conditionUrl,
          availability: variantInStock
            ? "https://schema.org/InStock"
            : "https://schema.org/OutOfStock",
          seller: buildSellerOrganization(),
          hasMerchantReturnPolicy: buildMerchantReturnPolicy(),
          shippingDetails: buildShippingDetails({
            price: effectivePrice,
            freeDelivery: product.freeDelivery,
            freeShippingThreshold: product.freeShippingThreshold,
            standardShippingFee: product.standardShippingFee,
          }),
        },
      };

      if (v.sku?.trim()) variantNode.sku = v.sku.trim();
      if (v.gtin?.trim()) variantNode.gtin = v.gtin.trim();
      if (v.mpn?.trim()) variantNode.mpn = v.mpn.trim();
      if (v.color?.trim()) variantNode.color = v.color.trim();
      if (v.size?.trim()) variantNode.size = v.size.trim();
      if (product.material?.trim()) variantNode.material = product.material.trim();
      if (product.pattern?.trim()) variantNode.pattern = product.pattern.trim();
      if (audience) variantNode.audience = audience;

      return variantNode;
    });

    const groupSchema: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "ProductGroup",
      "@id": `${productUrl}#product-group`,
      productGroupID: groupId,
      url: productUrl,
      name: product.name,
      description: cleanDescription,
      image: productImages,
      brand: {
        "@type": "Brand",
        name: brandName,
      },
      variesBy,
      hasVariant,
    };

    if (product.categoryName) groupSchema.category = product.categoryName;
    if (product.material?.trim()) groupSchema.material = product.material.trim();
    if (product.pattern?.trim()) groupSchema.pattern = product.pattern.trim();
    if (audience) groupSchema.audience = audience;
    if (aggregateRating) groupSchema.aggregateRating = aggregateRating;

    return groupSchema;
  }

  const singleVariant = variants[0];
  const effectivePrice = computeEffectiveSellingPrice(
    product.basePrice,
    singleVariant?.additionalPrice || 0,
    product.discount || 0
  );
  const singleAvailable =
    product.isAvailable !== false &&
    (!singleVariant ||
      (singleVariant.isAvailable !== false &&
        typeof singleVariant.stock === "number" &&
        singleVariant.stock > 0));
  const singleSku = singleVariant?.sku?.trim() || product.sku?.trim();

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${productUrl}#product`,
    name: product.name,
    image:
      singleVariant?.images && singleVariant.images.length > 0
        ? singleVariant.images.map((img) => translateCloudinaryUrlToR2(img))
        : productImages,
    description: cleanDescription,
    brand: {
      "@type": "Brand",
      name: brandName,
    },
    offers: {
      "@type": "Offer",
      "@id": `${productUrl}#offer`,
      url: productUrl,
      priceCurrency: "INR",
      price: effectivePrice,
      itemCondition: conditionUrl,
      availability: singleAvailable
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      seller: buildSellerOrganization(),
      hasMerchantReturnPolicy: buildMerchantReturnPolicy(),
      shippingDetails: buildShippingDetails({
        price: effectivePrice,
        freeDelivery: product.freeDelivery,
        freeShippingThreshold: product.freeShippingThreshold,
        standardShippingFee: product.standardShippingFee,
      }),
    },
  };

  if (singleSku) schema.sku = singleSku;
  if (singleVariant?.gtin?.trim() || product.gtin?.trim()) {
    schema.gtin = (singleVariant?.gtin || product.gtin)?.trim();
  }
  if (singleVariant?.mpn?.trim() || product.mpn?.trim()) {
    schema.mpn = (singleVariant?.mpn || product.mpn)?.trim();
  }
  if (singleVariant?.color?.trim()) schema.color = singleVariant.color.trim();
  if (singleVariant?.size?.trim()) schema.size = singleVariant.size.trim();
  if (product.material?.trim()) schema.material = product.material.trim();
  if (product.pattern?.trim()) schema.pattern = product.pattern.trim();
  if (audience) schema.audience = audience;
  if (product.categoryName) schema.category = product.categoryName;
  if (aggregateRating) schema.aggregateRating = aggregateRating;

  return schema;
}

/**
 * Returns Schema.org JSON-LD for CollectionPage.
 */
export function getCollectionPageJsonLd(name: string, description: string, url: string) {
  const fullUrl = url.startsWith("http") ? url : `${SITE_URL}${url.startsWith("/") ? "" : "/"}${url}`;
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${fullUrl}#collection`,
    name,
    description,
    url: fullUrl,
    inLanguage: "en-IN",
    isPartOf: {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: SITE_CONFIG.name,
      url: SITE_URL,
    },
    speakable: {
      "@type": "SpeakableSpecification",
      cssSelector: [
        "#homepage-main-heading",
        "#homepage-lead-summary",
        "#shop-main-heading",
        "#coti-definition-text",
        "#pdp-main-heading",
        "#pdp-lead-summary",
        "#offers-main-heading",
        "#offers-lead-summary",
        "#account-main-heading",
        "#account-lead-summary",
        ".faq-answer-snippet",
      ],
    },
  };
}

/**
 * Returns curated FAQs for category/shop collection pages to power
 * FAQPage JSON-LD and on-page People Also Ask (PAA) answer snippets.
 */
export function getCategoryFaqs(categorySlug?: string): Array<{ q: string; a: string }> {
  const normalized = (categorySlug || "").toLowerCase();
  if (normalized === "coti" || normalized === "jackets") {
    return [
      {
        q: "What is a coti in Indian menswear?",
        a: "A coti (also known as a sleeveless Nehru jacket or Modi vest) is a structured Indian ethnic outerwear garment featuring a mandarin stand-up collar, button placket, and functional pocketing, designed to be layered over kurtas or shirts for weddings, festivals, and formal occasions.",
      },
      {
        q: "How do I choose the right size for a coti or Nehru jacket?",
        a: "Measure around the fullest part of your chest over a shirt or lightweight kurta. For a tailored slim fit, match your exact chest measurement (e.g., size 40 for a 40-inch chest). For comfortable layering over heavier festive garments, consider sizing up by one size.",
      },
      {
        q: "How should a coti be styled for Indian weddings and festivals?",
        a: "Pair your coti over a solid silk or linen kurta in ivory, off-white, or pastel tones. Fasten all front buttons leaving the bottom-most button unfastened for a natural drape, and accentuate the chest welt pocket with a folded contrast silk pocket square.",
      },
      {
        q: "What is the difference between a coti and a formal waistcoat?",
        a: "A coti features a stand-up mandarin collar (bandhgala) specifically structured for Indian ethnic attire, whereas a western waistcoat features a low V-neck or horseshoe cut engineered to sit beneath a suit jacket with a necktie.",
      },
      {
        q: "How long does shipping take and what is the return policy?",
        a: "All orders are dispatched within 24–48 hours with free express shipping across India on orders above ₹399. Virasat Club provides 7-day easy returns for unworn, unwashed garments with original tags intact. Submit a return from My Orders; after pickup and quality check the refund is credited within 5–7 business days and you can re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
      },
    ];
  }

  return [
    {
      q: "What garments are included in the Virasat Club menswear collection?",
      a: "Our collection features tailored Nehru jackets, 4-pocket Safari-style Modi vests, coti, and festive Indian menswear handcrafted with breathable woven textures and structured bandhgala collars.",
    },
    {
      q: "How do I select the right garment size?",
      a: "Refer to the comprehensive Size Guide provided on each product and category page. We recommend selecting your exact chest size for a modern silhouette or sizing up if layering over thick kurtas.",
    },
    {
      q: "How fast is delivery across India?",
      a: "Orders are prepared and dispatched within 24 to 48 hours. Metro deliveries arrive within 3 to 5 business days, while non-metro locations take 4 to 7 business days via reliable express logistics.",
    },
    {
      q: "What payment methods are supported?",
      a: "We support 100% encrypted checkout via Razorpay, including UPI (Google Pay, PhonePe, Paytm, BHIM), major Credit and Debit cards (Visa, MasterCard, RuPay), and NetBanking.",
    },
    {
      q: "Can I exchange my jacket if it does not fit?",
      a: "7-day easy returns for unworn, unwashed garments with original tags intact. Submit a return from My Orders; after pickup and quality check the refund is credited within 5–7 business days and you can re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
    },
  ];
}

/**
 * Returns structured FAQs for the Offers, Discounts & Deals page.
 */
export function getOffersFaqs(): Array<{ q: string; a: string }> {
  return [
    {
      q: "How do I apply a discount code at Virasat Club?",
      a: "If a voucher code is shown on this Offers page, click it to copy it to your clipboard, add your chosen Nehru jackets or menswear to your cart, proceed to checkout, and paste the code into the coupon field for instant deduction before completing payment. If no code is shown, there is no active voucher right now — free shipping on orders ₹399 and above is automatic and needs no code.",
    },
    {
      q: "What is the minimum order value for complimentary delivery?",
      a: "Virasat Club provides automatic complimentary express delivery across India on all orders of ₹399 and above. Orders below ₹399 carry a flat ₹45 shipping fee. No coupon code is required as the free shipping rule applies automatically at checkout.",
    },
    {
      q: "Can I combine multiple discount coupons on a single order?",
      a: "Only one promotional coupon voucher can be redeemed per checkout order. However, coupon vouchers automatically stack with our free express delivery benefit on qualifying orders above ₹399.",
    },
    {
      q: "Can I return or exchange items purchased during a promotion or sale?",
      a: "Yes, our full 7-day easy returns policy applies to all promotional and discounted garments. Submit a return from My Orders; after pickup and quality check the refund is credited within 5–7 business days and you can re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
    },
    {
      q: "What payment methods qualify for promotional discounts?",
      a: "All 100% encrypted prepaid payment methods powered by Razorpay qualify for promotional discounts, including UPI (Google Pay, PhonePe, Paytm, BHIM), all major Credit and Debit cards (Visa, MasterCard, RuPay), and NetBanking.",
    },
  ];
}

/**
 * Returns structured FAQs for the Customer Account Hub page.
 */
export function getAccountFaqs(): Array<{ q: string; a: string }> {
  return [
    {
      q: "How do I track my Nehru jacket or menswear shipment?",
      a: "Navigate to My Orders in your Account Hub and select Track Order. You can view the live courier tracking number, shipment dispatch timestamp, transit milestones, and estimated delivery date across India.",
    },
    {
      q: "How do I exchange an item for a different size?",
      a: "7-day easy returns for unworn, unwashed garments with original tags intact. Submit a return from My Orders; after pickup and quality check the refund is credited within 5–7 business days and you can re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
    },
    {
      q: "Can I update my delivery address after placing an order?",
      a: "If your order has not yet been handed over to the courier partner (within 12–24 hours of placement), contact our Customer Support desk immediately to update the shipping pin code and delivery address.",
    },
    {
      q: "How do I download my invoice for accounting or tax purposes?",
      a: "Go to My Orders, select your completed purchase, and click Download Invoice to retrieve an official GST-compliant tax invoice detailing garment specifications, base price, and HSN codes.",
    },
    {
      q: "How is my personal account data protected?",
      a: "Virasat Club utilizes SSL/TLS encryption, secure session authentication, and PCI-DSS compliant Razorpay payment infrastructure. We never store debit/credit card numbers or UPI PINs on our servers.",
    },
  ];
}

/**
 * Returns Schema.org JSON-LD for FAQPage.
 */
export function getFaqPageJsonLd(faqs: Array<{ q: string; a: string }>, description?: string) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    description: description || "Frequently asked questions regarding sizing, tailoring, delivery, care, and returns for Virasat Club garments.",
    speakable: {
      "@type": "SpeakableSpecification",
      cssSelector: [".faq-answer-snippet"],
    },
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.q,
      text: faq.q,
      answerCount: 1,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.a,
      },
    })),
  };
}

export function formatPriceRangeFromProducts(
  products: Array<{ basePrice?: number; salePrice?: number; price?: number }>
): string {
  const prices = products
    .map((p) => {
      const val = typeof p.salePrice === "number" && p.salePrice > 0 ? p.salePrice : p.basePrice ?? p.price;
      return typeof val === "number" && Number.isFinite(val) && val > 0 ? Math.round(val) : null;
    })
    .filter((v): v is number => v !== null);
  if (prices.length === 0) return "₹899 - ₹1,049";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const fmt = (n: number) => `₹${n.toLocaleString("en-IN")}`;
  return min === max ? fmt(min) : `${fmt(min)} - ${fmt(max)}`;
}

/**
 * Returns 5 FAQs tailored to the product type (Safari/Modi jacket vs Nehru jacket),
 * dynamically incorporating actual variant sizes for the product.
 */
export function getProductFaqs(product?: {
  name?: string;
  slug?: string;
  category?: { name?: string; slug?: string } | string;
  variants?: Array<{ size?: string }>;
}): Array<{ q: string; a: string }> {
  const sizes = Array.from(
    new Set(
      (product?.variants || [])
        .map((v) => (v?.size || "").trim())
        .filter(Boolean)
    )
  );
  const sizeText = sizes.length > 0 ? ` (sizes ${sizes.join(", ")})` : "";
  const descriptor = `${product?.slug || ""} ${product?.name || ""} ${
    typeof product?.category === "string" ? product.category : product?.category?.slug || product?.category?.name || ""
  }`.toLowerCase();
  const isSafari = /safari|modi|utility/.test(descriptor);
  const isNehru = !isSafari && /nehru|coti/.test(descriptor);
  const isWaistcoat = !isSafari && !isNehru && /waistcoat/.test(descriptor);
  const categoryLabel =
    typeof product?.category === "object" ? product?.category?.name?.trim() : typeof product?.category === "string" ? product.category.trim() : "";
  const garmentLabel = isSafari
    ? "Safari jacket"
    : isNehru
      ? "Nehru jacket"
      : isWaistcoat
        ? "waistcoat"
        : categoryLabel
          ? categoryLabel.toLowerCase().replace(/s$/, "")
          : "garment";

  return [
    {
      q: `How do I choose the right ${garmentLabel} size?`,
      a: `To choose your ideal ${garmentLabel} size, measure around the fullest part of your chest over a shirt or lightweight kurta and consult our Size Guide${sizeText}. For a modern tailored silhouette, select your exact chest measurement; if you prefer comfortable layering over heavier festive garments, consider choosing one size up.`,
    },
    {
      q: "What is the return policy?",
      a: "7-day easy returns for unworn, unwashed garments with original tags intact. Submit a return from My Orders; after pickup and quality check the refund is credited within 5–7 business days and you can re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
    },
    {
      q: "How long does delivery take, and is shipping free?",
      a: "Orders are dispatched within 24–48 hours. Free express shipping on orders ₹399 and above; orders below that carry a flat ₹45 shipping fee. Metro delivery takes about 3–5 business days, non-metro 4–7 business days.",
    },
    {
      q: "What payment methods do you accept?",
      a: "We offer 100% encrypted prepaid checkout powered by Razorpay. We accept all major UPI applications (Google Pay, PhonePe, Paytm, BHIM), all credit and debit cards (Visa, MasterCard, RuPay), NetBanking, and mobile wallets. Cash on Delivery is currently unavailable to guarantee swift contactless express dispatch across India.",
    },
    {
      q: `How do I care for my ${garmentLabel}?`,
      a: `Dry clean recommended to preserve the collar canvas fusing, shoulder posture, and textured weave of your ${garmentLabel}. Alternatively, gentle hand wash in cold water using mild liquid detergent is suitable. Always dry in shade and warm iron on the reverse side.`,
    },
  ];
}
