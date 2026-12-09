/**
 * Read-Only Merchant Center & SEO Catalogue Readiness Audit Script
 *
 * Safe to run against any MongoDB environment (including production):
 * - Performs ZERO writes, updates, deletes, or migrations.
 * - Exposes ZERO customer data, credentials, or internal costs.
 * - Reports aggregate product/variant readiness, missing attributes,
 *   invalid GTINs, duplicate SKUs, and pricing/image inconsistencies.
 *
 * Usage:
 *   npm run build && node dist/scripts/auditMerchantReadiness.js
 */

import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import { Product, ProductStatus } from "../models/Product";
import { Category, CategoryStatus } from "../models/Category";
import { isValidGtin } from "../utils/catalogValidation";

async function runAudit() {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error("Error: MONGO_URI is not configured.");
    process.exit(1);
  }

  await mongoose.connect(uri);

  try {
    const activeCategories = await Category.find({ status: CategoryStatus.ACTIVE })
      .select("_id name slug googleProductCategory defaultGender defaultAgeGroup")
      .lean();
    const activeCategoryMap = new Map(activeCategories.map((c) => [c._id.toString(), c]));

    const products = await Product.find({ status: ProductStatus.ACTIVE })
      .select(
        "name slug description images categoryId basePrice mrp discount fabric material gender ageGroup brand googleProductCategory aiGeneratedImages variants"
      )
      .lean();

    let totalProducts = 0;
    let readyProducts = 0;
    let totalVariants = 0;
    let readyVariants = 0;
    let inStockVariants = 0;
    let outOfStockVariants = 0;
    let legacyProductsMissingNewFields = 0;
    let productsWithAiFlag = 0;

    const issues: Array<{ slug: string; name: string; problems: string[] }> = [];
    const seenSkus = new Map<string, string>();
    const duplicateSkus: string[] = [];

    for (const p of products) {
      if (p.slug === "testing-product" || p.slug.startsWith("test-")) continue;
      totalProducts++;

      const cat = p.categoryId ? activeCategoryMap.get(p.categoryId.toString()) : undefined;
      const productProblems: string[] = [];

      if (!cat) {
        productProblems.push("Category is missing or inactive (excluded from feed)");
      }
      if (!p.description || p.description.replace(/<[^>]*>/g, "").trim().length < 10) {
        productProblems.push("Missing or too-short description");
      }
      if (!Array.isArray(p.images) || p.images.length === 0) {
        productProblems.push("No product-level images");
      }
      if (!p.fabric && !p.material) {
        productProblems.push("Missing fabric/material");
      }
      if (!p.gender && !cat?.defaultGender) {
        productProblems.push("Missing gender (and no category defaultGender)");
      }
      if (!p.ageGroup && !cat?.defaultAgeGroup) {
        legacyProductsMissingNewFields++;
      }
      if (p.aiGeneratedImages) {
        productsWithAiFlag++;
      }

      const variants = Array.isArray(p.variants) ? p.variants : [];
      if (variants.length === 0) {
        productProblems.push("No variants defined");
      }

      let productHasAllVariantsReady = variants.length > 0 && productProblems.length === 0;

      for (const v of variants) {
        totalVariants++;
        const variantProblems: string[] = [];
        const sku = (v.sku || "").trim();

        if (!sku) {
          variantProblems.push("Missing SKU");
        } else if (seenSkus.has(sku)) {
          duplicateSkus.push(`${sku} (${p.slug} & ${seenSkus.get(sku)})`);
          variantProblems.push(`Duplicate SKU: ${sku}`);
        } else {
          seenSkus.set(sku, p.slug);
        }

        if (!v.color?.trim()) variantProblems.push(`SKU ${sku || "?"}: missing color`);
        if (!v.size?.trim()) variantProblems.push(`SKU ${sku || "?"}: missing size`);

        const hasImage =
          (Array.isArray(v.images) && v.images.length > 0) ||
          (Array.isArray(p.images) && p.images.length > 0);
        if (!hasImage) variantProblems.push(`SKU ${sku || "?"}: missing image`);

        if (v.gtin && !isValidGtin(v.gtin)) {
          variantProblems.push(`SKU ${sku || "?"}: invalid GTIN check digit (${v.gtin})`);
        }

        const effectivePrice = Math.round(
          (Number(p.basePrice || 0) + Number(v.additionalPrice || 0)) *
            (1 - Math.min(100, Math.max(0, Number(p.discount || 0))) / 100)
        );
        if (effectivePrice <= 0) {
          variantProblems.push(`SKU ${sku || "?"}: non-positive selling price`);
        }

        const isAvailable = v.isAvailable !== false && (v.stock === undefined || v.stock > 0);
        if (isAvailable) inStockVariants++;
        else outOfStockVariants++;

        if (variantProblems.length === 0 && productProblems.length === 0) {
          readyVariants++;
        } else {
          productHasAllVariantsReady = false;
          productProblems.push(...variantProblems);
        }
      }

      if (productHasAllVariantsReady) {
        readyProducts++;
      } else {
        issues.push({
          slug: p.slug,
          name: p.name,
          problems: Array.from(new Set(productProblems)),
        });
      }
    }

    console.log("=== Virasat Club Read-Only Merchant Readiness Audit ===");
    console.log(`Active Products Audited:        ${totalProducts}`);
    console.log(`Merchant-Ready Products:        ${readyProducts} / ${totalProducts}`);
    console.log(`Total Variants Audited:         ${totalVariants}`);
    console.log(`Merchant-Ready Variants:        ${readyVariants} / ${totalVariants}`);
    console.log(`In-Stock / Out-of-Stock:        ${inStockVariants} / ${outOfStockVariants}`);
    console.log(`Legacy Products (no ageGroup):  ${legacyProductsMissingNewFields}`);
    console.log(`AI Imagery Flagged Products:    ${productsWithAiFlag}`);
    console.log(`Duplicate SKUs Found:           ${duplicateSkus.length}`);

    if (issues.length > 0) {
      console.log("\nProducts Needing Attention:");
      for (const item of issues.slice(0, 50)) {
        console.log(`- [${item.slug}] ${item.name}: ${item.problems.join("; ")}`);
      }
      if (issues.length > 50) {
        console.log(`... and ${issues.length - 50} more.`);
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

runAudit()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Audit failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
