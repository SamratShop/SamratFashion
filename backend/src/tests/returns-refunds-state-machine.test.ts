import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import { connectSafeTestDb, createTestProduct } from './testHelpers';
import { Order } from '../models/Order';
import { Product } from '../models/Product';
import { User, UserRole, UserStatus } from '../models/User';
import { ReturnRequest } from '../models/ReturnRequest';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Refund } from '../models/Refund';
import { Invoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { InventoryTransaction } from '../models/InventoryTransaction';
import { StockReservation, StockReservationStatus } from '../models/StockReservation';
import {
  LoyaltyTransaction,
  LoyaltyTransactionSource,
  LoyaltyTransactionStatus,
  LoyaltyTransactionType,
} from '../models/LoyaltyTransaction';
import { AuditLog } from '../models/AuditLog';
import { createReturn, acceptReturn } from '../controllers/returnController';
import { initiateRefund } from '../controllers/refundController';
import { cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { InventoryAllocationService } from '../services/inventory/inventoryAllocationService';
import { razorpayProvider } from '../services/payment/RazorpayProvider';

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
  console.log('║  Returns, Refunds & Loyalty Money Verification Suite           ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  const cleanupOrderIds: mongoose.Types.ObjectId[] = [];
  const cleanupProductIds: mongoose.Types.ObjectId[] = [];
  const cleanupUserIds: mongoose.Types.ObjectId[] = [];
  const cleanupReturnIds: mongoose.Types.ObjectId[] = [];

  try {
    await connectSafeTestDb();
    console.log(`Connected to isolated test DB: ${mongoose.connection.name}\n`);

    const customer = await User.create({
      name: 'Returns Test Customer',
      email: `ret_cust_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    cleanupUserIds.push(customer._id as mongoose.Types.ObjectId);
    const adminId = new mongoose.Types.ObjectId();

    const origCreateRefund = (razorpayProvider as any).createRefund;
    (razorpayProvider as any).createRefund = async () => ({
      id: `rfnd_mock_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      status: 'processed',
    });

    try {
      // ───────────────────────────────────────────────────────────────────────────
      // ITEM 1 (O-H1): Return cap subtracts cancelledQuantity + loyalty fraction
      // ───────────────────────────────────────────────────────────────────────────
      console.log('[ITEM 1 (O-H1): RETURN CAP & LOYALTY FRACTION]');

      const p1Res = await createTestProduct({
        name: `Cap Tee ${Date.now()}`,
        variants: [{ size: 'M', color: 'Black', stock: 8 }],
      });
      const prod1 = p1Res.product;
      cleanupProductIds.push(prod1._id as mongoose.Types.ObjectId);
      const v1Id = prod1.variants[0]._id as mongoose.Types.ObjectId;

      const ord1 = await Order.create({
        orderNumber: `ORD-RET-CAP-${Date.now()}`,
        userId: customer._id,
        items: [
          {
            productId: prod1._id,
            variantId: v1Id,
            productName: prod1.name,
            productImage: '/placeholder.png',
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            selectedSize: prod1.variants[0].size,
            selectedColor: prod1.variants[0].color,
          },
        ],
        shippingAddress: {
          fullName: 'Test Customer',
          phone: '9876543210',
          addressLine1: '123 Main St',
          city: 'Bengaluru',
          state: 'Karnataka',
          postalCode: '560001',
          country: 'India',
          addressType: 'HOME',
        },
        subtotal: 2000,
        initialSubtotal: 2000,
        discount: 0,
        initialDiscount: 0,
        shipping: 0,
        tax: 0,
        total: 2000,
        initialTotal: 2000,
        loyaltyPointsUsed: 0,
        currency: 'INR',
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ord1._id as mongoose.Types.ObjectId);

      await InventoryTransaction.create({
        productId: prod1._id,
        variantId: v1Id,
        type: 'SALE',
        quantity: 2,
        reason: 'Order payment captured',
        orderId: ord1._id,
      });

      const pay1 = await Payment.create({
        orderId: ord1._id,
        userId: customer._id,
        amount: 2000,
        currency: 'INR',
        status: 'CAPTURED',
        provider: 'RAZORPAY',
      });
      await PaymentAttempt.create({
        orderId: ord1._id,
        paymentId: pay1._id,
        amount: 2000,
        status: 'CAPTURED',
        razorpayOrderId: `order_rzp_cap_${Date.now()}`,
        razorpayPaymentId: `pay_rzp_cap_${Date.now()}`,
      });

      // Cancel 1 of 2 while CONFIRMED
      await cancelOrderItemsWithRefund({
        orderId: ord1._id.toString(),
        actorId: customer._id.toString(),
        actorRole: 'CUSTOMER',
        source: 'CUSTOMER',
        reason: 'Only need 1',
        items: [{ itemId: ord1.items[0]._id!.toString(), quantity: 1 }],
      });

      const prod1AfterCancel = await Product.findById(prod1._id);
      check(prod1AfterCancel?.variants[0].stock === 9, '1.1 Partial cancel of 1 of 2 restores stock to 9');

      // Deliver remaining 1 unit, then credit EARN loyalty (loyalty is only credited after DELIVERED)
      await Order.updateOne({ _id: ord1._id }, { $set: { status: 'DELIVERED', deliveredAt: new Date() } });
      await LoyaltyTransaction.create({
        userId: customer._id,
        orderId: ord1._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 100,
        balanceAfter: 200,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Order delivered earn',
      });

      // Attempt to return 2 units -> MUST be rejected (only 1 uncancelled remains)
      const errRet2 = await runController(
        createReturn,
        {
          params: { id: ord1._id.toString() },
          user: { id: customer._id.toString(), role: 'CUSTOMER' },
          body: { items: [{ variantId: v1Id.toString(), quantity: 2, reason: 'WRONG_SIZE' }] },
        },
        createMockRes()
      );
      check(errRet2?.statusCode === 400, '1.2 createReturn rejects returning 2 units when 1 of 2 was cancelled');

      // Return 1 unit -> succeeds and claws back 0.5 (50 pts), NOT 1.0 (100 pts)
      const resRet1 = createMockRes();
      const errRet1 = await runController(
        createReturn,
        {
          params: { id: ord1._id.toString() },
          user: { id: customer._id.toString(), role: 'CUSTOMER' },
          body: { items: [{ variantId: v1Id.toString(), quantity: 1, reason: 'WRONG_SIZE' }] },
        },
        resRet1
      );
      check(errRet1 === null && resRet1.statusCode === 201, '1.3 createReturn allows returning the remaining 1 unit');
      const ret1Id = resRet1.data?.data?._id;
      if (ret1Id) cleanupReturnIds.push(new mongoose.Types.ObjectId(ret1Id));

      await ReturnRequest.updateOne({ _id: ret1Id }, { $set: { status: 'INSPECTING' } });
      const resAcc1 = createMockRes();
      await runController(
        acceptReturn,
        {
          params: { id: String(ret1Id) },
          user: { id: adminId.toString(), role: 'ADMIN' },
          body: {},
        },
        resAcc1
      );
      const prod1AfterReturn = await Product.findById(prod1._id);
      const clawbackTx1 = await LoyaltyTransaction.findOne({
        orderId: ord1._id,
        source: LoyaltyTransactionSource.RETURN_CLAWBACK,
      });
      check(prod1AfterReturn?.variants[0].stock === 10, '1.4 Stock restored to 10 (no double-restock of cancelled unit)');
      check(clawbackTx1?.points === -50, '1.5 Loyalty clawback fraction is 0.5 (-50 pts, excludes cancelled unit)');

      // ───────────────────────────────────────────────────────────────────────────
      // ITEM 2 (O-H6): Exchange rollback on failure + collision-free number
      // ───────────────────────────────────────────────────────────────────────────
      console.log('\n[ITEM 2 (O-H6): EXCHANGE ROLLBACK & COLLISION-FREE NUMBER]');

      const p2Res = await createTestProduct({
        name: `Exch Tee ${Date.now()}`,
        variants: [
          { size: 'M', color: 'Blue', stock: 5 },
          { size: 'L', color: 'Blue', stock: 5 },
        ],
      });
      const prod2 = p2Res.product;
      cleanupProductIds.push(prod2._id as mongoose.Types.ObjectId);
      const v2M = prod2.variants[0]._id as mongoose.Types.ObjectId;
      const v2L = prod2.variants[1]._id as mongoose.Types.ObjectId;

      const ord2 = await Order.create({
        orderNumber: `ORD-EXCH-${Date.now()}`,
        userId: customer._id,
        items: [
          {
            productId: prod2._id,
            variantId: v2M,
            productName: prod2.name,
            productImage: '/placeholder.png',
            quantity: 2,
            unitPrice: 500,
            lineTotal: 1000,
            selectedSize: 'M',
            selectedColor: 'Blue',
          },
        ],
        shippingAddress: ord1.shippingAddress,
        subtotal: 1000,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 1000,
        currency: 'INR',
        status: 'DELIVERED',
        deliveredAt: new Date(),
        paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ord2._id as mongoose.Types.ObjectId);

      await InventoryTransaction.create({
        productId: prod2._id,
        variantId: v2M,
        type: 'SALE',
        quantity: 2,
        reason: 'Order payment captured',
        orderId: ord2._id,
      });
      await LoyaltyTransaction.create({
        userId: customer._id,
        orderId: ord2._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 100,
        balanceAfter: 250,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Earned on order 2',
      });

      const exchRet1 = await ReturnRequest.create({
        orderId: ord2._id,
        userId: customer._id,
        requestType: 'EXCHANGE',
        status: 'INSPECTING',
        items: [
          {
            productId: prod2._id,
            variantId: v2M,
            quantity: 1,
            reason: 'WRONG_SIZE',
            exchangeVariantId: v2L,
            exchangeSize: 'L',
            exchangeColor: 'Blue',
          },
        ],
      });
      cleanupReturnIds.push(exchRet1._id as mongoose.Types.ObjectId);

      // Force Order.create failure once to verify stock rollback + retryability
      const origOrderCreate = Order.create.bind(Order);
      let failOnce = true;
      (Order as any).create = async (...args: any[]) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('Simulated E11000 failure');
        }
        return (origOrderCreate as any)(...args);
      };

      const resExchFail = createMockRes();
      try {
        await runController(
          acceptReturn,
          { params: { id: exchRet1._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' }, body: {} },
          resExchFail
        );
      } finally {
        (Order as any).create = origOrderCreate;
      }

      const prod2AfterFail = await Product.findById(prod2._id);
      const exchRet1AfterFail = await ReturnRequest.findById(exchRet1._id);
      check(
        resExchFail.statusCode === 200 && Boolean(resExchFail.data?.exchangeError) && !exchRet1AfterFail?.exchangeOrderId,
        '2.1 Exchange failure returns 200 with exchangeError and keeps exchangeOrderId unset'
      );
      check(prod2AfterFail?.variants[1].stock === 5, '2.2 Replacement variant stock rolled back to 5 on Order.create failure');

      // Retry exchange -> succeeds, deducts replacement stock once (5 -> 4), and claws back loyalty!
      const resExchRetry = createMockRes();
      await runController(
        acceptReturn,
        { params: { id: exchRet1._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' }, body: {} },
        resExchRetry
      );
      const prod2AfterRetry = await Product.findById(prod2._id);
      const exchRet1AfterRetry = await ReturnRequest.findById(exchRet1._id);
      if (exchRet1AfterRetry?.exchangeOrderId) cleanupOrderIds.push(exchRet1AfterRetry.exchangeOrderId);
      const exchClawback = await LoyaltyTransaction.findOne({
        orderId: ord2._id,
        source: LoyaltyTransactionSource.RETURN_CLAWBACK,
      });
      check(
        resExchRetry.statusCode === 200 &&
          exchRet1AfterRetry?.status === 'COMPLETED' &&
          Boolean(exchRet1AfterRetry?.exchangeOrderId),
        '2.3 Retry of stuck exchange succeeds and completes'
      );
      check(prod2AfterRetry?.variants[1].stock === 4, '2.4 Replacement variant stock deducted once (5 -> 4) after retry');
      check(exchClawback !== null && exchClawback.points < 0, '3.3 Exchange return claws back earned loyalty points');

      // Second exchange in same 10s window gets a distinct exchangeOrderNumber
      const exchRet2 = await ReturnRequest.create({
        orderId: ord2._id,
        userId: customer._id,
        requestType: 'EXCHANGE',
        status: 'INSPECTING',
        items: [
          {
            productId: prod2._id,
            variantId: v2M,
            quantity: 1,
            reason: 'WRONG_SIZE',
            exchangeVariantId: v2L,
            exchangeSize: 'L',
            exchangeColor: 'Blue',
          },
        ],
      });
      cleanupReturnIds.push(exchRet2._id as mongoose.Types.ObjectId);
      const resExch2 = createMockRes();
      await runController(
        acceptReturn,
        { params: { id: exchRet2._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' }, body: {} },
        resExch2
      );
      const exchRet2After = await ReturnRequest.findById(exchRet2._id);
      if (exchRet2After?.exchangeOrderId) cleanupOrderIds.push(exchRet2After.exchangeOrderId);
      check(
        Boolean(exchRet2After?.exchangeOrderNumber) &&
          exchRet2After?.exchangeOrderNumber !== exchRet1AfterRetry?.exchangeOrderNumber,
        '2.5 Two exchanges in the same 10s window get distinct exchangeOrderNumbers'
      );

      // ───────────────────────────────────────────────────────────────────────────
      // ITEM 3 (D-H5): Direct admin refund, queued PENDING -> settlement, refund-failed return
      // ───────────────────────────────────────────────────────────────────────────
      console.log('\n[ITEM 3 (D-H5): SETTLEMENT LOYALTY HOOK & SKIP PATHS]');

      const ordDirect = await Order.create({
        orderNumber: `ORD-DIRECT-RFND-${Date.now()}`,
        userId: customer._id,
        items: [
          {
            productId: prod1._id,
            variantId: v1Id,
            productName: prod1.name,
            productImage: '/placeholder.png',
            quantity: 1,
            unitPrice: 1000,
            lineTotal: 1000,
            selectedSize: 'M',
            selectedColor: 'Black',
          },
        ],
        shippingAddress: ord1.shippingAddress,
        subtotal: 1000,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 1000,
        loyaltyPointsUsed: 100,
        currency: 'INR',
        status: 'DELIVERED',
        deliveredAt: new Date(),
        paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ordDirect._id as mongoose.Types.ObjectId);

      const payDirect = await Payment.create({
        orderId: ordDirect._id,
        userId: customer._id,
        amount: 1000,
        currency: 'INR',
        status: 'CAPTURED',
        provider: 'RAZORPAY',
      });
      await PaymentAttempt.create({
        orderId: ordDirect._id,
        paymentId: payDirect._id,
        amount: 1000,
        status: 'CAPTURED',
        razorpayOrderId: `order_rzp_dir_${Date.now()}`,
        razorpayPaymentId: `pay_rzp_dir_${Date.now()}`,
      });
      await LoyaltyTransaction.create({
        userId: customer._id,
        orderId: ordDirect._id,
        type: LoyaltyTransactionType.REDEEM,
        source: LoyaltyTransactionSource.CHECKOUT_REDEMPTION,
        points: -100,
        balanceAfter: 100,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Redeemed at checkout',
      });
      await LoyaltyTransaction.create({
        userId: customer._id,
        orderId: ordDirect._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 80,
        balanceAfter: 180,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Earned on direct order',
      });

      // Queue as PENDING first (gateway does not immediately mark processed)
      const rzpIdPending = `rfnd_pend_${Date.now()}`;
      (razorpayProvider as any).createRefund = async () => ({ id: rzpIdPending, status: 'pending' });
      const resPendInit = createMockRes();
      await runController(
        initiateRefund,
        {
          params: { id: ordDirect._id.toString() },
          user: { id: adminId.toString(), role: 'ADMIN' },
          body: { amount: 1000, reason: 'Admin refund' },
        },
        resPendInit
      );
      const pendingRefundDoc = await Refund.findOne({ orderId: ordDirect._id });
      const clawbackWhilePending = await LoyaltyTransaction.findOne({
        orderId: ordDirect._id,
        source: LoyaltyTransactionSource.RETURN_CLAWBACK,
      });
      check(
        pendingRefundDoc?.status === 'PENDING' && clawbackWhilePending === null,
        '3.1 Queued PENDING refund does NOT claw back loyalty before settlement'
      );

      // Direct admin refund that settles PROCESSED -> claws back earned & restores used!
      const directCustomer = await User.create({
        name: 'Direct Refund Customer',
        email: `dir_cust_${Date.now()}@example.com`,
        passwordHash: 'hash123',
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
      });
      cleanupUserIds.push(directCustomer._id as mongoose.Types.ObjectId);
      await LoyaltyTransaction.create({
        userId: directCustomer._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 200,
        balanceAfter: 200,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Prior earned balance',
      });

      const ordDirectSettle = await Order.create({
        orderNumber: `ORD-DIRECT-SET-${Date.now()}`,
        userId: directCustomer._id,
        items: ordDirect.items,
        shippingAddress: ord1.shippingAddress,
        subtotal: 1000,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 1000,
        loyaltyPointsUsed: 100,
        currency: 'INR',
        status: 'DELIVERED',
        deliveredAt: new Date(),
        paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ordDirectSettle._id as mongoose.Types.ObjectId);
      const payDirectSettle = await Payment.create({
        orderId: ordDirectSettle._id,
        userId: directCustomer._id,
        amount: 1000,
        currency: 'INR',
        status: 'CAPTURED',
        provider: 'RAZORPAY',
      });
      await PaymentAttempt.create({
        orderId: ordDirectSettle._id,
        paymentId: payDirectSettle._id,
        amount: 1000,
        status: 'CAPTURED',
        razorpayOrderId: `order_rzp_set_${Date.now()}`,
        razorpayPaymentId: `pay_rzp_set_${Date.now()}`,
      });
      await LoyaltyTransaction.create({
        userId: directCustomer._id,
        orderId: ordDirectSettle._id,
        type: LoyaltyTransactionType.REDEEM,
        source: LoyaltyTransactionSource.CHECKOUT_REDEMPTION,
        points: -100,
        balanceAfter: 100,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Redeemed at checkout',
      });
      await LoyaltyTransaction.create({
        userId: directCustomer._id,
        orderId: ordDirectSettle._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 80,
        balanceAfter: 180,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Earned on direct order',
      });

      (razorpayProvider as any).createRefund = async () => ({
        id: `rfnd_dir_${Date.now()}`,
        status: 'processed',
      });
      await runController(
        initiateRefund,
        {
          params: { id: ordDirectSettle._id.toString() },
          user: { id: adminId.toString(), role: 'ADMIN' },
          body: { amount: 1000, reason: 'Admin refund' },
        },
        createMockRes()
      );

      const clawbackAfterSettle = await LoyaltyTransaction.findOne({
        orderId: ordDirectSettle._id,
        source: LoyaltyTransactionSource.RETURN_CLAWBACK,
      });
      const restoreAfterSettle = await LoyaltyTransaction.findOne({
        orderId: ordDirectSettle._id,
        type: LoyaltyTransactionType.REVERSAL,
        source: LoyaltyTransactionSource.ORDER_CANCELLATION,
      });
      check(clawbackAfterSettle?.points === -80, '3.2 Direct admin refund settlement claws back earned points (-80)');
      check(restoreAfterSettle?.points === 100, '3.2b Direct admin refund settlement restores used points (+100)');

      // Refund-failed return still claws back earned loyalty points
      const ordFailRet = await Order.create({
        orderNumber: `ORD-FAILRET-${Date.now()}`,
        userId: customer._id,
        items: [
          {
            productId: prod1._id,
            variantId: v1Id,
            productName: prod1.name,
            productImage: '/placeholder.png',
            quantity: 1,
            unitPrice: 500,
            lineTotal: 500,
            selectedSize: 'M',
            selectedColor: 'Black',
          },
        ],
        shippingAddress: ord1.shippingAddress,
        subtotal: 500,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 500,
        currency: 'INR',
        status: 'DELIVERED',
        deliveredAt: new Date(),
        paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ordFailRet._id as mongoose.Types.ObjectId);
      await InventoryTransaction.create({
        productId: prod1._id,
        variantId: v1Id,
        type: 'SALE',
        quantity: 1,
        reason: 'Paid',
        orderId: ordFailRet._id,
      });
      await LoyaltyTransaction.create({
        userId: customer._id,
        orderId: ordFailRet._id,
        type: LoyaltyTransactionType.EARN,
        source: LoyaltyTransactionSource.ORDER_PURCHASE,
        points: 40,
        balanceAfter: 200,
        status: LoyaltyTransactionStatus.CREDITED,
        reason: 'Earned',
      });
      // Intentionally NO Payment record so createInternalRefund throws 404
      const failRetDoc = await ReturnRequest.create({
        orderId: ordFailRet._id,
        userId: customer._id,
        requestType: 'RETURN',
        status: 'INSPECTING',
        items: [{ productId: prod1._id, variantId: v1Id, quantity: 1, reason: 'DAMAGED' }],
      });
      cleanupReturnIds.push(failRetDoc._id as mongoose.Types.ObjectId);

      const resFailRet = createMockRes();
      await runController(
        acceptReturn,
        { params: { id: failRetDoc._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' }, body: {} },
        resFailRet
      );
      const clawbackFailRet = await LoyaltyTransaction.findOne({
        orderId: ordFailRet._id,
        source: LoyaltyTransactionSource.RETURN_CLAWBACK,
      });
      check(
        resFailRet.data?.data?.refundStatus === 'FAILED' && clawbackFailRet?.points === -40,
        '3.4 Refund-failed return still claws back earned loyalty points (-40)'
      );

      // ───────────────────────────────────────────────────────────────────────────
      // ITEM 4 (O-M5): 2-item ₹500 return credit note per-line paise + discountAdjusted
      // ───────────────────────────────────────────────────────────────────────────
      console.log('\n[ITEM 4 (O-M5): RETURN CREDIT NOTE PER-LINE PAISE]');

      (razorpayProvider as any).createRefund = async () => ({
        id: `rfnd_cn_${Date.now()}`,
        status: 'processed',
      });

      const ordCn = await Order.create({
        orderNumber: `ORD-CN-${Date.now()}`,
        userId: customer._id,
        items: [
          {
            productId: prod2._id,
            variantId: v2M,
            productName: 'Item A',
            productImage: '/placeholder.png',
            quantity: 1,
            unitPrice: 400,
            lineTotal: 400,
            selectedSize: 'M',
            selectedColor: 'Blue',
          },
          {
            productId: prod2._id,
            variantId: v2L,
            productName: 'Item B',
            productImage: '/placeholder.png',
            quantity: 1,
            unitPrice: 200,
            lineTotal: 200,
            selectedSize: 'L',
            selectedColor: 'Blue',
          },
        ],
        shippingAddress: ord1.shippingAddress,
        subtotal: 600,
        initialSubtotal: 600,
        discount: 100,
        initialDiscount: 100,
        shipping: 0,
        tax: 0,
        total: 500,
        initialTotal: 500,
        currency: 'INR',
        status: 'DELIVERED',
        deliveredAt: new Date(),
        paymentStatus: 'PAID',
      });
      cleanupOrderIds.push(ordCn._id as mongoose.Types.ObjectId);

      await InventoryTransaction.create({ productId: prod2._id, variantId: v2M, type: 'SALE', quantity: 1, reason: 'Paid', orderId: ordCn._id });
      await InventoryTransaction.create({ productId: prod2._id, variantId: v2L, type: 'SALE', quantity: 1, reason: 'Paid', orderId: ordCn._id });
      const payCn = await Payment.create({ orderId: ordCn._id, userId: customer._id, amount: 500, currency: 'INR', status: 'CAPTURED', provider: 'RAZORPAY' });
      await PaymentAttempt.create({ orderId: ordCn._id, paymentId: payCn._id, amount: 500, status: 'CAPTURED', razorpayOrderId: `order_cn_${Date.now()}`, razorpayPaymentId: `pay_cn_${Date.now()}` });
      await Invoice.create({
        invoiceNumber: `INV-CN-${Date.now()}`,
        orderId: ordCn._id,
        orderNumber: ordCn.orderNumber,
        userId: customer._id,
        status: InvoiceStatus.ISSUED,
        issuedAt: new Date(),
        itemsSnapshot: [
          { productId: prod2._id, productName: 'Item A', productImage: '/placeholder.png', selectedSize: 'M', selectedColor: 'Blue', quantity: 1, unitPrice: 400, lineTotal: 400 },
          { productId: prod2._id, productName: 'Item B', productImage: '/placeholder.png', selectedSize: 'L', selectedColor: 'Blue', quantity: 1, unitPrice: 200, lineTotal: 200 },
        ],
        subtotal: 600,
        discount: 100,
        shipping: 0,
        tax: 0,
        total: 500,
        currency: 'INR',
        customerSnapshot: { name: customer.name, email: customer.email },
        billingAddressSnapshot: ord1.shippingAddress,
        shippingAddressSnapshot: ord1.shippingAddress,
        paymentSnapshot: { provider: 'RAZORPAY', status: 'PAID', amount: 500, currency: 'INR' },
      });

      const retCn = await ReturnRequest.create({
        orderId: ordCn._id,
        userId: customer._id,
        requestType: 'RETURN',
        status: 'INSPECTING',
        items: [
          { productId: prod2._id, variantId: v2M, quantity: 1, reason: 'DAMAGED' },
          { productId: prod2._id, variantId: v2L, quantity: 1, reason: 'DAMAGED' },
        ],
      });
      cleanupReturnIds.push(retCn._id as mongoose.Types.ObjectId);

      await runController(
        acceptReturn,
        { params: { id: retCn._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' }, body: {} },
        createMockRes()
      );
      const cn = await CreditNote.findOne({ orderId: ordCn._id });
      const sumLineRefundPaise = (cn?.items || []).reduce((s, it) => s + Math.round(it.refundAmount * 100), 0);
      check(
        cn !== null &&
          cn.items.length === 2 &&
          sumLineRefundPaise === 50000 &&
          cn.items[0].refundAmount !== 500 &&
          cn.items[1].refundAmount !== 500 &&
          cn.discountAdjusted === 100,
        '4.1 2-item ₹500 return credit note lines sum to ₹500 with distinct per-line paise and discountAdjusted === 100'
      );

      // ───────────────────────────────────────────────────────────────────────────
      // ITEM 5 (O-H2): Partial cancel restores stock exactly once (reservation-aware)
      // ───────────────────────────────────────────────────────────────────────────
      console.log('\n[ITEM 5 (O-H2): PARTIAL CANCEL RESERVATION-AWARE STOCK RESTORE]');

      const p5Res = await createTestProduct({
        name: `Resv Tee ${Date.now()}`,
        variants: [{ size: 'S', color: 'Red', stock: 10 }],
      });
      const prod5 = p5Res.product;
      cleanupProductIds.push(prod5._id as mongoose.Types.ObjectId);
      const v5Id = prod5.variants[0]._id as mongoose.Types.ObjectId;

      const ord5 = await Order.create({
        orderNumber: `ORD-RESV-${Date.now()}`,
        userId: customer._id,
        items: [
          {
            productId: prod5._id,
            variantId: v5Id,
            productName: prod5.name,
            productImage: '/placeholder.png',
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            selectedSize: 'S',
            selectedColor: 'Red',
          },
        ],
        shippingAddress: ord1.shippingAddress,
        subtotal: 2000,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 2000,
        currency: 'INR',
        status: 'CONFIRMED',
        paymentStatus: 'PENDING',
      });
      cleanupOrderIds.push(ord5._id as mongoose.Types.ObjectId);

      // Simulate checkout reservation: stock 10 -> 8, StockReservation(RESERVED, qty=2)
      await InventoryAllocationService.reserveInventoryForOrder(ord5._id, [
        { productId: prod5._id, variantId: v5Id, totalQuantity: 2 },
      ]);

      // Partial cancel 1 of 2
      await cancelOrderItemsWithRefund({
        orderId: ord5._id.toString(),
        actorId: customer._id.toString(),
        actorRole: 'CUSTOMER',
        source: 'CUSTOMER',
        reason: 'Partial cancel unpaid',
        items: [{ itemId: ord5.items[0]._id!.toString(), quantity: 1 }],
      });

      const prod5AfterPartial = await Product.findById(prod5._id);
      const resvAfterPartial = await StockReservation.findOne({ orderId: ord5._id, variantId: v5Id });
      check(
        prod5AfterPartial?.variants[0].stock === 9 &&
          resvAfterPartial?.status === StockReservationStatus.RESERVED &&
          resvAfterPartial?.quantity === 1,
        '5.1 Partial cancel restores 1 unit (8 -> 9) and decrements StockReservation to 1'
      );

      // Subsequent releaseInventoryReservation (full cancel / expiry) restores only the remaining 1 (9 -> 10)
      await InventoryAllocationService.releaseInventoryReservation(ord5._id, 'ORDER_EXPIRED');
      const prod5AfterRelease = await Product.findById(prod5._id);
      check(prod5AfterRelease?.variants[0].stock === 10, '5.2 Subsequent reservation release restores only remaining 1 (9 -> 10, no double-restore)');
    } finally {
      (razorpayProvider as any).createRefund = origCreateRefund;
    }
  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
    failures.push(String(err));
  } finally {
    if (cleanupReturnIds.length > 0) await ReturnRequest.deleteMany({ _id: { $in: cleanupReturnIds } });
    if (cleanupOrderIds.length > 0) {
      await AuditLog.deleteMany({ entityId: { $in: cleanupOrderIds } });
      await InventoryTransaction.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await StockReservation.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await LoyaltyTransaction.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await PaymentAttempt.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Payment.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Refund.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await CreditNote.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Invoice.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
    }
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
