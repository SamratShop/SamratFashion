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
import { isStrictProductionOrStaging } from "../../config/env";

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
  if (total < 0) {
    console.warn(`[LOYALTY] Negative ledger balance (${total}) detected for user ${userObjId}`);
  }
  return Math.floor(total);
}

function clampDisplayBalance(balance: number): number {
  return Math.max(0, Math.floor(balance));
}

async function runWithOptionalTransaction<T>(
  fn: (session?: mongoose.ClientSession) => Promise<T>
): Promise<T> {
  if (!isTransactionSupported()) {
    if (isStrictProductionOrStaging()) {
      throw new AppError(
        "Database transactions are required for loyalty ledger operations in strict environments",
        500,
        "TRANSACTIONS_REQUIRED"
      );
    }
    console.warn("[LOYALTY] MongoDB transactions unsupported; executing non-transactional fallback");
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

    const balanceAfter = ledgerBalance - points;
    if (!updatedUser) {
      const userExists = await User.exists({ _id: userObjId }).session(session || null);
      if (!userExists) {
        throw new AppError("User not found", 404, "NOT_FOUND");
      }
      throw new AppError(
        "Insufficient loyalty balance or concurrent redemption in progress",
        400,
        "INSUFFICIENT_LOYALTY_POINTS"
      );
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
  reason = "Order cancelled / reversed",
  options?: { proportionalFraction?: number; operationKey?: string }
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

    const totalRedeemed = Math.abs(redeemTx.points);
    if (totalRedeemed <= 0) {
      return { restored: 0 };
    }

    const fraction =
      options?.proportionalFraction !== undefined
        ? Math.min(1, Math.max(0, options.proportionalFraction))
        : 1;
    const requestedPoints =
      fraction >= 1 ? totalRedeemed : Math.min(totalRedeemed, Math.round(totalRedeemed * fraction));
    if (requestedPoints <= 0) {
      return { restored: 0 };
    }

    const existingReversal = await LoyaltyTransaction.findOne({
      orderId: orderObjId,
      userId: redeemTx.userId,
      type: LoyaltyTransactionType.REVERSAL,
      source: LoyaltyTransactionSource.ORDER_CANCELLATION,
    }).session(session || null);

    if (existingReversal) {
      if (
        options?.operationKey &&
        Array.isArray(existingReversal.appliedOperationKeys) &&
        existingReversal.appliedOperationKeys.includes(options.operationKey)
      ) {
        return { restored: 0 };
      }

      const alreadyRestored = Math.max(0, existingReversal.points);
      const remainingToRestore = Math.max(0, totalRedeemed - alreadyRestored);
      const delta = fraction >= 1 ? remainingToRestore : Math.min(remainingToRestore, requestedPoints);
      if (delta <= 0) {
        return { restored: 0 };
      }

      const currentLedger = await getLedgerBalance(redeemTx.userId, session);
      const balanceAfter = currentLedger + delta;

      const updatedRev = await LoyaltyTransaction.findOneAndUpdate(
        { _id: existingReversal._id, points: existingReversal.points },
        {
          $inc: { points: delta },
          $set: { balanceAfter, reason },
          ...(options?.operationKey ? { $addToSet: { appliedOperationKeys: options.operationKey } } : {}),
        },
        { session: session || undefined, returnDocument: "after" }
      );
      if (!updatedRev) {
        throw new AppError("Concurrent loyalty restore detected; please retry", 409, "LOYALTY_CONFLICT");
      }

      await User.updateOne(
        { _id: redeemTx.userId },
        { $inc: { loyaltyPointsBalance: delta } },
        { session: session || undefined }
      );

      return { restored: delta };
    }

    const pointsToRestore = requestedPoints;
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
            ...(options?.operationKey ? { appliedOperationKeys: [options.operationKey] } : {}),
          },
        ],
        { session: session || undefined }
      );
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        const dupRow = await LoyaltyTransaction.findOne({
          orderId: orderObjId,
          userId: redeemTx.userId,
          type: LoyaltyTransactionType.REVERSAL,
          source: LoyaltyTransactionSource.ORDER_CANCELLATION,
        }).session(session || null);
        return { restored: dupRow ? Math.max(0, dupRow.points) : 0 };
      }
      throw err;
    }

    await User.updateOne(
      { _id: redeemTx.userId },
      { $inc: { loyaltyPointsBalance: pointsToRestore } },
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
      { $set: { loyaltyPointsBalance: Math.max(0, balanceAfter) } },
      { session: session || undefined }
    );

    return true;
  });
}

/**
 * Checks whether an order has any non-rejected return/exchange request blocking loyalty credit.
 * Completed exchanges do not block loyalty earn on the kept/exchanged order.
 */
async function hasBlockingReturnRequest(orderId: mongoose.Types.ObjectId): Promise<boolean> {
  const existing = await ReturnRequest.exists({
    orderId,
    status: { $in: ["REQUESTED", "APPROVED", "RECEIVED", "INSPECTING", "ACCEPTED"] },
    $nor: [{ requestType: "EXCHANGE", status: "COMPLETED" }],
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

  // Earn base = product subtotal after coupon discount, loyalty points redeemed, and cancelled value (excludes shipping)
  const storeSettings = await getStoreSettings();
  const earnRate =
    typeof storeSettings.customerLoyaltyEarnPercent === "number"
      ? Math.min(100, Math.max(0, storeSettings.customerLoyaltyEarnPercent)) / 100
      : CUSTOMER_LOYALTY_EARN_RATE;
  const effSubtotal =
    order.initialSubtotal !== undefined && order.initialSubtotal > 0
      ? order.initialSubtotal
      : (order.subtotal || 0);
  const effDiscount =
    order.initialDiscount !== undefined ? order.initialDiscount : (order.discount || 0);
  const effPoints =
    order.initialLoyaltyPointsUsed !== undefined
      ? order.initialLoyaltyPointsUsed
      : (order.loyaltyPointsUsed || 0);
  const cancelledVal = (order.items || []).reduce((s, it) => s + (it.cancelledValue || 0), 0);
  const completedReturns = await ReturnRequest.find({
    orderId: orderObjId,
    status: "COMPLETED",
    requestType: { $ne: "EXCHANGE" },
  })
    .select("items")
    .lean();
  let returnedPaise = 0;
  for (const ret of completedReturns) {
    for (const retItem of ret.items || []) {
      const ordItem =
        (order.items || []).find((oi: any) => (retItem as any).orderItemId && oi._id?.toString() === (retItem as any).orderItemId.toString()) ||
        (order.items || []).find((oi: any) => oi.variantId?.toString() === (retItem as any).variantId?.toString());
      if (ordItem) {
        const unitPaise = Math.round(((ordItem.lineTotal ?? (ordItem.unitPrice * (ordItem.quantity || 1))) * 100) / (ordItem.quantity || 1));
        returnedPaise += unitPaise * (retItem.quantity || 0);
      }
    }
  }
  const returnedVal = returnedPaise / 100;
  const netOrderPaid = Math.max(0, effSubtotal - effDiscount - effPoints);
  const proportionalReturned = effSubtotal > 0 ? (returnedVal * netOrderPaid) / effSubtotal : 0;
  const earnBase = Math.max(0, Math.round((netOrderPaid - cancelledVal - proportionalReturned) * 100) / 100);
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
    // Prefer checkout-time influencer snapshot on Order; fall back to live Coupon only for legacy pre-snapshot orders
    const hasSnapshot = order.influencerUserId !== undefined;
    const legacyCoupon = hasSnapshot ? null : await Coupon.findById(order.couponId).lean();
    const influencerUserId = hasSnapshot ? order.influencerUserId : legacyCoupon?.influencerUserId;
    const snapRewardType = hasSnapshot ? order.influencerRewardType : legacyCoupon?.influencerRewardType;
    const snapRewardValue = hasSnapshot ? order.influencerRewardValue : legacyCoupon?.influencerRewardValue;

    if (influencerUserId && influencerUserId.toString() !== order.userId.toString()) {
      const rewardType = snapRewardType || storeSettings.defaultInfluencerRewardType || DiscountType.PERCENTAGE;
      const rawRewardValue =
        typeof snapRewardValue === "number" && snapRewardValue > 0
          ? snapRewardValue
          : (storeSettings.defaultInfluencerRewardValue ?? 5);
      const rewardValue =
        rewardType === DiscountType.PERCENTAGE ? Math.min(100, rawRewardValue) : rawRewardValue;

      if (rewardType && rewardValue > 0) {
        const influencerPoints =
          earnBase <= 0
            ? 0
            : rewardType === DiscountType.PERCENTAGE
              ? Math.floor(earnBase * (rewardValue / 100))
              : Math.floor(rewardValue);

        if (influencerPoints > 0) {
          const granted = await grantEarnTransaction({
            userId: new mongoose.Types.ObjectId(influencerUserId.toString()),
            orderId: orderObjId,
            couponId: new mongoose.Types.ObjectId(order.couponId.toString()),
            source: LoyaltyTransactionSource.INFLUENCER_COMMISSION,
            points: influencerPoints,
            reason: `Influencer reward (${order.couponCode || legacyCoupon?.code || 'COUPON'}) on order ${order.orderNumber}`,
          });
          if (granted) influencerCredited = influencerPoints;
        }
      }
    }
  }

  return { customerCredited, influencerCredited };
}

/**
 * Claws back previously credited EARN loyalty points (customer purchase + influencer commission)
 * when an order is returned/refunded after the loyalty credit already occurred (M-O1).
 */
export async function clawbackEarnedLoyaltyForOrder(
  orderId: mongoose.Types.ObjectId | string,
  reason = "Order returned / refunded",
  options?: { proportionalFraction?: number; operationKey?: string }
): Promise<{ customerClawedBack: number; influencerClawedBack: number }> {
  const orderObjId = new mongoose.Types.ObjectId(orderId.toString());
  const fraction =
    options?.proportionalFraction !== undefined
      ? Math.min(1, Math.max(0, options.proportionalFraction))
      : 1;
  if (fraction <= 0) {
    return { customerClawedBack: 0, influencerClawedBack: 0 };
  }

  return runWithOptionalTransaction(async (session) => {
    const earnRows = await LoyaltyTransaction.find({
      orderId: orderObjId,
      type: LoyaltyTransactionType.EARN,
      status: LoyaltyTransactionStatus.CREDITED,
      points: { $gt: 0 },
    }).session(session || null);

    let customerClawedBack = 0;
    let influencerClawedBack = 0;

    for (const earnRow of earnRows) {
      const targetClawback =
        fraction >= 1
          ? earnRow.points
          : Math.min(earnRow.points, Math.round(earnRow.points * fraction));
      if (targetClawback <= 0) continue;

      const existingClawback = await LoyaltyTransaction.findOne({
        orderId: orderObjId,
        userId: earnRow.userId,
        type: LoyaltyTransactionType.REVERSAL,
        source: LoyaltyTransactionSource.RETURN_CLAWBACK,
      }).session(session || null);

      if (
        options?.operationKey &&
        existingClawback &&
        Array.isArray(existingClawback.appliedOperationKeys) &&
        existingClawback.appliedOperationKeys.includes(options.operationKey)
      ) {
        continue;
      }

      const alreadyClawed = existingClawback ? Math.abs(existingClawback.points) : 0;
      const remainingToClaw = Math.max(0, earnRow.points - alreadyClawed);
      const delta = fraction >= 1 ? remainingToClaw : Math.min(remainingToClaw, targetClawback);
      if (delta <= 0) continue;

      const currentLedger = await getLedgerBalance(earnRow.userId, session);
      const balanceAfter = currentLedger - delta;

      if (existingClawback) {
        const updatedClaw = await LoyaltyTransaction.findOneAndUpdate(
          { _id: existingClawback._id, points: existingClawback.points },
          {
            $inc: { points: -delta },
            $set: { balanceAfter, reason },
            ...(options?.operationKey ? { $addToSet: { appliedOperationKeys: options.operationKey } } : {}),
          },
          { session: session || undefined, returnDocument: "after" }
        );
        if (!updatedClaw) {
          throw new AppError("Concurrent loyalty clawback detected; please retry", 409, "LOYALTY_CONFLICT");
        }
      } else {
        try {
          await LoyaltyTransaction.create(
            [
              {
                userId: earnRow.userId,
                orderId: orderObjId,
                couponId: earnRow.couponId,
                type: LoyaltyTransactionType.REVERSAL,
                source: LoyaltyTransactionSource.RETURN_CLAWBACK,
                points: -delta,
                balanceAfter,
                status: LoyaltyTransactionStatus.CREDITED,
                reason,
                ...(options?.operationKey ? { appliedOperationKeys: [options.operationKey] } : {}),
              },
            ],
            { session: session || undefined }
          );
        } catch (err) {
          if (isMongoDuplicateKeyError(err)) continue;
          throw err;
        }
      }

      await User.updateOne(
        { _id: earnRow.userId },
        { $set: { loyaltyPointsBalance: Math.max(0, balanceAfter) } },
        { session: session || undefined }
      );

      if (earnRow.source === LoyaltyTransactionSource.INFLUENCER_COMMISSION) {
        influencerClawedBack += delta;
      } else {
        customerClawedBack += delta;
      }
    }

    return { customerClawedBack, influencerClawedBack };
  });
}

/**
 * Periodic batch sweep for DELIVERED + PAID orders whose return window has passed (M-O2).
 */
export async function reconcilePendingLoyaltyBatch(limit = 25): Promise<number> {
  const cutoff = new Date(Date.now() - getReturnWindowDays() * DAY_MS);
  const candidates = await Order.aggregate<{ _id: mongoose.Types.ObjectId }>([
    {
      $match: {
        status: "DELIVERED",
        paymentStatus: "PAID",
        deliveredAt: { $lte: cutoff },
      },
    },
    { $sort: { deliveredAt: 1, _id: 1 } },
    {
      $lookup: {
        from: LoyaltyTransaction.collection.name,
        let: { oid: "$_id" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$orderId", "$$oid"] },
                  { $eq: ["$type", LoyaltyTransactionType.EARN] },
                  { $eq: ["$source", LoyaltyTransactionSource.ORDER_PURCHASE] },
                ],
              },
            },
          },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
        as: "existingEarns",
      },
    },
    { $match: { existingEarns: { $size: 0 } } },
    { $limit: limit },
    { $project: { _id: 1 } },
  ]);

  let creditedOrders = 0;
  for (const ord of candidates) {
    const res = await creditLoyaltyForOrder(ord._id).catch((err) => {
      console.error(`[LOYALTY] Batch reconcile failed for order ${ord._id}:`, err);
      return { customerCredited: 0, influencerCredited: 0 };
    });
    if (res.customerCredited > 0 || res.influencerCredited > 0) {
      creditedOrders++;
    }
  }
  return creditedOrders;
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
      .select("_id orderNumber total subtotal discount loyaltyPointsUsed initialSubtotal initialDiscount initialLoyaltyPointsUsed items deliveredAt")
      .sort({ deliveredAt: -1 })
      .lean(),
    getStoreSettings(),
  ]);

  const earnRatePercent =
    typeof storeSettings.customerLoyaltyEarnPercent === "number"
      ? Math.min(100, Math.max(0, storeSettings.customerLoyaltyEarnPercent)) / 100 * 100
      : CUSTOMER_LOYALTY_EARN_RATE * 100;
  const earnRate = earnRatePercent / 100;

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
    const effSub = ord.initialSubtotal !== undefined && ord.initialSubtotal > 0 ? ord.initialSubtotal : (ord.subtotal || 0);
    const effDisc = ord.initialDiscount !== undefined ? ord.initialDiscount : (ord.discount || 0);
    const effPts = ord.initialLoyaltyPointsUsed !== undefined ? ord.initialLoyaltyPointsUsed : (ord.loyaltyPointsUsed || 0);
    const cancelledVal = (ord.items || []).reduce((s: number, it: any) => s + (it.cancelledValue || 0), 0);
    const earnBase = Math.max(0, effSub - effDisc - effPts - cancelledVal);
    const pts = Math.floor(earnBase * earnRate);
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
      balanceAfter: clampDisplayBalance(row.balanceAfter),
      status: row.status,
      reason: row.reason,
      orderNumber: orderObj?.orderNumber,
    };
  });

  const history = [...pendingHistory, ...creditedHistory].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  return {
    balance: clampDisplayBalance(balance),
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
      balance: clampDisplayBalance(await getLedgerBalance(userObjId)),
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

  const [usages, orders, balance] = await Promise.all([
    CouponUsage.find({
      couponId: { $in: couponIds },
      status: CouponUsageStatus.CONFIRMED,
    })
      .select("couponId orderId userId createdAt")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    Order.find({
      couponId: { $in: couponIds },
      paymentStatus: "PAID",
      status: { $ne: "CANCELLED" },
    })
      .select("_id couponId userId total subtotal discount loyaltyPointsUsed initialSubtotal initialDiscount initialLoyaltyPointsUsed items influencerRewardType influencerRewardValue status deliveredAt createdAt")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    getLedgerBalance(userObjId),
  ]);

  const orderIds = orders.map((o) => o._id);
  const [commissionRows, blockingReturns] = await Promise.all([
    orderIds.length > 0
      ? LoyaltyTransaction.find({
          userId: userObjId,
          orderId: { $in: orderIds },
          $or: [
            { type: LoyaltyTransactionType.EARN, source: LoyaltyTransactionSource.INFLUENCER_COMMISSION },
            { type: LoyaltyTransactionType.REVERSAL, source: LoyaltyTransactionSource.RETURN_CLAWBACK },
          ],
        }).lean()
      : Promise.resolve([]),
    orderIds.length > 0
      ? ReturnRequest.find({
          orderId: { $in: orderIds },
          status: { $in: ["REQUESTED", "APPROVED", "RECEIVED", "INSPECTING", "ACCEPTED"] },
          $nor: [{ requestType: "EXCHANGE", status: "COMPLETED" }],
        })
          .select("orderId")
          .lean()
      : Promise.resolve([]),
  ]);

  const blockingReturnOrderIds = new Set(blockingReturns.map((r) => r.orderId.toString()));

  const commissionByOrderId = new Map<string, number>();
  for (const r of commissionRows) {
    if (!r.orderId) continue;
    const oid = r.orderId.toString();
    const prev = commissionByOrderId.get(oid) ?? 0;
    commissionByOrderId.set(oid, prev + r.points);
  }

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
    if (ord.userId.toString() === userObjId.toString()) continue;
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
      const blockedByReturn = blockingReturnOrderIds.has(ord._id.toString());
      const rewardType = (ord as any).influencerRewardType ?? coupon.influencerRewardType;
      const rewardValue =
        typeof (ord as any).influencerRewardValue === "number" && (ord as any).influencerRewardValue > 0
          ? (ord as any).influencerRewardValue
          : coupon.influencerRewardValue;
      if (!blockedByReturn && rewardType && rewardValue) {
        const effSub = (ord as any).initialSubtotal !== undefined && (ord as any).initialSubtotal > 0 ? (ord as any).initialSubtotal : ((ord as any).subtotal || 0);
        const effDisc = (ord as any).initialDiscount !== undefined ? (ord as any).initialDiscount : ((ord as any).discount || 0);
        const effPts = (ord as any).initialLoyaltyPointsUsed !== undefined ? (ord as any).initialLoyaltyPointsUsed : ((ord as any).loyaltyPointsUsed || 0);
        const cancelledVal = ((ord as any).items || []).reduce((s: number, it: any) => s + (it.cancelledValue || 0), 0);
        const earnBase = Math.max(0, effSub - effDisc - effPts - cancelledVal);
        pointsEarned =
          rewardType === DiscountType.PERCENTAGE
            ? Math.floor(earnBase * (Math.min(100, Math.max(0, rewardValue)) / 100))
            : Math.floor(rewardValue);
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
    balance: clampDisplayBalance(balance),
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
