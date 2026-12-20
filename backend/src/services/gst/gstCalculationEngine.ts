import { Types } from 'mongoose';
import { StoreSettings, IGstConfiguration, GstRegistrationMode } from '../../models/StoreSettings';
import { ICategory } from '../../models/Category';
import { IProduct, Product, ProductStatus } from '../../models/Product';
import {
  resolveIndianGstState,
  getGstStateByCode,
  validateGstin,
  getIndianFinancialYear,
} from '../../utils/gstStateCodes';
import {
  resolveTaxConfigForProduct,
  resolveApplicableGstRate,
  ResolvedTaxConfig,
} from './taxConfigResolver';
import { AppError } from '../../utils/AppError';

export interface GstLineInput {
  product: IProduct;
  variantIdOrSku?: string | Types.ObjectId | null;
  productId: string;
  productName: string;
  sku?: string;
  selectedSize?: string;
  selectedColor?: string;
  quantity: number;
  /** Effective unit selling price (after product-level discount), GST-inclusive, in rupees. */
  effectiveUnitPrice: number;
  /** Product-level discount amount for this line (rawUnitPrice - effectiveUnitPrice) * qty, in rupees. */
  productDiscountAmount?: number;
}

export interface GstOrderInput {
  items: GstLineInput[];
  /** Order-level discount (e.g., coupon discount) in rupees. */
  orderDiscount: number;
  /** Shipping charge in rupees (GST-inclusive if taxable). */
  shipping: number;
  /** Loyalty points redeemed in rupees. */
  loyaltyPointsUsed?: number;
  shippingAddress: {
    fullName?: string;
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    state: string;
    postalCode?: string;
    country?: string;
  };
  billingAddress?: {
    fullName?: string;
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    state: string;
    postalCode?: string;
    country?: string;
  };
  customerGstin?: string;
  asOfDate?: Date;
  /** Legacy opt-out retained only for non-statutory previews; statutory order flows are always strict. */
  strictRegularConfig?: boolean;
}

export interface GstActivationReadiness {
  ready: boolean;
  errors: string[];
}

/**
 * Validates the current catalogue before a Regular registration can be activated.
 * This deliberately resolves inheritance instead of requiring per-product setup.
 */
export async function validateRegularGstActivationReadiness(
  gstConfig: IGstConfiguration,
  asOfDate: Date = new Date()
): Promise<GstActivationReadiness> {
  const errors: string[] = [];
  const stateCode = gstConfig.registeredAddress?.stateCode || gstConfig.gstin?.slice(0, 2) || '';
  const state = getGstStateByCode(stateCode) || resolveIndianGstState(gstConfig.registeredAddress?.state);
  if (!gstConfig.legalBusinessName?.trim()) errors.push('Registered legal business name is required.');
  if (!state) errors.push('A valid registered Indian state and GST state code are required.');
  if (!gstConfig.registeredAddress?.addressLine1?.trim() || !gstConfig.registeredAddress?.city?.trim()) {
    errors.push('A complete registered business address is required.');
  }
  const gstinCheck = validateGstin(gstConfig.gstin, state?.code);
  if (!gstinCheck.valid) errors.push(gstinCheck.error || 'A valid GSTIN is required.');

  const products = await Product.find({ status: ProductStatus.ACTIVE })
    .select('_id name categoryId primaryTaxCategoryId additionalCategoryIds gstTaxConfig variants')
    .lean() as unknown as IProduct[];
  const categoryCache = new Map<string, ICategory>();
  for (const product of products) {
    const candidates: Array<string | Types.ObjectId | null | undefined> = [null, ...(product.variants || []).map((v) => v._id || v.sku)];
    for (const variant of candidates) {
      const resolved = await resolveTaxConfigForProduct(product, variant, asOfDate, categoryCache);
      const ref = `${product.name}${variant ? ` (${String(variant)})` : ''}`;
      if (resolved.hasConflict) {
        errors.push(`${ref}: ${resolved.conflictReason || 'conflicting inherited tax configuration'}`);
        continue;
      }
      if (!resolved.isConfigured || !resolved.hsnCode?.trim()) {
        errors.push(`${ref}: missing HSN/tax configuration.`);
        continue;
      }
      if (!resolved.isConfirmed) {
        errors.push(`${ref}: tax configuration for HSN ${resolved.hsnCode} is not confirmed.`);
        continue;
      }
      if (resolved.gstClassification === 'TAXABLE' && resolved.calculationType === 'FIXED') {
        if (!Number.isFinite(resolved.fixedGstRate) || (resolved.fixedGstRate || 0) <= 0 || (resolved.fixedGstRate || 0) > 100) {
          errors.push(`${ref}: fixed GST rate is invalid or missing.`);
        }
      }
      if (resolved.gstClassification === 'TAXABLE' && resolved.calculationType === 'VALUE_BASED_SLAB') {
        const slabs = [...(resolved.slabRules || [])].sort((a, b) => a.minUnitValue - b.minUnitValue);
        if (!slabs.length) {
          errors.push(`${ref}: value-based GST slab rules are missing.`);
        }
        for (let index = 0; index < slabs.length; index++) {
          const slab = slabs[index];
          const previous = slabs[index - 1];
          if (!Number.isFinite(slab.minUnitValue) || !Number.isFinite(slab.gstRate) || slab.gstRate <= 0 || slab.gstRate > 100 ||
            (slab.maxUnitValue !== null && (!Number.isFinite(slab.maxUnitValue) || slab.maxUnitValue < slab.minUnitValue)) ||
            (previous && (previous.maxUnitValue === null || slab.minUnitValue <= previous.maxUnitValue))) {
            errors.push(`${ref}: value-based GST slabs are invalid or overlapping.`);
            break;
          }
        }
      }
    }
  }
  return { ready: errors.length === 0, errors };
}

export interface GstComputedLine {
  productId: string;
  productName: string;
  sku?: string;
  selectedSize?: string;
  selectedColor?: string;
  quantity: number;
  unitSellingPrice: number;
  grossLineTotal: number;
  productDiscount: number;
  allocatedOrderDiscount: number;
  supplyValue: number;
  taxableValue: number;
  hsnCode: string;
  uqc: string;
  gstRate: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  utgstRate: number;
  utgstAmount: number;
  igstRate: number;
  igstAmount: number;
  cessAmount: number;
  totalGst: number;
  lineTotal: number;
  taxConfigSource: string;
  taxConfigSourceId?: string;
  taxConfigVersion: number;
  taxConfigConfirmed: boolean;
  ambiguousRateFlag?: boolean;
  ambiguousRateReason?: string;
}

export type LegalDocumentType = 'TAX_INVOICE' | 'BILL_OF_SUPPLY' | 'COMMERCIAL_BILL';

export interface GstCalculationResult {
  registrationMode: GstRegistrationMode;
  documentType: LegalDocumentType;
  financialYear: string;
  isB2B: boolean;
  customerGstin?: string;
  supplierState: string;
  supplierStateCode: string;
  placeOfSupply: string;
  placeOfSupplyStateCode: string;
  isInterState: boolean;
  isUtgst: boolean;
  mandatoryDeclaration?: string;
  supplierSnapshot: {
    legalBusinessName: string;
    tradeName: string;
    brandName: string;
    gstin: string;
    registrationMode: GstRegistrationMode;
    registeredAddress: IGstConfiguration['registeredAddress'];
    contactPhone: string;
    supportEmail: string;
    website: string;
    logoUrl?: string;
    configVersion: number;
  };
  items: GstComputedLine[];
  totals: {
    subtotal: number;
    productDiscount: number;
    orderDiscount: number;
    loyaltyDiscount: number;
    totalDiscount: number;
    supplyValue: number;
    taxableValue: number;
    shipping: number;
    shippingTaxable: number;
    shippingGst: number;
    shippingCgst: number;
    shippingSgst: number;
    shippingUtgst: number;
    shippingIgst: number;
    cgst: number;
    sgst: number;
    utgst: number;
    igst: number;
    cess: number;
    totalGst: number;
    roundOff: number;
    grandTotal: number;
    /** Customer-facing tax (0 for Composition/Unregistered; equals totalGst for Regular). */
    customerTaxShown: number;
    /** Internal composition liability working (non-zero only for Composition mode). */
    compositionLiabilityWorking: number;
  };
  exceptions: string[];
}

const toPaise = (rupees: number): number => Math.round((Number(rupees) || 0) * 100);
const fromPaise = (paise: number): number => Number((paise / 100).toFixed(2));

/**
 * Distributes `totalPaise` proportionally across `weights` using largest-remainder method
 * so the sum of allocated integers equals `totalPaise` exactly.
 */
export function allocateProportionallyPaise(totalPaise: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  if (totalPaise <= 0) return weights.map(() => 0);

  const totalWeight = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (totalWeight <= 0) {
    const base = Math.floor(totalPaise / weights.length);
    let rem = totalPaise - base * weights.length;
    return weights.map(() => {
      const extra = rem > 0 ? 1 : 0;
      if (rem > 0) rem--;
      return base + extra;
    });
  }

  const raw = weights.map((w, idx) => {
    const exact = (totalPaise * Math.max(0, w)) / totalWeight;
    const floored = Math.floor(exact);
    return { idx, floored, remainder: exact - floored };
  });

  let remaining = totalPaise - raw.reduce((s, r) => s + r.floored, 0);
  const sorted = [...raw].sort((a, b) => b.remainder - a.remainder || a.idx - b.idx);
  for (let i = 0; i < remaining; i++) {
    sorted[i % sorted.length].floored += 1;
  }

  const result = new Array<number>(weights.length);
  for (const r of raw) {
    result[r.idx] = r.floored;
  }
  return result;
}

function splitGstComponentsPaise(
  totalGstPaise: number,
  isInterState: boolean,
  isUtgst: boolean
): { cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number } {
  if (totalGstPaise <= 0) {
    return { cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: 0 };
  }
  if (isInterState) {
    return { cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: totalGstPaise };
  }
  const cgstPaise = Math.floor(totalGstPaise / 2);
  const secondHalf = totalGstPaise - cgstPaise;
  if (isUtgst) {
    return { cgstPaise, sgstPaise: 0, utgstPaise: secondHalf, igstPaise: 0 };
  }
  return { cgstPaise, sgstPaise: secondHalf, utgstPaise: 0, igstPaise: 0 };
}

export async function calculateOrderGst(
  input: GstOrderInput,
  overrideGstConfig?: IGstConfiguration
): Promise<GstCalculationResult> {
  const asOfDate = input.asOfDate || new Date();
  const fy = getIndianFinancialYear(asOfDate);
  const exceptions: string[] = [];

  let gstConfig = overrideGstConfig;
  if (!gstConfig) {
    const settings = await StoreSettings.findOne({ key: 'default' }).lean();
    gstConfig = settings?.gstConfig as IGstConfiguration | undefined;
  }

  const registrationMode: GstRegistrationMode = gstConfig?.registrationMode || 'UNCONFIGURED';
  const confirmed = Boolean(gstConfig?.confirmedByOwnerOrCA);
  const strictRegularConfig = registrationMode === 'REGULAR' && confirmed;

  if (strictRegularConfig) {
    const supplierGstinCheck = validateGstin(gstConfig?.gstin || '');
    if (!supplierGstinCheck.valid) {
      throw new AppError(
        'Valid supplier GSTIN is required for confirmed REGULAR GST configuration.',
        500,
        'INVALID_SUPPLIER_GSTIN'
      );
    }
  }

  // Resolve supplier jurisdiction
  const supplierStateCodeRaw =
    gstConfig?.registeredAddress?.stateCode ||
    (gstConfig?.gstin ? gstConfig.gstin.slice(0, 2) : '');
  const supplierStateInfo =
    getGstStateByCode(supplierStateCodeRaw) ||
    resolveIndianGstState(gstConfig?.registeredAddress?.state);

  const supplierState = supplierStateInfo?.name || gstConfig?.registeredAddress?.state || '';
  const supplierStateCode = supplierStateInfo?.code || supplierStateCodeRaw || '';

  // Validate optional B2B customer GSTIN
  let isB2B = false;
  let normalizedCustomerGstin: string | undefined;
  let customerGstinStateCode: string | undefined;
  if (input.customerGstin && input.customerGstin.trim()) {
    const gstinCheck = validateGstin(input.customerGstin);
    if (!gstinCheck.valid) {
      throw new AppError(gstinCheck.error || 'Invalid customer GSTIN', 400, 'INVALID_CUSTOMER_GSTIN');
    }
    isB2B = true;
    normalizedCustomerGstin = gstinCheck.normalized;
    customerGstinStateCode = gstinCheck.stateCode;
  }

  // Place of supply: IGST Act Sec 10(1)(ca) + CBIC Circular 209/03/2024-GST -> delivery address state
  const posStateInfo = resolveIndianGstState(input.shippingAddress?.state);
  if (!posStateInfo && (registrationMode === 'REGULAR' || registrationMode === 'COMPOSITION')) {
    exceptions.push(`Unrecognized delivery state "${input.shippingAddress?.state || ''}" for GST Place of Supply`);
  }
  const placeOfSupply = posStateInfo?.name || input.shippingAddress?.state || '';
  const placeOfSupplyStateCode = posStateInfo?.code || '';
  const isUtgst = Boolean(posStateInfo?.usesUtgst);

  const isInterState =
    Boolean(supplierStateCode && placeOfSupplyStateCode) &&
    supplierStateCode !== placeOfSupplyStateCode;

  if (strictRegularConfig && (!supplierStateInfo || !posStateInfo)) {
    throw new AppError(
      'GST jurisdiction cannot be determined from the supplier registration or delivery state. Please correct the address before payment.',
      422,
      'GST_JURISDICTION_UNRESOLVED'
    );
  }

  // Enforce Composition Scheme interstate outward supply restriction (CGST Act Sec 10(2)(c))
  if (
    registrationMode === 'COMPOSITION' &&
    confirmed
  ) {
    if (!supplierStateCode || !placeOfSupplyStateCode) {
      throw new AppError(
        'Cannot verify delivery state for Composition Scheme order. Please select a valid Indian state.',
        400,
        'COMPOSITION_STATE_UNVERIFIED'
      );
    }
    if (isInterState) {
      throw new AppError(
        `Inter-state delivery to ${placeOfSupply} is not permitted under GST Composition Scheme (CGST Act Section 10). Only intra-state deliveries within ${supplierState} are allowed.`,
        400,
        'COMPOSITION_INTERSTATE_RESTRICTED'
      );
    }
  }

  if (isB2B && strictRegularConfig) {
    const billingStateInfo = resolveIndianGstState(input.billingAddress?.state);
    if (!billingStateInfo || !customerGstinStateCode || billingStateInfo.code !== customerGstinStateCode) {
      throw new AppError(
        'The recipient GSTIN must match a recognized billing-state jurisdiction before payment.',
        422,
        'B2B_RECIPIENT_JURISDICTION_UNRESOLVED'
      );
    }
    if (billingStateInfo.code !== placeOfSupplyStateCode) {
      throw new AppError(
        'B2B bill-to/ship-to transactions across different states are not supported. Use the recipient delivery-state billing address or contact an administrator.',
        422,
        'B2B_BILL_TO_SHIP_TO_UNSUPPORTED'
      );
    }
  }

  // Determine document type
  let documentType: LegalDocumentType = 'COMMERCIAL_BILL';
  let mandatoryDeclaration: string | undefined;
  if (registrationMode === 'REGULAR' && confirmed) {
    documentType = 'TAX_INVOICE';
  } else if (registrationMode === 'COMPOSITION' && confirmed) {
    documentType = 'BILL_OF_SUPPLY';
    mandatoryDeclaration =
      gstConfig?.compositionScheme?.mandatoryDeclaration ||
      'Composition taxable person, not eligible to collect tax on supplies';
  } else if (registrationMode !== 'UNCONFIGURED') {
    exceptions.push(`GST registration mode "${registrationMode}" is not yet confirmed by Owner/CA`);
  }

  // Allocate order-level + loyalty discounts across items in integer paise
  const lineGrossPaise = input.items.map((it) => toPaise(it.effectiveUnitPrice) * Math.max(1, Math.floor(it.quantity)));
  const orderDiscountPaise = Math.max(0, toPaise(input.orderDiscount));
  const loyaltyDiscountPaise = Math.max(0, toPaise(input.loyaltyPointsUsed || 0));
  const totalOrderDiscountPaise = orderDiscountPaise + loyaltyDiscountPaise;
  const allocatedDiscountsPaise = allocateProportionallyPaise(totalOrderDiscountPaise, lineGrossPaise);

  const categoryCache = new Map<string, ICategory>();
  const computedItems: GstComputedLine[] = [];

  let totalTaxablePaise = 0;
  let totalCgstPaise = 0;
  let totalSgstPaise = 0;
  let totalUtgstPaise = 0;
  let totalIgstPaise = 0;
  let totalProductDiscountPaise = 0;
  let totalSupplyPaise = 0;

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const qty = Math.max(1, Math.floor(item.quantity));
    const grossPaise = lineGrossPaise[i];
    const allocDiscPaise = Math.min(grossPaise, allocatedDiscountsPaise[i]);
    const supplyPaise = Math.max(0, grossPaise - allocDiscPaise);
    const prodDiscPaise = toPaise(item.productDiscountAmount || 0);

    totalProductDiscountPaise += prodDiscPaise;
    totalSupplyPaise += supplyPaise;

    const resolved: ResolvedTaxConfig = await resolveTaxConfigForProduct(
      item.product,
      item.variantIdOrSku,
      asOfDate,
      categoryCache
    );

    if (resolved.hasConflict) {
      exceptions.push(resolved.conflictReason || `Tax configuration conflict for ${item.productName}`);
      if (strictRegularConfig) {
        throw new AppError(resolved.conflictReason || 'Conflicting category tax configuration', 409, 'GST_CONFIG_CONFLICT');
      }
    }

    if (registrationMode === 'REGULAR' && confirmed && !resolved.isConfigured) {
      const msg = `Missing HSN/GST tax configuration for product "${item.productName}" (SKU: ${item.sku || 'N/A'})`;
      exceptions.push(msg);
      if (strictRegularConfig) {
        throw new AppError(msg, 422, 'GST_TAX_CONFIG_MISSING');
      }
    }

    if (registrationMode === 'REGULAR' && confirmed && resolved.isConfigured && !resolved.isConfirmed) {
      throw new AppError(
        `Tax configuration for "${item.productName}" (HSN ${resolved.hsnCode}) is unconfirmed`,
        422,
        'GST_TAX_CONFIG_UNCONFIRMED'
      );
    }

    let gstRate = 0;
    let ambiguousRateFlag = false;
    let ambiguousRateReason: string | undefined;

    if (registrationMode === 'REGULAR' && confirmed && resolved.isConfigured) {
      const inclusiveUnitRupees = fromPaise(Math.round(supplyPaise / qty));
      const rateRes = resolveApplicableGstRate(resolved, inclusiveUnitRupees);
      gstRate = rateRes.rate;
      if (rateRes.ambiguous) {
        ambiguousRateFlag = true;
        ambiguousRateReason = rateRes.reason;
        exceptions.push(`${item.productName}: ${rateRes.reason}`);
        throw new AppError(
          `GST cannot be calculated for "${item.productName}" until its tax slab is resolved.`,
          422,
          'GST_RATE_UNRESOLVED'
        );
      }
    }

    // Reverse GST calculation from GST-inclusive supply value
    const taxablePaise =
      registrationMode === 'REGULAR' && confirmed && gstRate > 0
        ? Math.round((supplyPaise * 100) / (100 + gstRate))
        : supplyPaise;
    const itemGstPaise = Math.max(0, supplyPaise - taxablePaise);

    const { cgstPaise, sgstPaise, utgstPaise, igstPaise } = splitGstComponentsPaise(
      itemGstPaise,
      isInterState,
      isUtgst
    );

    totalTaxablePaise += taxablePaise;
    totalCgstPaise += cgstPaise;
    totalSgstPaise += sgstPaise;
    totalUtgstPaise += utgstPaise;
    totalIgstPaise += igstPaise;

    const halfRate = gstRate / 2;
    computedItems.push({
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      selectedSize: item.selectedSize,
      selectedColor: item.selectedColor,
      quantity: qty,
      unitSellingPrice: item.effectiveUnitPrice,
      grossLineTotal: fromPaise(grossPaise),
      productDiscount: fromPaise(prodDiscPaise),
      allocatedOrderDiscount: fromPaise(allocDiscPaise),
      supplyValue: fromPaise(supplyPaise),
      taxableValue: fromPaise(taxablePaise),
      hsnCode: resolved.hsnCode || '',
      uqc: resolved.uqc || 'PCS',
      gstRate,
      cgstRate: !isInterState && gstRate > 0 ? halfRate : 0,
      cgstAmount: fromPaise(cgstPaise),
      sgstRate: !isInterState && !isUtgst && gstRate > 0 ? halfRate : 0,
      sgstAmount: fromPaise(sgstPaise),
      utgstRate: !isInterState && isUtgst && gstRate > 0 ? halfRate : 0,
      utgstAmount: fromPaise(utgstPaise),
      igstRate: isInterState && gstRate > 0 ? gstRate : 0,
      igstAmount: fromPaise(igstPaise),
      cessAmount: 0,
      totalGst: fromPaise(itemGstPaise),
      lineTotal: fromPaise(supplyPaise),
      taxConfigSource: resolved.sourceLevel,
      taxConfigSourceId: resolved.sourceId,
      taxConfigVersion: resolved.configVersion,
      taxConfigConfirmed: resolved.isConfirmed,
      ambiguousRateFlag,
      ambiguousRateReason,
    });
  }

  // Shipping GST treatment (CGST Sec 15(2)(c) ancillary/composite supply)
  const shippingPaise = Math.max(0, toPaise(input.shipping));
  let shippingTaxablePaise = shippingPaise;
  let shippingGstPaise = 0;
  let shippingCgstPaise = 0;
  let shippingSgstPaise = 0;
  let shippingUtgstPaise = 0;
  let shippingIgstPaise = 0;

  if (shippingPaise > 0 && registrationMode === 'REGULAR' && confirmed && computedItems.length > 0) {
    const itemWeights = computedItems.map((it) => toPaise(it.supplyValue));
    const allocatedShipping = allocateProportionallyPaise(shippingPaise, itemWeights);
    shippingTaxablePaise = 0;
    for (let i = 0; i < computedItems.length; i++) {
      const share = allocatedShipping[i];
      const rate = computedItems[i].gstRate;
      const taxbl = rate > 0 ? Math.round((share * 100) / (100 + rate)) : share;
      shippingTaxablePaise += taxbl;
    }
    shippingGstPaise = Math.max(0, shippingPaise - shippingTaxablePaise);
    const shipSplit = splitGstComponentsPaise(shippingGstPaise, isInterState, isUtgst);
    shippingCgstPaise = shipSplit.cgstPaise;
    shippingSgstPaise = shipSplit.sgstPaise;
    shippingUtgstPaise = shipSplit.utgstPaise;
    shippingIgstPaise = shipSplit.igstPaise;
  }

  const combinedTaxablePaise = totalTaxablePaise + shippingTaxablePaise;
  const combinedCgstPaise = totalCgstPaise + shippingCgstPaise;
  const combinedSgstPaise = totalSgstPaise + shippingSgstPaise;
  const combinedUtgstPaise = totalUtgstPaise + shippingUtgstPaise;
  const combinedIgstPaise = totalIgstPaise + shippingIgstPaise;
  const combinedGstPaise =
    combinedCgstPaise + combinedSgstPaise + combinedUtgstPaise + combinedIgstPaise;

  const subtotalPaise = lineGrossPaise.reduce((s, p) => s + p, 0);
  const grandTotalPaise = Math.max(0, totalSupplyPaise + shippingPaise);

  const compRate = gstConfig?.compositionScheme?.compositionRatePercent ?? 1;
  const compositionLiabilityPaise =
    registrationMode === 'COMPOSITION' && confirmed
      ? Math.round((grandTotalPaise * compRate) / 100)
      : 0;

  return {
    registrationMode,
    documentType,
    financialYear: fy.financialYear,
    isB2B,
    customerGstin: normalizedCustomerGstin,
    supplierState,
    supplierStateCode,
    placeOfSupply,
    placeOfSupplyStateCode,
    isInterState,
    isUtgst,
    mandatoryDeclaration,
    supplierSnapshot: {
      legalBusinessName: gstConfig?.legalBusinessName || '',
      tradeName: gstConfig?.tradeName || '',
      brandName: gstConfig?.brandName || 'Virasat Club',
      gstin: gstConfig?.gstin || '',
      registrationMode,
      registeredAddress: gstConfig?.registeredAddress || {
        addressLine1: '',
        addressLine2: '',
        city: '',
        state: '',
        stateCode: '',
        postalCode: '',
        country: 'India',
      },
      contactPhone: gstConfig?.contactPhone || '',
      supportEmail: gstConfig?.supportEmail || 'support@virasatclub.com',
      website: gstConfig?.website || 'https://virasatclub.com',
      logoUrl: gstConfig?.logoUrl || '',
      configVersion: gstConfig?.configVersion || 1,
    },
    items: computedItems,
    totals: {
      subtotal: fromPaise(subtotalPaise),
      productDiscount: fromPaise(totalProductDiscountPaise),
      orderDiscount: fromPaise(orderDiscountPaise),
      loyaltyDiscount: fromPaise(loyaltyDiscountPaise),
      totalDiscount: fromPaise(totalProductDiscountPaise + totalOrderDiscountPaise),
      supplyValue: fromPaise(totalSupplyPaise),
      taxableValue: fromPaise(combinedTaxablePaise),
      shipping: fromPaise(shippingPaise),
      shippingTaxable: fromPaise(shippingTaxablePaise),
      shippingGst: fromPaise(shippingGstPaise),
      shippingCgst: fromPaise(shippingCgstPaise),
      shippingSgst: fromPaise(shippingSgstPaise),
      shippingUtgst: fromPaise(shippingUtgstPaise),
      shippingIgst: fromPaise(shippingIgstPaise),
      cgst: fromPaise(combinedCgstPaise),
      sgst: fromPaise(combinedSgstPaise),
      utgst: fromPaise(combinedUtgstPaise),
      igst: fromPaise(combinedIgstPaise),
      cess: 0,
      totalGst: fromPaise(combinedGstPaise),
      roundOff: 0,
      grandTotal: fromPaise(grandTotalPaise),
      customerTaxShown: registrationMode === 'REGULAR' && confirmed ? fromPaise(combinedGstPaise) : 0,
      compositionLiabilityWorking: fromPaise(compositionLiabilityPaise),
    },
    exceptions,
  };
}
