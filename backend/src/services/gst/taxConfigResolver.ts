import { Types } from 'mongoose';
import { Category, ICategory } from '../../models/Category';
import { Product, IProduct, IProductVariant } from '../../models/Product';
import {
  IGstTaxConfig,
  IGstSlabConfig,
  GstClassificationType,
  GstCalculationType,
  TaxConfirmationStatus,
} from '../../models/gstTaxConfigSchema';
import { AppError } from '../../utils/AppError';

export type TaxConfigSourceLevel = 'VARIANT' | 'PRODUCT' | 'SUBCATEGORY' | 'CATEGORY' | 'NONE';

export interface ResolvedTaxConfig {
  isConfigured: boolean;
  isConfirmed: boolean;
  hasConflict: boolean;
  conflictReason?: string;
  sourceLevel: TaxConfigSourceLevel;
  sourceId?: string;
  sourceName?: string;
  hsnCode?: string;
  hsnDescription?: string;
  gstClassification: GstClassificationType;
  calculationType: GstCalculationType;
  fixedGstRate?: number;
  slabRules?: IGstSlabConfig[];
  uqc: string;
  confirmationStatus: TaxConfirmationStatus;
  configVersion: number;
  sourceReference?: string;
  notes?: string;
  effectiveFrom?: Date;
  effectiveTo?: Date | null;
}

/**
 * Picks the effective config fields from a gstTaxConfig, applying any scheduledChange
 * whose effectiveFrom <= asOfDate.
 */
function materializeEffectiveConfig(cfg: IGstTaxConfig | undefined, asOfDate: Date): IGstTaxConfig | null {
  if (!cfg) return null;
  const ts = asOfDate.getTime();
  const plain: IGstTaxConfig = typeof (cfg as any).toObject === 'function' ? (cfg as any).toObject() : cfg;
  let effective: IGstTaxConfig = { ...plain };

  if (Array.isArray(cfg.scheduledChanges) && cfg.scheduledChanges.length > 0) {
    const due = cfg.scheduledChanges
      .filter((sc) => sc.effectiveFrom && new Date(sc.effectiveFrom).getTime() <= ts)
      .sort((a, b) => new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime());
    if (due.length > 0) {
      const latest = due[0];
      effective = {
        ...effective,
        hsnCode: latest.hsnCode ?? effective.hsnCode,
        hsnDescription: latest.hsnDescription ?? effective.hsnDescription,
        gstClassification: latest.gstClassification ?? effective.gstClassification,
        calculationType: latest.calculationType ?? effective.calculationType,
        fixedGstRate: latest.fixedGstRate ?? effective.fixedGstRate,
        slabRules: latest.slabRules ?? effective.slabRules,
        uqc: latest.uqc ?? effective.uqc,
        sourceReference: latest.sourceReference ?? effective.sourceReference,
        notes: latest.notes ?? effective.notes,
        effectiveFrom: latest.effectiveFrom,
      };
    }
  }

  if (effective.effectiveFrom && new Date(effective.effectiveFrom).getTime() > ts) {
    return null;
  }
  if (effective.effectiveTo && new Date(effective.effectiveTo).getTime() < ts) {
    return null;
  }
  return effective;
}

function isUsableOverride(cfg: IGstTaxConfig | null): cfg is IGstTaxConfig {
  if (!cfg) return false;
  if (cfg.inheritanceMode !== 'OVERRIDE') return false;
  return Boolean(cfg.hsnCode || cfg.gstClassification === 'EXEMPT' || cfg.gstClassification === 'NIL_RATED' || cfg.gstClassification === 'NON_GST');
}

function buildResolvedFromConfig(
  cfg: IGstTaxConfig,
  sourceLevel: TaxConfigSourceLevel,
  sourceId: string,
  sourceName: string
): ResolvedTaxConfig {
  return {
    isConfigured: Boolean(cfg.hsnCode),
    isConfirmed: cfg.confirmationStatus === 'CONFIRMED',
    hasConflict: false,
    sourceLevel,
    sourceId,
    sourceName,
    hsnCode: cfg.hsnCode,
    hsnDescription: cfg.hsnDescription,
    gstClassification: cfg.gstClassification || 'TAXABLE',
    calculationType: cfg.calculationType || 'FIXED',
    fixedGstRate: cfg.fixedGstRate,
    slabRules: cfg.slabRules,
    uqc: cfg.uqc || 'PCS',
    confirmationStatus: cfg.confirmationStatus || 'UNCONFIRMED',
    configVersion: cfg.configVersion || 1,
    sourceReference: cfg.sourceReference,
    notes: cfg.notes,
    effectiveFrom: cfg.effectiveFrom,
    effectiveTo: cfg.effectiveTo ?? null,
  };
}

/**
 * Walks up the category parent chain with cycle detection to resolve tax configuration.
 */
export async function resolveCategoryTaxConfig(
  categoryId: Types.ObjectId | string,
  asOfDate: Date = new Date(),
  categoryCache?: Map<string, ICategory>
): Promise<ResolvedTaxConfig> {
  const visited = new Set<string>();
  let currentId: string | undefined = categoryId?.toString();
  let depth = 0;

  while (currentId) {
    if (visited.has(currentId)) {
      throw new AppError(
        `Category inheritance cycle detected involving category ${currentId}`,
        409,
        'CATEGORY_INHERITANCE_CYCLE'
      );
    }
    visited.add(currentId);

    let cat: ICategory | null | undefined = categoryCache?.get(currentId);
    if (!cat) {
      cat = (await Category.findById(currentId).lean()) as ICategory | null;
      if (cat && categoryCache) {
        categoryCache.set(currentId, cat);
      }
    }
    if (!cat) break;

    const effective = materializeEffectiveConfig(cat.gstTaxConfig, asOfDate);
    if (isUsableOverride(effective)) {
      const level: TaxConfigSourceLevel = cat.parentCategory ? 'SUBCATEGORY' : 'CATEGORY';
      return buildResolvedFromConfig(effective, level, String(cat._id), cat.name);
    }

    currentId = cat.parentCategory ? cat.parentCategory.toString() : undefined;
    depth++;
    if (depth > 25) {
      throw new AppError('Category hierarchy depth exceeded 25 levels', 409, 'CATEGORY_INHERITANCE_CYCLE');
    }
  }

  return {
    isConfigured: false,
    isConfirmed: false,
    hasConflict: false,
    sourceLevel: 'NONE',
    gstClassification: 'TAXABLE',
    calculationType: 'FIXED',
    uqc: 'PCS',
    confirmationStatus: 'UNCONFIRMED',
    configVersion: 1,
  };
}

/**
 * Authoritative tax configuration resolver:
 * Variant override > Product override > Nearest applicable Subcategory > Parent Category.
 */
export async function resolveTaxConfigForProduct(
  product: Pick<IProduct, '_id' | 'name' | 'categoryId' | 'primaryTaxCategoryId' | 'additionalCategoryIds' | 'gstTaxConfig' | 'variants'>,
  variantIdOrSku?: string | Types.ObjectId | null,
  asOfDate: Date = new Date(),
  categoryCache?: Map<string, ICategory>
): Promise<ResolvedTaxConfig> {
  // 1. Variant override
  if (variantIdOrSku && Array.isArray(product.variants)) {
    const key = variantIdOrSku.toString();
    const variant = product.variants.find(
      (v: IProductVariant) => (v._id && v._id.toString() === key) || v.sku === key
    );
    if (variant) {
      const effectiveVar = materializeEffectiveConfig(variant.gstTaxConfig, asOfDate);
      if (isUsableOverride(effectiveVar)) {
        return buildResolvedFromConfig(
          effectiveVar,
          'VARIANT',
          String(variant._id || variant.sku),
          `${product.name} (${[variant.size, variant.color].filter(Boolean).join(' / ') || variant.sku})`
        );
      }
    }
  }

  // 2. Product override
  const effectiveProd = materializeEffectiveConfig(product.gstTaxConfig, asOfDate);
  if (isUsableOverride(effectiveProd)) {
    return buildResolvedFromConfig(effectiveProd, 'PRODUCT', String(product._id), product.name);
  }

  // 3. Authoritative category / multi-category conflict check
  const primaryCatId = product.primaryTaxCategoryId || product.categoryId;
  if (!primaryCatId) {
    return {
      isConfigured: false,
      isConfirmed: false,
      hasConflict: false,
      sourceLevel: 'NONE',
      gstClassification: 'TAXABLE',
      calculationType: 'FIXED',
      uqc: 'PCS',
      confirmationStatus: 'UNCONFIRMED',
      configVersion: 1,
    };
  }

  const primaryResolved = await resolveCategoryTaxConfig(primaryCatId, asOfDate, categoryCache);

  if (
    !product.primaryTaxCategoryId &&
    Array.isArray(product.additionalCategoryIds) &&
    product.additionalCategoryIds.length > 0
  ) {
    for (const extraCatId of product.additionalCategoryIds) {
      const extraResolved = await resolveCategoryTaxConfig(extraCatId, asOfDate, categoryCache);
      if (
        extraResolved.isConfigured &&
        primaryResolved.isConfigured &&
        (extraResolved.hsnCode !== primaryResolved.hsnCode ||
          extraResolved.fixedGstRate !== primaryResolved.fixedGstRate ||
          extraResolved.calculationType !== primaryResolved.calculationType)
      ) {
        return {
          ...primaryResolved,
          hasConflict: true,
          conflictReason: `Conflicting tax configurations between category ${primaryResolved.sourceName} (HSN ${primaryResolved.hsnCode}) and ${extraResolved.sourceName} (HSN ${extraResolved.hsnCode}). Set primaryTaxCategoryId or a product override.`,
        };
      }
    }
  }

  return primaryResolved;
}

/**
 * Resolves the applicable GST rate percentage for a unit given a GST-inclusive unit supply value.
 * Correctly handles the reverse-GST / value-based slab interaction under Notification 9/2025-CT(R).
 */
export function resolveApplicableGstRate(
  config: ResolvedTaxConfig,
  gstInclusiveUnitValueRupees: number
): { rate: number; ambiguous: boolean; reason?: string } {
  if (config.gstClassification === 'EXEMPT' || config.gstClassification === 'NIL_RATED' || config.gstClassification === 'NON_GST') {
    return { rate: 0, ambiguous: false };
  }

  if (config.calculationType === 'FIXED') {
    if (typeof config.fixedGstRate !== 'number' || !Number.isFinite(config.fixedGstRate)) {
      return { rate: 0, ambiguous: true, reason: 'Fixed GST rate is not configured' };
    }
    return { rate: config.fixedGstRate, ambiguous: false };
  }

  const slabs = [...(config.slabRules || [])].sort((a, b) => a.minUnitValue - b.minUnitValue);
  if (slabs.length === 0) {
    return { rate: 0, ambiguous: true, reason: 'Value-based slab rules are empty' };
  }

  // Evaluate from lowest slab upward: a slab matches if the reverse-calculated taxable value
  // falls within [minUnitValue, maxUnitValue].
  const matchingRates: number[] = [];
  for (const slab of slabs) {
    const taxableAtRate = (gstInclusiveUnitValueRupees * 100) / (100 + slab.gstRate);
    const minOk = taxableAtRate + 1e-6 >= slab.minUnitValue;
    const maxOk = slab.maxUnitValue === null || slab.maxUnitValue === undefined || taxableAtRate <= slab.maxUnitValue + 1e-6;
    if (minOk && maxOk) {
      matchingRates.push(slab.gstRate);
    }
  }

  if (matchingRates.length === 1) {
    return { rate: matchingRates[0], ambiguous: false };
  }

  if (matchingRates.length > 1) {
    return {
      rate: 0,
      ambiguous: true,
      reason: `GST-inclusive unit value ₹${gstInclusiveUnitValueRupees.toFixed(2)} matches multiple configured slab rates. Confirm the statutory valuation basis and configure a non-overlapping rule.`,
    };
  }

  // Fallback check: if inclusive value sits in the tiny gap between lower_max*(1+lower) and upper_min*(1+upper),
  // e.g. ₹2,650 where 2650/1.05 = 2523.81 (>2500) and 2650/1.18 = 2245.76 (<=2500):
  // under CGST Sec 15, transaction value excluding GST is ₹2,245.76 at 18% vs ₹2,523.81 at 5%.
  // Flag for CA review rather than silently guessing. An inclusive selling price alone
  // cannot establish a taxable value where differently rated slabs leave a transition gap.
  return {
    rate: 0,
    ambiguous: true,
    reason: `GST-inclusive unit value ₹${gstInclusiveUnitValueRupees.toFixed(2)} falls in a slab transition zone requiring CA confirmation`,
  };
}

/**
 * Previews how many products & variants will be affected by a category GST configuration change.
 */
export async function previewCategoryTaxImpact(categoryId: string): Promise<{
  categoryId: string;
  descendantCategoryCount: number;
  totalProductsInSubtree: number;
  inheritingProductsCount: number;
  overriddenProductsCount: number;
  affectedVariantsCount: number;
}> {
  const allCats = await Category.find({}).select('_id parentCategory gstTaxConfig').lean();
  const childrenMap = new Map<string, Array<{ _id: string; hasOverride: boolean }>>();
  for (const c of allCats) {
    const pid = c.parentCategory ? c.parentCategory.toString() : '';
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid)!.push({
      _id: c._id.toString(),
      hasOverride: c.gstTaxConfig?.inheritanceMode === 'OVERRIDE',
    });
  }

  const subtreeIds = new Set<string>([categoryId]);
  const queue = [categoryId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const child of childrenMap.get(curr) || []) {
      if (!child.hasOverride && !subtreeIds.has(child._id)) {
        subtreeIds.add(child._id);
        queue.push(child._id);
      }
    }
  }

  const products = await Product.find({
    $or: [
      { categoryId: { $in: Array.from(subtreeIds) } },
      { primaryTaxCategoryId: { $in: Array.from(subtreeIds) } },
    ],
  })
    .select('_id gstTaxConfig variants.gstTaxConfig')
    .lean();

  let inheritingProductsCount = 0;
  let overriddenProductsCount = 0;
  let affectedVariantsCount = 0;

  for (const p of products) {
    if (p.gstTaxConfig?.inheritanceMode === 'OVERRIDE') {
      overriddenProductsCount++;
    } else {
      inheritingProductsCount++;
    }
    for (const v of p.variants || []) {
      if (v.gstTaxConfig?.inheritanceMode !== 'OVERRIDE' && p.gstTaxConfig?.inheritanceMode !== 'OVERRIDE') {
        affectedVariantsCount++;
      }
    }
  }

  return {
    categoryId,
    descendantCategoryCount: subtreeIds.size - 1,
    totalProductsInSubtree: products.length,
    inheritingProductsCount,
    overriddenProductsCount,
    affectedVariantsCount,
  };
}
