import { z } from "zod";
import DOMPurify from "isomorphic-dompurify";
import { CategoryStatus } from "../models/Category";
import { ThemeStatus } from "../models/Theme";
import { ProductStatus } from "../models/Product";

/**
 * Strict allowlist for merchant-authored product descriptions.
 *
 * Product descriptions are rendered as rich text on the storefront, so they
 * are the one catalog field that legitimately contains HTML. Everything that
 * can execute (scripts, event handlers, embedded documents, dangerous URL
 * schemes, forms, SVG/MathML) is removed while paragraphs, emphasis, lists,
 * headings, links and specification tables are preserved.
 */
const PRODUCT_DESCRIPTION_TAGS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "ul",
  "ol",
  "li",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "a",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "hr",
];

const PRODUCT_DESCRIPTION_ATTRS = ["href", "title", "colspan", "rowspan"];

const SAFE_LINK_PROTOCOL = /^(?:https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i;

export function sanitizeProductDescription(dirty: string): string {
  return DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS: PRODUCT_DESCRIPTION_TAGS,
    ALLOWED_ATTR: PRODUCT_DESCRIPTION_ATTRS,
    ALLOWED_URI_REGEXP: SAFE_LINK_PROTOCOL,
    // DOMPurify applies ALLOWED_URI_REGEXP to every non-URI-safe attribute.
    // colspan/rowspan carry numeric layout values, never URLs, so mark them
    // safe to avoid silently dropping table layout.
    ADD_URI_SAFE_ATTR: ["colspan", "rowspan"],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOW_SELF_CLOSE_IN_ATTR: false,
    FORBID_TAGS: [
      "script",
      "style",
      "iframe",
      "frame",
      "frameset",
      "object",
      "embed",
      "link",
      "meta",
      "base",
      "form",
      "input",
      "button",
      "textarea",
      "select",
      "option",
      "svg",
      "math",
      "img",
      "picture",
      "video",
      "audio",
      "source",
      "track",
      "canvas",
      "template",
    ],
    FORBID_ATTR: [
      "style",
      "src",
      "srcset",
      "srcdoc",
      "formaction",
      "xlink:href",
      "xmlns",
    ],
    KEEP_CONTENT: true,
  });
}

const productDescriptionSchema = z
  .string()
  .min(5, "Description must be at least 5 characters")
  .transform((value) => sanitizeProductDescription(value))
  .refine(
    (value) => value.replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").trim().length > 0,
    "Description must contain readable text"
  );

const seoSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
}).optional();

// --- Category Validation ---
export const createCategorySchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  slug: z.string().min(2, "Slug must be at least 2 characters").regex(/^[a-z0-9-]+$/, "Slug can only contain lowercase letters, numbers, and hyphens"),
  description: z.string().optional(),
  image: z.string().optional(),
  imageFocusX: z.number().min(0).max(100).optional(),
  imageFocusY: z.number().min(0).max(100).optional(),
  imageZoom: z.number().min(0.5).max(3).optional(),
  parentCategory: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ObjectId").nullable().optional(),
  displayOrder: z.number().int().min(0).optional(),
  status: z.nativeEnum(CategoryStatus).optional(),
  seo: seoSchema,
  googleProductCategory: z.string().max(250).optional(),
  defaultGender: z.enum(["UNISEX", "MEN", "WOMEN"]).optional(),
  defaultAgeGroup: z.enum(["adult", "kids", "toddler", "infant", "newborn"]).optional(),
});

export const updateCategorySchema = createCategorySchema.partial();

export const categoryStatusSchema = z.object({
  status: z.nativeEnum(CategoryStatus),
});

// --- Theme Validation ---
export const createThemeSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  slug: z.string().min(2, "Slug must be at least 2 characters").regex(/^[a-z0-9-]+$/, "Slug can only contain lowercase letters, numbers, and hyphens"),
  description: z.string().optional(),
  heroImage: z.string().url("Must be a valid URL").or(z.literal("")).optional(),
  thumbnail: z.string().url("Must be a valid URL").or(z.literal("")).optional(),
  status: z.nativeEnum(ThemeStatus).optional(),
  displayOrder: z.number().int().min(0).optional(),
  isFeatured: z.boolean().optional(),
  seo: seoSchema,
});

export const updateThemeSchema = createThemeSchema.partial();

export const themeStatusSchema = z.object({
  status: z.nativeEnum(ThemeStatus),
});

export function isValidGtin(gtin: string): boolean {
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

// --- Product Validation ---
export const textSourceTypeSchema = z.enum(["unknown", "human", "ai_generated"]);
export const imageSourceTypeSchema = z.enum([
  "unknown",
  "original_photo",
  "ai_model_real_product",
  "ai_edited_composite",
]);

export const imageProvenanceSchema = z.object({
  url: z.string().min(1),
  sourceType: imageSourceTypeSchema.default("unknown"),
  digitalSourceTypeUri: z.string().max(200).optional(),
  metadataVerified: z.boolean().optional(),
  productAccuracyVerified: z.boolean().optional(),
  verifiedAt: z.string().max(64).optional(),
});

export const productVariantSchema = z.object({
  size: z.string().optional(),
  color: z.string().optional(),
  hexCode: z.string().regex(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/, "Invalid hex code").optional(),
  sku: z.string().min(1, "SKU is required"),
  gtin: z
    .string()
    .refine((val) => val === "" || isValidGtin(val), "GTIN must be a valid 8, 12, 13, or 14-digit GS1 barcode")
    .optional(),
  mpn: z.string().max(70, "MPN too long").optional(),
  weightGrams: z.number().min(0, "Weight cannot be negative").optional(),
  stock: z.number().int().min(0, "Stock cannot be negative"),
  additionalPrice: z.number().min(0, "Price cannot be negative").optional(),
  images: z.array(z.string().url("Must be a valid URL")).optional(),
  imageAlts: z.array(z.string().max(250)).optional(),
  aiGeneratedImages: z.boolean().optional(),
  imageProvenance: z.array(imageProvenanceSchema).optional(),
  isAvailable: z.boolean().optional(),
});

export const productOfferSchema = z.object({
  type: z.string().min(1, "Offer type is required"),
  description: z.string().min(1, "Offer description is required"),
});

export const sizeGuideRowSchema = z.object({
  size: z.string().min(1, "Size label is required"),
  chest: z.number().min(0, "Measurement cannot be negative").optional(),
  length: z.number().min(0, "Measurement cannot be negative").optional(),
  shoulder: z.number().min(0, "Measurement cannot be negative").optional(),
});

export const createProductSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  slug: z.string().min(2, "Slug must be at least 2 characters").regex(/^[a-z0-9-]+$/, "Slug can only contain lowercase letters, numbers, and hyphens"),
  description: productDescriptionSchema,
  images: z.array(z.string().min(1, "Image path cannot be empty")).min(1, "At least one image is required"),
  categoryId: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid Category ID"),
  themeIds: z.array(z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid Theme ID")).optional(),
  basePrice: z.number().min(0, "Price cannot be negative"),
  mrp: z.number().min(0, "MRP cannot be negative").optional(),
  discount: z.number().min(0).max(100, "Discount cannot exceed 100").optional(),
  variants: z.array(productVariantSchema).min(1, "At least one variant is required"),
  tags: z.array(z.string()).optional(),
  status: z.nativeEnum(ProductStatus).optional(),
  isFeatured: z.boolean().optional(),
  isNewArrival: z.boolean().optional(),
  isBestSeller: z.boolean().optional(),
  freeDelivery: z.boolean().optional(),
  averageRating: z.number().min(0).max(5).optional(),
  reviewCount: z.number().int().min(0).optional(),
  offers: z.array(productOfferSchema).optional(),
  fabric: z.string().max(100, "Fabric description too long").optional(),
  gsm: z.number().int().min(0, "GSM must be a non-negative integer").optional(),
  fit: z.enum(["OVERSIZED", "RELAXED", "REGULAR", "SLIM", "TAILORED", "BOXER"]).optional(),
  gender: z.enum(["UNISEX", "MEN", "WOMEN"]).optional(),
  ageGroup: z.enum(["adult", "kids", "toddler", "infant", "newborn"]).optional(),
  brand: z.string().max(100).optional(),
  material: z.string().max(150).optional(),
  pattern: z.string().max(100).optional(),
  condition: z.enum(["new", "refurbished", "used"]).optional(),
  sizeSystem: z.string().max(20).optional(),
  sizeType: z.string().max(40).optional(),
  googleProductCategory: z.string().max(250).optional(),
  productType: z.string().max(250).optional(),
  countryOfOrigin: z.string().max(100).optional(),
  weightGrams: z.number().min(0, "Weight cannot be negative").optional(),
  imageAlts: z.array(z.string().max(250)).optional(),
  aiGeneratedImages: z.boolean().optional(),
  titleSourceType: textSourceTypeSchema.optional(),
  descriptionSourceType: textSourceTypeSchema.optional(),
  defaultImageSourceType: imageSourceTypeSchema.optional(),
  imageProvenance: z.array(imageProvenanceSchema).optional(),
  productAccuracyVerified: z.boolean().optional(),
  confirmFreshAccuracyVerification: z.boolean().optional(),
  specifications: z.object({
    pocketCount: z.string().max(100).optional(),
    closureType: z.string().max(100).optional(),
    lining: z.string().max(100).optional(),
    occasion: z.string().max(150).optional(),
    modelInfo: z.string().max(150).optional(),
    collarType: z.string().max(100).optional(),
    sleeveType: z.string().max(100).optional(),
  }).optional(),
  careInstructions: z.array(z.string()).optional(),
  printTypes: z.array(z.enum(["DTG", "PU_PRINT", "EMBROIDERY", "SCREEN_PRINT"])).optional(),
  sizeGuideTable: z.array(sizeGuideRowSchema).optional(),
  seo: seoSchema,
});

export const updateProductSchema = createProductSchema.partial();

export const productStatusSchema = z.object({
  status: z.nativeEnum(ProductStatus),
});

// --- Query Validation (N-M17: bounded page and limit) ---
export const catalogQuerySchema = z.object({
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(1000)).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(100)).optional(),
  q: z.string().optional(), // search
  search: z.string().optional(), // search alias
  category: z.string().optional(), // slug
  theme: z.string().optional(), // slug
  sort: z.string().optional(),
  maxPrice: z.string().optional(),
  size: z.string().optional(),
});

export const inventoryAdjustmentSchema = z.object({
  quantity: z.number().int().refine(val => val !== 0, "Quantity cannot be 0"),
  type: z.enum(["RESTOCK", "ADJUSTMENT"]),
  reason: z.string().min(2, "Reason must be provided for manual adjustments")
});
