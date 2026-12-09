import dotenv from "dotenv";
dotenv.config();

import assert from "node:assert";
import mongoose from "mongoose";
import { Request, Response } from "express";
import { Category, CategoryStatus } from "../models/Category";
import { Product, ProductStatus } from "../models/Product";
import { getMerchantFeedData, invalidateCatalogCache } from "../controllers/catalogController";
import { createProductSchema } from "../utils/catalogValidation";
import { getVerifiedTestMongoUri } from "../config/testDbGuard";

function mockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v;
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(data: any) {
      body = data;
      return res;
    },
  } as unknown as Response;
  return { res, getResult: () => ({ statusCode, body, headers }) };
}

async function runTests() {
  const uri = getVerifiedTestMongoUri();
  await mongoose.connect(uri);

  const runId = Date.now().toString(36);
  const slugPrefix = `seo-test-${runId}`;
  const createdCategoryIds: mongoose.Types.ObjectId[] = [];
  const createdProductIds: mongoose.Types.ObjectId[] = [];

  try {
    console.log("1. Testing Zod validation for GTIN check digits & optional legacy compatibility...");
    const validPayload = {
      name: "Virasat Utility Jacket",
      slug: `${slugPrefix}-valid`,
      description: "<p>Tailored 4-pocket utility jacket for men.</p>",
      images: ["https://cdn.virasatclub.com/util.jpg"],
      categoryId: new mongoose.Types.ObjectId().toString(),
      basePrice: 1299,
      variants: [{ sku: `${slugPrefix}-SKU-1`, stock: 5, gtin: "8901234567890" }],
    };
    const parsedValid = createProductSchema.safeParse(validPayload);
    assert.strictEqual(parsedValid.success, true, "Valid GS1 GTIN-13 should pass");

    const invalidGtinPayload = {
      ...validPayload,
      variants: [{ sku: `${slugPrefix}-SKU-2`, stock: 5, gtin: "8901234567891" }],
    };
    const parsedInvalid = createProductSchema.safeParse(invalidGtinPayload);
    assert.strictEqual(parsedInvalid.success, false, "Invalid GS1 check digit should fail");
    console.log("   ✔ GTIN check-digit validation passed");

    console.log("2. Creating isolated active & inactive categories + legacy & modern products...");
    const activeCat = await Category.create({
      name: `SEO Active Cat ${runId}`,
      slug: `${slugPrefix}-active-cat`,
      status: CategoryStatus.ACTIVE,
      googleProductCategory: "Apparel & Accessories > Clothing > Outerwear > Coats & Jackets",
      defaultGender: "MEN",
      defaultAgeGroup: "adult",
    });
    createdCategoryIds.push(activeCat._id);

    const inactiveCat = await Category.create({
      name: `SEO Inactive Cat ${runId}`,
      slug: `${slugPrefix}-inactive-cat`,
      status: CategoryStatus.INACTIVE,
    });
    createdCategoryIds.push(inactiveCat._id);

    // Legacy product without any new SEO/Merchant fields
    const legacyProduct = await Product.create({
      name: `Legacy Nehru Jacket ${runId}`,
      slug: `${slugPrefix}-legacy-jacket`,
      description: "<p>Classic textured jacket</p>",
      images: ["https://cdn.virasatclub.com/legacy.jpg"],
      categoryId: activeCat._id,
      basePrice: 999,
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: `${slugPrefix.toUpperCase()}-LEG-M`,
          color: "Off-White",
          size: "M",
          stock: 3,
          additionalPrice: 0,
          images: ["https://cdn.virasatclub.com/legacy-m.jpg"],
          isAvailable: true,
          warehouseLocation: "RACK-A1-SECRET",
          reorderThreshold: 5,
        },
      ],
    });
    createdProductIds.push(legacyProduct._id);

    // Product in inactive category (must be excluded)
    const hiddenProduct = await Product.create({
      name: `Hidden Cat Jacket ${runId}`,
      slug: `${slugPrefix}-hidden-cat`,
      description: "<p>Should not appear in feed</p>",
      images: ["https://cdn.virasatclub.com/hidden.jpg"],
      categoryId: inactiveCat._id,
      basePrice: 899,
      status: ProductStatus.ACTIVE,
      variants: [{ sku: `${slugPrefix.toUpperCase()}-HID-M`, stock: 5 }],
    });
    createdProductIds.push(hiddenProduct._id);

    // Draft product (must be excluded)
    const draftProduct = await Product.create({
      name: `Draft Jacket ${runId}`,
      slug: `${slugPrefix}-draft`,
      description: "<p>Draft item</p>",
      images: ["https://cdn.virasatclub.com/draft.jpg"],
      categoryId: activeCat._id,
      basePrice: 899,
      status: ProductStatus.DRAFT,
      variants: [{ sku: `${slugPrefix.toUpperCase()}-DRF-M`, stock: 5 }],
    });
    createdProductIds.push(draftProduct._id);

    invalidateCatalogCache();
    const m1 = mockRes();
    await getMerchantFeedData({ query: { page: "1", limit: "200" } } as unknown as Request, m1.res, (err) => {
      if (err) throw err;
    });
    const r1 = m1.getResult();
    assert.strictEqual(r1.statusCode, 200);
    assert.strictEqual(r1.body.success, true);

    const items: any[] = r1.body.data.items;
    const foundLegacy = items.find((p) => p.slug === `${slugPrefix}-legacy-jacket`);
    assert.ok(foundLegacy, "Legacy product without new SEO fields must appear in merchant feed");
    assert.strictEqual(foundLegacy.variants[0].warehouseLocation, undefined, "warehouseLocation must not be exposed");
    assert.strictEqual(foundLegacy.variants[0].reorderThreshold, undefined, "reorderThreshold must not be exposed");
    assert.strictEqual(
      items.some((p) => p.slug === `${slugPrefix}-hidden-cat`),
      false,
      "Product in inactive category must be excluded"
    );
    assert.strictEqual(
      items.some((p) => p.slug === `${slugPrefix}-draft`),
      false,
      "Draft product must be excluded"
    );
    assert.ok(typeof r1.body.data.shipping?.freeShippingThreshold === "number");
    console.log("   ✔ Legacy compatibility, exclusion rules, and projection security passed");

    console.log("3. Testing pagination completeness across >100 products...");
    const bulkDocs = Array.from({ length: 105 }, (_, idx) => ({
      name: `Paginated Jacket ${idx + 1} ${runId}`,
      slug: `${slugPrefix}-bulk-${String(idx + 1).padStart(3, "0")}`,
      description: "<p>Paginated test garment</p>",
      images: ["https://cdn.virasatclub.com/bulk.jpg"],
      categoryId: activeCat._id,
      basePrice: 1000 + idx,
      status: ProductStatus.ACTIVE,
      variants: [{ sku: `${slugPrefix.toUpperCase()}-BLK-${idx + 1}`, color: "Black", size: "L", stock: 2 }],
    }));
    const insertedBulk = await Product.insertMany(bulkDocs);
    createdProductIds.push(...insertedBulk.map((d) => d._id));

    invalidateCatalogCache();
    const collectedSlugs = new Set<string>();
    let page = 1;
    let hasNext = true;
    while (hasNext && page <= 10) {
      const mPage = mockRes();
      await getMerchantFeedData(
        { query: { page: String(page), limit: "50" } } as unknown as Request,
        mPage.res,
        (err) => {
          if (err) throw err;
        }
      );
      const pageRes = mPage.getResult();
      assert.strictEqual(pageRes.statusCode, 200);
      for (const item of pageRes.body.data.items) {
        if (item.slug.startsWith(`${slugPrefix}-bulk-`)) {
          assert.strictEqual(collectedSlugs.has(item.slug), false, `Duplicate slug across pages: ${item.slug}`);
          collectedSlugs.add(item.slug);
        }
      }
      hasNext = Boolean(pageRes.body.data.hasNext);
      page++;
    }
    assert.strictEqual(collectedSlugs.size, 105, "All 105 paginated products must be retrieved without duplicates");
    console.log("   ✔ >100 product pagination completeness & uniqueness passed");
  } finally {
    if (createdProductIds.length > 0) {
      await Product.deleteMany({ _id: { $in: createdProductIds } });
    }
    if (createdCategoryIds.length > 0) {
      await Category.deleteMany({ _id: { $in: createdCategoryIds } });
    }
    invalidateCatalogCache();
    await mongoose.disconnect();
  }
}

runTests()
  .then(() => {
    console.log("All SEO & Merchant Feed integration tests passed.");
    process.exit(0);
  })
  .catch((err) => {
    console.error("SEO & Merchant Feed integration test failed:", err);
    process.exit(1);
  });
