import mongoose, { Document, Schema } from "mongoose";
import { gstTaxConfigSchema, IGstTaxConfig } from "./gstTaxConfigSchema";
import { findDuplicateSkus, normalizeSku } from "../utils/skuFormat";
import {
  ImageProvenanceEntry,
  ImageSourceType,
  IMAGE_SOURCE_TYPES,
  TextSourceType,
  TEXT_SOURCE_TYPES,
} from "../utils/contentProvenance";

export enum ProductStatus {
  DRAFT = "DRAFT",
  ACTIVE = "ACTIVE",
  INACTIVE = "INACTIVE",
  ARCHIVED = "ARCHIVED",
}

export enum ProductFit {
  OVERSIZED = "OVERSIZED",
  RELAXED = "RELAXED",
  REGULAR = "REGULAR",
  SLIM = "SLIM",
  TAILORED = "TAILORED",
  BOXER = "BOXER",
}

export enum ProductGender {
  UNISEX = "UNISEX",
  MEN = "MEN",
  WOMEN = "WOMEN",
}

export enum ProductAgeGroup {
  ADULT = "adult",
  KIDS = "kids",
  TODDLER = "toddler",
  INFANT = "infant",
  NEWBORN = "newborn",
}

export enum ProductCondition {
  NEW = "new",
  REFURBISHED = "refurbished",
  USED = "used",
}

export enum ProductPrintType {
  DTG = "DTG",
  PU_PRINT = "PU_PRINT",
  EMBROIDERY = "EMBROIDERY",
  SCREEN_PRINT = "SCREEN_PRINT",
}

export interface ISizeGuideRow {
  size: string;
  chest?: number;
  length?: number;
  shoulder?: number;
}

export interface IPrintableZone {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export interface IProductVariant {
  _id?: mongoose.Types.ObjectId;
  size?: string;
  color?: string;
  hexCode?: string;
  sku: string;
  gtin?: string;
  mpn?: string;
  weightGrams?: number;
  stock: number;
  reorderThreshold?: number;
  warehouseLocation?: string;
  additionalPrice: number;
  images: string[];
  imageAlts?: string[];
  aiGeneratedImages?: boolean;
  imageProvenance?: ImageProvenanceEntry[];
  isAvailable: boolean;
  recentTxIds?: mongoose.Types.ObjectId[];
  pendingTxIds?: mongoose.Types.ObjectId[];
  gstTaxConfig?: IGstTaxConfig;
}

export interface IProductSpecifications {
  pocketCount?: string;
  closureType?: string;
  lining?: string;
  occasion?: string;
  modelInfo?: string;
  collarType?: string;
  sleeveType?: string;
}

export interface IProductOffer {
  type: string;
  description: string;
}

export interface IProduct extends Document {
  name: string;
  slug: string;
  description: string;
  images: string[];
  categoryId: mongoose.Types.ObjectId; // One-to-many relationship as typical for apparel
  primaryTaxCategoryId?: mongoose.Types.ObjectId;
  additionalCategoryIds?: mongoose.Types.ObjectId[];
  themeIds: mongoose.Types.ObjectId[]; // Many-to-many relationship
  gstTaxConfig?: IGstTaxConfig;
  basePrice: number;
  mrp?: number;
  discount?: number;
  variants: IProductVariant[];
  tags: string[];
  status: ProductStatus;
  isFeatured: boolean;
  isNewArrival: boolean;
  isBestSeller: boolean;
  /** When true, the product ships free regardless of the order-value threshold. */
  freeDelivery: boolean;
  isCustomizable?: boolean;
  averageRating: number;
  reviewCount: number;
  offers: IProductOffer[];
  fabric?: string;
  gsm?: number;
  fit?: ProductFit;
  gender?: ProductGender;
  ageGroup?: ProductAgeGroup;
  brand?: string;
  material?: string;
  pattern?: string;
  condition?: ProductCondition;
  sizeSystem?: string;
  sizeType?: string;
  googleProductCategory?: string;
  productType?: string;
  countryOfOrigin?: string;
  weightGrams?: number;
  imageAlts?: string[];
  aiGeneratedImages?: boolean;
  titleSourceType?: TextSourceType;
  descriptionSourceType?: TextSourceType;
  defaultImageSourceType?: ImageSourceType;
  imageProvenance?: ImageProvenanceEntry[];
  productAccuracyVerified?: boolean;
  specifications?: IProductSpecifications;
  careInstructions?: string[];
  printTypes?: ProductPrintType[]; // Legacy/General print types enum
  printMethods?: string[]; // Specific Studio methods: 'DTG', 'SCREEN_PRINT', 'EMBROIDERY', 'DTF', 'VINYL'
  printableZones?: {
    front: IPrintableZone[];
    back: IPrintableZone[];
    leftSleeve: IPrintableZone[];
    rightSleeve: IPrintableZone[];
  };
  sizeGuideTable?: ISizeGuideRow[];
  seo: {
    title?: string;
    description?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const imageProvenanceSchema = new Schema<ImageProvenanceEntry>(
  {
    url: { type: String, required: true, trim: true },
    sourceType: { type: String, enum: IMAGE_SOURCE_TYPES, default: "unknown" },
    digitalSourceTypeUri: { type: String, trim: true },
    metadataVerified: { type: Boolean, default: false },
    productAccuracyVerified: { type: Boolean, default: false },
    verifiedAt: { type: String, trim: true },
  },
  { _id: false }
);

const productVariantSchema = new Schema<IProductVariant>({
  size: { type: String, trim: true },
  color: { type: String, trim: true },
  hexCode: { type: String, trim: true },
  sku: { type: String, required: true, trim: true },
  gtin: { type: String, trim: true },
  mpn: { type: String, trim: true },
  weightGrams: { type: Number, min: 0 },
  stock: { type: Number, required: true, default: 0, min: 0 },
  reorderThreshold: { type: Number, default: 5, min: 0 },
  warehouseLocation: { type: String, trim: true },
  additionalPrice: { type: Number, default: 0, min: 0 },
  images: [{ type: String }],
  imageAlts: [{ type: String, trim: true }],
  aiGeneratedImages: { type: Boolean, default: false },
  imageProvenance: { type: [imageProvenanceSchema], default: [] },
  isAvailable: { type: Boolean, default: true },
  recentTxIds: [{ type: Schema.Types.ObjectId, ref: 'InventoryTransaction' }],
  pendingTxIds: [{ type: Schema.Types.ObjectId, ref: 'InventoryTransaction' }],
  gstTaxConfig: { type: gstTaxConfigSchema, default: undefined },
});

const printableZoneSchema = new Schema<IPrintableZone>(
  {
    id: { type: String, required: true },
    x: { type: Number, required: true },
    y: { type: Number, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    rotation: { type: Number, default: 0 },
  },
  { _id: false }
);

const productSchema = new Schema<IProduct>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, required: true },
    images: [{ type: String }],
    categoryId: { type: Schema.Types.ObjectId, ref: "Category", required: true },
    primaryTaxCategoryId: { type: Schema.Types.ObjectId, ref: "Category" },
    additionalCategoryIds: [{ type: Schema.Types.ObjectId, ref: "Category" }],
    themeIds: [{ type: Schema.Types.ObjectId, ref: "Theme" }],
    gstTaxConfig: { type: gstTaxConfigSchema, default: undefined },
    basePrice: { type: Number, required: true, min: 0 },
    mrp: { type: Number, min: 0 },
    discount: { type: Number, min: 0, max: 100 },
    variants: [productVariantSchema],
    tags: [{ type: String, trim: true }],
    status: { type: String, enum: Object.values(ProductStatus), default: ProductStatus.DRAFT },
    isFeatured: { type: Boolean, default: false },
    isNewArrival: { type: Boolean, default: false },
    isBestSeller: { type: Boolean, default: false },
    freeDelivery: { type: Boolean, default: false, index: true },
    isCustomizable: { type: Boolean, default: false, index: true },
    averageRating: { type: Number, default: 0, min: 0, max: 5 },
    reviewCount: { type: Number, default: 0, min: 0 },
    offers: [{
      type: { type: String, trim: true },
      description: { type: String, trim: true }
    }],
    fabric: { type: String, trim: true },
    gsm: { type: Number, min: 0 },
    fit: { type: String, enum: Object.values(ProductFit) },
    gender: { type: String, enum: Object.values(ProductGender) },
    ageGroup: { type: String, enum: Object.values(ProductAgeGroup) },
    brand: { type: String, trim: true },
    material: { type: String, trim: true },
    pattern: { type: String, trim: true },
    condition: { type: String, enum: Object.values(ProductCondition), default: ProductCondition.NEW },
    sizeSystem: { type: String, trim: true },
    sizeType: { type: String, trim: true },
    googleProductCategory: { type: String, trim: true },
    productType: { type: String, trim: true },
    countryOfOrigin: { type: String, trim: true },
    weightGrams: { type: Number, min: 0 },
    imageAlts: [{ type: String, trim: true }],
    aiGeneratedImages: { type: Boolean, default: false },
    titleSourceType: { type: String, enum: TEXT_SOURCE_TYPES, default: "unknown" },
    descriptionSourceType: { type: String, enum: TEXT_SOURCE_TYPES, default: "unknown" },
    defaultImageSourceType: { type: String, enum: IMAGE_SOURCE_TYPES, default: "unknown" },
    imageProvenance: { type: [imageProvenanceSchema], default: [] },
    productAccuracyVerified: { type: Boolean, default: false },
    specifications: {
      pocketCount: { type: String, trim: true },
      closureType: { type: String, trim: true },
      lining: { type: String, trim: true },
      occasion: { type: String, trim: true },
      modelInfo: { type: String, trim: true },
      collarType: { type: String, trim: true },
      sleeveType: { type: String, trim: true },
    },
    careInstructions: [{ type: String, trim: true }],
    printTypes: [{ type: String, enum: Object.values(ProductPrintType) }],
    printMethods: [{ type: String }],
    printableZones: {
      front: { type: [printableZoneSchema], default: [] },
      back: { type: [printableZoneSchema], default: [] },
      leftSleeve: { type: [printableZoneSchema], default: [] },
      rightSleeve: { type: [printableZoneSchema], default: [] },
    },
    sizeGuideTable: [{
      size: { type: String, required: true, trim: true },
      chest: { type: Number, min: 0 },
      length: { type: Number, min: 0 },
      shoulder: { type: Number, min: 0 }
    }],
    seo: {
      title: { type: String, trim: true },
      description: { type: String, trim: true },
    },
  },
  {
    timestamps: true,
  }
);

// A SKU identifies exactly one sellable variant. Normalise on every save and
// reject duplicates inside the same product (the unique index below only
// prevents clashes across documents).
productSchema.pre("validate", function () {
  if (Array.isArray(this.variants)) {
    for (const variant of this.variants) {
      if (variant.sku) variant.sku = normalizeSku(variant.sku);
    }

    const duplicates = findDuplicateSkus(this.variants);
    if (duplicates.length > 0) {
      throw new Error(
        `Duplicate SKUs within the same product are not allowed: ${duplicates.join(", ")}`
      );
    }
  }
});

// Indexes
productSchema.index({ categoryId: 1 });
productSchema.index({ themeIds: 1 });
productSchema.index({ status: 1 });
productSchema.index({ isFeatured: 1 });
productSchema.index({ isNewArrival: 1 });
productSchema.index({ isBestSeller: 1 });
productSchema.index({ tags: 1 });
// One SKU = one variant, catalog-wide. The explicit name keeps this index
// distinct from the legacy non-unique `variants.sku_1` found in older
// deployments (a same-name index with new options cannot be created in place).
productSchema.index(
  { "variants.sku": 1 },
  { unique: true, name: "uniq_variants_sku" }
);
// Text index for search functionality (Product name, description, tags)
productSchema.index({ name: "text", description: "text", tags: "text" });

export const Product = mongoose.model<IProduct>("Product", productSchema);
