import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import { connectSafeTestDb, createTestProduct } from './testHelpers';
import { User, UserRole, UserStatus } from '../models/User';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Refund } from '../models/Refund';
import { Address } from '../models/Address';
import { Cart } from '../models/Cart';
import { StockReservation } from '../models/StockReservation';
import { Product } from '../models/Product';
import { razorpayProvider } from '../services/payment/RazorpayProvider';
import { processSupportedWebhookEvent } from '../controllers/webhookController';
import { createOrder } from '../controllers/orderController';
import { cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { expireStalePendingOrders } from '../services/orderExpiryService';
import {
  formatGatewayRefundIdempotencyKey,
  reconcileIncompleteRefundOperations,
  reconcileUnknownRefund,
} from '../services/payment/refundService';
import { validateProductionEnv } from '../config/env';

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
  console.log('║  Payments, Auto-Capture, Expiry & Idempotency Suite            ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  const cleanupOrderIds: mongoose.Types.ObjectId[] = [];
  const cleanupUserIds: mongoose.Types.ObjectId[] = [];
  const cleanupProductIds: mongoose.Types.ObjectId[] = [];
  const cleanupAddressIds: mongoose.Types.ObjectId[] = [];
  const cleanupCartIds: mongoose.Types.ObjectId[] = [];

  try {
    await connectSafeTestDb();
    console.log(`Connected to isolated test DB: ${mongoose.connection.name}\n`);

    const customer = await User.create({
      name: 'Pay Cust',
      email: `pay_c_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    cleanupUserIds.push(customer._id as mongoose.Types.ObjectId);

    const pRes = await createTestProduct({
      name: `Pay Tee ${Date.now()}`,
      basePrice: 1000,
      variants: [{ size: 'M', color: 'Black', stock: 10 }],
    });
    const prod = pRes.product;
    cleanupProductIds.push(prod._id as mongoose.Types.ObjectId);
    const vId = prod.variants[0]._id as mongoose.Types.ObjectId;

    const addr = await Address.create({
      userId: customer._id,
      fullName: 'Pay Cust',
      phone: '9876543210',
      addressLine1: '123 St',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
      addressType: 'HOME',
    });
    cleanupAddressIds.push(addr._id as mongoose.Types.ObjectId);

    // ───────────────────────────────────────────────────────────────────────────
    // C1 (P-H1): payment_capture: 1, payment.authorized capture, stale AUTHORIZED sweep
    // ───────────────────────────────────────────────────────────────────────────
    console.log('[C1 (P-H1): EXPLICIT AUTO-CAPTURE & PAYMENT.AUTHORIZED]');

    const origGetClient = (razorpayProvider as any).getClient.bind(razorpayProvider);
    const origKeyId = process.env.RAZORPAY_KEY_ID;
    let capturedCreateOpts: any = null;
    let capturedPaymentArgs: any = null;
    process.env.RAZORPAY_KEY_ID = 'rzp_test_mocked';
    (razorpayProvider as any).getClient = () => ({
      orders: {
        create: async (opts: any) => {
          capturedCreateOpts = opts;
          return { id: `order_c1_${Date.now()}`, entity: 'order', amount: opts.amount, amount_paid: 0, amount_due: opts.amount, currency: 'INR', status: 'created', attempts: 0, created_at: 1 };
        },
      },
      payments: {
        capture: async (payId: string, amt: number, cur: string) => {
          capturedPaymentArgs = { payId, amt, cur };
          return { id: payId, status: 'captured', amount: amt, currency: cur };
        },
      },
    });

    try {
      await razorpayProvider.createOrder(100000, 'RCPT-1', {});
      check(capturedCreateOpts?.payment_capture === 1, 'C1.1 createOrder passes payment_capture: 1 explicitly');

      const ordAuth = await Order.create({
        orderNumber: `ORD-AUTH-${Date.now()}`,
        userId: customer._id,
        items: [{ productId: prod._id, variantId: vId, productName: prod.name, productImage: '/p.png', quantity: 1, unitPrice: 1000, lineTotal: 1000, selectedSize: 'M', selectedColor: 'Black' }],
        shippingAddress: { fullName: 'Pay Cust', phone: '9876543210', addressLine1: '123 St', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', country: 'India', addressType: 'HOME' },
        subtotal: 1000, discount: 0, shipping: 0, tax: 0, total: 1000, currency: 'INR', status: 'PENDING', paymentStatus: 'PENDING',
      });
      cleanupOrderIds.push(ordAuth._id as mongoose.Types.ObjectId);
      const payAuth = await Payment.create({ orderId: ordAuth._id, userId: customer._id, amount: 1000, currency: 'INR', status: 'PENDING', provider: 'RAZORPAY' });
      const rzpOrdAuth = `order_auth_${Date.now()}`;
      await PaymentAttempt.create({ orderId: ordAuth._id, paymentId: payAuth._id, amount: 1000, status: 'PENDING', razorpayOrderId: rzpOrdAuth });

      const whRes = await processSupportedWebhookEvent('payment.authorized', {
        payload: { payment: { entity: { order_id: rzpOrdAuth, id: `pay_auth_${Date.now()}`, amount: 100000, currency: 'INR' } } },
      });
      const ordAuthAfter = await Order.findById(ordAuth._id);
      check(
        whRes.outcome === 'PROCESSED' && capturedPaymentArgs?.amt === 100000 && ordAuthAfter?.paymentStatus === 'PAID',
        'C1.2 payment.authorized webhook captures payment and marks order PAID'
      );

      // Stale AUTHORIZED sweep
      const ordStaleAuth = await Order.create({
        orderNumber: `ORD-STALEA-${Date.now()}`,
        userId: customer._id,
        items: ordAuth.items,
        shippingAddress: ordAuth.shippingAddress,
        subtotal: 1000, discount: 0, shipping: 0, tax: 0, total: 1000, currency: 'INR', status: 'PENDING', paymentStatus: 'PENDING',
      });
      cleanupOrderIds.push(ordStaleAuth._id as mongoose.Types.ObjectId);
      const payStaleAuth = await Payment.create({ orderId: ordStaleAuth._id, userId: customer._id, amount: 1000, currency: 'INR', status: 'AUTHORIZED', provider: 'RAZORPAY' });
      await Payment.collection.updateOne({ _id: payStaleAuth._id }, { $set: { updatedAt: new Date(Date.now() - 10 * 60_000) } });
      await PaymentAttempt.create({ orderId: ordStaleAuth._id, paymentId: payStaleAuth._id, amount: 1000, status: 'PENDING', razorpayOrderId: `order_stale_${Date.now()}`, razorpayPaymentId: `pay_stale_${Date.now()}` });

      await reconcileIncompleteRefundOperations();
      const ordStaleAfter = await Order.findById(ordStaleAuth._id);
      check(ordStaleAfter?.paymentStatus === 'PAID', 'C1.3 Stale AUTHORIZED payment swept and captured');
    } finally {
      (razorpayProvider as any).getClient = origGetClient;
      process.env.RAZORPAY_KEY_ID = origKeyId;
    }

    // ───────────────────────────────────────────────────────────────────────────
    // C2 (P-H2): Pre-payment partial cancel syncs Payment.amount
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[C2 (P-H2): PRE-PAYMENT PARTIAL CANCEL SYNCS PAYMENT.AMOUNT]');

    const ordC2 = await Order.create({
      orderNumber: `ORD-C2-${Date.now()}`,
      userId: customer._id,
      items: [{ productId: prod._id, variantId: vId, productName: prod.name, productImage: '/p.png', quantity: 2, unitPrice: 1000, lineTotal: 2000, selectedSize: 'M', selectedColor: 'Black' }],
      shippingAddress: { fullName: 'Pay Cust', phone: '9876543210', addressLine1: '123 St', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', country: 'India', addressType: 'HOME' },
      subtotal: 2000, initialSubtotal: 2000, discount: 0, initialDiscount: 0, shipping: 0, tax: 0, total: 2000, initialTotal: 2000, currency: 'INR', status: 'CONFIRMED', paymentStatus: 'PENDING',
    });
    cleanupOrderIds.push(ordC2._id as mongoose.Types.ObjectId);
    const payC2 = await Payment.create({ orderId: ordC2._id, userId: customer._id, amount: 2000, currency: 'INR', status: 'PENDING', provider: 'RAZORPAY' });

    await cancelOrderItemsWithRefund({
      orderId: ordC2._id.toString(),
      actorId: customer._id.toString(),
      actorRole: 'CUSTOMER',
      source: 'CUSTOMER',
      reason: 'Cancel 1 before pay',
      items: [{ itemId: ordC2.items[0]._id!.toString(), quantity: 1 }],
    });
    const payC2After = await Payment.findById(payC2._id);
    check(payC2After?.amount === 1000, 'C2.1 Payment.amount synced to 1000 after pre-payment partial cancel');

    // ───────────────────────────────────────────────────────────────────────────
    // C3 (O-H7): Checkout idempotencyKey required & concurrent dup returns 1 order
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[C3 (O-H7): CHECKOUT IDEMPOTENCY KEY REQUIRED]');

    const cartC3 = await Cart.create({
      userId: customer._id,
      items: [{ productId: prod._id, variantId: vId, quantity: 1, selectedSize: 'M', selectedColor: 'Black' }],
    });
    cleanupCartIds.push(cartC3._id as mongoose.Types.ObjectId);

    const errNoIdem = await runController(
      createOrder,
      { user: { id: customer._id.toString(), role: 'CUSTOMER', emailVerified: true }, body: { addressId: addr._id.toString() } },
      createMockRes()
    );
    check(errNoIdem?.statusCode === 400 && errNoIdem?.code === 'IDEMPOTENCY_KEY_REQUIRED', 'C3.1 Checkout without idempotencyKey rejected with 400 IDEMPOTENCY_KEY_REQUIRED');

    const sharedKey = `idem_c3_${Date.now()}`;
    const resC3a = createMockRes();
    const resC3b = createMockRes();
    await Promise.all([
      runController(createOrder, { user: { id: customer._id.toString(), role: 'CUSTOMER', emailVerified: true }, body: { addressId: addr._id.toString(), idempotencyKey: sharedKey } }, resC3a),
      runController(createOrder, { user: { id: customer._id.toString(), role: 'CUSTOMER', emailVerified: true }, body: { addressId: addr._id.toString(), idempotencyKey: sharedKey } }, resC3b),
    ]);
    const ordersWithKey = await Order.find({ idempotencyKey: sharedKey, userId: customer._id });
    for (const o of ordersWithKey) cleanupOrderIds.push(o._id as mongoose.Types.ObjectId);
    check(ordersWithKey.length === 1, 'C3.2 Concurrent checkout with same idempotencyKey creates exactly 1 order');

    // ───────────────────────────────────────────────────────────────────────────
    // C4 (P-M2): Reject rzp_test_ in strict prod boot
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[C4 (P-M2): STRICT BOOT REJECTS rzp_test_]');

    const origNodeEnv = process.env.NODE_ENV;
    const origRzpKey = process.env.RAZORPAY_KEY_ID;
    const origRzpSec = process.env.RAZORPAY_KEY_SECRET;
    const origWhSec = process.env.RAZORPAY_WEBHOOK_SECRET;
    const origJwtA = process.env.JWT_ACCESS_SECRET;
    const origJwtR = process.env.JWT_REFRESH_SECRET;
    const origTurn = process.env.TURNSTILE_ENABLED;
    const origTurnSec = process.env.TURNSTILE_SECRET_KEY;
    const origUpUrl = process.env.UPSTASH_REDIS_REST_URL;
    const origUpTok = process.env.UPSTASH_REDIS_REST_TOKEN;
    const origMongo = process.env.MONGODB_URI;
    const origCors = process.env.CORS_ORIGINS;
    const origReval = process.env.FRONTEND_REVALIDATE_SECRET;
    const origAllowMockC4 = process.env.ALLOW_PAYMENT_MOCK;
    const origAllowAuthMockC4 = process.env.ALLOW_AUTH_MOCK;
    const origAllowEmailMockC4 = process.env.ALLOW_EMAIL_MOCK;
    const origAllowShippingMockC4 = process.env.ALLOW_SHIPPING_MOCK;
    const origAllowLogisticsMockC4 = process.env.ALLOW_LOGISTICS_MOCK;
    const origDisableRateLimitC4 = process.env.DISABLE_RATE_LIMIT;
    let rzpTestBlocked = false;
    try {
      delete process.env.ALLOW_PAYMENT_MOCK;
      delete process.env.ALLOW_AUTH_MOCK;
      delete process.env.ALLOW_EMAIL_MOCK;
      delete process.env.ALLOW_SHIPPING_MOCK;
      delete process.env.ALLOW_LOGISTICS_MOCK;
      delete process.env.DISABLE_RATE_LIMIT;
      process.env.NODE_ENV = 'production';
      process.env.JWT_ACCESS_SECRET = 'a'.repeat(32);
      process.env.JWT_REFRESH_SECRET = 'b'.repeat(32);
      process.env.RAZORPAY_KEY_ID = 'rzp_test_1234567890';
      process.env.RAZORPAY_KEY_SECRET = 'sec_123456';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'wh_123456';
      process.env.TURNSTILE_ENABLED = 'true';
      process.env.TURNSTILE_SECRET_KEY = 'ts_sec';
      process.env.UPSTASH_REDIS_REST_URL = 'https://real-upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'real_tok';
      process.env.MONGODB_URI = 'mongodb://localhost/prod';
      process.env.CORS_ORIGINS = 'https://virasatclub.com';
      process.env.FRONTEND_REVALIDATE_SECRET = 'reval_sec';
      validateProductionEnv();
    } catch (e: any) {
      rzpTestBlocked = Boolean(e?.message?.includes('rzp_test_'));
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      process.env.RAZORPAY_KEY_ID = origRzpKey;
      process.env.RAZORPAY_KEY_SECRET = origRzpSec;
      process.env.RAZORPAY_WEBHOOK_SECRET = origWhSec;
      process.env.JWT_ACCESS_SECRET = origJwtA;
      process.env.JWT_REFRESH_SECRET = origJwtR;
      process.env.TURNSTILE_ENABLED = origTurn;
      process.env.TURNSTILE_SECRET_KEY = origTurnSec;
      process.env.UPSTASH_REDIS_REST_URL = origUpUrl;
      process.env.UPSTASH_REDIS_REST_TOKEN = origUpTok;
      process.env.MONGODB_URI = origMongo;
      process.env.CORS_ORIGINS = origCors;
      process.env.FRONTEND_REVALIDATE_SECRET = origReval;
      if (origAllowMockC4 === undefined) delete process.env.ALLOW_PAYMENT_MOCK;
      else process.env.ALLOW_PAYMENT_MOCK = origAllowMockC4;
      if (origAllowAuthMockC4 === undefined) delete process.env.ALLOW_AUTH_MOCK;
      else process.env.ALLOW_AUTH_MOCK = origAllowAuthMockC4;
      if (origAllowEmailMockC4 === undefined) delete process.env.ALLOW_EMAIL_MOCK;
      else process.env.ALLOW_EMAIL_MOCK = origAllowEmailMockC4;
      if (origAllowShippingMockC4 === undefined) delete process.env.ALLOW_SHIPPING_MOCK;
      else process.env.ALLOW_SHIPPING_MOCK = origAllowShippingMockC4;
      if (origAllowLogisticsMockC4 === undefined) delete process.env.ALLOW_LOGISTICS_MOCK;
      else process.env.ALLOW_LOGISTICS_MOCK = origAllowLogisticsMockC4;
      if (origDisableRateLimitC4 === undefined) delete process.env.DISABLE_RATE_LIMIT;
      else process.env.DISABLE_RATE_LIMIT = origDisableRateLimitC4;
    }
    check(rzpTestBlocked, 'C4.1 validateProductionEnv rejects rzp_test_ keys in production');

    // ───────────────────────────────────────────────────────────────────────────
    // C5 (P-M1): Order expiry uses createdAt, not updatedAt
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[C5 (P-M1): ORDER EXPIRY USES CREATEDAT]');

    const ordExp = await Order.create({
      orderNumber: `ORD-EXP-${Date.now()}`,
      userId: customer._id,
      items: [{ productId: prod._id, variantId: vId, productName: prod.name, productImage: '/p.png', quantity: 1, unitPrice: 1000, lineTotal: 1000, selectedSize: 'M', selectedColor: 'Black' }],
      shippingAddress: { fullName: 'Pay Cust', phone: '9876543210', addressLine1: '123 St', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', country: 'India', addressType: 'HOME' },
      subtotal: 1000, discount: 0, shipping: 0, tax: 0, total: 1000, currency: 'INR', status: 'PENDING', paymentStatus: 'PENDING',
    });
    cleanupOrderIds.push(ordExp._id as mongoose.Types.ObjectId);
    // Set createdAt to 2 hours ago, while updatedAt is NOW (simulating a recent payment retry)
    await Order.collection.updateOne(
      { _id: ordExp._id },
      { $set: { createdAt: new Date(Date.now() - 2 * 60 * 60_000), updatedAt: new Date() } }
    );
    await expireStalePendingOrders({
      verifyGatewayPaymentState: async () => ({ state: 'UNPAID', razorpayOrderIds: [] }),
    });
    const ordExpAfter = await Order.findById(ordExp._id);
    check(ordExpAfter?.status === 'EXPIRED', 'C5.1 Stale order expires based on createdAt even when updatedAt is recent');

    // ───────────────────────────────────────────────────────────────────────────
    // C6 (P-M3), C7 (P-M4), C8 (P-M6): Mock gate, late-capture sweep, return refund key attemptNumber
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[C6, C7, C8: MOCK GATE, LATE-CAPTURE SWEEP, RETURN KEY ATTEMPT]');

    // C8: Return gateway idempotency key includes attemptNumber > 1
    const k1 = formatGatewayRefundIdempotencyKey({ orderId: 'o1', returnId: 'ret1', attemptNumber: 1 });
    const k2 = formatGatewayRefundIdempotencyKey({ orderId: 'o1', returnId: 'ret1', attemptNumber: 2 });
    check(k1 === 'rfnd_ret_ret1' && k2 === 'rfnd_ret_ret1_att2', 'C8.1 Return gateway idempotency key includes attemptNumber for retries');

    // C6: pay_mock_ shortcut refused when mock mode is disabled
    const origAllowMock = process.env.ALLOW_PAYMENT_MOCK;
    process.env.ALLOW_PAYMENT_MOCK = 'false';
    let mockShortcutBlocked = false;
    try {
      const ordMock = await Order.create({
        orderNumber: `ORD-MOCK-${Date.now()}`,
        userId: customer._id,
        items: ordExp.items,
        shippingAddress: ordExp.shippingAddress,
        subtotal: 1000, discount: 0, shipping: 0, tax: 0, total: 1000, currency: 'INR', status: 'DELIVERED', paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ordMock._id as mongoose.Types.ObjectId);
      const payMock = await Payment.create({ orderId: ordMock._id, userId: customer._id, amount: 1000, currency: 'INR', status: 'CAPTURED', provider: 'RAZORPAY' });
      const refMock = await Refund.create({
        orderId: ordMock._id,
        userId: customer._id,
        paymentId: payMock._id,
        razorpayPaymentId: 'pay_mock_12345',
        amount: 1000,
        currency: 'INR',
        status: 'UNKNOWN',
        reason: 'Test',
        initiatedBy: customer._id,
        initiatedByRole: 'CUSTOMER',
        idempotencyKey: `idem_mock_${Date.now()}`,
        gatewayIdempotencyKey: `gw_mock_${Date.now()}`,
      });
      const resRecMock = await reconcileUnknownRefund(refMock._id.toString()).catch(() => null);
      const reloadedMockRef = await Refund.findById(refMock._id);
      mockShortcutBlocked = resRecMock === null || reloadedMockRef?.status !== 'PROCESSED';
    } finally {
      process.env.ALLOW_PAYMENT_MOCK = origAllowMock;
    }
    check(mockShortcutBlocked, 'C6.1 reconcileUnknownRefund does NOT auto-process pay_mock_ when mock mode is off');

    // C7: Late-capture auto-refund retry sweep
    const ordLc = await Order.create({
      orderNumber: `ORD-LC-${Date.now()}`,
      userId: customer._id,
      items: ordExp.items,
      shippingAddress: ordExp.shippingAddress,
      subtotal: 1000, discount: 0, shipping: 0, tax: 0, total: 1000, currency: 'INR', status: 'EXPIRED', paymentStatus: 'FAILED',
    });
    cleanupOrderIds.push(ordLc._id as mongoose.Types.ObjectId);
    const payLc = await Payment.create({
      orderId: ordLc._id,
      userId: customer._id,
      amount: 1000,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      reconciliationRequired: true,
      reconciliationReason: `Auto-refund for late-capture expired order ${ordLc._id} requires attention`,
    });
    await PaymentAttempt.create({
      orderId: ordLc._id,
      paymentId: payLc._id,
      amount: 1000,
      status: 'CAPTURED',
      razorpayOrderId: `order_lc_${Date.now()}`,
      razorpayPaymentId: `pay_lc_${Date.now()}`,
    });
    const origCreateRef = (razorpayProvider as any).createRefund;
    (razorpayProvider as any).createRefund = async () => ({ id: `rfnd_lc_${Date.now()}`, status: 'processed' });
    try {
      await reconcileIncompleteRefundOperations();
    } finally {
      (razorpayProvider as any).createRefund = origCreateRef;
    }
    const lcRefund = await Refund.findOne({ orderId: ordLc._id });
    const payLcAfter = await Payment.findById(payLc._id);
    check(lcRefund?.status === 'PROCESSED' && payLcAfter?.reconciliationRequired === false, 'C7.1 Failed late-capture auto-refund retried by sweep and clears reconciliation');
  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
    failures.push(String(err));
  } finally {
    if (cleanupOrderIds.length > 0) {
      await StockReservation.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await PaymentAttempt.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Payment.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Refund.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
    }
    if (cleanupCartIds.length > 0) await Cart.deleteMany({ _id: { $in: cleanupCartIds } });
    if (cleanupAddressIds.length > 0) await Address.deleteMany({ _id: { $in: cleanupAddressIds } });
    if (cleanupProductIds.length > 0) await Product.deleteMany({ _id: { $in: cleanupProductIds } });
    if (cleanupUserIds.length > 0) await User.deleteMany({ _id: { $in: cleanupUserIds } });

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
