import { test } from "node:test";
import assert from "node:assert";
import {
  SITE_CONFIG,
  SITE_URL,
  GEO_METADATA_OTHER,
  getOrganizationJsonLd,
  formatPriceRangeFromProducts,
  getWebSiteJsonLd,
  getBreadcrumbJsonLd,
  getProductJsonLd,
  getCollectionPageJsonLd,
  getFaqPageJsonLd,
  getProductFaqs,
  getCategoryFaqs,
  getOffersFaqs,
  getAccountFaqs,
  buildProductImageAlt,
  computeEffectiveSellingPrice,
} from "../lib/seo.ts";
import { buildGoogleMerchantXml, isValidGtin } from "../lib/merchantFeed.ts";

test("SITE_URL defaults to canonical domain and does not point to Vercel", () => {
  assert.strictEqual(SITE_URL, "https://virasatclub.com");
  assert.strictEqual(SITE_CONFIG.url, "https://virasatclub.com");
});

test("SITE_CONFIG contains valid geo targeting and Indian location properties", () => {
  assert.strictEqual(SITE_CONFIG.geo.country, "IN");
  assert.strictEqual(SITE_CONFIG.geo.region, "IN-UP");
  assert.strictEqual(SITE_CONFIG.geo.postalCode, "229402");
  assert.strictEqual(typeof SITE_CONFIG.geo.latitude, "number");
  assert.strictEqual(typeof SITE_CONFIG.geo.longitude, "number");
  assert.strictEqual(GEO_METADATA_OTHER["geo.region"], "IN-UP");
  assert.strictEqual(GEO_METADATA_OTHER["target-country"], "IN");
});

test("getOrganizationJsonLd produces valid Schema.org Organization & ClothingStore", () => {
  const jsonLd = getOrganizationJsonLd();
  assert.strictEqual(jsonLd["@context"], "https://schema.org");
  assert.deepStrictEqual(jsonLd["@type"], ["ClothingStore", "OnlineStore"]);
  assert.strictEqual(jsonLd.priceRange, "₹899 - ₹1,049");
  assert.strictEqual(
    formatPriceRangeFromProducts([{ basePrice: 899 }, { basePrice: 1049 }]),
    "₹899 - ₹1,049"
  );
  const wiredJsonLd = getOrganizationJsonLd([{ basePrice: 1200 }, { basePrice: 2500 }]);
  assert.strictEqual(wiredJsonLd.priceRange, "₹1,200 - ₹2,500");
  assert.strictEqual(jsonLd.currenciesAccepted, "INR");
  assert.strictEqual(jsonLd.address["@type"], "PostalAddress");
  assert.strictEqual(jsonLd.address.addressCountry, "IN");
  assert.strictEqual(jsonLd.geo["@type"], "GeoCoordinates");
  assert.strictEqual(jsonLd.hasMerchantReturnPolicy["@type"], "MerchantReturnPolicy");
  assert.strictEqual(jsonLd.shippingDetails["@type"], "OfferShippingDetails");
});

test("getWebSiteJsonLd produces Sitelinks SearchBox Schema", () => {
  const webSite = getWebSiteJsonLd();
  assert.strictEqual(webSite["@context"], "https://schema.org");
  assert.strictEqual(webSite["@type"], "WebSite");
  assert.strictEqual(webSite.potentialAction["@type"], "SearchAction");
  assert.ok(webSite.potentialAction.target.urlTemplate.includes("/shop?search="));
  const speakable = webSite.speakable as { "@type": string; cssSelector: string[] };
  assert.strictEqual(speakable["@type"], "SpeakableSpecification");
  assert.ok(speakable.cssSelector.includes("#homepage-main-heading"));
  assert.ok(speakable.cssSelector.includes("#shop-main-heading"));
});

test("getBreadcrumbJsonLd produces valid BreadcrumbList", () => {
  const breadcrumbs = getBreadcrumbJsonLd([
    { name: "Home", url: "/" },
    { name: "Shop", url: "/shop" },
    { name: "Oversized Tee", url: "/shop/oversized-tee" },
  ]);
  assert.strictEqual(breadcrumbs["@type"], "BreadcrumbList");
  assert.strictEqual(breadcrumbs.itemListElement.length, 3);
  assert.strictEqual(breadcrumbs.itemListElement[0].position, 1);
  assert.strictEqual(breadcrumbs.itemListElement[0].name, "Home");
  assert.strictEqual(breadcrumbs.itemListElement[2].name, "Oversized Tee");
});

test("getProductJsonLd produces valid Product & Offer Schema", () => {
  const productSchema = getProductJsonLd({
    name: "Cyber Neon Oversized Tee",
    slug: "cyber-neon-oversized-tee",
    description: "240 GSM Heavyweight Streetwear Cotton T-Shirt",
    images: ["https://res.cloudinary.com/demo/image/upload/sample.jpg"],
    basePrice: 999,
    mrp: 1499,
    sku: "CYBER-NEON-M",
    categoryName: "Oversized Tees",
    averageRating: 4.8,
    reviewCount: 32,
    isAvailable: true,
  });

  assert.strictEqual(productSchema["@type"], "Product");
  assert.strictEqual(productSchema.name, "Cyber Neon Oversized Tee");
  assert.strictEqual(productSchema.sku, "CYBER-NEON-M");
  const brand = productSchema.brand as Record<string, unknown>;
  assert.strictEqual(brand["@type"], "Brand");
  assert.strictEqual(brand.name, SITE_CONFIG.fullBrand);
  const offers = productSchema.offers as Record<string, unknown>;
  assert.strictEqual(offers["@type"], "Offer");
  assert.strictEqual(offers.priceCurrency, "INR");
  assert.strictEqual(offers.price, 999);
  assert.strictEqual(offers.availability, "https://schema.org/InStock");
  const seller = offers.seller as Record<string, unknown>;
  assert.strictEqual(seller["@type"], "Organization");
  assert.strictEqual(seller.url, SITE_URL);
  assert.strictEqual(seller.name, SITE_CONFIG.name);
  assert.ok(seller.logo);
  const aggRating = productSchema.aggregateRating as Record<string, unknown>;
  assert.strictEqual(aggRating["@type"], "AggregateRating");
  assert.strictEqual(aggRating.ratingValue, 4.8);
  assert.strictEqual(aggRating.reviewCount, 32);
});

test("getProductJsonLd strictly omits aggregateRating when reviewCount is 0", () => {
  const schema = getProductJsonLd({
    name: "Classic Mandarin Collar Textured Nehru Jacket",
    slug: "classic-mandarin-collar-textured-nehru-jacket",
    basePrice: 500,
    mrp: 1000,
    averageRating: 0,
    reviewCount: 0,
    isAvailable: true,
  });

  assert.strictEqual(schema["@type"], "Product");
  assert.strictEqual(schema.aggregateRating, undefined);
  const offers = schema.offers as Record<string, unknown>;
  assert.strictEqual(offers.availability, "https://schema.org/InStock");
});

test("getProductJsonLd sets OutOfStock when isAvailable is false", () => {
  const schema = getProductJsonLd({
    name: "Classic 4-Pocket Safari Style Modi Jacket",
    slug: "classic-4-pocket-safari-style-modi-jacket",
    basePrice: 400,
    isAvailable: false,
  });

  const offers = schema.offers as Record<string, unknown>;
  assert.strictEqual(offers.availability, "https://schema.org/OutOfStock");
});
test("getCollectionPageJsonLd produces valid CollectionPage Schema with Speakable specification", () => {
  const collection = getCollectionPageJsonLd("Coti Menswear Collection", "Browse coti drops", "/shop?category=coti");
  assert.strictEqual(collection["@type"], "CollectionPage");
  assert.strictEqual(collection.name, "Coti Menswear Collection");
  assert.ok(collection.url.includes("/shop?category=coti"));
  assert.strictEqual(collection.inLanguage, "en-IN");
  const speakable = collection.speakable as { "@type": string; cssSelector: string[] };
  assert.strictEqual(speakable["@type"], "SpeakableSpecification");
  assert.ok(Array.isArray(speakable.cssSelector));
  assert.ok(speakable.cssSelector.includes("#shop-main-heading"));
});

test("getCategoryFaqs provides structured FAQs for coti and default collections", () => {
  const cotiFaqs = getCategoryFaqs("coti");
  assert.strictEqual(cotiFaqs.length, 5);
  assert.strictEqual(cotiFaqs[0].q, "What is a coti in Indian menswear?");
  assert.ok(cotiFaqs[0].a.includes("structured Indian ethnic outerwear garment"));

  const defaultFaqs = getCategoryFaqs();
  assert.strictEqual(defaultFaqs.length, 5);
  assert.strictEqual(defaultFaqs[0].q, "What garments are included in the Virasat Club menswear collection?");
});

test("getOffersFaqs provides 5 structured FAQs for the offers and discounts page", () => {
  const offersFaqs = getOffersFaqs();
  assert.strictEqual(offersFaqs.length, 5);
  assert.strictEqual(offersFaqs[0].q, "How do I apply a discount code at Virasat Club?");
  assert.ok(offersFaqs[0].a.includes("If a voucher code is shown on this Offers page"));
  assert.strictEqual(offersFaqs[1].q, "What is the minimum order value for complimentary delivery?");
  assert.ok(offersFaqs[1].a.includes("orders of ₹399 and above"));
});

test("getAccountFaqs provides 5 structured FAQs for the customer account hub", () => {
  const accountFaqs = getAccountFaqs();
  assert.strictEqual(accountFaqs.length, 5);
  assert.strictEqual(accountFaqs[0].q, "How do I track my Nehru jacket or menswear shipment?");
  assert.ok(accountFaqs[0].a.includes("Track Order"));
  assert.strictEqual(accountFaqs[1].q, "How do I exchange an item for a different size?");
  assert.ok(accountFaqs[1].a.includes("7-day easy returns for unworn, unwashed garments with original tags intact"));
});


test("getFaqPageJsonLd produces valid FAQPage Schema", () => {
  const faqs = [
    { q: "How long does shipping take?", a: "24-48 hours across India via Delhivery." },
    { q: "What is your return policy?", a: "7-day doorstep returns." },
  ];
  const faqSchema = getFaqPageJsonLd(faqs);
  assert.strictEqual(faqSchema["@type"], "FAQPage");
  assert.ok(faqSchema.description);
  const speakable = faqSchema.speakable as { "@type": string; cssSelector: string[] };
  assert.strictEqual(speakable["@type"], "SpeakableSpecification");
  assert.ok(speakable.cssSelector.includes(".faq-answer-snippet"));
  assert.strictEqual(faqSchema.mainEntity.length, 2);
  assert.strictEqual(faqSchema.mainEntity[0]["@type"], "Question");
  assert.strictEqual(faqSchema.mainEntity[0].text, "How long does shipping take?");
  assert.strictEqual(faqSchema.mainEntity[0].acceptedAnswer["@type"], "Answer");
});

test("getProductFaqs generates 5 PDP FAQs with dynamically derived sizes", () => {
  const productWithVariants = {
    name: "Classic Mandarin Collar Textured Nehru Jacket",
    slug: "classic-mandarin-collar-textured-nehru-jacket",
    variants: [
      { size: "S", color: "Warm White" },
      { size: "M", color: "Warm White" },
      { size: "L", color: "Warm White" },
      { size: "XL", color: "Warm White" },
    ],
  };
  const faqs = getProductFaqs(productWithVariants);
  assert.strictEqual(faqs.length, 5);
  assert.strictEqual(faqs[0].q, "How do I choose the right Classic Mandarin Collar Textured Nehru Jacket size?");
  assert.ok(faqs[0].a.includes("(sizes S, M, L, XL)"));
  assert.ok(faqs[1].a.includes("7-day easy returns"));
  assert.ok(faqs[2].a.includes("Dispatched within 24–48 business hours"));
  assert.ok(faqs[3].a.includes("Cash on Delivery is currently unavailable"));
  assert.ok(faqs[4].a.includes("Dry clean recommended"));

  const safariFaqs = getProductFaqs({
    name: "Olive Safari Style Modi Jacket",
    slug: "olive-safari-style-modi-jacket",
    variants: [{ size: "M" }],
  });
  assert.strictEqual(safariFaqs[0].q, "How do I choose the right Olive Safari Style Modi Jacket size?");
  assert.strictEqual(safariFaqs[4].q, "How do I care for my Olive Safari Style Modi Jacket?");

  const utilityFaqs = getProductFaqs({
    name: "Utility Shirt Jacket",
    slug: "utility-shirt-jacket",
    variants: [{ size: "S" }, { size: "2XL" }],
  });
  assert.strictEqual(utilityFaqs[0].q, "How do I choose the right Utility Shirt Jacket size?");
  assert.ok(!utilityFaqs[0].q.toLowerCase().includes("safari"));
});

test("getProductJsonLd emits ProductGroup with hasVariant for multi-variant products", () => {
  const schema = getProductJsonLd({
    productGroupId: "prod-123",
    name: "Classic 4-Pocket Utility Shirt Jacket",
    slug: "classic-4-pocket-utility-shirt-jacket",
    description: "Four-pocket utility shirt jacket",
    images: ["https://cdn.virasatclub.com/default.jpg"],
    basePrice: 1200,
    discount: 10,
    gender: "MEN",
    ageGroup: "adult",
    material: "Cotton Twill",
    freeShippingThreshold: 999,
    standardShippingFee: 100,
    variants: [
      {
        sku: "UTIL-RUST-M",
        color: "Rust Brown",
        size: "M",
        stock: 5,
        additionalPrice: 0,
        images: ["https://cdn.virasatclub.com/rust-m.jpg"],
        isAvailable: true,
      },
      {
        sku: "UTIL-OLV-L",
        color: "Olive",
        size: "L",
        stock: 0,
        additionalPrice: 100,
        images: ["https://cdn.virasatclub.com/olv-l.jpg"],
        isAvailable: true,
      },
    ],
  });

  assert.strictEqual(schema["@type"], "ProductGroup");
  assert.strictEqual(schema.productGroupID, "prod-123");
  assert.deepStrictEqual(schema.variesBy, ["https://schema.org/color", "https://schema.org/size"]);
  const variants = schema.hasVariant as Array<Record<string, unknown>>;
  assert.strictEqual(variants.length, 2);
  assert.strictEqual(variants[0].sku, "UTIL-RUST-M");
  assert.strictEqual(variants[0].mpn, undefined);
  assert.strictEqual(variants[0].gtin, undefined);
  assert.strictEqual((variants[0].offers as Record<string, unknown>).price, 1080);
  assert.strictEqual((variants[0].offers as Record<string, unknown>).availability, "https://schema.org/InStock");
  assert.strictEqual((variants[1].offers as Record<string, unknown>).price, 1170);
  assert.strictEqual((variants[1].offers as Record<string, unknown>).availability, "https://schema.org/OutOfStock");
});

test("buildProductImageAlt generates accurate colour-aware alt text without assuming front view", () => {
  assert.strictEqual(
    buildProductImageAlt({
      productName: "Classic 4-Pocket Utility Shirt Jacket",
      color: "Rust Brown",
      index: 0,
    }),
    "Virasat Club Classic 4-Pocket Utility Shirt Jacket in Rust Brown"
  );
  assert.strictEqual(
    buildProductImageAlt({
      productName: "Classic 4-Pocket Utility Shirt Jacket",
      color: "Rust Brown",
      index: 2,
    }),
    "Virasat Club Classic 4-Pocket Utility Shirt Jacket in Rust Brown, view 3"
  );
});

test("buildGoogleMerchantXml produces valid RSS 2.0 XML with variant attributes and safe escaping", () => {
  const result = buildGoogleMerchantXml(
    [
      {
        _id: "grp-1",
        name: "Utility & Co Jacket",
        slug: "utility-jacket",
        description: "<p>Structured <strong>4-pocket</strong> jacket</p>",
        images: ["https://cdn.virasatclub.com/main.jpg"],
        basePrice: 1000,
        discount: 20,
        status: "ACTIVE",
        gender: "MEN",
        ageGroup: "adult",
        fabric: "Cotton Twill",
        categoryId: { name: "Safari Jackets", slug: "safari-jackets" },
        variants: [
          {
            sku: "UJ-RUST-L",
            color: "Rust Brown",
            size: "L",
            stock: 4,
            additionalPrice: 0,
            images: ["https://cdn.virasatclub.com/rust.jpg"],
            isAvailable: true,
          },
          {
            sku: "UJ-OLV-XL",
            color: "Olive",
            size: "XL",
            stock: 0,
            gtin: "8901234567890",
            additionalPrice: 100,
            isAvailable: true,
          },
        ],
      },
      {
        _id: "grp-test",
        name: "Testing Product",
        slug: "testing-product",
        basePrice: 500,
        status: "ACTIVE",
        variants: [{ sku: "TEST-1", stock: 10 }],
      },
    ],
    { freeShippingThreshold: 999, standardShippingFee: 100 }
  );

  assert.strictEqual(result.itemCount, 2);
  assert.ok(result.xml.includes('xmlns:g="http://base.google.com/ns/1.0"'));
  assert.ok(result.xml.includes("<g:title>Utility &amp; Co Jacket - Rust Brown - L</g:title>"));
  assert.ok(result.xml.includes("<g:price>1000.00 INR</g:price>"));
  assert.ok(result.xml.includes("<g:sale_price>800.00 INR</g:sale_price>"));
  assert.ok(result.xml.includes("<g:availability>in_stock</g:availability>"));
  assert.ok(result.xml.includes("<g:availability>out_of_stock</g:availability>"));
  assert.ok(result.xml.includes("<g:identifier_exists>no</g:identifier_exists>"));
  assert.ok(result.xml.includes("<g:gtin>8901234567890</g:gtin>"));
  assert.ok(result.xml.includes("<g:identifier_exists>yes</g:identifier_exists>"));
  assert.ok(!result.xml.includes("testing-product"));
  assert.strictEqual(computeEffectiveSellingPrice(1000, 100, 20), 880);
});

test("isValidGtin validates GS1 check digits and omits invalid GTINs from Merchant XML", () => {
  assert.strictEqual(isValidGtin("8901234567890"), true);
  assert.strictEqual(isValidGtin("8901234567891"), false);
  assert.strictEqual(isValidGtin("12345"), false);

  const res = buildGoogleMerchantXml(
    [
      {
        _id: "grp-gtin",
        name: "GTIN Test Jacket",
        slug: "gtin-test-jacket",
        images: ["https://cdn.virasatclub.com/img.jpg"],
        basePrice: 1000,
        status: "ACTIVE",
        variants: [{ sku: "GTIN-1", gtin: "8901234567891", stock: 2, isAvailable: true }],
      },
    ],
    { freeShippingThreshold: 999, standardShippingFee: 100 }
  );
  assert.strictEqual(res.itemCount, 1);
  assert.ok(!res.xml.includes("<g:gtin>8901234567891</g:gtin>"));
  assert.ok(res.xml.includes("<g:identifier_exists>no</g:identifier_exists>"));
});

test("getProductJsonLd safely handles XSS-like payloads in product fields", () => {
  const schema = getProductJsonLd({
    name: 'Jacket </script><script>alert(1)</script>',
    slug: "xss-test-jacket",
    description: '<p>Clean</p><script>alert("xss")</script>',
    basePrice: 999,
    variants: [{ sku: "XSS-1", stock: 3, isAvailable: true }],
  });
  const serialized = JSON.stringify(schema).replace(/</g, "\\u003c");
  assert.ok(!serialized.includes("</script>"));
});

test("variants with undefined stock are marked out_of_stock in Merchant XML and OutOfStock in JSON-LD", () => {
  const xmlRes = buildGoogleMerchantXml(
    [
      {
        _id: "grp-undef-stock",
        name: "Undefined Stock Jacket",
        slug: "undefined-stock-jacket",
        images: ["https://cdn.virasatclub.com/img.jpg"],
        basePrice: 1000,
        status: "ACTIVE",
        variants: [{ sku: "UND-1", color: "Black", size: "M", isAvailable: true }],
      },
    ],
    { freeShippingThreshold: 999, standardShippingFee: 100 }
  );
  assert.strictEqual(xmlRes.itemCount, 1);
  assert.ok(xmlRes.xml.includes("<g:availability>out_of_stock</g:availability>"));
  assert.ok(!xmlRes.xml.includes("<g:availability>in_stock</g:availability>"));

  const ld = getProductJsonLd({
    name: "Undefined Stock Jacket",
    slug: "undefined-stock-jacket",
    basePrice: 1000,
    variants: [{ sku: "UND-1", color: "Black", size: "M", isAvailable: true }],
  });
  assert.strictEqual((ld.offers as Record<string, unknown>).availability, "https://schema.org/OutOfStock");
});

test("buildGoogleMerchantXml distinguishes MRP (g:maximum_retail_price) from active percentage discount (g:sale_price) and normalizes color casing", () => {
  const xmlRes = buildGoogleMerchantXml(
    [
      {
        _id: "grp-mrp-only",
        name: "Textured Nehru Jacket",
        slug: "textured-nehru-jacket",
        images: ["https://cdn.virasatclub.com/nehru.webp"],
        basePrice: 999,
        mrp: 1999,
        discount: 0,
        gender: "MEN",
        googleProductCategory: "Apparel & Accessories > Clothing > Outerwear > Vests",
        material: "Textured Linen-Cotton Blend",
        status: "ACTIVE",
        variants: [{ sku: "NRJ-STL-M", color: "steel grey", size: "M", additionalPrice: 50, stock: 5, isAvailable: true }],
      },
      {
        _id: "grp-active-sale",
        name: "Festive Safari Jacket",
        slug: "festive-safari-jacket",
        images: ["https://cdn.virasatclub.com/safari.webp"],
        basePrice: 1200,
        mrp: 1800,
        discount: 15,
        status: "ACTIVE",
        variants: [{ sku: "FSJ-BLK-L", color: "Charcoal Black", size: "L", additionalPrice: 100, stock: 3, isAvailable: true }],
      },
      {
        _id: "grp-no-sale",
        name: "Classic Jacket",
        slug: "classic-jacket",
        images: ["https://cdn.virasatclub.com/classic.webp"],
        basePrice: 1100,
        status: "ACTIVE",
        variants: [{ sku: "CLJ-NVY-M", color: "Navy Blue", size: "M", stock: 2, isAvailable: true }],
      },
    ],
    { freeShippingThreshold: 999, standardShippingFee: 99 }
  );

  assert.strictEqual(xmlRes.itemCount, 3);
  // Item 1: MRP > regular selling price with discount=0 -> emits g:price=1049.00 INR + g:maximum_retail_price=1999.00 INR, NO g:sale_price
  assert.ok(xmlRes.xml.includes("<g:price>1049.00 INR</g:price>"));
  assert.ok(xmlRes.xml.includes("<g:maximum_retail_price>1999.00 INR</g:maximum_retail_price>"));
  assert.ok(xmlRes.xml.includes("<g:color>Steel Grey</g:color>"));
  assert.ok(xmlRes.xml.includes("color=steel+grey"));
  assert.ok(xmlRes.xml.includes("<g:gender>male</g:gender>"));

  // Item 2: discount=15% on (1200+100=1300) -> 1105.00 INR sale_price, 1300.00 INR regular price, 1800.00 INR MRP
  assert.ok(xmlRes.xml.includes("<g:price>1300.00 INR</g:price>"));
  assert.ok(xmlRes.xml.includes("<g:sale_price>1105.00 INR</g:sale_price>"));
  assert.ok(xmlRes.xml.includes("<g:maximum_retail_price>1800.00 INR</g:maximum_retail_price>"));

  // Item 3: non-discounted -> only 1100.00 INR g:price, only 1 g:sale_price in entire feed
  assert.ok(xmlRes.xml.includes("<g:price>1100.00 INR</g:price>"));
  assert.strictEqual((xmlRes.xml.match(/<g:sale_price>/g) || []).length, 1);
  assert.strictEqual((xmlRes.xml.match(/<g:maximum_retail_price>/g) || []).length, 2);
});

test("ShopCatalogLayout renders semantic h1 and next.config.ts protects auth reset/verify routes with noindex", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const shopLayout = fs.readFileSync(path.resolve("src/components/catalog/ShopCatalogLayout.tsx"), "utf8");
  const nextConfig = fs.readFileSync(path.resolve("next.config.ts"), "utf8");

  assert.ok(/<h1\b/.test(shopLayout), "ShopCatalogLayout must render a semantic <h1>");
  for (const route of ["/forgot-password", "/reset-password", "/verify-email"]) {
    assert.ok(nextConfig.includes(`source: "${route}"`), `next.config.ts must include X-Robots-Tag rule for ${route}`);
  }
});

test("buildGoogleMerchantXml emits structured_title/structured_description for AI text and standard tags for human/unknown", () => {
  const xmlRes = buildGoogleMerchantXml(
    [
      {
        _id: "grp-ai-text",
        name: "AI Assisted Nehru Jacket",
        slug: "ai-assisted-nehru-jacket",
        description: "Crafted woven jacket",
        images: ["https://cdn.virasatclub.com/ai.webp"],
        basePrice: 1299,
        titleSourceType: "ai_generated",
        descriptionSourceType: "ai_generated",
        status: "ACTIVE",
        variants: [{ sku: "AI-1", color: "Black", size: "M", stock: 4, isAvailable: true }],
      },
      {
        _id: "grp-human-text",
        name: "Human Copy Jacket",
        slug: "human-copy-jacket",
        description: "Written by human copywriter",
        images: ["https://cdn.virasatclub.com/human.webp"],
        basePrice: 1199,
        titleSourceType: "human",
        descriptionSourceType: "unknown",
        status: "ACTIVE",
        variants: [{ sku: "HM-1", color: "Navy", size: "L", stock: 2, isAvailable: true }],
      },
    ],
    { freeShippingThreshold: 999, standardShippingFee: 99 }
  );

  assert.strictEqual(xmlRes.itemCount, 2);
  // Item 1 has structured_title & structured_description with trained_algorithmic_media and no standard title/description
  assert.ok(xmlRes.xml.includes("<g:structured_title>"));
  assert.ok(xmlRes.xml.includes("<g:structured_description>"));
  assert.ok(xmlRes.xml.includes("<g:digital_source_type>trained_algorithmic_media</g:digital_source_type>"));
  assert.strictEqual((xmlRes.xml.match(/<g:title>/g) || []).length, 1);
  assert.strictEqual((xmlRes.xml.match(/<g:description>/g) || []).length, 1);
});

test("buildGoogleMerchantXml handles independent AI title vs human description and vice versa", () => {
  const xmlRes = buildGoogleMerchantXml(
    [
      {
        _id: "grp-title-only-ai",
        name: "AI Title Jacket",
        slug: "ai-title-jacket",
        description: "Human written description",
        images: ["https://cdn.virasatclub.com/t1.webp"],
        basePrice: 999,
        titleSourceType: "ai_generated",
        descriptionSourceType: "human",
        status: "ACTIVE",
        variants: [{ sku: "AT-1", color: "Black", size: "M", stock: 2, isAvailable: true }],
      },
      {
        _id: "grp-desc-only-ai",
        name: "Human Title Jacket",
        slug: "human-title-jacket",
        description: "AI generated description",
        images: ["https://cdn.virasatclub.com/t2.webp"],
        basePrice: 1099,
        titleSourceType: "human",
        descriptionSourceType: "ai_generated",
        status: "ACTIVE",
        variants: [{ sku: "AD-1", color: "Navy", size: "L", stock: 3, isAvailable: true }],
      },
    ],
    { freeShippingThreshold: 999, standardShippingFee: 99 }
  );

  assert.strictEqual(xmlRes.itemCount, 2);
  assert.strictEqual((xmlRes.xml.match(/<g:structured_title>/g) || []).length, 1);
  assert.strictEqual((xmlRes.xml.match(/<g:title>/g) || []).length, 1);
  assert.strictEqual((xmlRes.xml.match(/<g:structured_description>/g) || []).length, 1);
  assert.strictEqual((xmlRes.xml.match(/<g:description>/g) || []).length, 1);
});
