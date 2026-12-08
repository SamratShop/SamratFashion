import { Request, Response, NextFunction } from "express";
import { Coupon } from "../models/Coupon";
import { CouponUsage, CouponUsageStatus } from "../models/CouponUsage";
import { Product } from "../models/Product";
import { Category } from "../models/Category";
import {
  LoyaltyTransaction,
  LoyaltyTransactionSource,
  LoyaltyTransactionStatus,
  LoyaltyTransactionType,
} from "../models/LoyaltyTransaction";
import { User, UserRole, UserStatus } from "../models/User";
import { AuditLog } from "../models/AuditLog";
import { AppError } from "../utils/AppError";
import { normalizeIndianPhone, phoneLookupCandidates } from "../utils/phone";
import {
  createCouponSchema,
  updateCouponSchema,
  couponStatusSchema,
} from "../utils/couponValidation";

async function resolveInfluencerByIdentifier(rawIdentifier: string) {
  const trimmed = rawIdentifier.trim();
  if (!trimmed) return null;

  let user = null;
  if (trimmed.includes("@")) {
    user = await User.findOne({ email: trimmed.toLowerCase() }).select("_id name email phone role");
  } else {
    const canonicalPhone = normalizeIndianPhone(trimmed);
    if (!canonicalPhone) {
      throw new AppError(
        "Influencer identifier must be a valid email address or 10-digit Indian mobile number",
        400,
        "INVALID_INFLUENCER_IDENTIFIER"
      );
    }
    user = await User.findOne({ phone: { $in: phoneLookupCandidates(canonicalPhone) } }).select(
      "_id name email phone role"
    );
  }

  if (!user) {
    throw new AppError(
      "No user found for the provided influencer email or mobile number",
      404,
      "INFLUENCER_NOT_FOUND"
    );
  }

  if (user.role !== UserRole.CUSTOMER) {
    throw new AppError(
      "Only customer accounts can be linked as coupon influencers",
      400,
      "INVALID_INFLUENCER_ROLE"
    );
  }

  return user;
}

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

/**
 * Validates that any scoped product/category IDs exist in the database and that
 * applicableCategoryIds does not mix top-level categories with subcategories.
 */
async function validateCouponScopeIds(data: {
  applicableProductIds?: string[];
  applicableCategoryIds?: string[];
}) {
  if (data.applicableProductIds && data.applicableProductIds.length > 0) {
    const uniqueProductIds = Array.from(new Set(data.applicableProductIds));
    const foundProducts = await Product.find({ _id: { $in: uniqueProductIds } })
      .select("_id")
      .lean();
    const foundSet = new Set(foundProducts.map((p) => p._id.toString()));
    const missingIds = uniqueProductIds.filter((id) => !foundSet.has(id));
    if (missingIds.length > 0) {
      throw new AppError(
        `Invalid applicableProductIds: product(s) not found (${missingIds.join(", ")})`,
        400,
        "INVALID_SCOPE_PRODUCT_IDS"
      );
    }
  }

  if (data.applicableCategoryIds && data.applicableCategoryIds.length > 0) {
    const uniqueCategoryIds = Array.from(new Set(data.applicableCategoryIds));
    const foundCategories = await Category.find({ _id: { $in: uniqueCategoryIds } })
      .select("_id parentCategory")
      .lean();
    const foundSet = new Set(foundCategories.map((c) => c._id.toString()));
    const missingIds = uniqueCategoryIds.filter((id) => !foundSet.has(id));
    if (missingIds.length > 0) {
      throw new AppError(
        `Invalid applicableCategoryIds: category/categories not found (${missingIds.join(", ")})`,
        400,
        "INVALID_SCOPE_CATEGORY_IDS"
      );
    }

    const hasTopLevel = foundCategories.some((c) => !c.parentCategory);
    const hasSubcategory = foundCategories.some((c) => Boolean(c.parentCategory));
    if (hasTopLevel && hasSubcategory) {
      throw new AppError(
        "applicableCategoryIds cannot mix top-level categories and subcategories in the same coupon",
        400,
        "MIXED_CATEGORY_SCOPE"
      );
    }
  }
}

export const createCoupon = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = createCouponSchema.parse(req.body);
    const normalizedCode = data.code.trim().toUpperCase();

    const existing = await Coupon.findOne({ code: normalizedCode });
    if (existing) {
      return next(new AppError("Coupon code already exists", 409, "DUPLICATE_CODE"));
    }

    await validateCouponScopeIds(data);

    const { influencerIdentifier, influencerRewardType, influencerRewardValue, ...couponFields } = data;

    let influencerUserId = null;
    if (influencerIdentifier && influencerIdentifier.trim().length > 0) {
      const influencer = await resolveInfluencerByIdentifier(influencerIdentifier);
      influencerUserId = influencer?._id ?? null;
    }

    const coupon = await Coupon.create({
      ...couponFields,
      code: normalizedCode,
      influencerUserId,
      influencerRewardType: influencerUserId ? influencerRewardType : null,
      influencerRewardValue: influencerUserId ? influencerRewardValue : null,
      createdBy: req.user!.id,
    });

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_COUPON_CREATED",
      entityType: "COUPON",
      entityId: coupon._id,
      metadata: { code: coupon.code, discountType: coupon.discountType, discountValue: coupon.discountValue },
    });

    res.status(201).json({ success: true, data: coupon, message: "Coupon created successfully" });
  } catch (error) {
    next(error);
  }
};

export const updateCoupon = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = updateCouponSchema.parse(req.body);

    if (data.code) {
      const normalizedCode = data.code.trim().toUpperCase();
      const existing = await Coupon.findOne({ code: normalizedCode, _id: { $ne: req.params.id } });
      if (existing) {
        return next(new AppError("Coupon code already exists", 409, "DUPLICATE_CODE"));
      }
      data.code = normalizedCode;
    }

    const existingCoupon = await Coupon.findById(req.params.id);
    if (!existingCoupon) {
      return next(new AppError("Coupon not found", 404, "NOT_FOUND"));
    }

    await validateCouponScopeIds(data);

    const effectiveDiscountType = data.discountType ?? existingCoupon.discountType;
    const effectiveDiscountValue = data.discountValue ?? existingCoupon.discountValue;
    const effectiveMinOrderValue = data.minOrderValue ?? existingCoupon.minOrderValue ?? 0;
    if (effectiveDiscountType === "PERCENTAGE" && effectiveDiscountValue > 100) {
      return next(
        new AppError(
          "Percentage discount cannot exceed 100%",
          400,
          "VALIDATION_ERROR"
        )
      );
    }
    if (effectiveDiscountType === "FIXED" && effectiveMinOrderValue <= effectiveDiscountValue) {
      return next(
        new AppError(
          "Minimum order value must be greater than the fixed discount amount so orders cannot become free",
          400,
          "VALIDATION_ERROR"
        )
      );
    }

    const effectiveInfluencerRewardType = data.influencerRewardType ?? existingCoupon.influencerRewardType;
    const effectiveInfluencerRewardValue = data.influencerRewardValue ?? existingCoupon.influencerRewardValue;
    if (
      effectiveInfluencerRewardType === "PERCENTAGE" &&
      typeof effectiveInfluencerRewardValue === "number" &&
      effectiveInfluencerRewardValue > 100
    ) {
      return next(
        new AppError(
          "Influencer percentage reward cannot exceed 100%",
          400,
          "VALIDATION_ERROR"
        )
      );
    }

    const { influencerIdentifier, influencerRewardType, influencerRewardValue, ...couponFields } = data;
    const updatePayload: Record<string, unknown> = { ...couponFields };

    if (influencerIdentifier !== undefined) {
      if (influencerIdentifier === null || influencerIdentifier.trim() === "") {
        updatePayload.influencerUserId = null;
        updatePayload.influencerRewardType = null;
        updatePayload.influencerRewardValue = null;
      } else {
        const influencer = await resolveInfluencerByIdentifier(influencerIdentifier);
        const effType = influencerRewardType ?? existingCoupon.influencerRewardType;
        const effVal = influencerRewardValue ?? existingCoupon.influencerRewardValue;
        if (!effType || !effVal || effVal <= 0) {
          return next(
            new AppError(
              "Influencer reward type and value are required when linking an influencer",
              400,
              "VALIDATION_ERROR"
            )
          );
        }
        updatePayload.influencerUserId = influencer!._id;
        updatePayload.influencerRewardType = effType;
        updatePayload.influencerRewardValue = effVal;
      }
    } else {
      if (influencerRewardType !== undefined) {
        updatePayload.influencerRewardType = influencerRewardType;
      }
      if (influencerRewardValue !== undefined) {
        updatePayload.influencerRewardValue = influencerRewardValue;
      }
    }

    const coupon = await Coupon.findByIdAndUpdate(req.params.id, updatePayload as any, { returnDocument: 'after' });
    if (!coupon) {
      return next(new AppError("Coupon not found", 404, "NOT_FOUND"));
    }

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: "ADMIN_COUPON_UPDATED",
      entityType: "COUPON",
      entityId: coupon._id,
      metadata: { code: coupon.code },
    });

    res.status(200).json({ success: true, data: coupon, message: "Coupon updated successfully" });
  } catch (error) {
    next(error);
  }
};

export const updateCouponStatus = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { status } = couponStatusSchema.parse(req.body);
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) {
      return next(new AppError("Coupon not found", 404, "NOT_FOUND"));
    }

    if (status === "ACTIVE" && coupon.expiresAt && new Date(coupon.expiresAt) < new Date()) {
      return next(new AppError("Cannot activate an expired coupon. Extend its expiry date first.", 400, "COUPON_EXPIRED"));
    }

    const prevStatus = coupon.status;
    coupon.status = status;
    await coupon.save();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: status === "ACTIVE" ? "ADMIN_COUPON_ACTIVATED" : "ADMIN_COUPON_DEACTIVATED",
      entityType: "COUPON",
      entityId: coupon._id,
      metadata: { previousStatus: prevStatus, newStatus: status },
    });

    res.status(200).json({ success: true, data: coupon, message: `Coupon ${status.toLowerCase()}` });
  } catch (error) {
    next(error);
  }
};

export const getAdminCoupons = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const skip = (page - 1) * limit;

    const now = new Date();
    const query: any = {};
    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const cleanSearch = req.query.search.trim().slice(0, 64).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(cleanSearch, "i");
      query.$or = [
        { code: { $regex: searchRegex } },
        { description: { $regex: searchRegex } },
      ];
    }
    if (req.query.status === "EXPIRED") {
      query.expiresAt = { $lt: now };
    } else if (req.query.status === "ACTIVE") {
      query.status = "ACTIVE";
      query.$and = [
        ...(query.$and || []),
        { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: now } }] },
      ];
    } else if (typeof req.query.status === "string" && req.query.status.trim()) {
      query.status = req.query.status.trim().toUpperCase();
    }

    const [coupons, total] = await Promise.all([
      Coupon.find(query)
        .populate("influencerUserId", "name email phone")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Coupon.countDocuments(query),
    ]);

    const couponIds = coupons.map((c: any) => c._id);
    const [redemptionAgg, pointsAgg] = couponIds.length > 0
      ? await Promise.all([
          CouponUsage.aggregate([
            { $match: { couponId: { $in: couponIds }, status: CouponUsageStatus.CONFIRMED } },
            { $group: { _id: "$couponId", count: { $sum: 1 } } },
          ]),
          LoyaltyTransaction.aggregate([
            {
              $match: {
                couponId: { $in: couponIds },
                type: LoyaltyTransactionType.EARN,
                source: LoyaltyTransactionSource.INFLUENCER_COMMISSION,
                status: LoyaltyTransactionStatus.CREDITED,
              },
            },
            { $group: { _id: "$couponId", totalPoints: { $sum: "$points" } } },
          ]),
        ])
      : [[], []];

    const redemptionMap = new Map(redemptionAgg.map((r: any) => [r._id.toString(), r.count]));
    const pointsMap = new Map(pointsAgg.map((p: any) => [p._id.toString(), p.totalPoints]));

    const enrichedCoupons = coupons.map((c: any) => {
      const isExpired = Boolean(c.expiresAt && new Date(c.expiresAt) < now);
      const isScheduled = Boolean(c.startsAt && new Date(c.startsAt) > now);
      const isExhausted = Boolean(c.usageLimit && c.usedCount >= c.usageLimit);
      let effectiveStatus = c.status;
      if (isExpired) {
        effectiveStatus = "EXPIRED";
      } else if (c.status === "ACTIVE" && isExhausted) {
        effectiveStatus = "EXHAUSTED";
      } else if (c.status === "ACTIVE" && isScheduled) {
        effectiveStatus = "SCHEDULED";
      }
      return {
        ...c,
        isExpired,
        effectiveStatus,
        totalRedemptions: redemptionMap.get(c._id.toString()) ?? c.usedCount ?? 0,
        totalInfluencerPoints: pointsMap.get(c._id.toString()) ?? 0,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        items: enrichedCoupons,
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminCouponById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const coupon = await Coupon.findById(req.params.id)
      .populate("applicableProductIds", "name slug")
      .populate("applicableCategoryIds", "name slug parentCategory")
      .populate("applicableThemeIds", "name slug")
      .populate("influencerUserId", "name email phone");

    if (!coupon) {
      return next(new AppError("Coupon not found", 404, "NOT_FOUND"));
    }

    res.status(200).json({ success: true, data: coupon });
  } catch (error) {
    next(error);
  }
};

export const getAdminInfluencers = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const range = typeof req.query.range === "string" ? req.query.range.toLowerCase() : "all";
    const sortBy = typeof req.query.sortBy === "string" ? req.query.sortBy.toLowerCase() : "sales";
    const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";

    const now = new Date();
    let fromDate: Date | null = null;
    let toDate: Date | null = null;

    if (range === "week") {
      fromDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      toDate = now;
    } else if (range === "month") {
      fromDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      toDate = now;
    } else if (range === "year") {
      fromDate = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
      toDate = now;
    } else if (range === "custom") {
      if (typeof req.query.from === "string" && req.query.from) {
        const parsedFrom = new Date(req.query.from);
        if (!Number.isNaN(parsedFrom.getTime())) fromDate = parsedFrom;
      }
      if (typeof req.query.to === "string" && req.query.to) {
        const parsedTo = new Date(req.query.to);
        if (!Number.isNaN(parsedTo.getTime())) {
          parsedTo.setHours(23, 59, 59, 999);
          toDate = parsedTo;
        }
      }
    }

    const coupons = await Coupon.find({ influencerUserId: { $ne: null } })
      .populate("influencerUserId", "name email phone loyaltyPointsBalance")
      .sort({ createdAt: -1 })
      .lean();

    const couponIds = coupons.map((c: any) => c._id);

    const dateFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { $gte: fromDate } : {}),
            ...(toDate ? { $lte: toDate } : {}),
          }
        : null;

    const { Order } = await import("../models/Order");

    const [orderStats, pointsStats] =
      couponIds.length > 0
        ? await Promise.all([
            Order.aggregate([
              {
                $match: {
                  couponId: { $in: couponIds },
                  paymentStatus: "PAID",
                  status: { $ne: "CANCELLED" },
                  ...(dateFilter ? { createdAt: dateFilter } : {}),
                },
              },
              {
                $group: {
                  _id: "$couponId",
                  redemptions: { $sum: 1 },
                  salesValue: { $sum: "$total" },
                },
              },
            ]),
            LoyaltyTransaction.aggregate([
              {
                $match: {
                  couponId: { $in: couponIds },
                  type: LoyaltyTransactionType.EARN,
                  source: LoyaltyTransactionSource.INFLUENCER_COMMISSION,
                  status: LoyaltyTransactionStatus.CREDITED,
                  ...(dateFilter ? { createdAt: dateFilter } : {}),
                },
              },
              {
                $group: {
                  _id: "$couponId",
                  pointsCredited: { $sum: "$points" },
                },
              },
            ]),
          ])
        : [[], []];

    const orderMap = new Map(
      orderStats.map((o: any) => [
        o._id.toString(),
        { redemptions: o.redemptions || 0, salesValue: o.salesValue || 0 },
      ])
    );
    const pointsMap = new Map(
      pointsStats.map((p: any) => [p._id.toString(), p.pointsCredited || 0])
    );

    const influencerMap = new Map<
      string,
      {
        userId: string;
        name: string;
        email: string;
        phone: string;
        loyaltyPointsBalance: number;
        redemptions: number;
        salesValue: number;
        pointsCredited: number;
        coupons: Array<{
          id: string;
          code: string;
          status: string;
          discountType: string;
          discountValue: number;
          influencerRewardType: string | null;
          influencerRewardValue: number | null;
          redemptions: number;
          salesValue: number;
          pointsCredited: number;
        }>;
      }
    >();

    for (const c of coupons as any[]) {
      const inf = c.influencerUserId;
      if (!inf || !inf._id) continue;
      const uid = inf._id.toString();

      const stats = orderMap.get(c._id.toString()) || { redemptions: 0, salesValue: 0 };
      const pts = pointsMap.get(c._id.toString()) || 0;

      if (!influencerMap.has(uid)) {
        influencerMap.set(uid, {
          userId: uid,
          name: inf.name || "",
          email: inf.email || "",
          phone: inf.phone || "",
          loyaltyPointsBalance: inf.loyaltyPointsBalance || 0,
          redemptions: 0,
          salesValue: 0,
          pointsCredited: 0,
          coupons: [],
        });
      }

      const entry = influencerMap.get(uid)!;
      entry.redemptions += stats.redemptions;
      entry.salesValue += stats.salesValue;
      entry.pointsCredited += pts;
      entry.coupons.push({
        id: c._id.toString(),
        code: c.code,
        status: c.status,
        discountType: c.discountType,
        discountValue: c.discountValue,
        influencerRewardType: c.influencerRewardType || null,
        influencerRewardValue: c.influencerRewardValue ?? null,
        redemptions: stats.redemptions,
        salesValue: stats.salesValue,
        pointsCredited: pts,
      });
    }

    let list = Array.from(influencerMap.values());

    if (search) {
      list = list.filter(
        (item) =>
          item.name.toLowerCase().includes(search) ||
          item.email.toLowerCase().includes(search) ||
          item.phone.toLowerCase().includes(search) ||
          item.coupons.some((cp) => cp.code.toLowerCase().includes(search))
      );
    }

    list.sort((a, b) => {
      if (sortBy === "redemptions") {
        return b.redemptions - a.redemptions || b.salesValue - a.salesValue;
      }
      if (sortBy === "points") {
        return b.pointsCredited - a.pointsCredited || b.salesValue - a.salesValue;
      }
      return b.salesValue - a.salesValue || b.redemptions - a.redemptions;
    });

    const ranked = list.map((item, idx) => ({
      rank: idx + 1,
      ...item,
    }));

    const summary = ranked.reduce(
      (acc, item) => {
        acc.totalInfluencers += 1;
        acc.totalCoupons += item.coupons.length;
        acc.totalRedemptions += item.redemptions;
        acc.totalSalesValue += item.salesValue;
        acc.totalPointsCredited += item.pointsCredited;
        return acc;
      },
      {
        totalInfluencers: 0,
        totalCoupons: 0,
        totalRedemptions: 0,
        totalSalesValue: 0,
        totalPointsCredited: 0,
      }
    );

    res.status(200).json({
      success: true,
      data: {
        range,
        from: fromDate ? fromDate.toISOString() : null,
        to: toDate ? toDate.toISOString() : null,
        summary,
        influencers: ranked,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const lookupInfluencerCandidates = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawQ = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (rawQ.length < 2) {
      return res.status(200).json({ success: true, data: [] });
    }

    const escaped = rawQ.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "i");
    const digits = rawQ.replace(/\D/g, "");
    const phoneConds = digits.length >= 4 ? [{ phone: new RegExp(digits) }] : [];

    const users = await User.find({
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      $or: [{ email: regex }, { name: regex }, ...phoneConds],
    })
      .select("_id name email phone")
      .sort({ updatedAt: -1 })
      .limit(6)
      .lean();

    res.status(200).json({
      success: true,
      data: users.map((u: any) => ({
        _id: String(u._id),
        name: u.name || "Customer",
        email: u.email || "",
        phone: u.phone || "",
      })),
    });
  } catch (error) {
    next(error);
  }
};
