import mongoose from "mongoose";
import { User } from "../../models/User";
import { Order } from "../../models/Order";
import { Coupon, DiscountType } from "../../models/Coupon";
import { CouponUsage, CouponUsageStatus } from "../../models/CouponUsage";
import { ReturnRequest } from "../../models/ReturnRequest";
import {
  LoyaltyTransaction,
  LoyaltyTransactionSource,
  LoyaltyTransactionStatus,
  LoyaltyTransactionType,
} from "../../models/LoyaltyTransaction";
import { AppError } from "../../utils/AppError";
import { CUSTOMER_LOYALTY_EARN_RATE, getReturnWindowDays } from "../../utils/returnWindow";
import { getStoreSettings } from "../storeSettingsService";
import { isTransactionSupported } from "../coupon/couponReservationService";

const DAY_MS = 24 * 60 * 60 * 1000;

function isMongoDuplicateKeyError(err: unknown): boolean {
  return err !== null && typeof err === "object" && "code" in err && err.code === 11000;
}

/**
 * Masks a customer name for influencer privacy:
 * First letter + "****" + last letter (e.g. "Ritesh" -> "R****h").
 * Names with 1-2 characters show first letter + "****".
 */
export function maskCustomerName(rawName: string | undefined | null): string {
  const clean = (rawName || "").trim();
  if (!clean) return "C****";
  if (clean.length <= 2) return `${clean[0]}****`;
  return `${clean[0]}****${clean[clean.length - 1]}`;
}

/**
 * Authoritative ledger balance = sum of all CREDITED LoyaltyTransaction rows for a user.
 */
export async function getLedgerBalance(
  userId: mongoose.Types.ObjectId | string,
  session?: mongoose.ClientSession
): Promise<number> {
  const userObjId = new mongoose.Types.ObjectId(userId.toString());
  const agg = await LoyaltyTransaction.aggregate([
    {
      $match: {
        userId: userObjId,
        status: LoyaltyTransactionStatus.CREDITED,
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: "$points" },
      },
    },
  ]).session(session || null);

  const total = agg[0]?.total ?? 0;
  return Math.max(0, Math.floor(total));
}

async function runWithOptionalTransaction<T>(
  fn: (session?: mongoose.ClientSession) => Promise<T>
): Promise<T> {
  if (!isTransactionSupported()) {
    return fn(undefined);
  }
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/**
 * Atomically reserves (debits) loyalty points at checkout order creation.
 * Reads the authoritative ledger balance first and enforces whole-number points.
 */
export async function reserveLoyaltyPointsForOrder(params: {
  userId: mongoose.Types.ObjectId | string;
  orderId: mongoose.Types.ObjectId | string;
  points: number;
  orderNumber?: string;
}): Promise<{ pointsRedeemed: number; balanceAfter: number }> {
  const points = Math.floor(params.points);
  if (!Number.isInteger(points) || points <= 0) {
    throw new AppError("Loyalty points to redeem must be a positive whole number", 400, "INVALID_LOYALTY_POINTS");
  }

  const userObjId = new mongoose.Types.ObjectId(params.userId.toString());
  const orderObjId = new mongoose.Types.ObjectId(params.orderId.toString());

  return runWithOptionalTransaction(async (session) => {
    const ledgerBalance = await getLedgerBalance(userObjId, session);
    if (ledgerBalance < points) {
      throw new AppError(
        `Requested ${points} reward points exceed your available balance of ${ledgerBalance} points.`,
        400,
        "INSUFFICIENT_LOYALTY_POINTS"
      );
    }

    const updatedUser = await User.findOneAndUpdate(
      { _id: userObjId, loyaltyPointsBalance: { $gte: points } },
      { $inc: { loyaltyPointsBalance: -points } },
      { returnDocument: "after", session: session || undefined }
    );

    // Self-heal cached User.loyaltyPointsBalance if it drifted behind ledger
    let balanceAfter: number;
    if (!updatedUser) {
      const refreshedUser = await User.findByIdAndUpdate(
        userObjId,
        { $set: { loyaltyPointsBalance: ledgerBalance - points } },
        { returnDocument: "after", session: session || undefined }
      );
      if (!refreshedUser) {
        throw new AppError("User not found", 404, "NOT_FOUND");
      }
      balanceAfter = ledgerBalance - points;
    } else {
      balanceAfter = Math.max(0, updatedUser.loyaltyPointsBalance);
    }

    try {
      await LoyaltyTransaction.create(
        [
          {
            userId: userObjId,
            orderId: orderObjId,
            type: LoyaltyTransactionType.REDEEM,
            source: LoyaltyTransactionSource.CHECKOUT_REDEMPTION,
            points: -points,
            balanceAfter,
            status: LoyaltyTransactionStatus.CREDITED,
            reason: params.orderNumber
              ? `Redeemed on order ${params.orderNumber}`
              : "Redeemed at checkout",
          },
        ],
        { session: session || undefined }
      );
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        // Idempotent retry: roll back our extra $inc if duplicate
        await User.updateOne(
          { _id: userObjId },
          { $inc: { loyaltyPointsBalance: points } },
          { session: session || undefined }
        );
        const current = await getLedgerBalance(userObjId, session);
        return { pointsRedeemed: points, balanceAfter: current };
      }
      throw err;
    }

    return { pointsRedeemed: points, balanceAfter };
  });
}

/**
 * Restores redeemed loyalty points when an order is cancelled, expired, or returned.
 * Idempotent: creates at most one REVERSAL row per order.
 */
export async function restoreLoyaltyPointsForOrder(
  orderId: mongoose.Types.ObjectId | string,
  reason = "Order cancelled / reversed"
): Promise<{ restored: number }> {
  const orderObjId = new mongoose.Types.ObjectId(orderId.toString());

  return runWithOptionalTransaction(async (session) => {
    const redeemTx = await LoyaltyTransaction.findOne({
      orderId: orderObjId,
      type: LoyaltyTransactionType.REDEEM,
      source: LoyaltyTransactionSource.CHECKOUT_REDEMPTION,
    }).session(session || null);

    if (!redeemTx) {
      return { restored: 0 };
    }

    const existingReversal = await LoyaltyTransaction.findOne({
      orderId: orderObjId,
      userId: redeemTx.userId,
      type: LoyaltyTransactionType.REVERSAL,
      source: LoyaltyTransactionSource.ORDER_CANCELLATION,
    }).session(session || null);

    if (existingReversal) {
      return { restored: 0 };
    }

    const pointsToRestore = Math.abs(redeemTx.points);
    if (pointsToRestore <= 0) {
      return { restored: 0 };
    }

    const currentLedger = await getLedgerBalance(redeemTx.userId, session);
    const balanceAfter = currentLedger + pointsToRestore;

    try {
      await LoyaltyTransaction.create(
        [
          {
            userId: redeemTx.userId,
            orderId: orderObjId,
            type: LoyaltyTransactionType.REVERSAL,
            source: LoyaltyTransactionSource.ORDER_CANCELLATION,
            points: pointsToRestore,
            balanceAfter,
            status: LoyaltyTransactionStatus.CREDITED,
            reason,
          },
        ],
        { session: session || undefined }
      );
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        return { restored: 0 };
      }
      throw err;
    }

    await User.updateOne(
      { _id: redeemTx.userId },
      { $set: { loyaltyPointsBalance: balanceAfter } },
      { session: session || undefined }
    );

    return { restored: pointsToRestore };
  });
}

async function grantEarnTransaction(params: {
  userId: mongoose.Types.ObjectId;
  orderId: mongoose.Types.ObjectId;
  couponId?: mongoose.Types.ObjectId;
  source: LoyaltyTransactionSource;
  points: number;
  reason: string;
}): Promise<boolean> {
  if (params.points <= 0) return false;

  return runWithOptionalTransaction(async (session) => {
    const existing = await LoyaltyTransaction.findOne({
      orderId: params.orderId,
      userId: params.userId,
      type: LoyaltyTransactionType.EARN,
      source: params.source,
    }).session(session || null);

    if (existing) {
      return false;
    }

    const currentBalance = await getLedgerBalance(params.userId, session);
    const balanceAfter = currentBalance + params.points;

    try {
      await LoyaltyTransaction.create(
        [
          {
            userId: params.userId,
            orderId: params.orderId,
            ...(params.couponId ? { couponId: params.couponId } : {}),
            type: LoyaltyTransactionType.EARN,
            source: params.source,
            points: params.points,
            balanceAfter,
            status: LoyaltyTransactionStatus.CREDITED,
            reason: params.reason,
          },
        ],
        { session: session || undefined }
      );
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        return false;
      }
      throw err;
    }

    await User.updateOne(
      { _id: params.userId },
      { $set: { loyaltyPointsBalance: balanceAfter } },
      { session: session || undefined }
    );

    return true;
  });
}

/**
 * Checks whether an order has any non-rejected return/exchange request blocking loyalty credit.
 */
async function hasBlockingReturnRequest(orderId: mongoose.Types.ObjectId): Promise<boolean> {
  const existing = await ReturnRequest.exists({
    orderId,
    status: { $nin: ["REJECTED", "REJECTED_AFTER_INSPECTION", "CANCELLED"] },
  });
  return Boolean(existing);
}

/**
 * Idempotently credits customer loyalty points (5% of final paid amount) and
 * any linked influencer coupon reward points once the return period has elapsed.
 * Never credits on order placement or before deliveredAt + returnWindowDays.
 */
export async function creditLoyaltyForOrder(
  orderId: mongoose.Types.ObjectId | string
): Promise<{ customerCredited: number; influencerCredited: number }> {
  const orderObjId = new mongoose.Types.ObjectId(orderId.toString());
  const order = await Order.findById(orderObjId).lean();

  if (!order) {
    return { customerCredited: 0, influencerCredited: 0 };
  }

  if (order.status !== "DELIVERED" || order.paymentStatus !== "PAID" || !order.deliveredAt) {
    return { customerCredited: 0, influencerCredited: 0 };
  }

  const returnWindowMs = getReturnWindowDays() * DAY_MS;
  const eligibleAt = new Date(order.deliveredAt).getTime() + returnWindowMs;
  if (Date.now() < eligibleAt) {
    return { customerCredited: 0, influencerCredited: 0 };
  }

  if (await hasBlockingReturnRequest(orderObjId)) {
    return { customerCredited: 0, influencerCredited: 0 };
  }

  // Earn base = final amount actually paid after coupon discount and after points redeemed
  const storeSettings = await getStoreSettings();
  const earnRate =
    typeof storeSettings.customerLoyaltyEarnPercent === "number"
      ? Math.max(0, storeSettings.customerLoyaltyEarnPercent) / 100
      : CUSTOMER_LOYALTY_EARN_RATE;
  const earnBase = Math.max(0, order.total);
  const customerPoints = Math.floor(earnBase * earnRate);

  let customerCredited = 0;
  if (customerPoints > 0) {
    const granted = await grantEarnTransaction({
      userId: new mongoose.Types.ObjectId(order.userId.toString()),
      orderId: orderObjId,
      source: LoyaltyTransactionSource.ORDER_PURCHASE,
      points: customerPoints,
      reason: `Earned ${storeSettings.customerLoyaltyEarnPercent}% on order ${order.orderNumber}`,
    });
    if (granted) customerCredited = customerPoints;
  }

  let influencerCredited = 0;
  if (order.couponId) {
    const coupon = await Coupon.findById(order.couponId).lean();
    if (coupon && coupon.influencerUserId) {
      const rewardType = coupon.influencerRewardType || storeSettings.defaultInfluencerRewardType || DiscountType.PERCENTAGE;
      const rewardValue =
        typeof coupon.influencerRewardValue === "number" && coupon.influencerRewardValue > 0
          ? coupon.influencerRewardValue
          : (storeSettings.defaultInfluencerRewardValue ?? 5);

      if (rewardType && rewardValue > 0) {
        const influencerPoints =
          rewardType === DiscountType.PERCENTAGE
            ? Math.floor(earnBase * (rewardValue / 100))
            : Math.floor(rewardValue);

        if (influencerPoints > 0) {
          const granted = await grantEarnTransaction({
            userId: new mongoose.Types.ObjectId(coupon.influencerUserId.toString()),
            orderId: orderObjId,
            couponId: new mongoose.Types.ObjectId(coupon._id.toString()),
            source: LoyaltyTransactionSource.INFLUENCER_COMMISSION,
            points: influencerPoints,
            reason: `Influencer reward (${coupon.code}) on order ${order.orderNumber}`,
          });
          if (granted) influencerCredited = influencerPoints;
        }
      }
    }
  }

  return { customerCredited, influencerCredited };
}

/**
 * Reconciles any eligible DELIVERED orders whose return window has passed for a user
 * (both as a customer and as an influencer on linked coupons).
 */
export async function reconcilePendingLoyaltyForUser(
  userId: mongoose.Types.ObjectId | string
): Promise<void> {
  const userObjId = new mongoose.Types.ObjectId(userId.toString());
  const cutoff = new Date(Date.now() - getReturnWindowDays() * DAY_MS);

  const influencerCoupons = await Coupon.find({ influencerUserId: userObjId })
    .select("_id")
    .lean();
  const couponIds = influencerCoupons.map((c) => c._id);

  const candidateOrders = await Order.find({
    status: "DELIVERED",
    paymentStatus: "PAID",
    deliveredAt: { $lte: cutoff },
    $or: [
      { userId: userObjId },
      ...(couponIds.length > 0 ? [{ couponId: { $in: couponIds } }] : []),
    ],
  })
    .select("_id")
    .limit(50)
    .lean();

  for (const ord of candidateOrders) {
    await creditLoyaltyForOrder(ord._id).catch((err) => {
      console.error(`[LOYALTY] Failed to reconcile order ${ord._id}:`, err);
    });
  }
}

export async function getCustomerLoyaltySummary(userId: mongoose.Types.ObjectId | string) {
  const userObjId = new mongoose.Types.ObjectId(userId.toString());
  await reconcilePendingLoyaltyForUser(userObjId);

  const [balance, ledgerRows, inWindowOrders, storeSettings] = await Promise.all([
    getLedgerBalance(userObjId),
    LoyaltyTransaction.find({ userId: userObjId })
      .sort({ createdAt: -1 })
      .limit(100)
      .populate("orderId", "orderNumber")
      .lean(),
    Order.find({
      userId: userObjId,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: { $gt: new Date(Date.now() - getReturnWindowDays() * DAY_MS) },
    })
      .select("_id orderNumber total deliveredAt")
      .sort({ deliveredAt: -1 })
      .lean(),
    getStoreSettings(),
  ]);

  const earnRatePercent =
    typeof storeSettings.customerLoyaltyEarnPercent === "number"
      ? Math.max(0, storeSettings.customerLoyaltyEarnPercent)
      : CUSTOMER_LOYALTY_EARN_RATE * 100;
  const earnRate = earnRatePercent / 100;

  // Keep cached User.loyaltyPointsBalance aligned
  await User.updateOne({ _id: userObjId }, { $set: { loyaltyPointsBalance: balance } }).catch(() => {});

  const creditedOrderIds = new Set(
    ledgerRows
      .filter((r) => r.type === LoyaltyTransactionType.EARN && r.source === LoyaltyTransactionSource.ORDER_PURCHASE && r.orderId)
      .map((r) => (r.orderId as { _id?: mongoose.Types.ObjectId })._id?.toString() || r.orderId!.toString())
  );

  let pendingPoints = 0;
  const pendingHistory: Array<{
    id: string;
    date: Date;
    type: LoyaltyTransactionType;
    source: LoyaltyTransactionSource;
    points: number;
    status: LoyaltyTransactionStatus;
    reason: string;
    orderNumber?: string;
    eligibleAfter?: Date;
  }> = [];

  const returnWindowMs = getReturnWindowDays() * DAY_MS;

  for (const ord of inWindowOrders) {
    if (creditedOrderIds.has(ord._id.toString())) continue;
    if (await hasBlockingReturnRequest(ord._id as mongoose.Types.ObjectId)) continue;
    const pts = Math.floor(Math.max(0, ord.total) * earnRate);
    if (pts <= 0) continue;

    pendingPoints += pts;
    pendingHistory.push({
      id: `pending_${ord._id.toString()}`,
      date: ord.deliveredAt || new Date(),
      type: LoyaltyTransactionType.EARN,
      source: LoyaltyTransactionSource.ORDER_PURCHASE,
      points: pts,
      status: LoyaltyTransactionStatus.PENDING,
      reason: `Pending ${earnRatePercent}% reward (credits after ${getReturnWindowDays()}-day return window)`,
      orderNumber: ord.orderNumber,
      eligibleAfter: ord.deliveredAt ? new Date(new Date(ord.deliveredAt).getTime() + returnWindowMs) : undefined,
    });
  }

  const creditedHistory = ledgerRows.map((row) => {
    const orderObj = row.orderId as unknown as { orderNumber?: string } | undefined;
    return {
      id: row._id.toString(),
      date: row.createdAt,
      type: row.type,
      source: row.source,
      points: row.points,
      balanceAfter: row.balanceAfter,
      status: row.status,
      reason: row.reason,
      orderNumber: orderObj?.orderNumber,
    };
  });

  const history = [...pendingHistory, ...creditedHistory].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  return {
    balance,
    pendingPoints,
    earnRatePercent,
    returnWindowDays: getReturnWindowDays(),
    history,
  };
}

export async function getInfluencerDashboard(userId: mongoose.Types.ObjectId | string) {
  const userObjId = new mongoose.Types.ObjectId(userId.toString());
  await reconcilePendingLoyaltyForUser(userObjId);

  const coupons = await Coupon.find({ influencerUserId: userObjId })
    .select("code discountType discountValue influencerRewardType influencerRewardValue status usedCount")
    .lean();

  if (coupons.length === 0) {
    return {
      hasLinkedCoupons: false,
      balance: await getLedgerBalance(userObjId),
      totals: {
        totalRedemptions: 0,
        totalSalesValue: 0,
        creditedPoints: 0,
        pendingPoints: 0,
      },
      coupons: [],
      redemptions: [],
    };
  }

  const couponIds = coupons.map((c) => c._id);
  const couponMap = new Map(coupons.map((c) => [c._id.toString(), c]));

  const [usages, orders, commissionRows, balance] = await Promise.all([
    CouponUsage.find({
      couponId: { $in: couponIds },
      status: CouponUsageStatus.CONFIRMED,
    })
      .select("couponId orderId userId createdAt")
      .sort({ createdAt: -1 })
      .lean(),
    Order.find({
      couponId: { $in: couponIds },
      paymentStatus: "PAID",
      status: { $ne: "CANCELLED" },
    })
      .select("_id couponId userId total status deliveredAt createdAt")
      .sort({ createdAt: -1 })
      .lean(),
    LoyaltyTransaction.find({
      userId: userObjId,
      type: LoyaltyTransactionType.EARN,
      source: LoyaltyTransactionSource.INFLUENCER_COMMISSION,
    }).lean(),
    getLedgerBalance(userObjId),
  ]);

  const commissionByOrderId = new Map(
    commissionRows
      .filter((r) => r.orderId)
      .map((r) => [r.orderId!.toString(), r.points])
  );

  const customerIds = Array.from(new Set(orders.map((o) => o.userId.toString())));
  const customers = await User.find({ _id: { $in: customerIds } })
    .select("_id name")
    .lean();
  const customerNameMap = new Map(customers.map((u) => [u._id.toString(), u.name]));

  let totalSalesValue = 0;
  let creditedPoints = 0;
  let pendingPoints = 0;

  const redemptions: Array<{
    date: Date;
    orderAmount: number;
    pointsEarned: number;
    couponCode: string;
    customerNameMasked: string;
    status: "CREDITED" | "PENDING";
  }> = [];

  for (const ord of orders) {
    const coupon = ord.couponId ? couponMap.get(ord.couponId.toString()) : undefined;
    if (!coupon) continue;

    totalSalesValue += ord.total;

    const alreadyCredited = commissionByOrderId.get(ord._id.toString());
    let pointsEarned = alreadyCredited ?? 0;
    let status: "CREDITED" | "PENDING" = "CREDITED";

    if (alreadyCredited !== undefined) {
      creditedPoints += alreadyCredited;
      status = "CREDITED";
    } else {
      const blockedByReturn = await hasBlockingReturnRequest(ord._id as mongoose.Types.ObjectId);
      if (!blockedByReturn && coupon.influencerRewardType && coupon.influencerRewardValue) {
        pointsEarned =
          coupon.influencerRewardType === DiscountType.PERCENTAGE
            ? Math.floor(Math.max(0, ord.total) * (coupon.influencerRewardValue / 100))
            : Math.floor(coupon.influencerRewardValue);
        pendingPoints += pointsEarned;
      }
      status = "PENDING";
    }

    const rawCustomerName = customerNameMap.get(ord.userId.toString()) || "";

    redemptions.push({
      date: ord.createdAt,
      orderAmount: ord.total,
      pointsEarned,
      couponCode: coupon.code,
      customerNameMasked: maskCustomerName(rawCustomerName),
      status,
    });
  }

  return {
    hasLinkedCoupons: true,
    balance,
    totals: {
      totalRedemptions: Math.max(usages.length, orders.length),
      totalSalesValue,
      creditedPoints,
      pendingPoints,
    },
    coupons: coupons.map((c) => ({
      id: c._id.toString(),
      code: c.code,
      discountType: c.discountType,
      discountValue: c.discountValue,
      influencerRewardType: c.influencerRewardType,
      influencerRewardValue: c.influencerRewardValue,
      status: c.status,
      usedCount: c.usedCount,
    })),
    redemptions,
  };
}
