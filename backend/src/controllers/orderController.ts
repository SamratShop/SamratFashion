import { Request, Response } from 'express';
import crypto from 'crypto';

interface AuthRequest extends Request {
  user?: any;
}
import mongoose from 'mongoose';
import { Order, IOrder } from '../models/Order';
import { Cart } from '../models/Cart';
import { Address } from '../models/Address';
import { Product } from '../models/Product';
import { Coupon } from '../models/Coupon';
import { Shipment } from '../models/Shipment';
import { AuditLog } from '../models/AuditLog';
import { AppError } from '../utils/AppError';
import { isVerified } from '../middleware/auth';
import { catchAsync } from '../utils/catchAsync';
import { isStrictProductionOrStaging } from '../config/env';
import { PricingService } from '../services/pricingService';
import { notificationService } from '../services/notifications/notificationService';
import { InventoryAllocationService } from '../services/inventory/inventoryAllocationService';
import { cancelOrderWithRefund, cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { calculateShipping, getStoreSettings } from '../services/storeSettingsService';
import { reserveCouponForOrder, releaseCouponReservation } from '../services/coupon/couponReservationService';
import {
  getLedgerBalance,
  reserveLoyaltyPointsForOrder,
  restoreLoyaltyPointsForOrder,
} from '../services/loyalty/loyaltyService';
import { serializeCustomerReturn } from '../utils/returnSerializer';
import { calculateOrderGst, GstLineInput } from '../services/gst/gstCalculationEngine';

function generateOrderNumber(): string {
  const date = new Date();
  const year = date.getFullYear();
  const randomStr = Math.floor(100000 + Math.random() * 900000).toString(); // 6 digit
  return `SF-${year}-${randomStr}`;
}
export const TRACKING_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days documented expiry policy

export function generateTrackingToken(): { rawToken: string; tokenHash: string; expiresAt: Date } {
  // Cryptographically secure token with at least 256 bits of entropy (32 bytes = 256 bits = 64 hex characters)
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + TRACKING_TOKEN_TTL_MS);
  return { rawToken, tokenHash, expiresAt };
}

export function hashTrackingToken(token: string): string {
  return crypto.createHash('sha256').update(token.trim()).digest('hex');
}

export function sanitizeTrackingUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (isStrictProductionOrStaging() && parsed.protocol !== 'https:') return undefined;

    const trustedHosts = [
      'delhivery.com',
      'bluedart.com',
      'shiprocket.co',
      'dtdc.in',
      'indiapost.gov.in',
      'virasatclub.com',
    ];

    const hostname = parsed.hostname.toLowerCase();
    const isNonProd = !isStrictProductionOrStaging();
    const isDevHost = isNonProd && (hostname === 'localhost' || hostname.endsWith('.local'));
    const isTrusted = trustedHosts.some(trusted => hostname === trusted || hostname.endsWith(`.${trusted}`))
      || isDevHost;

    return isTrusted ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}


export const createOrder = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    throw new AppError('Unauthorized', 401);
  }

  // M4: Checkout requires verified email or verified mobile number
  if (!isVerified(req.user)) {
    throw new AppError('Please verify your email address or mobile number before placing an order.', 403, 'EMAIL_NOT_VERIFIED');
  }

  const { addressId, idempotencyKey: rawIdempotencyKey } = req.body || {};

  if (!addressId) {
    throw new AppError('Shipping address is required', 400);
  }

  // O-H7: Checkout idempotency key is mandatory to prevent duplicate orders/double charges
  const idempotencyKey = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';
  if (!idempotencyKey) {
    throw new AppError('idempotencyKey is required for checkout', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  const existingOrder = await Order.findOne({ idempotencyKey, userId: req.user.id });
  if (existingOrder) {
    return res.status(200).json({
      status: 'success',
      data: sanitizeCustomerOrder(existingOrder),
      message: 'Order already created (idempotent return)'
    });
  }

  // 2. Load Cart
  const cart = await Cart.findOne({ userId: req.user.id });
  if (!cart || cart.items.length === 0) {
    throw new AppError('Cart is empty', 400);
  }

  if (cart.items.some((item: any) => item.isCustomized || (Array.isArray(item.customConfigurations) && item.customConfigurations.length > 0) || item.customDesignId)) {
    throw new AppError('Custom design features are disabled for this deployment', 503, 'CUSTOM_DESIGN_DISABLED');
  }

  // 1. Validate Address
  const address = await Address.findOne({ _id: addressId, userId: req.user.id });
  if (!address) {
    throw new AppError('Invalid shipping address', 400);
  }

  // 3. Validate Products, Variants, and Aggregated Stock Availability
  const cartAllocations = await InventoryAllocationService.resolveOrderAllocations(cart.items);
  await InventoryAllocationService.validateAvailability(cartAllocations);

  let calculatedSubtotal = 0;
  let allItemsFreeDelivery = true;
  const orderItems = [];
  const couponEligibleItems = [];
  const gstLineInputs: GstLineInput[] = [];
  for (const item of cart.items) {
    const product = await Product.findById(item.productId);
    if (!product || product.status !== 'ACTIVE') {
      throw new AppError(`Product unavailable: ${item.productId}`, 400);
    }

    if (!product.freeDelivery) {
      allItemsFreeDelivery = false;
    }

    const variant = product.variants.find((v: any) => v._id.toString() === item.variantId.toString());
    if (!variant) {
      throw new AppError(`Variant unavailable for product: ${product.name}`, 400);
    }

    // Validate positive integer quantity
    const parsedQty = Math.floor(Number(item.quantity || 1));
    if (!item.isCustomized && (!Number.isFinite(parsedQty) || parsedQty < 1)) {
      throw new AppError(`Invalid item quantity for ${product.name}`, 400);
    }

    // Re-calculate pricing dynamically
    const snapshot = await PricingService.calculateItemPricing({
      productId: product._id.toString(),
      variantId: item.variantId.toString(),
      quantity: parsedQty,
      isCustomized: item.isCustomized,
      customConfigurations: item.customConfigurations,
    });

    calculatedSubtotal += snapshot.total; // Use item's total including its own bulk discount

    const snapshotName = item.customizationSnapshot?.name
      ? `${product.name} (Custom: ${item.customizationSnapshot.name})`
      : product.name;

    const targetColor = (variant.color || '').trim().toLowerCase();
    const sameColorVariant =
      (!Array.isArray(variant.images) || variant.images.length === 0) && targetColor
        ? product.variants.find(
            (v: any) =>
              v.color &&
              v.color.trim().toLowerCase() === targetColor &&
              Array.isArray(v.images) &&
              v.images.length > 0
          )
        : undefined;

    const snapshotImage =
      item.customizationSnapshot?.previewImage ||
      variant.images?.[0] ||
      sameColorVariant?.images?.[0] ||
      product.images?.[0] ||
      '';

    // Resolve raw customer artwork into the order's canonical approval record.
    const designFiles: Array<{ url: string; fileType: string; filename?: string; uploadedAt?: Date }> = [];
    const customizationNotes: string | undefined = undefined;

    orderItems.push({
      productId: product._id,
      variantId: variant._id,
      productName: snapshotName,
      productImage: snapshotImage,
      sku: variant.sku,
      selectedSize: variant.size,
      selectedColor: variant.color,
      quantity: parsedQty,
      unitPrice: snapshot.subtotal / (parsedQty || 1),
      lineTotal: snapshot.total,

      // V2 Custom fields
      isCustomized: item.isCustomized,
      customConfigurations: item.customConfigurations,
      pricingSnapshot: snapshot,
      designFiles,
      customizationNotes,
      customizationSnapshot: item.customizationSnapshot,
    });

    const rawUnitPrice = (snapshot.basePrice || 0) + (snapshot.variantPrice || 0);
    const effectiveUnitPrice = snapshot.subtotal / (parsedQty || 1);
    const productDiscountAmount = Math.max(0, (rawUnitPrice - effectiveUnitPrice) * parsedQty);

    gstLineInputs.push({
      product,
      variantIdOrSku: variant._id,
      productId: product._id.toString(),
      productName: snapshotName,
      sku: variant.sku,
      selectedSize: variant.size,
      selectedColor: variant.color,
      quantity: parsedQty,
      effectiveUnitPrice,
      productDiscountAmount,
    });

    // Enriched copy used ONLY for coupon eligibility: the order-item productId stays
    // a plain ObjectId for persistence, but the engine needs categoryId/themeIds.
    couponEligibleItems.push({
      ...orderItems[orderItems.length - 1],
      productId: {
        _id: product._id,
        categoryId: product.categoryId,
        themeIds: product.themeIds,
      },
    });
  }

  // 4. Calculate Totals (Authoritative server discount & coupon revalidation)
  let discount = 0;
  let couponDetails = null;
  let orderCouponFields: {
    couponCode?: string;
    couponId?: string;
    influencerUserId?: mongoose.Types.ObjectId | null;
    influencerRewardType?: string | null;
    influencerRewardValue?: number | null;
  } = {};

  if (cart.couponCode) {
    const cartCouponCode = cart.couponCode;
    const { validateAndCalculateCouponDiscount } = await import("../utils/couponEngine");
    try {
      const couponResult = await validateAndCalculateCouponDiscount(cartCouponCode, req.user.id, couponEligibleItems);
      discount = couponResult.discountAmount;
      couponDetails = couponResult.coupon;
    } catch (err: any) {
      throw new AppError(`Coupon error: ${err.message}`, 400);
    }

    if (couponDetails && discount > 0) {
      const couponDoc = await Coupon.findById(couponDetails.id)
        .select('influencerUserId influencerRewardType influencerRewardValue')
        .lean();
      orderCouponFields = {
        couponCode: cartCouponCode.toUpperCase(),
        couponId: couponDetails.id,
        influencerUserId: couponDoc?.influencerUserId ?? null,
        influencerRewardType: couponDoc?.influencerRewardType ?? null,
        influencerRewardValue: couponDoc?.influencerRewardValue ?? null,
      };
    }
  }

  const storeSettings = await getStoreSettings();
  const shipping = calculateShipping(calculatedSubtotal, discount, storeSettings, {
    allItemsFreeDelivery,
  });

  // Authoritative GST-inclusive reverse calculation & Composition interstate check
  const billingAddressInput = req.body?.billingAddress && typeof req.body.billingAddress === 'object'
    ? req.body.billingAddress
    : undefined;
  const customerGstinInput = typeof req.body?.customerGstin === 'string' ? req.body.customerGstin.trim() : undefined;

  const gstResult = await calculateOrderGst(
    {
      items: gstLineInputs,
      orderDiscount: discount,
      shipping,
      shippingAddress: {
        fullName: address.fullName,
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2,
        city: address.city,
        state: address.state,
        postalCode: address.postalCode,
        country: address.country,
      },
      billingAddress: billingAddressInput || {
        fullName: address.fullName,
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2,
        city: address.city,
        state: address.state,
        postalCode: address.postalCode,
        country: address.country,
      },
      customerGstin: customerGstinInput,
    },
    storeSettings.gstConfig
  );

  // Attach per-item GST snapshots without altering GST-inclusive lineTotal or order total
  for (let i = 0; i < orderItems.length; i++) {
    const gstLine = gstResult.items[i];
    if (gstLine) {
      (orderItems[i] as any).gstSnapshot = {
        hsnCode: gstLine.hsnCode,
        uqc: gstLine.uqc,
        productDiscount: gstLine.productDiscount,
        allocatedOrderDiscount: gstLine.allocatedOrderDiscount,
        supplyValue: gstLine.supplyValue,
        taxableValue: gstLine.taxableValue,
        gstRate: gstLine.gstRate,
        cgstRate: gstLine.cgstRate,
        cgstAmount: gstLine.cgstAmount,
        sgstRate: gstLine.sgstRate,
        sgstAmount: gstLine.sgstAmount,
        utgstRate: gstLine.utgstRate,
        utgstAmount: gstLine.utgstAmount,
        igstRate: gstLine.igstRate,
        igstAmount: gstLine.igstAmount,
        cessAmount: gstLine.cessAmount,
        totalGst: gstLine.totalGst,
        taxConfigSource: gstLine.taxConfigSource,
        taxConfigVersion: gstLine.taxConfigVersion,
      };
    }
  }

  // Customer payable total NEVER increases; tax is reverse-calculated from GST-inclusive prices
  const tax = gstResult.totals.customerTaxShown;
  const payableBeforePoints = Math.max(0, calculatedSubtotal - discount + shipping);

  // Guard against zero-cost / negative invoicing: every checkout must have a payable amount.
  if (payableBeforePoints < 1) {
    throw new AppError('Checkout total must be at least ₹1', 400);
  }

  // Loyalty points redemption (authoritative server-side balance & cap validation)
  const useLoyaltyPoints = Boolean(req.body?.useLoyaltyPoints);
  const rawRequestedPoints = req.body?.requestedLoyaltyPoints;
  let loyaltyPointsUsed = 0;

  if (rawRequestedPoints !== undefined) {
    if (
      typeof rawRequestedPoints !== 'number' ||
      !Number.isInteger(rawRequestedPoints) ||
      rawRequestedPoints < 0
    ) {
      throw new AppError('Invalid loyalty points amount requested', 400, 'INVALID_LOYALTY_POINTS');
    }
  }

  if (useLoyaltyPoints) {
    if (
      typeof rawRequestedPoints !== 'number' ||
      !Number.isInteger(rawRequestedPoints) ||
      rawRequestedPoints <= 0
    ) {
      throw new AppError(
        'requestedLoyaltyPoints must be a positive whole number when useLoyaltyPoints is true',
        400,
        'INVALID_LOYALTY_POINTS'
      );
    }
  }

  if (useLoyaltyPoints || (typeof rawRequestedPoints === 'number' && rawRequestedPoints > 0)) {
    const ledgerBalance = await getLedgerBalance(req.user.id);
    // Razorpay requires at least ₹1 payable, so cap redeemable points at payableBeforePoints - 1
    // when balance would otherwise reduce payable below ₹1; still reject tampered requests > payableBeforePoints.
    const maxPayableCap = Math.floor(payableBeforePoints);
    const requestedPoints = rawRequestedPoints as number;

    if (requestedPoints > ledgerBalance) {
      throw new AppError(
        `Requested ${requestedPoints} reward points exceed your available balance of ${ledgerBalance} points.`,
        400,
        'INVALID_LOYALTY_POINTS'
      );
    }
    if (requestedPoints > maxPayableCap) {
      throw new AppError(
        `Requested ${requestedPoints} reward points exceed the payable order total.`,
        400,
        'INVALID_LOYALTY_POINTS'
      );
    }

    const rawApplied = Math.min(requestedPoints, ledgerBalance, maxPayableCap);

    // Ensure final total stays >= ₹1 so Razorpay checkout succeeds
    loyaltyPointsUsed = payableBeforePoints - rawApplied < 1 ? Math.max(0, maxPayableCap - 1) : rawApplied;
  }

  const calculatedTotal = Math.max(0, payableBeforePoints - loyaltyPointsUsed);

  // 5. Create Order
  const orderId = new mongoose.Types.ObjectId();
  const { rawToken, tokenHash, expiresAt: trackingExpiresAt } = generateTrackingToken();
  const orderData = {
    _id: orderId,
    trackingTokenHash: tokenHash,
    trackingTokenCreatedAt: new Date(),
    trackingTokenExpiresAt: trackingExpiresAt,
    orderNumber: generateOrderNumber(),
    userId: req.user.id,
    items: orderItems,
    shippingAddress: {
      fullName: address.fullName,
      phone: address.phone,
      alternatePhone: address.alternatePhone,
      addressLine1: address.addressLine1,
      addressLine2: address.addressLine2,
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country,
      landmark: address.landmark,
      addressType: address.addressType,
    },
    billingAddress: billingAddressInput
      ? {
          fullName: billingAddressInput.fullName || address.fullName,
          phone: billingAddressInput.phone || address.phone,
          addressLine1: billingAddressInput.addressLine1 || address.addressLine1,
          addressLine2: billingAddressInput.addressLine2,
          city: billingAddressInput.city || address.city,
          state: billingAddressInput.state || address.state,
          postalCode: billingAddressInput.postalCode || address.postalCode,
          country: billingAddressInput.country || address.country,
          addressType: billingAddressInput.addressType || address.addressType,
        }
      : undefined,
    customerGstin: gstResult.customerGstin,
    gstSummarySnapshot: {
      registrationMode: gstResult.registrationMode,
      documentType: gstResult.documentType,
      financialYear: gstResult.financialYear,
      isB2B: gstResult.isB2B,
      customerGstin: gstResult.customerGstin,
      supplierState: gstResult.supplierState,
      supplierStateCode: gstResult.supplierStateCode,
      placeOfSupply: gstResult.placeOfSupply,
      placeOfSupplyStateCode: gstResult.placeOfSupplyStateCode,
      isInterState: gstResult.isInterState,
      isUtgst: gstResult.isUtgst,
        mandatoryDeclaration: gstResult.mandatoryDeclaration,
      taxableValue: gstResult.totals.taxableValue,
      cgst: gstResult.totals.cgst,
      sgst: gstResult.totals.sgst,
      utgst: gstResult.totals.utgst,
      igst: gstResult.totals.igst,
      cess: gstResult.totals.cess,
      totalGst: gstResult.totals.totalGst,
      shippingTaxable: gstResult.totals.shippingTaxable,
      shippingGst: gstResult.totals.shippingGst,
      compositionLiabilityWorking: gstResult.totals.compositionLiabilityWorking,
      configVersion: gstResult.supplierSnapshot.configVersion,
        supplierSnapshot: gstResult.supplierSnapshot,
        taxDeterminationAt: new Date(),
      exceptions: gstResult.exceptions,
    },
    subtotal: calculatedSubtotal,
    discount,
    shipping,
    tax,
    total: calculatedTotal,
    initialSubtotal: calculatedSubtotal,
    initialDiscount: discount,
    initialShipping: shipping,
    initialTotal: calculatedTotal,
    loyaltyPointsUsed,
    initialLoyaltyPointsUsed: loyaltyPointsUsed,
    freeShippingThresholdSnapshot: storeSettings.freeShippingThreshold,
    shippingFeeSnapshot: storeSettings.standardShippingFee,
    qualifiedForFreeShipping: shipping === 0,
    freeShippingReason: shipping === 0 ? (allItemsFreeDelivery ? 'ALL_ITEMS_FREE' : 'THRESHOLD') : 'NONE',
    currency: 'INR',
    status: 'PENDING',
    paymentStatus: 'PENDING',
    idempotencyKey,
    ...orderCouponFields,
  };

  // N-M16: Atomically reserve inventory stock for the order before acceptance
  await InventoryAllocationService.reserveInventoryForOrder(orderId, cartAllocations);

  // Reserve coupon usage atomically before accepting checkout at the discounted price
  if (orderCouponFields.couponId && discount > 0) {
    try {
      await reserveCouponForOrder({
        couponId: orderCouponFields.couponId,
        userId: req.user.id,
        orderId,
        discountAmount: discount,
      });
    } catch (couponErr) {
      // If coupon reservation fails, release the stock reservation
      await InventoryAllocationService.releaseInventoryReservation(orderId, 'COUPON_RESERVATION_FAILED').catch(() => {});
      throw couponErr;
    }
  }

  // Reserve loyalty points atomically in the same checkout sequence
  if (loyaltyPointsUsed > 0) {
    try {
      await reserveLoyaltyPointsForOrder({
        userId: req.user.id,
        orderId,
        points: loyaltyPointsUsed,
        orderNumber: orderData.orderNumber,
      });
    } catch (loyaltyErr) {
      await InventoryAllocationService.releaseInventoryReservation(orderId, 'LOYALTY_RESERVATION_FAILED').catch(() => {});
      if (orderCouponFields.couponId && discount > 0) {
        await releaseCouponReservation(orderId, 'LOYALTY_RESERVATION_FAILED').catch(() => {});
      }
      throw loyaltyErr;
    }
  }

  let newOrder: IOrder | null = null;
  let saveAttempts = 0;
  const maxSaveAttempts = 3;

  while (!newOrder) {
    saveAttempts++;
    try {
      newOrder = await new Order(orderData).save();
    } catch (error: unknown) {
      const isDuplicateKey =
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 11000;
      const keyPattern =
        error !== null && typeof error === 'object' && 'keyPattern' in error
          ? (error as { keyPattern?: Record<string, unknown> }).keyPattern
          : undefined;

      // O-H7: Retry with a fresh orderNumber on random 6-digit orderNumber collision
      if (isDuplicateKey && keyPattern?.orderNumber && saveAttempts < maxSaveAttempts) {
        orderData.orderNumber = generateOrderNumber();
        continue;
      }

      // N-M16: Release stock/coupon/loyalty reservations on order creation failure
      await InventoryAllocationService.releaseInventoryReservation(orderId, 'ORDER_CREATION_FAILED').catch((relErr: unknown) => {
        console.error(JSON.stringify({
          level: 'ERROR',
          event: 'STOCK_RESERVATION_RELEASE_FAILURE',
          orderId: orderId.toString(),
          reason: 'ORDER_CREATION_FAILED',
          message: relErr instanceof Error ? relErr.message : String(relErr),
        }));
      });

      if (orderCouponFields.couponId && discount > 0) {
        await releaseCouponReservation(orderId, 'ORDER_CREATION_FAILED').catch((releaseErr: unknown) => {
          console.error(JSON.stringify({
            level: 'ERROR',
            event: 'COUPON_RELEASE_FAILURE',
            orderId: orderId.toString(),
            reason: 'ORDER_CREATION_FAILED',
            message: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
          }));
        });
      }

      if (loyaltyPointsUsed > 0) {
        await restoreLoyaltyPointsForOrder(orderId, 'ORDER_CREATION_FAILED').catch((relErr: unknown) => {
          console.error(JSON.stringify({
            level: 'ERROR',
            event: 'LOYALTY_RELEASE_FAILURE',
            orderId: orderId.toString(),
            reason: 'ORDER_CREATION_FAILED',
            message: relErr instanceof Error ? relErr.message : String(relErr),
          }));
        });
      }

      // A concurrent submit can win the unique idempotency key race. Return the
      // already-created order instead of failing the checkout with a 500.
      if (isDuplicateKey && idempotencyKey && keyPattern?.idempotencyKey) {
        const existingOrder = await Order.findOne({ idempotencyKey, userId: req.user.id });
        if (existingOrder) {
          return res.status(200).json({
            status: 'success',
            data: sanitizeCustomerOrder(existingOrder),
            message: 'Order already created (idempotent return)',
          });
        }
      }

      throw error;
    }
  }

  const createdPayload = sanitizeCustomerOrder(newOrder);

  res.status(201).json({
    status: 'success',
    data: {
      ...createdPayload,
      shareableTrackingToken: rawToken,
    }
  });
});

// L1: Explicit allowlist serializer for customer-facing order payloads.
// Internal operational fields (idempotencyKey, cancellationOperations, lastError,
// couponId, trackingTokenHash, expiryCleanup, paymentAttemptLockExpiresAt,
// staffNotes) are strictly excluded.
export function sanitizeCustomerOrder(orderDoc: any): Record<string, unknown> {
  const raw = typeof orderDoc.toObject === 'function' ? orderDoc.toObject() : { ...orderDoc };
  return {
    _id: raw._id,
    orderNumber: raw.orderNumber,
    userId: raw.userId,
    items: raw.items,
    shippingAddress: raw.shippingAddress,
    subtotal: raw.subtotal,
    discount: raw.discount,
    loyaltyPointsUsed: raw.loyaltyPointsUsed ?? 0,
    tax: raw.tax,
    shipping: raw.shipping,
    total: raw.total,
    couponCode: raw.couponCode,
    currency: raw.currency,
    status: raw.status,
    paymentStatus: raw.paymentStatus,
    paymentMethod: raw.paymentMethod,
    isCustomized: raw.isCustomized,
    placedAt: raw.placedAt,
    cancelledAt: raw.cancelledAt,
    cancellationReason: raw.cancellationReason,
    partiallyCancelled: raw.partiallyCancelled ?? false,
    refundStatus: raw.refundStatus,
    tracking: raw.tracking,
    notes: raw.notes,
    exchangeForReturnId: raw.exchangeForReturnId,
    exchangeSourceOrderNumber: raw.exchangeSourceOrderNumber,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

export function sanitizeCustomerReturn(returnDoc: any): Record<string, unknown> {
  return serializeCustomerReturn(returnDoc) as unknown as Record<string, unknown>;
}

export function sanitizeCustomerRefund(refundDoc: any): Record<string, unknown> {
  const obj = typeof refundDoc.toObject === 'function' ? refundDoc.toObject() : { ...refundDoc };
  delete obj.initiatedByRole;
  delete obj.initiatedBy;
  delete obj.submissionClaimToken;
  delete obj.accountingSettlementStatus;
  delete obj.gatewayIdempotencyKey;
  delete obj.lastReconciliationError;
  delete obj.internalNotes;
  delete obj.fencingToken;
  return obj;
}

function sanitizeCustomerShipment(shipmentDoc: any): Record<string, unknown> | null {
  if (!shipmentDoc) return null;
  const obj = typeof shipmentDoc.toObject === 'function' ? shipmentDoc.toObject() : { ...shipmentDoc };
  delete obj.providerShipmentId;
  delete obj.labelUrl;
  delete obj.pickupId;
  delete obj.manifestUrl;
  return obj;
}

interface ProductOrderMetadata {
  slug?: string;
  images?: string[];
  variants?: Array<{ _id?: mongoose.Types.ObjectId; color?: string; images?: string[] }>;
}

async function loadProductSlugMap(
  orderPayloads: Array<{ items?: unknown }>
): Promise<Map<string, ProductOrderMetadata>> {
  const productIds = Array.from(
    new Set(
      orderPayloads.flatMap((o) =>
        (Array.isArray(o.items) ? o.items : [])
          .map((item: any) => String(item?.productId || ""))
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
      )
    )
  );
  const metaByProductId = new Map<string, ProductOrderMetadata>();
  if (productIds.length > 0) {
    const products = await Product.find({ _id: { $in: productIds } } as any)
      .select("_id slug images variants._id variants.color variants.images")
      .lean<Array<{ _id: mongoose.Types.ObjectId } & ProductOrderMetadata>>();
    for (const p of products) {
      metaByProductId.set(String(p._id), {
        slug: p.slug,
        images: p.images,
        variants: p.variants,
      });
    }
  }
  return metaByProductId;
}

function resolveFallbackOrderItemImage(
  item: any,
  meta?: ProductOrderMetadata
): string | undefined {
  if (!meta) return item?.productImage;

  const variants = Array.isArray(meta.variants) ? meta.variants : [];
  const variantIdStr = item?.variantId ? String(item.variantId) : "";
  const matchedVariant = variantIdStr
    ? variants.find((v) => String(v._id) === variantIdStr)
    : undefined;

  let variantImages: string[] = Array.isArray(matchedVariant?.images)
    ? matchedVariant.images.filter(Boolean)
    : [];

  if (variantImages.length === 0) {
    const colorKey = (item?.selectedColor || matchedVariant?.color || "").trim().toLowerCase();
    if (colorKey) {
      const sameColor = variants.find(
        (v) =>
          v.color &&
          v.color.trim().toLowerCase() === colorKey &&
          Array.isArray(v.images) &&
          v.images.length > 0
      );
      if (sameColor?.images) {
        variantImages = sameColor.images.filter(Boolean);
      }
    }
  }

  const preferredVariantImage = variantImages[0];

  // If no snapshot image was saved, use the ordered variant's first image (then product image)
  if (!item?.productImage) {
    return preferredVariantImage || meta.images?.[0] || item?.productImage;
  }

  // For non-customized orders, if the saved snapshot image isn't in the ordered variant's images
  // (e.g. legacy orders that saved root product.images[0] or a deleted URL), prefer the variant's image.
  if (!item?.isCustomized && preferredVariantImage && !variantImages.includes(item.productImage)) {
    return preferredVariantImage;
  }

  return item.productImage;
}

function withItemSlugs<T extends { items?: unknown }>(
  orderPayload: T,
  metaMap: Map<string, ProductOrderMetadata>
): T {
  const items = Array.isArray(orderPayload.items) ? orderPayload.items : [];
  return {
    ...orderPayload,
    items: items.map((item: any) => {
      const meta = metaMap.get(String(item?.productId));
      return {
        ...item,
        productSlug: meta?.slug || item?.productSlug,
        productImage: resolveFallbackOrderItemImage(item, meta) || "",
      };
    }),
  };
}

export const getOrders = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    throw new AppError('Unauthorized', 401);
  }

  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  const rawLimit = req.query.limit ? parseInt(String(req.query.limit), 10) : undefined;
  const limit = rawLimit ? Math.min(Math.max(1, rawLimit), 100) : 20;

  const [total, activeTotal] = await Promise.all([
    Order.countDocuments({ userId: req.user.id }),
    Order.countDocuments({
      userId: req.user.id,
      $nor: [{ status: 'EXPIRED', paymentStatus: { $nin: ['PAID', 'REFUNDED'] } }],
    }),
  ]);
  const orders = await Order.find({ userId: req.user.id })
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  if (orders.length === 0) {
    res.status(200).json({
      status: 'success',
      data: [],
      pagination: { page, limit, total, activeTotal, totalPages: Math.ceil(total / limit) || 1 }
    });
    return;
  }

  const orderIds = orders.map((order) => order._id);

  // The customer order list needs returns/refunds to derive an accurate status
  // (returned, refunded, partially cancelled, payment failed). Fetch them in
  // bulk so the list endpoint stays a constant number of queries.
  const [returns, refunds] = await Promise.all([
    mongoose.model('ReturnRequest').find({
      orderId: { $in: orderIds },
      userId: req.user.id
    }),
    mongoose.model('Refund').find({
      orderId: { $in: orderIds },
      userId: req.user.id
    })
  ]);

  const returnsByOrder = new Map<string, unknown[]>();
  for (const ret of returns) {
    const key = String(ret.orderId);
    const list = returnsByOrder.get(key) ?? [];
    list.push(sanitizeCustomerReturn(ret));
    returnsByOrder.set(key, list);
  }

  const refundsByOrder = new Map<string, unknown[]>();
  for (const refund of refunds) {
    const key = String(refund.orderId);
    const list = refundsByOrder.get(key) ?? [];
    list.push(sanitizeCustomerRefund(refund));
    refundsByOrder.set(key, list);
  }

  const orderPayloads = orders.map((order) => ({
    order,
    payload: sanitizeCustomerOrder(order),
  }));
  const slugByProductId = await loadProductSlugMap(orderPayloads.map((entry) => entry.payload));

  const payload = orderPayloads.map(({ order, payload: orderPayload }) => {
    const key = String(order._id);
    return {
      ...withItemSlugs(orderPayload, slugByProductId),
      returns: returnsByOrder.get(key) ?? [],
      refunds: refundsByOrder.get(key) ?? []
    };
  });

  res.status(200).json({
    status: 'success',
    data: payload,
    pagination: { page, limit, total, activeTotal, totalPages: Math.ceil(total / limit) || 1 }
  });
});

export const getOrder = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    throw new AppError('Unauthorized', 401);
  }

  const orderIdStr = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (!orderIdStr || orderIdStr === 'undefined') {
    throw new AppError('Invalid order ID', 400);
  }

  let order = null;
  if (mongoose.Types.ObjectId.isValid(orderIdStr)) {
    order = await Order.findOne({ _id: orderIdStr, userId: req.user.id } as any);
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: orderIdStr, userId: req.user.id } as any);
  }

  if (!order) {
    throw new AppError('Order not found', 404);
  }

  // Fetch associated refunds safely for the customer
  const rawRefunds = await mongoose.model('Refund').find({ orderId: order._id, userId: req.user.id });
  const refunds = rawRefunds.map(sanitizeCustomerRefund);

  // Fetch returns safely for the customer
  const rawReturns = await mongoose.model('ReturnRequest').find({ orderId: order._id, userId: req.user.id });
  const returns = rawReturns.map(sanitizeCustomerReturn);

  // Fetch shipment if available
  const rawShipment = await mongoose.model('Shipment').findOne({ orderId: order._id });
  const shipment = sanitizeCustomerShipment(rawShipment);

  const orderPayload = sanitizeCustomerOrder(order);
  const singleSlugMap = await loadProductSlugMap([orderPayload]);

  res.status(200).json({
    status: 'success',
    data: {
      ...withItemSlugs(orderPayload, singleSlugMap),
      refunds,
      returns,
      shipment,
      hasActiveTrackingToken: Boolean(order.trackingTokenHash && !order.trackingTokenRevokedAt && (!order.trackingTokenExpiresAt || order.trackingTokenExpiresAt > new Date())),
      isTrackingTokenRevoked: Boolean(order.trackingTokenRevokedAt),
      trackingTokenExpiresAt: order.trackingTokenExpiresAt,
    }
  });
});

export const cancelOrder = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    throw new AppError('Unauthorized', 401);
  }

  const orderIdStr = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!orderIdStr || !mongoose.Types.ObjectId.isValid(orderIdStr)) {
    throw new AppError('Invalid order ID', 400);
  }

  // Ownership check stays at the controller boundary so a customer can never
  // cancel another customer's order.
  const ownedOrder = await Order.findOne({ _id: orderIdStr, userId: req.user.id } as any);
  if (!ownedOrder) {
    throw new AppError('Order not found', 404);
  }

  const reason = req.body?.reason || 'CUSTOMER_CANCELLED';

  // The order is marked CANCELLED first and the refund is attempted afterwards.
  // A slow/failing gateway must never make the cancellation disappear from the
  // admin panel; failures are surfaced so the refund can be retried.
  const result = await cancelOrderWithRefund({
    orderId: ownedOrder._id.toString(),
    actorId: req.user.id,
    actorRole: req.user.role,
    reason,
    source: 'CUSTOMER',
    enforceCustomPrintLock: true,
  });

  let message = 'Order cancelled successfully';
  if (result.refund) {
    message =
      result.refund.status === 'PROCESSED'
        ? 'Order cancelled and refund processed successfully'
        : 'Order cancelled. Your refund is being processed automatically.';
  } else if (result.refundError) {
    message = 'Order cancelled. The automatic refund could not be started and will be retried by our team.';
  }

  res.status(200).json({
    status: 'success',
    data: sanitizeCustomerOrder(result.order),
    refund: result.refund,
    refundError: result.refundError,
    inventoryError: result.inventoryError,
    message
  });
});

export const cancelOrderItems = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    throw new AppError('Unauthorized', 401);
  }

  const orderIdStr = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!orderIdStr || !mongoose.Types.ObjectId.isValid(orderIdStr)) {
    throw new AppError('Invalid order ID', 400);
  }

  const ownedOrder = await Order.findOne({ _id: orderIdStr, userId: req.user.id } as any);
  if (!ownedOrder) {
    throw new AppError('Order not found', 404);
  }

  // Support items array, or single item via params / body
  const body = req.body || {};
  const paramItemId = Array.isArray(req.params.itemId) ? req.params.itemId[0] : req.params.itemId;
  const items = Array.isArray(body.items) && body.items.length > 0
    ? body.items
    : paramItemId
    ? [{ itemId: paramItemId, quantity: body.quantity }]
    : body.itemId
    ? [{ itemId: body.itemId, quantity: body.quantity }]
    : [];

  if (items.length === 0) {
    throw new AppError('At least one item must be specified for cancellation', 400);
  }

  const reason = body.reason || 'CUSTOMER_PARTIAL_CANCELLED';

  const result = await cancelOrderItemsWithRefund({
    orderId: ownedOrder._id.toString(),
    items,
    operationId: body.operationId,
    actorId: req.user.id,
    actorRole: req.user.role,
    reason,
    source: 'CUSTOMER',
    enforceCustomPrintLock: true,
  });

  let message = result.fullyCancelled
    ? 'All items cancelled and order cancelled successfully'
    : 'Selected item(s) cancelled successfully';

  if (result.refund) {
    message =
      result.refund.status === 'PROCESSED'
        ? `${message}. Refund processed successfully.`
        : `${message}. Refund is being processed automatically.`;
  } else if (result.refundError) {
    message = `${message}. The automatic refund could not be started and will be retried by our team.`;
  }

  res.status(200).json({
    status: 'success',
    data: sanitizeCustomerOrder(result.order),
    refund: result.refund,
    refundAmount: result.refundAmount,
    refundError: result.refundError,
    inventoryError: result.inventoryError,
    fullyCancelled: result.fullyCancelled,
    operationId: result.operationId,
    message
  });
});

function readItemId(req: AuthRequest) {
  const value = req.params.itemId;
  return Array.isArray(value) ? value[0] : value;
}

function findOrderItem(order: IOrder, itemId: string) {
  return order.items.find((item) => item._id?.toString() === itemId);
}

export const approveOrderMockup = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) throw new AppError('Unauthorized', 401);

  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const itemId = readItemId(req);
  if (!orderId || !mongoose.Types.ObjectId.isValid(orderId) || !itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
    throw new AppError('Invalid order or item ID', 400);
  }

  const rawNote = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 1000) : '';
  const note = rawNote || 'Mockup approved by customer';

  const order = await Order.findOneAndUpdate(
    {
      _id: orderId,
      userId: req.user.id,
      items: { $elemMatch: { _id: itemId, approvalStatus: 'mockup_sent', mockupImages: { $exists: true, $ne: [] } } },
    },
    {
      $set: { 'items.$.approvalStatus': 'approved' },
      $push: {
        'items.$.approvalHistory': {
          status: 'approved',
          note,
          actor: 'customer',
          timestamp: new Date(),
        },
      },
    },
    { returnDocument: 'after' }
  );

  if (!order) {
    const current = await Order.findOne({ _id: orderId, userId: req.user.id });
    if (!current) throw new AppError('Order not found', 404);
    const item = findOrderItem(current, itemId);
    if (!item) throw new AppError('Order item not found', 404);
    throw new AppError(`Mockup approval is not allowed from ${item.approvalStatus || 'pending_design'}`, 409);
  }

  await AuditLog.create({
    actorId: req.user.id,
    actorRole: req.user.role,
    action: 'CUSTOMER_MOCKUP_APPROVED',
    entityType: 'ORDER_ITEM',
    entityId: itemId,
    metadata: { orderId, note: req.body.note },
  });

  notificationService.notify({
    eventType: 'MOCKUP_APPROVED',
    entityType: 'ORDER',
    entityId: order._id,
    recipientEmail: req.user.email || 'support@virasatclub.com',
    data: { orderNumber: order.orderNumber },
  });

  res.status(200).json({
    status: 'success',
    data: sanitizeCustomerOrder(order),
    message: 'Mockup approved successfully',
  });
});

export const requestOrderRevision = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) throw new AppError('Unauthorized', 401);

  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const itemId = readItemId(req);
  if (!orderId || !mongoose.Types.ObjectId.isValid(orderId) || !itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
    throw new AppError('Invalid order or item ID', 400);
  }

  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 1000) : '';
  if (!note) throw new AppError('Revision note is required (max 1000 characters)', 400);

  const order = await Order.findOneAndUpdate(
    {
      _id: orderId,
      userId: req.user.id,
      items: { $elemMatch: { _id: itemId, approvalStatus: 'mockup_sent', mockupImages: { $exists: true, $ne: [] } } },
    },
    {
      $set: { 'items.$.approvalStatus': 'revision_requested' },
      $push: {
        'items.$.approvalHistory': {
          status: 'revision_requested',
          note,
          actor: 'customer',
          timestamp: new Date(),
        },
      },
    },
    { returnDocument: 'after' }
  );

  if (!order) {
    const current = await Order.findOne({ _id: orderId, userId: req.user.id });
    if (!current) throw new AppError('Order not found', 404);
    const item = findOrderItem(current, itemId);
    if (!item) throw new AppError('Order item not found', 404);
    throw new AppError(`Revision request is not allowed from ${item.approvalStatus || 'pending_design'}`, 409);
  }

  await AuditLog.create({
    actorId: req.user.id,
    actorRole: req.user.role,
    action: 'CUSTOMER_REVISION_REQUESTED',
    entityType: 'ORDER_ITEM',
    entityId: itemId,
    metadata: { orderId, note },
  });

  notificationService.notify({
    eventType: 'MOCKUP_REVISION_REQUESTED',
    entityType: 'ORDER',
    entityId: order._id,
    recipientEmail: 'support@virasatclub.com',
    data: { orderNumber: order.orderNumber, note },
  });

  res.status(200).json({
    status: 'success',
    data: sanitizeCustomerOrder(order),
    message: 'Revision requested successfully',
  });
});

// Regenerate shareable tracking token for order owner
export const regenerateTrackingToken = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) throw new AppError('Unauthorized', 401);
  const orderIdStr = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  let order = null;
  if (mongoose.Types.ObjectId.isValid(orderIdStr)) {
    order = await Order.findOne({ _id: orderIdStr, userId: req.user.id });
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: orderIdStr, userId: req.user.id });
  }
  if (!order) throw new AppError('Order not found', 404);
  if (order.status === 'CANCELLED' || order.status === 'EXPIRED') {
    throw new AppError('Tracking links cannot be generated for cancelled or expired orders', 400, 'ORDER_NOT_TRACKABLE');
  }

  const { rawToken, tokenHash, expiresAt } = generateTrackingToken();
  order.trackingTokenHash = tokenHash;
  order.trackingTokenCreatedAt = new Date();
  order.trackingTokenExpiresAt = expiresAt;
  order.trackingTokenRevokedAt = undefined;
  await order.save();

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
  res.status(200).json({
    success: true,
    status: 'success',
    data: {
      trackingToken: rawToken,
      expiresAt,
      shareUrl: `${siteUrl}/track/${rawToken}`,
    },
  });
});

// Revoke shareable tracking token for order owner
export const revokeTrackingToken = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user) throw new AppError('Unauthorized', 401);
  const orderIdStr = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  let order = null;
  if (mongoose.Types.ObjectId.isValid(orderIdStr)) {
    order = await Order.findOne({ _id: orderIdStr, userId: req.user.id });
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: orderIdStr, userId: req.user.id });
  }
  if (!order) throw new AppError('Order not found', 404);

  order.trackingTokenRevokedAt = new Date();
  await order.save();

  res.status(200).json({
    success: true,
    status: 'success',
    message: 'Tracking link has been revoked',
  });
});

// Public unauthenticated tracking endpoint protected by strict token validation and rate limiting
export const getPublicOrderTracking = catchAsync(async (req: Request, res: Response) => {
  const token = req.params.token;
  if (!token || typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token.trim())) {
    throw new AppError('Tracking information not found or link has expired', 404, 'NOT_FOUND');
  }

  const tokenHash = hashTrackingToken(token.trim());
  const order = await Order.findOne({ trackingTokenHash: tokenHash }).lean();

  if (!order) {
    throw new AppError('Tracking information not found or link has expired', 404, 'NOT_FOUND');
  }

  if (order.trackingTokenRevokedAt) {
    throw new AppError('This tracking link has been revoked by the customer', 410, 'TRACKING_REVOKED');
  }

  if (
    (order.trackingTokenExpiresAt && new Date(order.trackingTokenExpiresAt) < new Date()) ||
    order.status === 'CANCELLED' ||
    order.status === 'EXPIRED'
  ) {
    throw new AppError('Tracking information not found or link has expired', 404, 'NOT_FOUND');
  }

  // Set security and privacy headers (no-cache and search engine noindex)
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');

  // Fetch associated shipment if available
  const shipment = await Shipment.findOne({ orderId: order._id }).lean();

  // Mask recipient name: e.g. "Arun Kumar" -> "Arun K."
  const nameParts = (order.shippingAddress.fullName || '').trim().split(/\s+/);
  let maskedName = 'Valued Customer';
  if (nameParts.length === 1 && nameParts[0]) {
    maskedName = nameParts[0].length > 2
      ? `${nameParts[0].charAt(0)}****${nameParts[0].charAt(nameParts[0].length - 1)}`
      : nameParts[0];
  } else if (nameParts.length > 1) {
    maskedName = `${nameParts[0]} ${nameParts[nameParts.length - 1].charAt(0)}.`;
  }

  // Sanitized delivery milestones
  const timeline = [
    { stage: 'CONFIRMED', label: 'Order Confirmed', completed: ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status), timestamp: order.createdAt },
    { stage: 'PROCESSING', label: 'Order Processing', completed: ['PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status) },
    { stage: 'PACKED', label: 'Packed at Warehouse', completed: Boolean(shipment) || ['SHIPPED', 'DELIVERED'].includes(order.status) },
    { stage: 'SHIPPED', label: 'Handed to Courier', completed: Boolean(shipment && ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(shipment.status)) || ['SHIPPED', 'DELIVERED'].includes(order.status) },
    { stage: 'DELIVERED', label: 'Delivered', completed: order.status === 'DELIVERED' || shipment?.status === 'DELIVERED', timestamp: order.deliveredAt },
  ];

  // Strict allowlist: Never leak full street address, phone, email, payment amounts, or transaction IDs
  res.status(200).json({
    success: true,
    data: {
      orderNumber: order.orderNumber,
      status: order.status,
      createdAt: order.createdAt,
      recipient: {
        maskedName,
        destinationCity: order.shippingAddress.city,
        destinationState: order.shippingAddress.state,
      },
      timeline,
      shipment: shipment ? {
        carrier: shipment.carrier,
        awbNumber: shipment.awbNumber || shipment.trackingNumber,
        trackingUrl: sanitizeTrackingUrl(shipment.trackingUrl),
        status: shipment.status,
        trackingHistory: Array.isArray(shipment.trackingHistory)
          ? shipment.trackingHistory.map(evt => ({
              status: evt.status,
              location: evt.location,
              description: evt.description,
              timestamp: evt.timestamp,
            }))
          : [],
      } : null,
      items: order.items.map(i => ({
        productName: i.productName,
        productImage: i.productImage,
        selectedSize: i.selectedSize,
        selectedColor: i.selectedColor,
        quantity: i.quantity,
      })),
    },
  });
});
