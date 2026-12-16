import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import adminRoutes from "../routes/adminRoutes";
import loyaltyRoutes from "../routes/loyaltyRoutes";
import { User, UserRole, UserStatus } from "../models/User";
import { Coupon, CouponStatus, DiscountType } from "../models/Coupon";
import { Order } from "../models/Order";
import { ReturnRequest } from "../models/ReturnRequest";
import { LoyaltyTransaction } from "../models/LoyaltyTransaction";
import {
  creditLoyaltyForOrder,
  getLedgerBalance,
  maskCustomerName,
  reserveLoyaltyPointsForOrder,
  restoreLoyaltyPointsForOrder,
} from "../services/loyalty/loyaltyService";
import { connectSafeTestDb } from "./testHelpers";
import { getJwtAccessSecret } from "../config/env";

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/admin", adminRoutes);
app.use("/api/loyalty", loyaltyRoutes);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const statusCode =
    err && typeof err === "object" && "statusCode" in err && typeof err.statusCode === "number"
      ? err.statusCode
      : 500;
  const message = err instanceof Error ? err.message : "Internal server error";
  const code =
    err && typeof err === "object" && "code" in err && typeof err.code === "string"
      ? err.code
      : "INTERNAL_ERROR";
  res.status(statusCode).json({ success: false, message, code });
});

async function runLoyaltyInfluencerTests() {
  console.log("=== STARTING LOYALTY & INFLUENCER REWARDS TEST SUITE ===");
  await connectSafeTestDb();

  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_loyalty_access_secret_123456";
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_loyalty_refresh_secret_123456";
  process.env.RETURN_WINDOW_DAYS = "7";

  const suffix = Date.now().toString().slice(-8);
  const adminUser = await User.create({
    name: "Admin Tester",
    email: `loyalty_admin_${suffix}@samratfashion.com`,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    emailVerified: true,
  });
  const customerUser = await User.create({
    name: "Ritesh",
    email: `loyalty_cust_${suffix}@samratfashion.com`,
    phone: `91${suffix}`,
    role: UserRole.CUSTOMER,
    status: UserStatus.ACTIVE,
    emailVerified: true,
    phoneVerified: true,
  });
  const influencerUser = await User.create({
    name: "Influencer Partner",
    email: `loyalty_inf_${suffix}@samratfashion.com`,
    phone: `92${suffix}`,
    role: UserRole.CUSTOMER,
    status: UserStatus.ACTIVE,
    emailVerified: true,
    phoneVerified: true,
  });

  const adminToken = jwt.sign({ sub: adminUser._id.toString(), role: adminUser.role }, getJwtAccessSecret());
  const customerToken = jwt.sign({ sub: customerUser._id.toString(), role: customerUser.role }, getJwtAccessSecret());
  const influencerToken = jwt.sign({ sub: influencerUser._id.toString(), role: influencerUser.role }, getJwtAccessSecret());

  const server = app.listen(5103);
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));

  const request = async (method: string, path: string, token: string, body?: unknown) => {
    const res = await fetch(`http://localhost:5103${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: `accessToken=${token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as any;
    return { status: res.status, json };
  };

  const createdOrderIds: mongoose.Types.ObjectId[] = [];
  const createdCouponIds: mongoose.Types.ObjectId[] = [];

  try {
    // 1. Masking unit checks
    console.log("\n[TEST 1: Customer name masking]");
    if (maskCustomerName("Ritesh") !== "R****h") throw new Error("Expected R****h for Ritesh");
    if (maskCustomerName("Al") !== "A****") throw new Error("Expected A**** for Al");
    if (maskCustomerName("A") !== "A****") throw new Error("Expected A**** for A");
    console.log("✔ TEST 1 PASSED");

    // 2. Admin links influencer coupon by email and by phone; unknown identifier fails
    console.log("\n[TEST 2: Admin coupon linking by email & phone]");
    const badLinkRes = await request("POST", "/api/admin/coupons", adminToken, {
      code: `BADINF${suffix}`,
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      influencerIdentifier: "nonexistent@samratfashion.com",
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });
    if (badLinkRes.status !== 404) {
      throw new Error(`Expected 404 for unknown influencer, got ${badLinkRes.status}`);
    }

    const emailCouponRes = await request("POST", "/api/admin/coupons", adminToken, {
      code: `INFEMAIL${suffix}`,
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      influencerIdentifier: influencerUser.email,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 10,
      status: CouponStatus.ACTIVE,
    });
    if (emailCouponRes.status !== 201) {
      throw new Error(`Expected 201 for email-linked coupon, got ${JSON.stringify(emailCouponRes.json)}`);
    }
    createdCouponIds.push(new mongoose.Types.ObjectId(emailCouponRes.json.data._id));

    const phoneCouponRes = await request("POST", "/api/admin/coupons", adminToken, {
      code: `INFPHONE${suffix}`,
      discountType: DiscountType.FIXED,
      discountValue: 100,
      minOrderValue: 500,
      influencerIdentifier: `+91 ${influencerUser.phone}`,
      influencerRewardType: DiscountType.FIXED,
      influencerRewardValue: 75,
      status: CouponStatus.ACTIVE,
    });
    if (phoneCouponRes.status !== 201) {
      throw new Error(`Expected 201 for phone-linked coupon, got ${JSON.stringify(phoneCouponRes.json)}`);
    }
    createdCouponIds.push(new mongoose.Types.ObjectId(phoneCouponRes.json.data._id));
    console.log("✔ TEST 2 PASSED");

    // 3. No credit before return window ends
    console.log("\n[TEST 3: No credit before return window ends]");
    const inWindowOrder = await Order.create({
      orderNumber: `ORD-INWIN-${suffix}`,
      userId: customerUser._id,
      items: [],
      shippingAddress: {
        fullName: "Ritesh",
        phone: "9876543210",
        addressLine1: "123 Main St",
        city: "Delhi",
        state: "DL",
        postalCode: "110001",
        country: "India",
        addressType: "HOME",
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      couponId: createdCouponIds[0],
      couponCode: `INFEMAIL${suffix}`,
    });
    createdOrderIds.push(inWindowOrder._id as mongoose.Types.ObjectId);
    const inWindowCredit = await creditLoyaltyForOrder(inWindowOrder._id);
    if (inWindowCredit.customerCredited !== 0 || inWindowCredit.influencerCredited !== 0) {
      throw new Error("Expected 0 points credited inside return window");
    }
    console.log("✔ TEST 3 PASSED");

    // 4. Credit after return window ends (3% customer + 10% influencer) & idempotency
    console.log("\n[TEST 4: Credit after return window & idempotency]");
    const eligibleOrder = await Order.create({
      orderNumber: `ORD-ELIG-${suffix}`,
      userId: customerUser._id,
      items: [],
      shippingAddress: {
        fullName: "Ritesh",
        phone: "9876543210",
        addressLine1: "123 Main St",
        city: "Delhi",
        state: "DL",
        postalCode: "110001",
        country: "India",
        addressType: "HOME",
      },
      subtotal: 1100,
      discount: 100,
      shipping: 0,
      tax: 0,
      total: 1000, // final paid amount = 1000 -> customer 3% (CUSTOMER_LOYALTY_EARN_RATE) = 30, influencer 10% = 100
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      couponId: createdCouponIds[0],
      couponCode: `INFEMAIL${suffix}`,
    });
    createdOrderIds.push(eligibleOrder._id as mongoose.Types.ObjectId);

    const credit1 = await creditLoyaltyForOrder(eligibleOrder._id);
    if (credit1.customerCredited !== 30 || credit1.influencerCredited !== 100) {
      throw new Error(`Expected 30 customer / 100 influencer, got ${JSON.stringify(credit1)}`);
    }
    const credit2 = await creditLoyaltyForOrder(eligibleOrder._id);
    if (credit2.customerCredited !== 0 || credit2.influencerCredited !== 0) {
      throw new Error("Expected second credit call to be idempotent no-op");
    }
    console.log("✔ TEST 4 PASSED");

    // 5. Return before credit = no points
    console.log("\n[TEST 5: Order with active return request gets no credit]");
    const returnedOrder = await Order.create({
      orderNumber: `ORD-RET-${suffix}`,
      userId: customerUser._id,
      items: [],
      shippingAddress: {
        fullName: "Ritesh",
        phone: "9876543210",
        addressLine1: "123 Main St",
        city: "Delhi",
        state: "DL",
        postalCode: "110001",
        country: "India",
        addressType: "HOME",
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    });
    createdOrderIds.push(returnedOrder._id as mongoose.Types.ObjectId);
    await ReturnRequest.create({
      orderId: returnedOrder._id,
      userId: customerUser._id,
      requestType: "RETURN",
      items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: "WRONG_SIZE" }],
      status: "REQUESTED",
    });
    const retCredit = await creditLoyaltyForOrder(returnedOrder._id);
    if (retCredit.customerCredited !== 0) {
      throw new Error("Expected 0 points for order with active ReturnRequest");
    }
    console.log("✔ TEST 5 PASSED");

    // 6. Redeem 1 point (no minimum), reject over-balance, and restore on cancellation
    console.log("\n[TEST 6: Redeem 1 point, reject over-balance, restore on cancellation]");
    const redeemOrderId = new mongoose.Types.ObjectId();
    const redeemRes = await reserveLoyaltyPointsForOrder({
      userId: customerUser._id,
      orderId: redeemOrderId,
      points: 1,
      orderNumber: `ORD-RED-${suffix}`,
    });
    if (redeemRes.pointsRedeemed !== 1 || redeemRes.balanceAfter !== 29) {
      throw new Error(`Expected 1 redeemed / 29 left, got ${JSON.stringify(redeemRes)}`);
    }

    let overBalanceRejected = false;
    try {
      await reserveLoyaltyPointsForOrder({
        userId: customerUser._id,
        orderId: new mongoose.Types.ObjectId(),
        points: 100,
      });
    } catch {
      overBalanceRejected = true;
    }
    if (!overBalanceRejected) throw new Error("Expected over-balance redemption to be rejected");

    const restoreRes = await restoreLoyaltyPointsForOrder(redeemOrderId, "CUSTOMER_CANCELLED");
    if (restoreRes.restored !== 1) throw new Error(`Expected 1 point restored, got ${restoreRes.restored}`);
    const balAfterRestore = await getLedgerBalance(customerUser._id);
    if (balAfterRestore !== 30) throw new Error(`Expected balance 30 after restore, got ${balAfterRestore}`);
    console.log("✔ TEST 6 PASSED");

    // 7. Customer /loyalty/me & Influencer /loyalty/influencer-dashboard masking
    console.log("\n[TEST 7: Loyalty & Influencer dashboard APIs + PII masking]");
    const custApiRes = await request("GET", "/api/loyalty/me", customerToken);
    if (custApiRes.status !== 200 || custApiRes.json.data.balance !== 30 || custApiRes.json.data.pendingPoints !== 30) {
      throw new Error(`Unexpected /loyalty/me response: ${JSON.stringify(custApiRes.json)}`);
    }

    const infApiRes = await request("GET", "/api/loyalty/influencer-dashboard", influencerToken);
    if (infApiRes.status !== 200 || !infApiRes.json.data.hasLinkedCoupons) {
      throw new Error(`Unexpected /loyalty/influencer-dashboard response: ${JSON.stringify(infApiRes.json)}`);
    }
    const redemptions = infApiRes.json.data.redemptions as any[];
    if (!Array.isArray(redemptions) || redemptions.length !== 2) {
      throw new Error(`Expected 2 redemptions, got ${redemptions?.length}`);
    }
    for (const r of redemptions) {
      if (r.customerNameMasked !== "R****h") {
        throw new Error(`Expected masked name R****h, got ${r.customerNameMasked}`);
      }
      if ("email" in r || "phone" in r || "address" in r || "orderId" in r || "orderNumber" in r) {
        throw new Error(`PII leaked in influencer redemption item: ${JSON.stringify(r)}`);
      }
    }
    console.log("✔ TEST 7 PASSED");

    // 8. Admin influencers leaderboard with range filter & coupon breakdown
    console.log("\n[TEST 8: Admin /api/admin/influencers leaderboard & range filter]");
    const infAdminAll = await request("GET", "/api/admin/influencers?range=all&sortBy=sales", adminToken);
    if (infAdminAll.status !== 200 || infAdminAll.json.data.influencers.length !== 1) {
      throw new Error(`Expected 1 ranked influencer in /admin/influencers, got ${JSON.stringify(infAdminAll.json)}`);
    }
    const topInf = infAdminAll.json.data.influencers[0];
    if (topInf.rank !== 1 || topInf.coupons.length !== 2 || topInf.pointsCredited !== 100) {
      throw new Error(`Unexpected top influencer data: ${JSON.stringify(topInf)}`);
    }
    const infAdminWeek = await request("GET", "/api/admin/influencers?range=week", adminToken);
    if (infAdminWeek.status !== 200 || infAdminWeek.json.data.influencers.length !== 1) {
      throw new Error("Expected /admin/influencers?range=week to succeed");
    }
    console.log("✔ TEST 8 PASSED");

    console.log("\nALL LOYALTY & INFLUENCER REWARDS TESTS PASSED!");
  } finally {
    await ReturnRequest.deleteMany({ orderId: { $in: createdOrderIds } }).catch(() => {});
    await LoyaltyTransaction.deleteMany({
      userId: { $in: [customerUser._id, influencerUser._id] },
    }).catch(() => {});
    await Order.deleteMany({ _id: { $in: createdOrderIds } }).catch(() => {});
    await Coupon.deleteMany({ _id: { $in: createdCouponIds } }).catch(() => {});
    await User.deleteMany({
      _id: { $in: [adminUser._id, customerUser._id, influencerUser._id] },
    }).catch(() => {});
    server.close();
    await mongoose.disconnect();
  }
}

runLoyaltyInfluencerTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
