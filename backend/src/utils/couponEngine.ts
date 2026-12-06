import { Coupon, DiscountType, CouponStatus } from "../models/Coupon";
import { getActiveUserCouponUsageCount } from "../services/coupon/couponReservationService";
import { AppError } from "../utils/AppError";
interface EligibleCalculationResult {
  coupon: {
    id: string;
    code: string;
    description?: string;
    discountType: string;
    discountValue: number;
  };
  eligibleSubtotal: number;
  discountAmount: number;
}

export const validateAndCalculateCouponDiscount = async (
  code: string,
  userId: string,
  cartItems: any[]
): Promise<EligibleCalculationResult> => {
  const normalizedCode = code.trim().toUpperCase();
  const coupon = await Coupon.findOne({ code: normalizedCode });

  if (!coupon) {
    throw new AppError("Invalid coupon code", 400, "COUPON_NOT_FOUND");
  }

  if (coupon.status !== CouponStatus.ACTIVE) {
    throw new AppError("Coupon is no longer active", 400, "COUPON_INACTIVE");
  }

  if (coupon.influencerUserId && coupon.influencerUserId.toString() === userId.toString()) {
    throw new AppError("You cannot use your own influencer coupon code", 400, "SELF_REFERRAL_NOT_ALLOWED");
  }

  const now = new Date();
  if (coupon.startsAt && now < new Date(coupon.startsAt)) {
    throw new AppError("Coupon is not active yet", 400, "COUPON_NOT_STARTED");
  }

  if (coupon.expiresAt && now > new Date(coupon.expiresAt)) {
    throw new AppError("Coupon has expired", 400, "COUPON_EXPIRED");
  }

  if (coupon.usageLimit) {
    const totalUsageAndReservations = coupon.usedCount + (coupon.reservedCount || 0);
    if (totalUsageAndReservations >= coupon.usageLimit) {
      throw new AppError("Coupon usage limit has been reached", 400, "COUPON_LIMIT_REACHED");
    }
  }

  if (coupon.perUserUsageLimit) {
    const userUsageCount = await getActiveUserCouponUsageCount(coupon._id, userId);
    if (userUsageCount >= coupon.perUserUsageLimit) {
      throw new AppError("You have already used this coupon maximum allowed times", 400, "COUPON_USER_LIMIT_REACHED");
    }
  }

  // Calculate eligible item subtotal based on applicability restrictions
  let eligibleSubtotal = 0;

  const hasProductRestriction = coupon.applicableProductIds && coupon.applicableProductIds.length > 0;
  const hasCategoryRestriction = coupon.applicableCategoryIds && coupon.applicableCategoryIds.length > 0;
  const hasThemeRestriction = coupon.applicableThemeIds && coupon.applicableThemeIds.length > 0;

  const appProductSet = new Set(coupon.applicableProductIds.map((id) => id.toString()));
  const appCategorySet = new Set(coupon.applicableCategoryIds.map((id) => id.toString()));
  const appThemeSet = new Set(coupon.applicableThemeIds.map((id) => id.toString()));

  for (const item of cartItems) {
    const product = item.productId;
    if (!product || item.isAvailable === false) continue;

    const productIdStr = (product._id || product).toString();
    const categoryIdStr = product.categoryId ? (product.categoryId._id || product.categoryId).toString() : "";
    const themeIdStrs = product.themeIds ? product.themeIds.map((t: any) => (t._id || t).toString()) : [];

    let isEligible = true;

    if (hasProductRestriction || hasCategoryRestriction || hasThemeRestriction) {
      isEligible = false;

      if (hasProductRestriction && appProductSet.has(productIdStr)) {
        isEligible = true;
      }
      if (hasCategoryRestriction && categoryIdStr && appCategorySet.has(categoryIdStr)) {
        isEligible = true;
      }
      if (hasThemeRestriction && themeIdStrs.some((tid: any) => appThemeSet.has(tid))) {
        isEligible = true;
      }
    }

    if (isEligible) {
      if (typeof item.lineTotal !== "number" || !Number.isFinite(item.lineTotal)) {
        throw new AppError("Invalid item lineTotal for coupon calculation", 400, "COUPON_INVALID_LINE_TOTAL");
      }
      eligibleSubtotal += item.lineTotal;
    }
  }

  if (eligibleSubtotal <= 0) {
    throw new AppError("Coupon is not applicable to any items in your cart", 400, "COUPON_NOT_APPLICABLE");
  }

  if (coupon.minOrderValue && eligibleSubtotal < coupon.minOrderValue) {
    throw new AppError(
      `Minimum order subtotal of ₹${coupon.minOrderValue.toLocaleString()} required for this coupon`,
      400,
      "COUPON_MIN_VALUE_NOT_MET"
    );
  }

  let discountAmount = 0;
  if (coupon.discountType === DiscountType.PERCENTAGE) {
    discountAmount = Math.round((eligibleSubtotal * coupon.discountValue) / 100);
    if (coupon.maxDiscountAmount && discountAmount > coupon.maxDiscountAmount) {
      discountAmount = coupon.maxDiscountAmount;
    }
  } else {
    discountAmount = Math.min(coupon.discountValue, eligibleSubtotal);
  }
  // Defence in depth: a discount can never exceed the eligible subtotal or
  // reduce the payable subtotal below ₹1 (prevents flat coupons like FLAT100
  // from making ₹100 items free in cart before checkout rejects ₹0 totals).
  if (!Number.isFinite(eligibleSubtotal) || !Number.isFinite(discountAmount)) {
    throw new AppError("Could not compute a valid coupon discount", 400, "COUPON_CALCULATION_ERROR");
  }
  discountAmount = Math.min(Math.max(0, discountAmount), Math.max(0, eligibleSubtotal));

  if (eligibleSubtotal - discountAmount < 1) {
    if (coupon.discountType === DiscountType.FIXED) {
      throw new AppError(
        `This coupon requires an eligible subtotal above ₹${coupon.discountValue.toLocaleString("en-IN")}`,
        400,
        "COUPON_EXCEEDS_SUBTOTAL"
      );
    }
    throw new AppError(
      "This coupon cannot reduce the order subtotal below ₹1",
      400,
      "COUPON_EXCEEDS_SUBTOTAL"
    );
  }

  return {
    coupon: {
      id: coupon._id.toString(),
      code: coupon.code,
      description: coupon.description,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
    },
    eligibleSubtotal,
    discountAmount,
  };
};
