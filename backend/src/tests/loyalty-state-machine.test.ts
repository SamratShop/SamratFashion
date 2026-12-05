import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import { connectSafeTestDb, createTestProduct } from './testHelpers';
import { User, UserRole, UserStatus } from '../models/User';
import { Order } from '../models/Order';
import { Coupon, CouponStatus, DiscountType } from '../models/Coupon';
import { Address } from '../models/Address';
import { Cart } from '../models/Cart';
import { Product } from '../models/Product';
import {
  LoyaltyTransaction,
  LoyaltyTransactionSource,
  LoyaltyTransactionStatus,
  LoyaltyTransactionType,
} from '../models/LoyaltyTransaction';
import {
  clawbackEarnedLoyaltyForOrder,
  creditLoyaltyForOrder,
  getCustomerLoyaltySummary,
  reserveLoyaltyPointsForOrder,
  restoreLoyaltyPointsForOrder,
} from '../services/loyalty/loyaltyService';
import { PricingService } from '../services/pricingService';
import { createOrder } from '../controllers/orderController';
import { createCoupon } from '../controllers/adminCouponController';
import { StockReservation } from '../models/StockReservation';
import { CouponUsage } from '../models/CouponUsage';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(condition: boolean, desc: string, details?: string): void {
  if (condition) {
    console.log(`  ✅ PASS: ${desc}`);
    passed++;
  } else {
    const msg = details ? `${desc} — ${details}` : desc;
    failures.push(msg);
    console.error(`  ❌ FAIL: ${msg}`);
    failed++;
  }
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    data: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.data = payload;
      return this;
    },
  };
  return res;
}

function runController(fn: any, req: any, res: any): Promise<any> {
  return new Promise((resolve) => {
    let settled = false;
    const origJson = res.json.bind(res);
    res.json = (payload: any) => {
      origJson(payload);
      if (!settled) {
        settled = true;
        resolve(null);
      }
      return res;
    };
    fn(req, res, (err: any) => {
      if (!settled) {
        settled = true;
        resolve(err || null);
      }
    });
  });
}

async function runTests() {
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║  Loyalty, Influencer, Pricing & Redemption Verification Suite  ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  const cleanupUserIds: mongoose.Types.ObjectId[] = [];
  const cleanupOrderIds: mongoose.Types.ObjectId[] = [];
  const cleanupCouponIds: mongoose.Types.ObjectId[] = [];
  const cleanupProductIds: mongoose.Types.ObjectId[] = [];
  const cleanupAddressIds: mongoose.Types.ObjectId[] = [];
  const cleanupCartIds: mongoose.Types.ObjectId[] = [];

  try {
    await connectSafeTestDb();
    console.log(`Connected to isolated test DB: ${mongoose.connection.name}\n`);

    // ───────────────────────────────────────────────────────────────────────────
    // A6 (D-H1): Summary does NOT overwrite committed reserve; cached balance guarded
    // ───────────────────────────────────────────────────────────────────────────
    console.log('[A6 (D-H1): LOYALTY SUMMARY CACHE & RESERVE SAFETY]');

    const custA6 = await User.create({
      name: 'Loyalty A6',
      email: `loy_a6_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      loyaltyPointsBalance: 100,
    });
    cleanupUserIds.push(custA6._id as mongoose.Types.ObjectId);

    await LoyaltyTransaction.create({
      userId: custA6._id,
      type: LoyaltyTransactionType.EARN,
      source: LoyaltyTransactionSource.ORDER_PURCHASE,
      points: 100,
      balanceAfter: 100,
      status: LoyaltyTransactionStatus.CREDITED,
      reason: 'Seed',
    });

    const ordA6 = new mongoose.Types.ObjectId();
    await reserveLoyaltyPointsForOrder({
      userId: custA6._id,
      orderId: ordA6,
      points: 60,
      orderNumber: 'ORD-A6',
    });
    await getCustomerLoyaltySummary(custA6._id);
    const reloadedA6 = await User.findById(custA6._id);
    check(reloadedA6?.loyaltyPointsBalance === 40, 'A6.1 getCustomerLoyaltySummary does not overwrite committed reserve (remains 40)');

    // Second reserve of 50 (when only 40 remain) must be rejected
    let overReserveErr: any = null;
    try {
      await reserveLoyaltyPointsForOrder({
        userId: custA6._id,
        orderId: new mongoose.Types.ObjectId(),
        points: 50,
        orderNumber: 'ORD-A6-OVER',
      });
    } catch (e) {
      overReserveErr = e;
    }
    check(overReserveErr?.statusCode === 400 && overReserveErr?.code === 'INSUFFICIENT_LOYALTY_POINTS', 'A6.2 Over-reserve rejected with 400 INSUFFICIENT_LOYALTY_POINTS');

    // ───────────────────────────────────────────────────────────────────────────
    // A7 (D-H6): Earn base excludes shipping; influencer snapshot; non-CUSTOMER rejected
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[A7 (D-H6): EARN BASE EXCLUDES SHIPPING & INFLUENCER SNAPSHOT]');

    const custA7 = await User.create({
      name: 'Cust A7',
      email: `cust_a7_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const infA = await User.create({
      name: 'Inf A',
      email: `infa_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const infB = await User.create({
      name: 'Inf B',
      email: `infb_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    const adminUser = await User.create({
      name: 'Admin User',
      email: `adm_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    });
    cleanupUserIds.push(
      custA7._id as mongoose.Types.ObjectId,
      infA._id as mongoose.Types.ObjectId,
      infB._id as mongoose.Types.ObjectId,
      adminUser._id as mongoose.Types.ObjectId
    );

    // Non-CUSTOMER influencer rejected
    let nonCustErr: any = null;
    await createCoupon(
      {
        user: { id: adminUser._id.toString(), role: 'ADMIN' },
        body: {
          code: `ADMC${Date.now()}`.slice(0, 12),
          discountType: DiscountType.FIXED,
          discountValue: 50,
          minOrderValue: 200,
          influencerIdentifier: adminUser.email,
          influencerRewardType: DiscountType.PERCENTAGE,
          influencerRewardValue: 5,
        },
      } as any,
      createMockRes() as any,
      (e: any) => {
        nonCustErr = e;
      }
    );
    check(nonCustErr?.statusCode === 400 && nonCustErr?.code === 'INVALID_INFLUENCER_ROLE', 'A7.1 Non-CUSTOMER user rejected as coupon influencer');

    const cpnA7 = await Coupon.create({
      code: `INF7_${Date.now()}`.slice(0, 14),
      discountType: DiscountType.FIXED,
      discountValue: 100,
      status: CouponStatus.ACTIVE,
      influencerUserId: infA._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 10,
    });
    cleanupCouponIds.push(cpnA7._id as mongoose.Types.ObjectId);

    const pA7Res = await createTestProduct({
      name: `Ship Earn Tee ${Date.now()}`,
      basePrice: 1000,
      variants: [{ size: 'M', color: 'Black', stock: 10 }],
    });
    const prodA7 = pA7Res.product;
    cleanupProductIds.push(prodA7._id as mongoose.Types.ObjectId);

    const addrA7 = await Address.create({
      userId: custA7._id,
      fullName: 'Cust A7',
      phone: '9876543210',
      addressLine1: '123 St',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
      addressType: 'HOME',
    });
    cleanupAddressIds.push(addrA7._id as mongoose.Types.ObjectId);

    // Order with subtotal 500, shipping 100, total 600, snapshotted to infA (10%)
    const ordA7 = await Order.create({
      orderNumber: `ORD-A7-${Date.now()}`,
      userId: custA7._id,
      items: [
        {
          productId: prodA7._id,
          variantId: prodA7.variants[0]._id,
          productName: prodA7.name,
          productImage: '/placeholder.png',
          quantity: 1,
          unitPrice: 500,
          lineTotal: 500,
          selectedSize: 'M',
          selectedColor: 'Black',
        },
      ],
      shippingAddress: {
        fullName: 'Cust A7',
        phone: '9876543210',
        addressLine1: '123 St',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 500,
      initialSubtotal: 500,
      discount: 0,
      initialDiscount: 0,
      shipping: 100,
      initialShipping: 100,
      tax: 0,
      total: 600,
      initialTotal: 600,
      currency: 'INR',
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      deliveredAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
      couponCode: cpnA7.code,
      couponId: cpnA7._id,
      influencerUserId: infA._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 10,
    });
    cleanupOrderIds.push(ordA7._id as mongoose.Types.ObjectId);

    // Admin re-links live coupon to infB at 50% BEFORE creditLoyaltyForOrder runs
    await Coupon.updateOne({ _id: cpnA7._id }, { $set: { influencerUserId: infB._id, influencerRewardValue: 50 } });

    const creditRes = await creditLoyaltyForOrder(ordA7._id);
    // Earn base = 500 (excludes 100 shipping): customer 5% = 25 (or storeSettings%), influencer 10% of 500 = 50 to infA (NOT infB!)
    const infACredit = await LoyaltyTransaction.findOne({ orderId: ordA7._id, userId: infA._id });
    const infBCredit = await LoyaltyTransaction.findOne({ orderId: ordA7._id, userId: infB._id });
    check(infACredit?.points === 50 && infBCredit === null, 'A7.2 Influencer reward uses checkout snapshot (infA gets 50 on 500 base, infB gets 0)');
    check(creditRes.influencerCredited === 50, 'A7.3 Earn base excludes 100 shipping (10% of 500 = 50, not 60)');

    // ───────────────────────────────────────────────────────────────────────────
    // A8 (O-M10): useLoyaltyPoints with no amount rejected 400; explicit amount works
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[A8 (O-M10): EXPLICIT LOYALTY AMOUNT REQUIRED AT CHECKOUT]');

    const cartA8 = await Cart.create({
      userId: custA6._id,
      items: [
        {
          productId: prodA7._id,
          variantId: prodA7.variants[0]._id,
          quantity: 1,
          selectedSize: 'M',
          selectedColor: 'Black',
        },
      ],
    });
    cleanupCartIds.push(cartA8._id as mongoose.Types.ObjectId);
    const addrA6 = await Address.create({
      userId: custA6._id,
      fullName: 'Loyalty A6',
      phone: '9876543210',
      addressLine1: '123 St',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
      addressType: 'HOME',
    });
    cleanupAddressIds.push(addrA6._id as mongoose.Types.ObjectId);

    const errFlagAlone = await runController(
      createOrder,
      {
        user: { id: custA6._id.toString(), role: 'CUSTOMER' },
        body: { addressId: addrA6._id.toString(), useLoyaltyPoints: true, idempotencyKey: `idem_a8_1_${Date.now()}` },
      },
      createMockRes()
    );
    check(errFlagAlone?.statusCode === 400 && errFlagAlone?.code === 'INVALID_LOYALTY_POINTS', 'A8.1 useLoyaltyPoints: true without requestedLoyaltyPoints rejected with 400 INVALID_LOYALTY_POINTS');

    const resExplicitPts = createMockRes();
    const errExplicitPts = await runController(
      createOrder,
      {
        user: { id: custA6._id.toString(), role: 'CUSTOMER' },
        body: { addressId: addrA6._id.toString(), useLoyaltyPoints: true, requestedLoyaltyPoints: 10, idempotencyKey: `idem_a8_2_${Date.now()}` },
      },
      resExplicitPts
    );
    const createdOrdA8 = resExplicitPts.data?.data;
    if (createdOrdA8?._id) cleanupOrderIds.push(new mongoose.Types.ObjectId(createdOrdA8._id));
    check(errExplicitPts === null && resExplicitPts.statusCode === 201 && createdOrdA8?.loyaltyPointsUsed === 10, 'A8.2 Explicit requestedLoyaltyPoints: 10 succeeds');

    // ───────────────────────────────────────────────────────────────────────────
    // A9 (D-M6): Concurrent clawback / restore cannot double-apply
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[A9 (D-M6): CONCURRENT CLAWBACK & RESTORE SAFETY]');

    const ordA9 = await Order.create({
      orderNumber: `ORD-A9-${Date.now()}`,
      userId: custA7._id,
      items: ordA7.items,
      shippingAddress: ordA7.shippingAddress,
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      loyaltyPointsUsed: 40,
      currency: 'INR',
      status: 'DELIVERED',
      paymentStatus: 'PAID',
    });
    cleanupOrderIds.push(ordA9._id as mongoose.Types.ObjectId);

    await LoyaltyTransaction.create({
      userId: custA7._id,
      orderId: ordA9._id,
      type: LoyaltyTransactionType.REDEEM,
      source: LoyaltyTransactionSource.CHECKOUT_REDEMPTION,
      points: -40,
      balanceAfter: 100,
      status: LoyaltyTransactionStatus.CREDITED,
      reason: 'Redeemed',
    });
    await LoyaltyTransaction.create({
      userId: custA7._id,
      orderId: ordA9._id,
      type: LoyaltyTransactionType.EARN,
      source: LoyaltyTransactionSource.ORDER_PURCHASE,
      points: 100,
      balanceAfter: 200,
      status: LoyaltyTransactionStatus.CREDITED,
      reason: 'Earned',
    });

    await Promise.all([
      clawbackEarnedLoyaltyForOrder(ordA9._id, 'Concurrent clawback 1', { proportionalFraction: 1 }),
      clawbackEarnedLoyaltyForOrder(ordA9._id, 'Concurrent clawback 2', { proportionalFraction: 1 }),
      restoreLoyaltyPointsForOrder(ordA9._id, 'Concurrent restore 1', { proportionalFraction: 1 }),
      restoreLoyaltyPointsForOrder(ordA9._id, 'Concurrent restore 2', { proportionalFraction: 1 }),
    ]);

    const clawRowsA9 = await LoyaltyTransaction.find({ orderId: ordA9._id, source: LoyaltyTransactionSource.RETURN_CLAWBACK });
    const restRowsA9 = await LoyaltyTransaction.find({ orderId: ordA9._id, source: LoyaltyTransactionSource.ORDER_CANCELLATION });
    check(clawRowsA9.length === 1 && clawRowsA9[0].points === -100, 'A9.1 Concurrent clawbacks produce single -100 row (no double-claw)');
    check(restRowsA9.length === 1 && restRowsA9[0].points === 40, 'A9.2 Concurrent restores produce single +40 row (no double-restore)');

    // ───────────────────────────────────────────────────────────────────────────
    // A10 (O-M6): Product.discount (%) applied in PricingService
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[A10 (O-M6): PRODUCT.DISCOUNT (%) APPLIED IN PRICING]');

    const p10Res = await createTestProduct({
      name: `Discount Tee ${Date.now()}`,
      basePrice: 1000,
      variants: [{ size: 'M', color: 'Black', stock: 5 }],
    });
    const prod10 = p10Res.product;
    cleanupProductIds.push(prod10._id as mongoose.Types.ObjectId);
    await Product.updateOne({ _id: prod10._id }, { $set: { discount: 20 } });

    const snap10 = await PricingService.calculateItemPricing({
      productId: prod10._id.toString(),
      variantId: prod10.variants[0]._id.toString(),
      quantity: 2,
    });
    check(snap10.subtotal === 1600 && snap10.total === 1600, 'A10.1 20% product.discount on 2x ₹1000 yields ₹1600 (₹800/unit)');
  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
    failures.push(String(err));
  } finally {
    if (cleanupOrderIds.length > 0) {
      await StockReservation.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await CouponUsage.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await LoyaltyTransaction.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
    }
    if (cleanupCartIds.length > 0) await Cart.deleteMany({ _id: { $in: cleanupCartIds } });
    if (cleanupAddressIds.length > 0) await Address.deleteMany({ _id: { $in: cleanupAddressIds } });
    if (cleanupCouponIds.length > 0) await Coupon.deleteMany({ _id: { $in: cleanupCouponIds } });
    if (cleanupProductIds.length > 0) await Product.deleteMany({ _id: { $in: cleanupProductIds } });
    if (cleanupUserIds.length > 0) {
      await LoyaltyTransaction.deleteMany({ userId: { $in: cleanupUserIds } });
      await User.deleteMany({ _id: { $in: cleanupUserIds } });
    }

    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:', failures);
  }
  console.log('════════════════════════════════════════════════════════════════\n');

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
