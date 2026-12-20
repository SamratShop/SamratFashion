import { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { Category } from "../models/Category";
import { Theme } from "../models/Theme";
import { IProduct, Product, ProductStatus } from "../models/Product";
import { Order } from "../models/Order";
import { BulkOrderRequest } from "../models/BulkOrderRequest";
import { Cart } from "../models/Cart";
import { Wishlist } from "../models/Wishlist";
import { CustomPrintCatalogItem } from "../models/CustomPrintCatalogItem";
import { Campaign } from "../models/Campaign";
import { Coupon } from "../models/Coupon";
import { InventoryTransaction } from "../models/InventoryTransaction";
import { AuditLog } from "../models/AuditLog";
import { AppError } from "../utils/AppError";
import { ImageService } from "../services/image/ImageService";
import {
  createCategorySchema, updateCategorySchema, categoryStatusSchema,
  createThemeSchema, updateThemeSchema, themeStatusSchema,
  createProductSchema, updateProductSchema, productStatusSchema,
  inventoryAdjustmentSchema
} from "../utils/catalogValidation";
import { invalidateCatalogCache } from "./catalogController";
import { findDuplicateSkus, isDuplicateSkuError, normalizeSku, normalizeVariantSkus } from "../utils/skuFormat";
import { canUserChangePrices, logDeniedPermission } from "../middleware/rbac";

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

function isStandaloneTransactionUnsupported(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return message.includes("Transaction numbers are only allowed on a replica set member or mongos");
}

/**
 * Restores `isAvailable = true` for in-stock variants when an ARCHIVED product is
 * re-activated via either `updateProduct` or `updateProductStatus`.
 * Counteracts `deleteProduct`'s auto-archive which sets `isAvailable = false` on all variants.
 */
function restoreArchivedVariantsIfAllDisabled<T extends { stock?: number; isAvailable?: boolean }>(
  variants?: T[]
): boolean {
  if (!Array.isArray(variants) || variants.length === 0) return false;
  if (variants.some((v) => v.isAvailable)) return false;
  let changed = false;
  for (const v of variants) {
    if ((v.stock ?? 0) > 0) {
      v.isAvailable = true;
      changed = true;
    }
  }
  return changed;
}

const REVALIDATE_TIMEOUT_MS = 5000;
const DEFAULT_FRONTEND_URL = "https://virasatclub.com";

/**
 * Best-effort, fire-and-forget on-demand ISR revalidation trigger for the storefront PDP and /shop listing.
 * Never throws or blocks the admin product mutation response.
 */
export async function triggerFrontendRevalidation(slug?: string): Promise<void> {
  const cleanSlug = typeof slug === "string" ? slug.trim() : "";
  if (!cleanSlug) return;

  const secret = process.env.FRONTEND_REVALIDATE_SECRET?.trim();
  if (!secret) {
    console.warn("[Revalidate] Skipping frontend revalidation: FRONTEND_REVALIDATE_SECRET is not set.");
    return;
  }

  const baseUrl = (process.env.FRONTEND_URL?.trim() || DEFAULT_FRONTEND_URL).replace(/\/+$/, "");
  const endpoint = `${baseUrl}/api/revalidate`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REVALIDATE_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ slug: cleanSlug }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const bodySnippet = await response.text().catch(() => "");
      console.error(
        `[Revalidate] Frontend revalidation failed for slug "${cleanSlug}": HTTP ${response.status} ${bodySnippet.slice(0, 200)}`
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Revalidate] Frontend revalidation error for slug "${cleanSlug}": ${message}`);
  } finally {
    clearTimeout(timeout);
  }
}

// Helpers
const normalizeString = (str?: string) => str ? str.trim().toLowerCase() : "";

const buildFieldDiff = (
  before: Record<string, any>,
  after: Record<string, any>,
  fields: string[]
): Record<string, { before: unknown; after: unknown }> => {
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const field of fields) {
    const prevVal = before?.[field];
    const nextVal = after?.[field];
    const prevStr = JSON.stringify(prevVal ?? null);
    const nextStr = JSON.stringify(nextVal ?? null);
    if (prevStr !== nextStr) {
      changes[field] = { before: prevVal ?? null, after: nextVal ?? null };
    }
  }
  return changes;
};

const checkVariantUniqueness = (variants: any[]) => {
  const seen = new Set();
  for (const v of variants) {
    const key = `${normalizeString(v.size)}-${normalizeString(v.color)}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
};

const checkSkuUniqueness = async (variants: any[], productIdToExclude?: string): Promise<string[]> => {
  const skus = Array.from(new Set(variants.map((v) => normalizeSku(v.sku)).filter(Boolean)));
  if (skus.length === 0) return [];

  const query: any = { "variants.sku": { $in: skus } };
  if (productIdToExclude) query._id = { $ne: productIdToExclude };

  // Case-insensitive so legacy lower-case codes still block a re-use even
  // before the document is next saved (which would normalise it).
  const clashes = await Product.find(query)
    .collation({ locale: "en", strength: 2 })
    .select("variants.sku")
    .lean();
  const conflicting = new Set<string>();
  for (const product of clashes) {
    for (const variant of product.variants || []) {
      const sku = normalizeSku(variant.sku);
      if (skus.includes(sku)) conflicting.add(sku);
    }
  }
  return Array.from(conflicting);
};

const duplicateSkuError = (skus: string[]) =>
  new AppError(
    `These SKUs are already assigned to another product variant: ${skus.join(", ")}`,
    409,
    "DUPLICATE_SKU"
  );

// --- Category Admin ---
export const createCategory = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = createCategorySchema.parse(req.body);
    
    if (data.parentCategory) {
      const parent = await Category.findById(data.parentCategory);
      if (!parent) return next(new AppError("Parent category not found", 400));
      if (parent.parentCategory) {
        return next(new AppError("Cannot nest categories beyond 2 levels. Only root categories can be parents.", 400));
      }
    }

    const existing = await Category.findOne({ slug: data.slug });
    if (existing) return next(new AppError("Category slug already exists", 409, "DUPLICATE_SLUG"));

    const category = await Category.create(data as any);
    
    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_CATEGORY_CREATED",
      entityType: "CATEGORY",
      entityId: (category as any)._id,
      metadata: { slug: (category as any).slug }
    });
    invalidateCatalogCache();

    res.status(201).json({ success: true, data: category });
  } catch (error) { next(error); }
};

export const updateCategory = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = updateCategorySchema.parse(req.body);
    
    if (data.parentCategory === req.params.id) {
      return next(new AppError("Category cannot be its own parent", 400));
    }
    
    if (data.parentCategory) {
      const parent = await Category.findById(data.parentCategory);
      if (!parent) return next(new AppError("Parent category not found", 400));
      if (parent.parentCategory) {
        return next(new AppError("Cannot nest categories beyond 2 levels. Only root categories can be parents.", 400));
      }
      const hasChildren = await Category.countDocuments({ parentCategory: req.params.id });
      if (hasChildren > 0) {
        return next(new AppError("This category has subcategories and cannot be assigned a parent (maximum 2 levels).", 400));
      }
    }

    if (data.slug) {
      const existing = await Category.findOne({ slug: data.slug, _id: { $ne: req.params.id } });
      if (existing) return next(new AppError("Category slug already exists", 409, "DUPLICATE_SLUG"));
    }
    const existingCategory = await Category.findById(req.params.id);
    if (!existingCategory) return next(new AppError("Category not found", 404, "NOT_FOUND"));

    if (data.image && existingCategory.image && existingCategory.image !== data.image) {
      await ImageService.deleteAssetByUrl(existingCategory.image);
    }

    
    const category = await Category.findByIdAndUpdate(req.params.id, data, { returnDocument: 'after' });
    if (!category) return next(new AppError("Category not found", 404, "NOT_FOUND"));

    const categoryChanges = buildFieldDiff(
      existingCategory.toObject ? existingCategory.toObject() : existingCategory,
      category.toObject ? category.toObject() : category,
      ["name", "slug", "status", "displayOrder", "parentCategory", "description"]
    );

    const changedCategoryFields = Object.keys(categoryChanges);
    if (changedCategoryFields.length > 0) {
      await AuditLog.create({
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: "ADMIN_CATEGORY_UPDATED",
        entityType: "CATEGORY",
        entityId: category._id,
        metadata: {
          name: category.name,
          slug: category.slug,
          changedFields: changedCategoryFields,
          changes: categoryChanges,
        },
      });
    }
    invalidateCatalogCache();

    res.status(200).json({ success: true, data: category });
  } catch (error) { next(error); }
};

export const updateCategoryStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { status } = categoryStatusSchema.parse(req.body);
    const category = await Category.findById(req.params.id);
    if (!category) return next(new AppError("Category not found", 404, "NOT_FOUND"));
    const prevStatus = category.status;
    category.status = status;
    await category.save();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_CATEGORY_STATUS_CHANGED",
      entityType: "CATEGORY",
      entityId: category._id,
      metadata: { previousStatus: prevStatus, newStatus: status }
    });
    invalidateCatalogCache();

    res.status(200).json({ success: true, data: category });
  } catch (error) { next(error); }
};

export const getAdminCategories = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const categories = await Category.find()
      .populate("parentCategory", "name slug status")
      .sort({ displayOrder: 1, createdAt: -1 });

    const productCounts = await Product.aggregate([
      { $match: { status: "ACTIVE" } },
      { $group: { _id: "$categoryId", count: { $sum: 1 } } }
    ]);

    const countMap = new Map(productCounts.map(item => [item._id?.toString(), item.count]));

    const categoriesWithCounts = categories.map(cat => ({
      ...cat.toObject(),
      productCount: countMap.get(cat._id.toString()) || 0
    }));

    res.status(200).json({ success: true, data: categoriesWithCounts });
  } catch (error) { next(error); }
};

export const getAdminCategoryById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const category = await Category.findById(req.params.id);
    if (!category) return next(new AppError("Category not found", 404, "NOT_FOUND"));
    res.status(200).json({ success: true, data: category });
  } catch (error) { next(error); }
};
export const deleteCategory = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = typeof req.params.id === "string" ? req.params.id : Array.isArray(req.params.id) ? req.params.id[0] : "";
    const productCount = await Product.countDocuments({ categoryId: id });
    if (productCount > 0) {
      return next(new AppError(`Cannot delete category: ${productCount} product(s) are assigned to it. Reassign or remove products first.`, 400));
    }

    const childCount = await Category.countDocuments({ parentCategory: id });
    if (childCount > 0) {
      return next(new AppError(`Cannot delete category: ${childCount} subcategory(ies) belong to it. Reassign subcategories first.`, 400));
    }

    const customItemCount = await CustomPrintCatalogItem.countDocuments({ categoryId: id });
    if (customItemCount > 0) {
      return next(new AppError(`Cannot delete category: ${customItemCount} custom print catalog item(s) reference it. Reassign or remove items first.`, 400));
    }

    const objectId = new mongoose.Types.ObjectId(id);
    const campaignCount = await Campaign.countDocuments({ categoryIds: { $in: [objectId] } } as never);
    if (campaignCount > 0) {
      return next(new AppError(`Cannot delete category: ${campaignCount} active marketing campaign(s) reference it. Reassign campaigns first.`, 400));
    }

    const couponCount = await Coupon.countDocuments({ applicableCategoryIds: { $in: [objectId] } } as never);
    if (couponCount > 0) {
      return next(new AppError(`Cannot delete category: ${couponCount} coupon(s) reference it. Reassign coupons first.`, 400));
    }
    const category = await Category.findByIdAndDelete(id);
    if (!category) return next(new AppError("Category not found", 404, "NOT_FOUND"));
    if (category.image) {
      await ImageService.deleteAssetByUrl(category.image);
    }


    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_CATEGORY_DELETED",
      entityType: "CATEGORY",
      entityId: category._id,
      metadata: { name: category.name, slug: category.slug }
    });
    invalidateCatalogCache();

    res.status(200).json({ success: true, message: "Category deleted successfully" });
  } catch (error) { next(error); }
};


// --- Theme Admin ---
export const createTheme = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = createThemeSchema.parse(req.body);
    const existing = await Theme.findOne({ slug: data.slug });
    if (existing) return next(new AppError("Theme slug already exists", 409, "DUPLICATE_SLUG"));

    const theme = await Theme.create(data);

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_THEME_CREATED",
      entityType: "THEME",
      entityId: theme._id,
      metadata: {
        name: theme.name,
        slug: theme.slug,
        status: theme.status,
      },
    });
    invalidateCatalogCache();

    res.status(201).json({ success: true, data: theme });
  } catch (error) { next(error); }
};

export const updateTheme = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = updateThemeSchema.parse(req.body);
    if (data.slug) {
      const existing = await Theme.findOne({ slug: data.slug, _id: { $ne: req.params.id } });
      if (existing) return next(new AppError("Theme slug already exists", 409, "DUPLICATE_SLUG"));
    }
    const existingTheme = await Theme.findById(req.params.id);
    if (!existingTheme) return next(new AppError("Theme not found", 404, "NOT_FOUND"));

    const themeImagesToDelete: string[] = [];
    if (data.heroImage && existingTheme.heroImage && existingTheme.heroImage !== data.heroImage) {
      themeImagesToDelete.push(existingTheme.heroImage);
    }
    if (data.thumbnail && existingTheme.thumbnail && existingTheme.thumbnail !== data.thumbnail) {
      themeImagesToDelete.push(existingTheme.thumbnail);
    }
    if (themeImagesToDelete.length > 0) {
      await ImageService.deleteAssetsByUrls(themeImagesToDelete);
    }

    const theme = await Theme.findByIdAndUpdate(req.params.id, data, { returnDocument: 'after' });
    if (!theme) return next(new AppError("Theme not found", 404, "NOT_FOUND"));

    const themeChanges = buildFieldDiff(
      existingTheme.toObject ? existingTheme.toObject() : existingTheme,
      theme.toObject ? theme.toObject() : theme,
      ["name", "slug", "status", "description"]
    );

    const changedThemeFields = Object.keys(themeChanges);
    if (changedThemeFields.length > 0) {
      await AuditLog.create({
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: "ADMIN_THEME_UPDATED",
        entityType: "THEME",
        entityId: theme._id,
        metadata: {
          name: theme.name,
          slug: theme.slug,
          changedFields: changedThemeFields,
          changes: themeChanges,
        },
      });
    }
    invalidateCatalogCache();

    res.status(200).json({ success: true, data: theme });
  } catch (error) { next(error); }
};

export const updateThemeStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { status } = themeStatusSchema.parse(req.body);
    const theme = await Theme.findById(req.params.id);
    if (!theme) return next(new AppError("Theme not found", 404, "NOT_FOUND"));

    const prevStatus = theme.status;
    theme.status = status;
    await theme.save();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_THEME_STATUS_CHANGED",
      entityType: "THEME",
      entityId: theme._id,
      metadata: { previousStatus: prevStatus, newStatus: status }
    });

    invalidateCatalogCache();
    void triggerFrontendRevalidation(theme.slug);
    res.status(200).json({ success: true, data: theme });
  } catch (error) { next(error); }
};

export const getAdminThemes = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const themes = await Theme.find().sort({ displayOrder: 1, createdAt: -1 });
    res.status(200).json({ success: true, data: themes });
  } catch (error) { next(error); }
};

export const getAdminThemeById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const theme = await Theme.findById(req.params.id);
    if (!theme) return next(new AppError("Theme not found", 404, "NOT_FOUND"));
    res.status(200).json({ success: true, data: theme });
  } catch (error) { next(error); }
};

// --- Product Admin ---
export const createProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.user) {
      const allowedToSetPrice = await canUserChangePrices(req.user);
      if (!allowedToSetPrice) {
        await logDeniedPermission(req, "products", "User lacks canChangePrices permission to create product prices");
        return next(new AppError("You do not have permission to change product prices", 403, "FORBIDDEN"));
      }
    }
    const data = createProductSchema.parse(req.body);
    const existing = await Product.findOne({ slug: data.slug });
    if (existing) return next(new AppError("Product slug already exists", 409, "DUPLICATE_SLUG"));

    if (data.categoryId) {
      const categoryId = data.categoryId as string;
      if (!mongoose.Types.ObjectId.isValid(categoryId)) {
        return next(new AppError("Invalid categoryId", 400, "INVALID_CATEGORY"));
      }
      const categoryDoc = await Category.findById(categoryId);
      if (!categoryDoc) return next(new AppError("Invalid categoryId: category does not exist", 400, "INVALID_CATEGORY"));
      if (categoryDoc.status !== "ACTIVE") {
        return next(new AppError("Cannot assign new product to an inactive category. Please activate the category first.", 400, "INACTIVE_CATEGORY"));
      }
    }
    if (!checkVariantUniqueness(data.variants)) {
      return next(new AppError("Duplicate variant combinations (size + color) are not allowed", 400));
    }

    data.variants = normalizeVariantSkus(data.variants);

    const duplicateSkus = findDuplicateSkus(data.variants);
    if (duplicateSkus.length > 0) {
      return next(
        new AppError(
          `SKU must be unique per variant. Duplicated inside this product: ${duplicateSkus.join(", ")}`,
          400,
          "DUPLICATE_SKU"
        )
      );
    }

    const skuConflicts = await checkSkuUniqueness(data.variants);
    if (skuConflicts.length > 0) return next(duplicateSkuError(skuConflicts));

    let product;
    try {
      product = await Product.create(data as any);
    } catch (error) {
      if (isDuplicateSkuError(error)) {
        return next(
          new AppError("That SKU is already assigned to another product variant.", 409, "DUPLICATE_SKU")
        );
      }
      throw error;
    }

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_PRODUCT_CREATED",
      entityType: "PRODUCT",
      entityId: (product as any)._id,
      metadata: {
        name: (product as any).name,
        slug: (product as any).slug,
        basePrice: (product as any).basePrice,
        status: (product as any).status,
        variantCount: Array.isArray((product as any).variants) ? (product as any).variants.length : 0,
      },
    });
    invalidateCatalogCache();
    void triggerFrontendRevalidation((product as any).slug);

    res.status(201).json({ success: true, data: product });
  } catch (error) { next(error); }
};

export const updateProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = updateProductSchema.parse(req.body);
    
    if (data.slug) {
      const existing = await Product.findOne({ slug: data.slug, _id: { $ne: req.params.id } });
      if (existing) return next(new AppError("Product slug already exists", 409, "DUPLICATE_SLUG"));
    }

    if (data.variants) {
      if (!checkVariantUniqueness(data.variants)) {
        return next(new AppError("Duplicate variant combinations (size + color) are not allowed", 400));
      }

      data.variants = normalizeVariantSkus(data.variants);

      const duplicateSkus = findDuplicateSkus(data.variants);
      if (duplicateSkus.length > 0) {
        return next(
          new AppError(
            `SKU must be unique per variant. Duplicated inside this product: ${duplicateSkus.join(", ")}`,
            400,
            "DUPLICATE_SKU"
          )
        );
      }

      const skuConflicts = await checkSkuUniqueness(data.variants, req.params.id as string);
      if (skuConflicts.length > 0) return next(duplicateSkuError(skuConflicts));
    }

    const existingProduct = await Product.findById(req.params.id);
    if (!existingProduct) return next(new AppError("Product not found", 404, "NOT_FOUND"));

    // Invalidate previous accuracy verification if product or variant image sets changed without explicit re-verification
    const prevImgSet = new Set<string>([
      ...(existingProduct.images || []),
      ...(existingProduct.variants || []).flatMap((v: any) => v.images || []),
    ]);
    const nextImgSet = new Set<string>([
      ...(data.images ?? existingProduct.images ?? []),
      ...(data.variants ?? existingProduct.variants ?? []).flatMap((v: any) => v.images || []),
    ]);
    const hasNewOrReplacedImage = [...nextImgSet].some((u) => !prevImgSet.has(u));
    const confirmFresh = Boolean((data as any).confirmFreshAccuracyVerification);
    delete (data as any).confirmFreshAccuracyVerification;
    if (hasNewOrReplacedImage && !confirmFresh) {
      data.productAccuracyVerified = false;
    }

    // Check if basePrice, mrp, discount, freeDelivery, or any variant additionalPrice is being changed without canChangePrices permission
    const isBasePriceChanged =
      data.basePrice !== undefined && Number(data.basePrice) !== Number(existingProduct.basePrice);
    const isMrpChanged =
      data.mrp !== undefined && Number(data.mrp) !== Number(existingProduct.mrp);
    const isDiscountChanged =
      data.discount !== undefined && Number(data.discount) !== Number(existingProduct.discount || 0);
    const isFreeDeliveryChanged =
      data.freeDelivery !== undefined && Boolean(data.freeDelivery) !== Boolean(existingProduct.freeDelivery);

    let isVariantPriceChanged = false;
    if (Array.isArray(data.variants)) {
      const existingById = new Map(
        (existingProduct.variants || [])
          .filter((v: any) => v._id)
          .map((v: any) => [v._id.toString(), v])
      );
      const existingBySku = new Map(
        (existingProduct.variants || [])
          .filter((v: any) => v.sku)
          .map((v: any) => [String(v.sku).trim().toUpperCase(), v])
      );
      for (const incoming of data.variants as any[]) {
        const matched =
          (incoming._id && existingById.get(String(incoming._id))) ||
          (incoming.sku && existingBySku.get(String(incoming.sku).trim().toUpperCase()));
        const prevPrice = matched ? Number(matched.additionalPrice || 0) : 0;
        const nextPrice = Number(incoming.additionalPrice || 0);
        if (nextPrice !== prevPrice) {
          isVariantPriceChanged = true;
        }
        if (matched) {
          // Preserve live DB stock for existing variants (race-proof against concurrent sales; Inventory owns stock)
          incoming.stock = Number(matched.stock || 0);
        } else {
          const parsedNewStock = Number(incoming.stock ?? 0);
          if (!Number.isFinite(parsedNewStock) || parsedNewStock < 0) {
            return next(new AppError("New variant stock must be a non-negative number.", 400, "INVALID_STOCK"));
          }
          incoming.stock = Math.floor(parsedNewStock);
        }
      }
    }

    if (isBasePriceChanged || isMrpChanged || isDiscountChanged || isFreeDeliveryChanged || isVariantPriceChanged) {
      if (req.user) {
        const allowedToChange = await canUserChangePrices(req.user);
        if (!allowedToChange) {
          await logDeniedPermission(
            req,
            "products",
            "User lacks canChangePrices permission to modify product or variant prices"
          );
          return next(
            new AppError("You do not have permission to change product prices", 403, "FORBIDDEN")
          );
        }
      }
    }

    const oldImages = new Set([
      ...(existingProduct.images || []),
      ...(existingProduct.variants?.flatMap((v) => v.images || []) || []),
    ]);

    // If re-activating an ARCHIVED product via full edit, restore variant availability
    // when all variants were disabled by auto-archive.
    if (
      existingProduct.status === ProductStatus.ARCHIVED &&
      data.status === ProductStatus.ACTIVE
    ) {
      if (Array.isArray(data.variants)) {
        restoreArchivedVariantsIfAllDisabled(data.variants);
      } else if (Array.isArray(existingProduct.variants)) {
        const clonedVariants = existingProduct.variants.map((v: any) =>
          typeof v.toObject === "function" ? v.toObject() : { ...v }
        );
        if (restoreArchivedVariantsIfAllDisabled(clonedVariants)) {
          (data as any).variants = clonedVariants;
        }
      }
    }

    const product = await Product.findByIdAndUpdate(req.params.id, data, { returnDocument: 'after' })
      .catch((error) => {
        if (isDuplicateSkuError(error)) {
          throw new AppError("That SKU is already assigned to another product variant.", 409, "DUPLICATE_SKU");
        }
        throw error;
      });
    if (!product) return next(new AppError("Product not found", 404, "NOT_FOUND"));

    // If images were modified, delete any removed assets from Cloudinary
    if (data.images !== undefined || data.variants !== undefined) {
      const newImages = new Set([
        ...(product.images || []),
        ...(product.variants?.flatMap((v) => v.images || []) || []),
      ]);
      const removedImages = Array.from(oldImages).filter((img) => !newImages.has(img));
      if (removedImages.length > 0) {
        await ImageService.deleteAssetsByUrls(removedImages);
      }
    }

    const prevObj = existingProduct.toObject ? existingProduct.toObject() : existingProduct;
    const nextObj = product.toObject ? product.toObject() : product;
    const productChanges = buildFieldDiff(prevObj, nextObj, [
      "name",
      "slug",
      "basePrice",
      "mrp",
      "status",
      "categoryId",
      "isFeatured",
      "isNewArrival",
      "isBestSeller",
      "freeDelivery",
      "fabric",
      "gsm",
      "fit",
      "gender",
    ]);
    const prevVariantCount = Array.isArray(prevObj.variants) ? prevObj.variants.length : 0;
    const nextVariantCount = Array.isArray(nextObj.variants) ? nextObj.variants.length : 0;
    const prevTotalStock = Array.isArray(prevObj.variants)
      ? prevObj.variants.reduce((sum: number, v: any) => sum + (Number(v.stock) || 0), 0)
      : 0;
    const nextTotalStock = Array.isArray(nextObj.variants)
      ? nextObj.variants.reduce((sum: number, v: any) => sum + (Number(v.stock) || 0), 0)
      : 0;
    if (prevVariantCount !== nextVariantCount) {
      productChanges.variantCount = { before: prevVariantCount, after: nextVariantCount };
    }
    if (prevTotalStock !== nextTotalStock) {
      productChanges.totalStock = { before: prevTotalStock, after: nextTotalStock };
    }

    const changedProductFields = Object.keys(productChanges);
    if (changedProductFields.length > 0) {
      await AuditLog.create({
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: "ADMIN_PRODUCT_UPDATED",
        entityType: "PRODUCT",
        entityId: product._id,
        metadata: {
          name: product.name,
          slug: product.slug,
          changedFields: changedProductFields,
          changes: productChanges,
        },
      });
    }
    invalidateCatalogCache();
    void triggerFrontendRevalidation(product.slug);

    res.status(200).json({ success: true, data: product });
  } catch (error) { next(error); }
};

export const deleteProduct = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = typeof req.params.id === "string" ? req.params.id : Array.isArray(req.params.id) ? req.params.id[0] : "";
    const product = await Product.findById(id);
    if (!product) return next(new AppError("Product not found", 404, "NOT_FOUND"));

    // Block deletion if custom print catalog items reference this product
    const customItemCount = await CustomPrintCatalogItem.countDocuments({ productId: id });
    if (customItemCount > 0) {
      return next(
        new AppError(
          `Cannot delete product: ${customItemCount} custom print catalog item(s) reference it. Reassign or remove catalog items first.`,
          400
        )
      );
    }

    // Check if this product is referenced in any customer orders or bulk orders
    const orderCount = await Order.countDocuments({ "items.productId": id });
    const bulkOrderCount = await BulkOrderRequest.countDocuments({ productId: id });

    if (orderCount > 0 || bulkOrderCount > 0) {
      // Historical orders exist: auto-archive instead of hard deletion to protect customer receipts and order history
      const previousStatus = product.status;
      product.status = ProductStatus.ARCHIVED;
      if (Array.isArray(product.variants)) {
        product.variants.forEach((v) => {
          v.isAvailable = false;
        });
      }
      await product.save();

      await AuditLog.create({
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: "ADMIN_PRODUCT_ARCHIVED",
        entityType: "PRODUCT",
        entityId: product._id,
        metadata: {
          name: product.name,
          slug: product.slug,
          previousStatus,
          orderCount,
          bulkOrderCount,
          reason: `Auto-archived on delete request due to ${orderCount} existing order(s) and ${bulkOrderCount} bulk order(s).`,
        },
      });

      invalidateCatalogCache();
      void triggerFrontendRevalidation(product.slug);

      return res.status(200).json({
        success: true,
        archived: true,
        message: `Product has existing order history (${orderCount} order(s)). It has been safely ARCHIVED instead of permanently deleted to preserve customer order history and receipts.`,
        data: product,
      });
    }

    // Gather all images from root product and all variants
    const allImages = [
      ...(product.images || []),
      ...(product.variants?.flatMap((v) => v.images || []) || []),
    ];

    await Product.findByIdAndDelete(id);

    // Remove all associated assets from Cloudinary / storage
    if (allImages.length > 0) {
      await ImageService.deleteAssetsByUrls(allImages);
    }

    // Clean up cart and wishlist items for this permanently deleted product
    await Promise.all([
      Cart.updateMany({}, { $pull: { items: { productId: id } } }),
      Wishlist.deleteMany({ productId: id }),
    ]);

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_PRODUCT_DELETED",
      entityType: "PRODUCT",
      entityId: product._id,
      metadata: { name: product.name, slug: product.slug, deletedImagesCount: allImages.length }
    });

    invalidateCatalogCache();
    void triggerFrontendRevalidation(product.slug);
    res.status(200).json({
      success: true,
      archived: false,
      message: "Product and associated assets permanently deleted successfully",
    });
  } catch (error) {
    next(error);
  }
};

export const updateProductStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { status } = productStatusSchema.parse(req.body);
    const product = await Product.findById(req.params.id);
    if (!product) return next(new AppError("Product not found", 404, "NOT_FOUND"));

    // Validation for DRAFT -> ACTIVE
    if (status === "ACTIVE" && product.status === "DRAFT") {
      if (!product.name || !product.slug || !product.categoryId) {
        return next(new AppError("Product is missing core details required for activation", 400));
      }
      if (typeof product.basePrice !== 'number' || product.basePrice < 0) {
        return next(new AppError("Product has an invalid base price", 400));
      }
      if (!product.variants || product.variants.length === 0) {
        return next(new AppError("Product must have at least one variant to be active", 400));
      }
      const hasValidVariant = product.variants.some(v => v.sku && v.stock >= 0 && v.isAvailable);
      if (!hasValidVariant) {
        return next(new AppError("Product must have at least one available variant with a valid SKU and stock", 400));
      }
    }

    const prevStatus = product.status;
    product.status = status;

    // When restoring an archived product to ACTIVE, re-enable variants that were
    // bulk-disabled by deleteProduct's auto-archive if none are currently available.
    if (status === ProductStatus.ACTIVE && prevStatus === ProductStatus.ARCHIVED) {
      restoreArchivedVariantsIfAllDisabled(product.variants);
    }

    await product.save();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_PRODUCT_STATUS_CHANGED",
      entityType: "PRODUCT",
      entityId: product._id,
      metadata: { previousStatus: prevStatus, newStatus: status }
    });

    invalidateCatalogCache();
    void triggerFrontendRevalidation(product.slug);
    res.status(200).json({ success: true, data: product });
  } catch (error) { next(error); }
};

export const getAdminProducts = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const skip = (page - 1) * limit;

    const query: any = {};
    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const cleanSearch = req.query.search.trim().slice(0, 64).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(cleanSearch, "i");
      query.$or = [
        { name: { $regex: searchRegex } },
        { slug: { $regex: searchRegex } },
        { "variants.sku": { $regex: searchRegex } }
      ];
    }
    if (typeof req.query.status === "string" && req.query.status.trim()) {
      query.status = req.query.status.trim().toUpperCase();
    }
    if (typeof req.query.category === "string" && req.query.category.trim()) {
      query.categoryId = req.query.category.trim();
    }
    if (typeof req.query.theme === "string" && req.query.theme.trim()) {
      query.themeIds = req.query.theme.trim();
    }
    if (req.query.featured === 'true') query.isFeatured = true;
    if (req.query.newArrival === 'true') query.isNewArrival = true;
    if (req.query.bestSeller === 'true') query.isBestSeller = true;

    const sortField = (req.query.sortField as string) || 'createdAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
    const allowedSortFields = ['createdAt', 'basePrice', 'name', 'status'];
    const finalSortField = allowedSortFields.includes(sortField) ? sortField : 'createdAt';

    const [products, total] = await Promise.all([
      Product.find(query)
        .populate("categoryId", "name slug")
        .sort({ [finalSortField]: sortOrder })
        .skip(skip)
        .limit(limit),
      Product.countDocuments(query)
    ]);

    res.status(200).json({
      success: true,
      data: {
        items: products,
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      }
    });
  } catch (error) { next(error); }
};

export const getAdminProductById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const rawId = typeof req.params.id === "string" ? req.params.id.trim() : "";
    if (!rawId) return next(new AppError("Product identifier is required", 400, "INVALID_ID"));

    const product = mongoose.Types.ObjectId.isValid(rawId)
      ? await Product.findById(rawId).populate("categoryId").populate("themeIds")
      : await Product.findOne({ slug: rawId }).populate("categoryId").populate("themeIds");

    if (!product) return next(new AppError("Product not found", 404, "NOT_FOUND"));

    const payload = product.toObject();
    if (Array.isArray(payload.themeIds)) {
      payload.themeIds = payload.themeIds.filter(Boolean);
    }

    res.status(200).json({ success: true, data: payload });
  } catch (error) { next(error); }
};

// --- Inventory Admin ---
export const adjustInventory = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { productId, variantId } = req.params;
    const { quantity, type, reason } = inventoryAdjustmentSchema.parse(req.body);

    const product = await Product.findById(productId);
    if (!product) return next(new AppError("Product not found", 404, "NOT_FOUND"));

    const variant = product.variants.find(v => v._id?.toString() === variantId);
    if (!variant) return next(new AppError("Variant not found", 404, "NOT_FOUND"));

    const stockFilter = quantity < 0
      ? { _id: productId, "variants._id": variantId, "variants.stock": { $gte: Math.abs(quantity) } }
      : { _id: productId, "variants._id": variantId };
    const stockUpdate = { $inc: { "variants.$.stock": quantity } };
    const ledgerEntry = { productId: product._id, variantId: variant._id!, quantity, type, reason };
    const auditEntry = {
      actorId: new mongoose.Types.ObjectId(req.user!.id),
      actorRole: req.user!.role,
      action: "ADMIN_INVENTORY_ADJUSTED",
      entityType: "PRODUCT",
      entityId: product._id,
    };

    let updatedProduct: IProduct | null = null;
    let usedTransaction = false;
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      updatedProduct = await Product.findOneAndUpdate(stockFilter, stockUpdate, {
        returnDocument: "after",
        session,
      });
      if (!updatedProduct) {
        throw new AppError(
          quantity < 0 ? "Insufficient stock or stock changed during adjustment" : "Error adjusting inventory",
          quantity < 0 ? 409 : 500
        );
      }

      const newStock = updatedProduct.variants.find(v => v._id?.toString() === variantId)!.stock;
      const previousStock = newStock - quantity;
      await InventoryTransaction.create([ledgerEntry], { session });
      await AuditLog.create([{
        ...auditEntry,
        metadata: { variantId, previousStock, adjustment: quantity, newStock, type, reason },
      }], { session });
      await session.commitTransaction();
      usedTransaction = true;
    } catch (error) {
      if (session.inTransaction()) await session.abortTransaction();
      if (!isStandaloneTransactionUnsupported(error)) throw error;
    } finally {
      await session.endSession();
    }

    if (!usedTransaction) {
      updatedProduct = await Product.findOneAndUpdate(stockFilter, stockUpdate, { returnDocument: "after" });
      if (!updatedProduct) {
        throw new AppError(
          quantity < 0 ? "Insufficient stock or stock changed during adjustment" : "Error adjusting inventory",
          quantity < 0 ? 409 : 500
        );
      }
      const newStock = updatedProduct.variants.find(v => v._id?.toString() === variantId)!.stock;
      const previousStock = newStock - quantity;
      let ledgerId: mongoose.Types.ObjectId | undefined;
      let auditId: mongoose.Types.ObjectId | undefined;
      try {
        const [transaction] = await InventoryTransaction.create([ledgerEntry]);
        ledgerId = transaction._id;
        const [audit] = await AuditLog.create([{
          ...auditEntry,
          metadata: { variantId, previousStock, adjustment: quantity, newStock, type, reason },
        }]);
        auditId = audit._id;
      } catch (error) {
        const rollbackFailures: string[] = [];
        if (auditId) {
          try {
            await AuditLog.deleteOne({ _id: auditId });
          } catch {
            rollbackFailures.push("audit record");
          }
        }
        if (ledgerId) {
          try {
            await InventoryTransaction.deleteOne({ _id: ledgerId });
          } catch {
            rollbackFailures.push("inventory ledger record");
          }
        }
        try {
          const rollback = await Product.updateOne(
            { _id: productId, "variants._id": variantId },
            { $inc: { "variants.$.stock": -quantity } }
          );
          if (rollback.modifiedCount !== 1) rollbackFailures.push("stock adjustment");
        } catch {
          rollbackFailures.push("stock adjustment");
        }
        if (rollbackFailures.length > 0) {
          throw new AppError(
            `Inventory adjustment failed and rollback was incomplete (${rollbackFailures.join(", ")}); reconcile this variant.`,
            500,
            "INVENTORY_RECONCILIATION_REQUIRED"
          );
        }
        throw error;
      }
    }

    res.status(200).json({
      success: true,
      message: "Inventory adjusted successfully",
      data: {
        previousStock: updatedProduct!.variants.find(v => v._id?.toString() === variantId)!.stock - quantity,
        newStock: updatedProduct!.variants.find(v => v._id?.toString() === variantId)!.stock,
      }
    });
  } catch (error) { next(error); }
};

export const getInventoryHistory = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const history = await InventoryTransaction.find({ productId: id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    const orderIds = history.map((t) => t.orderId).filter(Boolean);
    const orders = orderIds.length > 0
      ? await Order.find({ _id: { $in: orderIds } } as any).select('_id items.variantId items.selectedSize items.selectedColor items.productName').lean()
      : [];
    const orderMap = new Map(orders.map((o) => [o._id.toString(), o]));

    const enrichedTransactions = history.map((t) => {
      let variantSnapshot: { size?: string; color?: string; name?: string } | null = null;
      if (t.orderId) {
        const ord = orderMap.get(t.orderId.toString());
        const ordItem = ord?.items?.find((i: any) => i.variantId && i.variantId.toString() === t.variantId?.toString());
        if (ordItem) {
          variantSnapshot = {
            size: ordItem.selectedSize,
            color: ordItem.selectedColor,
            name: ordItem.productName,
          };
        }
      }
      return {
        ...t,
        variantSnapshot,
      };
    });

    res.status(200).json({
      success: true,
      data: { transactions: enrichedTransactions }
    });
  } catch (error) { next(error); }
};
