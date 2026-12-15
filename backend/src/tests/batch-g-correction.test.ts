import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Category, CategoryStatus } from "../models/Category";
import { Product, ProductStatus } from "../models/Product";
import { Order } from "../models/Order";
import { Coupon, CouponStatus, DiscountType } from "../models/Coupon";
import { ReturnRequest } from "../models/ReturnRequest";
import { LoyaltyTransaction, LoyaltyTransactionSource, LoyaltyTransactionStatus, LoyaltyTransactionType } from "../models/LoyaltyTransaction";
import { getProductBySlug, getProducts } from "../controllers/catalogController";
import { getAdminReturns } from "../controllers/returnController";
import {
  clawbackEarnedLoyaltyForOrder,
  creditLoyaltyForOrder,
  getInfluencerDashboard,
  getLedgerBalance,
  reconcilePendingLoyaltyBatch,
  reserveLoyaltyPointsForOrder,
} from "../services/loyalty/loyaltyService";

async function runBatchGTests() {
  await connectSafeTestDb();
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_batch_g_secret_123456";
  process.env.RETURN_WINDOW_DAYS = "7";

  const db = mongoose.connection.db!;
  await db.dropDatabase();

  try {
    // 1. M-26: Public catalog exposes isAvailable + isLowStock while hiding stock + sku
    const cat = await Category.create({
      name: "Nehru Jackets",
      slug: "nehru-jackets",
      status: CategoryStatus.ACTIVE,
    });
    const prod = await Product.create({
      name: "Royal Modi Jacket",
      slug: "royal-modi-jacket",
      description: "Tailored jacket",
      categoryId: cat._id,
      basePrice: 2499,
      mrp: 2999,
      status: ProductStatus.ACTIVE,
      images: ["/img1.jpg"],
      variants: [
        { size: "M", color: "Black", sku: "RMJ-BLK-M", stock: 5, isAvailable: true, additionalPrice: 0 },
        { size: "L", color: "Black", sku: "RMJ-BLK-L", stock: 0, isAvailable: true, additionalPrice: 0 },
        { size: "XL", color: "Black", sku: "RMJ-BLK-XL", stock: 25, isAvailable: true, additionalPrice: 100 },
      ],
    });

    let pdpRes: any = null;
    await getProductBySlug(
      { params: { slug: prod.slug } } as any,
      { setHeader: () => {}, status: () => ({ json: (b: any) => { pdpRes = b; } }) } as any,
      (err: any) => { if (err) throw err; }
    );
    assert(pdpRes?.success, "PDP response must succeed");
    const pdpVariants = pdpRes.data.variants;
    assert.strictEqual(pdpVariants[0].isAvailable, true);
    assert.strictEqual(pdpVariants[0].isLowStock, true);
    assert.strictEqual(pdpVariants[0].stock, undefined, "stock must be stripped from public PDP");
    assert.strictEqual(pdpVariants[0].sku, undefined, "sku must be stripped from public PDP");

    assert.strictEqual(pdpVariants[1].isAvailable, false, "stock=0 must yield isAvailable=false");
    assert.strictEqual(pdpVariants[1].isLowStock, false);

    assert.strictEqual(pdpVariants[2].isAvailable, true);
    assert.strictEqual(pdpVariants[2].isLowStock, false);

    let listRes: any = null;
    await getProducts(
      { query: { limit: "10" } } as any,
      { setHeader: () => {}, status: () => ({ json: (b: any) => { listRes = b; } }) } as any,
      (err: any) => { if (err) throw err; }
    );
    const listVariants = listRes.data.items[0].variants;
    assert.strictEqual(listVariants[0].isAvailable, true);
    assert.strictEqual(listVariants[1].isAvailable, false);
    assert.strictEqual(listVariants[0].stock, undefined);
    assert.strictEqual(listVariants[0].sku, undefined);

    // 2. M-35: earn -> spend all -> clawback creates negative debt -> partial earn offsets debt without crash
    const user = await User.create({
      name: "BatchG User",
      email: "batchg@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const pastDelivery = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const ord1 = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BG-001",
      items: [{ productId: prod._id, variantId: prod.variants[0]._id, productName: "Jacket", productImage: "/j.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 3334, lineTotal: 3334, sku: "RMJ-BLK-M" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 3334,
      initialSubtotal: 3334,
      discount: 0,
      initialDiscount: 0,
      shipping: 0,
      tax: 0,
      total: 3334,
      initialTotal: 3334,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
    });
    const earned1 = await creditLoyaltyForOrder(ord1._id);
    assert.strictEqual(earned1.customerCredited, 100, "3% of 3334 = 100 pts");

    // Spend all 100 pts on another order
    const ordSpend = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BG-002",
      items: [{ productId: prod._id, variantId: prod.variants[0]._id, productName: "Jacket", productImage: "/j.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 500, lineTotal: 500, sku: "RMJ-BLK-M" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 400,
      loyaltyPointsUsed: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });
    await reserveLoyaltyPointsForOrder({ userId: user._id, orderId: ordSpend._id, points: 100 });
    assert.strictEqual(await getLedgerBalance(user._id), 0);

    // Return ord1 -> clawback 100 pts -> negative balanceAfter (-100) must succeed without ValidationError!
    const claw = await clawbackEarnedLoyaltyForOrder(ord1._id, "Returned after spending", { proportionalFraction: 1 });
    assert.strictEqual(claw.customerClawedBack, 100);
    assert.strictEqual(await getLedgerBalance(user._id), -100);
    const userAfterClaw = await User.findById(user._id).lean();
    assert.strictEqual(userAfterClaw?.loyaltyPointsBalance, 0, "Cached User.loyaltyPointsBalance must stay clamped at 0");

    // Earn 40 pts on ord3 -> balance becomes -60, User.loyaltyPointsBalance stays 0, batch sweep does not loop forever
    await Order.create({
      userId: user._id,
      orderNumber: "ORD-BG-003",
      items: [{ productId: prod._id, variantId: prod.variants[0]._id, productName: "Jacket", productImage: "/j.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1334, lineTotal: 1334, sku: "RMJ-BLK-M" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1334,
      initialSubtotal: 1334,
      discount: 0,
      initialDiscount: 0,
      shipping: 0,
      tax: 0,
      total: 1334,
      initialTotal: 1334,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
    });
    const sweepCount1 = await reconcilePendingLoyaltyBatch(25);
    assert.strictEqual(sweepCount1, 1);
    assert.strictEqual(await getLedgerBalance(user._id), -60);
    const sweepCount2 = await reconcilePendingLoyaltyBatch(25);
    assert.strictEqual(sweepCount2, 0, "Batch sweep must not re-credit already processed orders");

    // 3. M-28: getAdminReturns server pagination + counts
    for (let i = 0; i < 25; i++) {
      await ReturnRequest.create({
        orderId: ord1._id,
        userId: user._id,
        requestType: "RETURN",
        status: i < 5 ? "REQUESTED" : "COMPLETED",
        items: [{ productId: prod._id, variantId: prod.variants[0]._id, quantity: 1, reason: "WRONG_SIZE" }],
      });
    }
    let retPage2: any = null;
    await new Promise<void>((resolve) => {
      getAdminReturns(
        { query: { page: "2", limit: "20" } } as any,
        { status: () => ({ json: (b: any) => { retPage2 = b; resolve(); } }) } as any,
        (err: any) => { if (err) throw err; }
      );
    });
    assert.strictEqual(retPage2.data.length, 5);
    assert.strictEqual(retPage2.pagination.total, 25);
    assert.strictEqual(retPage2.pagination.pages, 2);
    assert.strictEqual(retPage2.counts.total, 25);
    assert.strictEqual(retPage2.counts.pending, 5);
    assert.strictEqual(retPage2.counts.completed, 20);

    // 4. M-34: Influencer dashboard pendingPoints > 0 using snapshot + earnBase
    const infUser = await User.create({
      name: "BatchG Influencer",
      email: "batchg-inf@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const infCoupon = await Coupon.create({
      code: "INFG10",
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      status: CouponStatus.ACTIVE,
      influencerUserId: infUser._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });
    await Order.create({
      userId: user._id,
      orderNumber: "ORD-BG-INF-PENDING",
      items: [{ productId: prod._id, variantId: prod.variants[0]._id, productName: "Jacket", productImage: "/j.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 2000, lineTotal: 2000, sku: "RMJ-BLK-M" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 2000,
      initialSubtotal: 2000,
      discount: 200,
      initialDiscount: 200,
      shipping: 100,
      tax: 0,
      total: 1900,
      initialTotal: 1900,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: new Date(), // in-window -> pending!
      couponId: infCoupon._id,
      couponCode: infCoupon.code,
      influencerUserId: infUser._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });
    const infDash = await getInfluencerDashboard(infUser._id);
    // earnBase = 2000 - 200 = 1800; 5% of 1800 = 90 pending points
    assert.strictEqual(infDash.totals.pendingPoints, 90, `Expected 90 pending influencer pts, got ${infDash.totals.pendingPoints}`);

    // 5. M-33: Sweep skips >20 older already-credited orders when limit=5 and reaches new uncredited order
    for (let i = 0; i < 20; i++) {
      const oldOrd = await Order.create({
        userId: user._id,
        orderNumber: `ORD-BG-OLD-${i}`,
        items: [{ productId: prod._id, variantId: prod.variants[0]._id, productName: "Jacket", productImage: "/j.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "RMJ-BLK-M" }],
        shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
        subtotal: 1000,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 1000,
        status: "DELIVERED",
        paymentStatus: "PAID",
        deliveredAt: new Date(Date.now() - (30 + i) * 24 * 60 * 60 * 1000),
      });
      await LoyaltyTransaction.create({
        userId: user._id,
        orderId: oldOrd._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 30,
        balanceAfter: 30,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: "Already credited",
      });
    }
    await Order.create({
      userId: user._id,
      orderNumber: "ORD-BG-NEW-UNCREDITED",
      items: [{ productId: prod._id, variantId: prod.variants[0]._id, productName: "Jacket", productImage: "/j.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "RMJ-BLK-M" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });
    const sweepWithLimit5 = await reconcilePendingLoyaltyBatch(5);
    assert.strictEqual(sweepWithLimit5, 1, "Sweep with limit=5 must skip 20 credited orders and credit the uncredited order");

    console.log("BATCH_G_RUNTIME_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runBatchGTests().catch((err) => {
  console.error("BATCH_G_RUNTIME_TESTS_FAILED:", err);
  process.exit(1);
});
