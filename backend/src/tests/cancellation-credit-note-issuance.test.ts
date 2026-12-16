/**
 * Fix 6 Test: Credit note issuance gated strictly on PROCESSED refund settlement
 *
 * Verifies that:
 * 1. When a cancellation refund fails or is not processed, NO issued credit note is generated.
 * 2. When a cancellation refund settles successfully as PROCESSED, the credit note is issued.
 * 3. Idempotent deduplication prevents creating duplicate credit notes on retries.
 */

process.env.NODE_ENV = 'test';
process.env.RAZORPAY_KEY_ID = 'rzp_test_mock';
process.env.RAZORPAY_KEY_SECRET = 'mock_secret_test';
process.env.RAZORPAY_WEBHOOK_SECRET = 'mock_webhook_secret_test';

import mongoose from 'mongoose';
import { connectSafeTestDb } from './testHelpers';
import { cancelOrderWithRefund, cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Invoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { Refund } from '../models/Refund';
import { tryIssueCreditNotePostCommit } from '../services/payment/refundService';
import { razorpayProvider } from '../services/payment/RazorpayProvider';

let passed = 0;
let failed = 0;

function check(condition: boolean, desc: string, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`  ✅ PASS: ${desc}`);
  } else {
    failed++;
    const msg = detail ? `${desc} — ${detail}` : desc;
    console.error(`  ❌ FAIL: ${msg}`);
  }
}

async function createPaidOrderWithInvoice(suffix: string) {
  const userId = new mongoose.Types.ObjectId();
  const productId = new mongoose.Types.ObjectId();
  const variantId = new mongoose.Types.ObjectId();

  const order = await Order.create({
    orderNumber: `ORD-CN-${suffix}`,
    userId,
    items: [{
      productId,
      variantId,
      productName: 'Classic Nehru Jacket',
      productImage: 'https://example.com/jacket.jpg',
      selectedSize: 'XL',
      selectedColor: 'Sage Green',
      quantity: 2,
      unitPrice: 2000,
      lineTotal: 4000
    }],
    subtotal: 4000,
    total: 4000,
    currency: 'INR',
    status: 'CONFIRMED',
    paymentStatus: 'PAID',
    shippingAddress: {
      fullName: 'CN Customer',
      phone: '9876543210',
      addressLine1: 'Road 1',
      city: 'Delhi',
      state: 'Delhi',
      postalCode: '110001',
      country: 'India',
    }
  });

  const payment = await Payment.create({
    orderId: order._id,
    userId,
    amount: 4000,
    currency: 'INR',
    status: 'CAPTURED',
    provider: 'RAZORPAY',
    razorpayPaymentId: `pay_cn_${suffix}`,
    refundedAmount: 0,
    pendingRefundAmount: 0,
  });

  await PaymentAttempt.create({
    orderId: order._id,
    paymentId: payment._id,
    razorpayOrderId: `order_cn_${suffix}`,
    razorpayPaymentId: `pay_cn_${suffix}`,
    amount: 4000,
    currency: 'INR',
    status: 'CAPTURED',
  });

  const invoice = await Invoice.create({
    invoiceNumber: `INV-CN-${suffix}`,
    orderId: order._id,
    userId,
    orderNumber: order.orderNumber,
    status: InvoiceStatus.ISSUED,
    issuedAt: new Date(),
    customerSnapshot: { name: 'CN Customer', email: 'cn@example.com' },
    billingAddressSnapshot: { fullName: 'CN Customer', phone: '9876543210', addressLine1: 'Road 1', city: 'Delhi', state: 'Delhi', postalCode: '110001', country: 'India' },
    shippingAddressSnapshot: { fullName: 'CN Customer', phone: '9876543210', addressLine1: 'Road 1', city: 'Delhi', state: 'Delhi', postalCode: '110001', country: 'India' },
    itemsSnapshot: [{
      invoiceLineId: order.items[0]._id?.toString(),
      productId,
      productName: 'Classic Nehru Jacket',
      variantId,
      sku: 'SKU-NEHRU-XL',
      selectedColor: 'Sage Green',
      selectedSize: 'XL',
      quantity: 2,
      unitPrice: 2000,
      lineTotal: 4000
    }],
    subtotal: 4000,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 4000,
    currency: 'INR',
    paymentSnapshot: { provider: 'RAZORPAY', status: 'PAID', amount: 4000, currency: 'INR' },
  });

  return { order, payment, invoice, userId, productId, variantId };
}

async function run() {
  console.log('=== Running Fix 6 Test: Credit Note Issuance Guarded by Settlement ===');
  await connectSafeTestDb();

  const origCreateRefund = razorpayProvider.createRefund;

  try {
    // 1. Full cancel with FAILED refund -> NO credit note issued
    const suffix1 = `fail_${Date.now()}`;
    const fixture1 = await createPaidOrderWithInvoice(suffix1);

    razorpayProvider.createRefund = async () => {
      const err: any = new Error('Gateway rejected refund: insufficient balance');
      err.statusCode = 400;
      throw err;
    };

    const cancelResultFail = await cancelOrderWithRefund({
      orderId: fixture1.order._id.toString(),
      actorId: fixture1.userId.toString(),
      actorRole: 'CUSTOMER',
      reason: 'Failed refund cancel test',
      source: 'CUSTOMER'
    });

    check(Boolean(cancelResultFail.refundError), 'T6.1: Full cancel records refundError when gateway fails');

    const cnFail = await CreditNote.findOne({ orderId: fixture1.order._id, status: 'ISSUED' });
    check(!cnFail, 'T6.2: NO issued credit note is created when refund fails');

    // 2. Full cancel with PROCESSED refund -> Credit note IS issued
    const suffix2 = `settled_${Date.now()}`;
    const fixture2 = await createPaidOrderWithInvoice(suffix2);

    razorpayProvider.createRefund = async (payId, amt) => ({
      id: `rfnd_settled_${Date.now()}`,
      entity: 'refund',
      amount: amt,
      status: 'processed'
    });

    const cancelResultSuccess = await cancelOrderWithRefund({
      orderId: fixture2.order._id.toString(),
      actorId: fixture2.userId.toString(),
      actorRole: 'CUSTOMER',
      reason: 'Settled refund cancel test',
      source: 'CUSTOMER'
    });

    check(cancelResultSuccess.refund?.status === 'PROCESSED', 'T6.3: Refund is PROCESSED');

    const cnSuccess = await CreditNote.findOne({ orderId: fixture2.order._id, status: 'ISSUED' });
    check(Boolean(cnSuccess), 'T6.4: Credit note is issued when refund settles as PROCESSED');
    check(cnSuccess?.totalRefundAmount === 4000, 'T6.5: Credit note reflects correct settled refund total');

    // 3. Dedup check: subsequent retry does not produce duplicate credit note
    const cnCountBefore = await CreditNote.countDocuments({ orderId: fixture2.order._id });
    await cancelOrderWithRefund({
      orderId: fixture2.order._id.toString(),
      actorId: fixture2.userId.toString(),
      actorRole: 'CUSTOMER',
      reason: 'Replay cancel call',
      source: 'CUSTOMER'
    }).catch(() => {});

    const cnCountAfter = await CreditNote.countDocuments({ orderId: fixture2.order._id });
    check(cnCountAfter === cnCountBefore, 'T6.6: Subsequent execution does not create duplicate credit note', `before=${cnCountBefore}, after=${cnCountAfter}`);

    // 4. Partial cancel with FAILED refund -> NO credit note issued
    const suffix3 = `partfail_${Date.now()}`;
    const fixture3 = await createPaidOrderWithInvoice(suffix3);

    razorpayProvider.createRefund = async () => {
      const err: any = new Error('Gateway network timeout');
      err.statusCode = 502;
      throw err;
    };

    const orderItem = fixture3.order.items[0];
    await cancelOrderItemsWithRefund({
      orderId: fixture3.order._id.toString(),
      actorId: fixture3.userId.toString(),
      actorRole: 'CUSTOMER',
      reason: 'Partial cancel failed refund test',
      source: 'CUSTOMER',
      items: [{ itemId: (orderItem._id as mongoose.Types.ObjectId).toString(), quantity: 1 }]
    });

    const cnPartFail = await CreditNote.findOne({ orderId: fixture3.order._id, status: 'ISSUED' });
    check(!cnPartFail, 'T6.7: Partial cancel does not issue credit note when refund fails');

    // 5. A missing legacy line id fails only the accounting issuance. Once the
    // immutable id is repaired, concurrent replay of the same cancellation
    // operation recovers exactly one GST-aware credit note.
    const suffix4 = `recovery_${Date.now()}`;
    const fixture4 = await createPaidOrderWithInvoice(suffix4);
    const recoveryItemId = fixture4.order.items[0]._id as mongoose.Types.ObjectId;
    const recoveryOperationId = `replay-recovery-${suffix4}`;
    razorpayProvider.createRefund = async (_payId, amt) => ({ id: `rfnd_recovery_${Date.now()}`, entity: 'refund', amount: amt, status: 'processed' });
    await Invoice.updateOne({ _id: fixture4.invoice._id }, { $unset: { 'itemsSnapshot.0.invoiceLineId': 1 } });
    await cancelOrderItemsWithRefund({
      orderId: fixture4.order._id.toString(), actorId: fixture4.userId.toString(), actorRole: 'CUSTOMER', source: 'CUSTOMER',
      reason: 'Initial issuance failure for replay recovery', operationId: recoveryOperationId,
      items: [{ itemId: recoveryItemId.toString(), quantity: 1 }]
    });
    check(!(await CreditNote.exists({ operationId: recoveryOperationId })), 'T6.8: Initial legacy-line issuance failure does not create a partial credit note');
    await Invoice.updateOne({ _id: fixture4.invoice._id }, { $set: { 'itemsSnapshot.0.invoiceLineId': recoveryItemId.toString() } });
    await Promise.all([
      cancelOrderItemsWithRefund({ orderId: fixture4.order._id.toString(), actorId: fixture4.userId.toString(), actorRole: 'CUSTOMER', source: 'CUSTOMER', reason: 'Concurrent recovery A', operationId: recoveryOperationId, items: [{ itemId: recoveryItemId.toString(), quantity: 1 }] }),
      cancelOrderItemsWithRefund({ orderId: fixture4.order._id.toString(), actorId: fixture4.userId.toString(), actorRole: 'CUSTOMER', source: 'CUSTOMER', reason: 'Concurrent recovery B', operationId: recoveryOperationId, items: [{ itemId: recoveryItemId.toString(), quantity: 1 }] }),
    ]);
    check(await CreditNote.countDocuments({ operationId: recoveryOperationId }) === 1, 'T6.9: Concurrent cancellation recovery and duplicate replay issue exactly one credit note');

    // 6. A full cancellation after an earlier partial cancellation may consume
    // only the remaining original line capacity.
    const suffix5 = `partialfull_${Date.now()}`;
    const fixture5 = await createPaidOrderWithInvoice(suffix5);
    const partialItemId = fixture5.order.items[0]._id as mongoose.Types.ObjectId;
    await cancelOrderItemsWithRefund({
      orderId: fixture5.order._id.toString(), actorId: fixture5.userId.toString(), actorRole: 'CUSTOMER', source: 'CUSTOMER',
      reason: 'Partial before full cancellation', operationId: `partial-${suffix5}`,
      items: [{ itemId: partialItemId.toString(), quantity: 1 }]
    });
    await cancelOrderWithRefund({
      orderId: fixture5.order._id.toString(), actorId: fixture5.userId.toString(), actorRole: 'CUSTOMER', source: 'CUSTOMER',
      reason: 'Full cancellation after partial cancellation'
    });
    const partialThenFullNotes = await CreditNote.find({ orderId: fixture5.order._id, status: 'ISSUED' });
    check(
      partialThenFullNotes.length === 2 &&
        partialThenFullNotes.reduce((sum, note) => sum + note.items.reduce((qty, item) => qty + item.quantity, 0), 0) === 2 &&
        partialThenFullNotes.reduce((sum, note) => sum + note.totalRefundAmount, 0) === 4000,
      'T6.10: Full cancellation after partial uses only remaining eligible invoice quantity and amount'
    );

    // T6.11: Processed refund on CANCELLED order with no invoice -> accountingSettlementStatus becomes COMPLETED
    const batchATs = Date.now();
    const batchAUserId = new mongoose.Types.ObjectId();
    const cancelledNoInvOrder: any = await Order.create({
      orderNumber: `ORD-CN-NOINV-CXL-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const cancelledNoInvPay: any = await Payment.create({
      orderId: cancelledNoInvOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_noinv_cxl_${batchATs}`,
    });
    const cancelledNoInvRef: any = await Refund.create({
      orderId: cancelledNoInvOrder._id,
      paymentId: cancelledNoInvPay._id,
      userId: batchAUserId,
      initiatedBy: batchAUserId,
      initiatedByRole: 'ADMIN',
      amount: 500,
      currency: 'INR',
      status: 'PROCESSED',
      accountingSettlementStatus: 'PENDING',
      attemptNumber: 1,
    });
    await tryIssueCreditNotePostCommit(cancelledNoInvRef, 'Cancelled before invoice');
    const reloadedCancelledRef = await Refund.findById(cancelledNoInvRef._id);
    check(
      reloadedCancelledRef?.accountingSettlementStatus === 'COMPLETED',
      'T6.11: Processed refund on CANCELLED order without invoice settles to COMPLETED',
      `status=${reloadedCancelledRef?.accountingSettlementStatus}`
    );

    // T6.12: Processed refund on DELIVERED order with missing invoice -> FAILED (never silently COMPLETED)
    const deliveredMissingInvOrder: any = await Order.create({
      orderNumber: `ORD-CN-NOINV-DEL-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      deliveredAt: new Date(),
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const deliveredMissingInvPay: any = await Payment.create({
      orderId: deliveredMissingInvOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_noinv_del_${batchATs}`,
    });
    const deliveredMissingInvRef: any = await Refund.create({
      orderId: deliveredMissingInvOrder._id,
      paymentId: deliveredMissingInvPay._id,
      userId: batchAUserId,
      initiatedBy: batchAUserId,
      initiatedByRole: 'ADMIN',
      amount: 500,
      currency: 'INR',
      status: 'PROCESSED',
      accountingSettlementStatus: 'PENDING',
      attemptNumber: 1,
    });
    const missingInvErr = await tryIssueCreditNotePostCommit(deliveredMissingInvRef, 'Missing invoice check');
    const reloadedDeliveredRef = await Refund.findById(deliveredMissingInvRef._id);
    check(
      Boolean(missingInvErr) && reloadedDeliveredRef?.accountingSettlementStatus === 'FAILED',
      'T6.12: Processed refund on DELIVERED order with missing invoice marks FAILED instead of COMPLETED',
      `status=${reloadedDeliveredRef?.accountingSettlementStatus}, err=${missingInvErr}`
    );

    // T6.13: CANCELLED order with prior partial-cancellation / fulfillment evidence and missing invoice -> FAILED
    const previouslyConfirmedCancelledOrder: any = await Order.create({
      orderNumber: `ORD-CN-PREVCONF-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      partiallyCancelled: true,
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const prevConfPay: any = await Payment.create({
      orderId: previouslyConfirmedCancelledOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_prevconf_${batchATs}`,
    });
    const prevConfRef: any = await Refund.create({
      orderId: previouslyConfirmedCancelledOrder._id,
      paymentId: prevConfPay._id,
      userId: batchAUserId,
      initiatedBy: batchAUserId,
      initiatedByRole: 'ADMIN',
      amount: 500,
      currency: 'INR',
      status: 'PROCESSED',
      accountingSettlementStatus: 'PENDING',
      attemptNumber: 1,
    });
    const prevConfErr = await tryIssueCreditNotePostCommit(prevConfRef, 'Previously confirmed then cancelled without invoice');
    const reloadedPrevConfRef = await Refund.findById(prevConfRef._id);
    check(
      Boolean(prevConfErr) && reloadedPrevConfRef?.accountingSettlementStatus === 'FAILED',
      'T6.13: CANCELLED order with prior fulfillment/partial-cancel evidence and missing invoice marks FAILED',
      `status=${reloadedPrevConfRef?.accountingSettlementStatus}, err=${prevConfErr}`
    );

    // T6.14: Paid & CONFIRMED order where invoice generation failed (no Shipment/Fulfillment),
    // then fully cancelled (partiallyCancelled=false) -> Refund must mark accountingSettlementStatus=FAILED
    const confFailInvOrder: any = await Order.create({
      orderNumber: `ORD-CN-CONFFAIL-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const confFailInvPay: any = await Payment.create({
      orderId: confFailInvOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_conffail_${batchATs}`,
    });
    const { PaymentAttempt } = await import('../models/PaymentAttempt');
    await PaymentAttempt.create({
      paymentId: confFailInvPay._id,
      orderId: confFailInvOrder._id,
      razorpayOrderId: `order_conffail_${batchATs}`,
      razorpayPaymentId: `pay_conffail_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_conffail_${batchATs}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    const confCancelRes = await cancelOrderWithRefund({
      orderId: confFailInvOrder._id.toString(),
      reason: 'Customer cancelled after invoice failure',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    const confFailRefund = await Refund.findById(confCancelRes.refund?._id);
    check(
      confFailRefund?.status === 'PROCESSED' &&
        confFailRefund?.accountingSettlementStatus === 'FAILED' &&
        confCancelRes.order.partiallyCancelled === false,
      'T6.14: Paid CONFIRMED order fully cancelled with missing invoice marks accountingSettlementStatus FAILED',
      `refundStatus=${confFailRefund?.status}, accounting=${confFailRefund?.accountingSettlementStatus}, partiallyCancelled=${confCancelRes.order.partiallyCancelled}`
    );

    // T6.15: Fault injection — AuditLog.create() fails during cancellation of a CONFIRMED paid order
    // without an invoice; accountingSettlementStatus must STILL be FAILED (never silently COMPLETED).
    const { AuditLog } = await import('../models/AuditLog');
    const origAuditCreate = AuditLog.create.bind(AuditLog);
    (AuditLog as any).create = (doc: any, ...rest: any[]) => {
      if (doc?.action === 'INVOICE_OBLIGATION_MISSING_AT_CANCEL' || doc?.action === 'INVOICE_ISSUANCE_FAILED') {
        return Promise.reject(new Error('Simulated AuditLog write failure'));
      }
      return origAuditCreate(doc, ...rest);
    };
    try {
      const auditFailOrder: any = await Order.create({
        orderNumber: `ORD-CN-AUDITFAIL-${batchATs}`,
        userId: batchAUserId,
        items: [],
        subtotal: 500,
        total: 500,
        currency: 'INR',
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        shippingAddress: {
          fullName: 'Test User',
          phone: '9876543210',
          addressLine1: 'Test Street',
          city: 'Delhi',
          state: 'Delhi',
          postalCode: '110001',
          country: 'India',
        },
      });
      const auditFailPay: any = await Payment.create({
        orderId: auditFailOrder._id,
        userId: batchAUserId,
        amount: 500,
        currency: 'INR',
        status: 'CAPTURED',
        provider: 'RAZORPAY',
        razorpayPaymentId: `pay_auditfail_${batchATs}`,
      });
      await PaymentAttempt.create({
        paymentId: auditFailPay._id,
        orderId: auditFailOrder._id,
        razorpayOrderId: `order_auditfail_${batchATs}`,
        razorpayPaymentId: `pay_auditfail_${batchATs}`,
        amount: 500,
        currency: 'INR',
        status: 'CAPTURED',
      });
      razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
        id: `rfnd_auditfail_${batchATs}`,
        entity: 'refund',
        amount: amountInPaise,
        status: 'processed',
      } as any);
      const auditFailCancelRes = await cancelOrderWithRefund({
        orderId: auditFailOrder._id.toString(),
        reason: 'AuditLog failure fault injection',
        source: 'CUSTOMER',
        actorId: batchAUserId.toString(),
        actorRole: 'CUSTOMER',
      });
      const auditFailRefund = await Refund.findById(auditFailCancelRes.refund?._id);
      if (auditFailRefund) {
        await tryIssueCreditNotePostCommit(auditFailRefund, 'Simulated worker restart retry');
      }
      const reloadedAfterRestart = await Refund.findById(auditFailCancelRes.refund?._id);
      check(
        reloadedAfterRestart?.status === 'PROCESSED' &&
          reloadedAfterRestart?.accountingSettlementStatus === 'FAILED' &&
          Boolean(reloadedAfterRestart?.accountingSettlementError?.includes('INVOICE_OBLIGATION_REQUIRED')),
        'T6.15: AuditLog.create failure on CONFIRMED order cancel still marks accountingSettlementStatus FAILED across retries',
        `refundStatus=${reloadedAfterRestart?.status}, accounting=${reloadedAfterRestart?.accountingSettlementStatus}, err=${reloadedAfterRestart?.accountingSettlementError}`
      );
    } finally {
      (AuditLog as any).create = origAuditCreate;
    }

    // T6.16: Fault injection — crash right after Order is marked CANCELLED (before createInternalRefund()
    // persists missingInvoiceObligation or AuditLog runs), then reconcilePendingCancellationOperations() recovers.
    const { reconcilePendingCancellationOperations } = await import('../services/orderCancellationService');
    const { InventoryAllocationService } = await import('../services/inventory/inventoryAllocationService');
    const crashOrder: any = await Order.create({
      orderNumber: `ORD-CN-CRASH-REC-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const crashPay: any = await Payment.create({
      orderId: crashOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_crashrec_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: crashPay._id,
      orderId: crashOrder._id,
      razorpayOrderId: `order_crashrec_${batchATs}`,
      razorpayPaymentId: `pay_crashrec_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    const origRestoreOrderInv = InventoryAllocationService.restoreCancelledOrderInventory;
    let crashedOnce = false;
    (InventoryAllocationService as any).restoreCancelledOrderInventory = async (...args: any[]) => {
      if (!crashedOnce) {
        crashedOnce = true;
        throw new Error('SIMULATED_CRASH_BEFORE_CREATE_INTERNAL_REFUND');
      }
      return origRestoreOrderInv.apply(InventoryAllocationService, args as any);
    };
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_crashrec_${batchATs}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    try {
      const origPaymentFindOne = Payment.findOne.bind(Payment);
      let paymentFindCalls = 0;
      (Payment as any).findOne = (filter: any, ...rest: any[]) => {
        if (filter?.orderId?.toString() === crashOrder._id.toString()) {
          paymentFindCalls++;
          if (paymentFindCalls === 2) {
            return Promise.reject(new Error('SIMULATED_PROCESS_CRASH_BEFORE_CREATE_INTERNAL_REFUND'));
          }
        }
        return origPaymentFindOne(filter, ...rest);
      };
      try {
        await cancelOrderWithRefund({
          orderId: crashOrder._id.toString(),
          reason: 'Crash before createInternalRefund',
          source: 'CUSTOMER',
          actorId: batchAUserId.toString(),
          actorRole: 'CUSTOMER',
        });
      } finally {
        (Payment as any).findOne = origPaymentFindOne;
      }
      const refundsBeforeRecovery = await Refund.countDocuments({ orderId: crashOrder._id });
      const recRes = await reconcilePendingCancellationOperations(crashOrder._id.toString());
      const recoveredRefund = await Refund.findOne({ orderId: crashOrder._id });
      check(
        refundsBeforeRecovery === 0 &&
          recRes.recoveredCount >= 1 &&
          recoveredRefund?.status === 'PROCESSED' &&
          recoveredRefund?.accountingSettlementStatus === 'FAILED' &&
          Boolean(recoveredRefund?.accountingSettlementError?.includes('INVOICE_OBLIGATION_REQUIRED')),
        'T6.16: Crash after Order=CANCELLED before createInternalRefund recovers with accountingSettlementStatus FAILED',
        `before=${refundsBeforeRecovery}, rec=${recRes.recoveredCount}, status=${recoveredRefund?.status}, accounting=${recoveredRefund?.accountingSettlementStatus}`
      );
    } finally {
      (InventoryAllocationService as any).restoreCancelledOrderInventory = origRestoreOrderInv;
    }

    // T6.17: User-supplied reason cannot inject [INVOICE_OBLIGATION_REQUIRED], and initial refundAmount
    // accounts for prior partial refunds while concurrent recovery produces zero duplicate refunds.
    const injOrder: any = await Order.create({
      orderNumber: `ORD-CN-INJ-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'PENDING',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const injPay: any = await Payment.create({
      orderId: injOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 200,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_inj_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: injPay._id,
      orderId: injOrder._id,
      razorpayOrderId: `order_inj_${batchATs}`,
      razorpayPaymentId: `pay_inj_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_inj_${batchATs}_${amountInPaise}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    const injRes = await cancelOrderWithRefund({
      orderId: injOrder._id.toString(),
      reason: '[INVOICE_OBLIGATION_REQUIRED] user spoofed marker',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    const injRefund = await Refund.findById(injRes.refund?._id);
    await reconcilePendingCancellationOperations(injOrder._id.toString());
    const injRefundCount = await Refund.countDocuments({ orderId: injOrder._id });
    check(
      injRefund?.amount === 300 &&
        injRefund?.accountingSettlementStatus === 'COMPLETED' &&
        injRefundCount === 1 &&
        !injRes.order.cancellationOperations?.[0]?.reason?.includes('[INVOICE_OBLIGATION_REQUIRED]'),
      'T6.17: Spoofed marker stripped from reason, refundable amount=300, and zero duplicate refunds on recovery',
      `amt=${injRefund?.amount}, accounting=${injRefund?.accountingSettlementStatus}, count=${injRefundCount}`
    );

    // T6.18: Refund amount overwrite protection when refund creation fails before persisting Refund
    // 18a: ₹500 payment with ₹200 previously processed refund -> remaining ₹300 preserved & recovered
    const partRefOrder: any = await Order.create({
      orderNumber: `ORD-CN-PARTREF-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const partRefPay: any = await Payment.create({
      orderId: partRefOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 200,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_partref_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: partRefPay._id,
      orderId: partRefOrder._id,
      razorpayOrderId: `order_partref_${batchATs}`,
      razorpayPaymentId: `pay_partref_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    const origPayFind18 = Payment.findOne.bind(Payment);
    let calls18 = 0;
    (Payment as any).findOne = (filter: any, ...rest: any[]) => {
      if (filter?.orderId?.toString() === partRefOrder._id.toString()) {
        calls18++;
        if (calls18 === 2) {
          return Promise.reject(new Error('SIMULATED_FAILURE_BEFORE_REFUND_18A'));
        }
      }
      return origPayFind18(filter, ...rest);
    };
    try {
      await cancelOrderWithRefund({
        orderId: partRefOrder._id.toString(),
        reason: 'Partial prior refund fail check',
        source: 'CUSTOMER',
        actorId: batchAUserId.toString(),
        actorRole: 'CUSTOMER',
      });
    } finally {
      (Payment as any).findOne = origPayFind18;
    }
    const afterFailOrd18a = await Order.findById(partRefOrder._id);
    const op18aBeforeRec = afterFailOrd18a?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${partRefOrder._id}`
    );
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_partref_${batchATs}_${amountInPaise}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    await reconcilePendingCancellationOperations(partRefOrder._id.toString());
    const recRefund18a = await Refund.findOne({ orderId: partRefOrder._id });
    const finalPay18a = await Payment.findById(partRefPay._id);
    check(
      op18aBeforeRec?.refundAmount === 300 &&
        recRefund18a?.amount === 300 &&
        finalPay18a?.refundedAmount === 500,
      'T6.18a: Processed partial refund ₹200 preserves ₹300 obligation across failed refund creation and recovery',
      `opAmt=${op18aBeforeRec?.refundAmount}, recAmt=${recRefund18a?.amount}, totalRefunded=${finalPay18a?.refundedAmount}`
    );

    // 18b: ₹500 payment with ₹150 pendingRefundAmount -> remaining ₹350 preserved when refund creation fails
    const pendRefOrder: any = await Order.create({
      orderNumber: `ORD-CN-PENDREF-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    await Payment.create({
      orderId: pendRefOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 0,
      pendingRefundAmount: 150,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_pendref_${batchATs}`,
    });
    let calls18b = 0;
    (Payment as any).findOne = (filter: any, ...rest: any[]) => {
      if (filter?.orderId?.toString() === pendRefOrder._id.toString()) {
        calls18b++;
        if (calls18b === 2) {
          return Promise.reject(new Error('SIMULATED_FAILURE_BEFORE_REFUND_18B'));
        }
      }
      return origPayFind18(filter, ...rest);
    };
    try {
      await cancelOrderWithRefund({
        orderId: pendRefOrder._id.toString(),
        reason: 'Pending reservation fail check',
        source: 'CUSTOMER',
        actorId: batchAUserId.toString(),
        actorRole: 'CUSTOMER',
      });
    } finally {
      (Payment as any).findOne = origPayFind18;
    }
    const afterFailOrd18b = await Order.findById(pendRefOrder._id);
    const op18b = afterFailOrd18b?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${pendRefOrder._id}`
    );
    check(
      op18b?.refundAmount === 350,
      'T6.18b: Pending refund reservation ₹150 preserves ₹350 obligation on failed refund creation',
      `opAmt=${op18b?.refundAmount}`
    );

    // T6.19: Actual concurrent cancellation and recovery with deterministic synchronization barrier
    const concOrder: any = await Order.create({
      orderNumber: `ORD-CN-CONC-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const concPay: any = await Payment.create({
      orderId: concOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_conc_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: concPay._id,
      orderId: concOrder._id,
      razorpayOrderId: `order_conc_${batchATs}`,
      razorpayPaymentId: `pay_conc_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    let gatewayCalls19 = 0;
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => {
      gatewayCalls19++;
      return {
        id: `rfnd_conc_${batchATs}_${gatewayCalls19}`,
        entity: 'refund',
        amount: amountInPaise,
        status: 'processed',
      } as any;
    };
    let hitBarrier!: () => void;
    const barrierReached = new Promise<void>((r) => { hitBarrier = r; });
    let releaseBarrier!: () => void;
    const barrierReleased = new Promise<void>((r) => { releaseBarrier = r; });
    const origRestore19 = InventoryAllocationService.restoreCancelledOrderInventory;
    const origPayFind19 = Payment.findOne.bind(Payment);
    let concRestoreCalls = 0;
    let concPayFindCalls = 0;
    (InventoryAllocationService as any).restoreCancelledOrderInventory = async (oid: any, opts: any) => {
      if (oid?.toString() === concOrder._id.toString()) {
        concRestoreCalls++;
        if (concRestoreCalls === 1) {
          // Simulate transient inventory error on original cancel request so it would otherwise write status=PENDING
          throw new Error('TRANSIENT_CANCEL_INVENTORY_ERROR_19');
        }
      }
      return origRestore19.call(InventoryAllocationService, oid, opts);
    };
    (Payment as any).findOne = (filter: any, ...rest: any[]) => {
      if (filter?.orderId?.toString() === concOrder._id.toString() && !rest[1]) {
        concPayFindCalls++;
        if (concPayFindCalls === 2) {
          // Original cancel is now after Order=CANCELLED (PENDING op persisted) and before createInternalRefund()
          return (async () => {
            hitBarrier();
            await barrierReleased;
            return origPayFind19(filter, ...rest);
          })();
        }
      }
      return origPayFind19(filter, ...rest);
    };
    try {
      const cancelPromise = cancelOrderWithRefund({
        orderId: concOrder._id.toString(),
        reason: 'Concurrent recovery race test',
        source: 'CUSTOMER',
        actorId: batchAUserId.toString(),
        actorRole: 'CUSTOMER',
      });
      await barrierReached;
      // Recovery worker runs concurrently while original cancel is paused before createInternalRefund()
      await reconcilePendingCancellationOperations(concOrder._id.toString());
      releaseBarrier();
      await cancelPromise;
    } finally {
      (InventoryAllocationService as any).restoreCancelledOrderInventory = origRestore19;
      (Payment as any).findOne = origPayFind19;
    }
    const concRefunds = await Refund.find({ orderId: concOrder._id });
    const concOrderFinal = await Order.findById(concOrder._id);
    const concOpFinal = concOrderFinal?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${concOrder._id}`
    );
    check(
      concRefunds.length === 1 &&
        gatewayCalls19 === 1 &&
        concRefunds[0].amount === 500 &&
        concRefunds[0].accountingSettlementStatus === 'FAILED' &&
        Boolean(concRefunds[0].accountingSettlementError?.includes('INVOICE_OBLIGATION_REQUIRED')) &&
        concOpFinal?.status === 'COMPLETED' &&
        concOpFinal?.inventoryRestored === true,
      'T6.19: Concurrent recovery and cancellation yield 1 refund, 1 gateway call, preserved FAILED accounting, and COMPLETED op',
      `refunds=${concRefunds.length}, gw=${gatewayCalls19}, amt=${concRefunds[0]?.amount}, acct=${concRefunds[0]?.accountingSettlementStatus}, opStatus=${concOpFinal?.status}, invRestored=${concOpFinal?.inventoryRestored}`
    );

    // T6.20: Order cancelled while an existing PENDING refund holds full balance; when that PENDING
    // refund fails/releases its reservation, cancellation recovery must NOT prematurely complete and
    // must recover the ₹500 refundable balance.
    const pendFailOrder: any = await Order.create({
      orderNumber: `ORD-CN-PENDFAIL-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const pendFailPay: any = await Payment.create({
      orderId: pendFailOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 0,
      pendingRefundAmount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_pendfail_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: pendFailPay._id,
      orderId: pendFailOrder._id,
      razorpayOrderId: `order_pendfail_${batchATs}`,
      razorpayPaymentId: `pay_pendfail_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    await cancelOrderWithRefund({
      orderId: pendFailOrder._id.toString(),
      reason: 'Cancelled while pending refund active',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    // While pendingRefundAmount=500 is still active, recovery must keep op status PENDING
    await reconcilePendingCancellationOperations(pendFailOrder._id.toString());
    const midOrd20 = await Order.findById(pendFailOrder._id);
    const midOp20 = midOrd20?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${pendFailOrder._id}`
    );
    // Simulate the prior pending refund failing and releasing its reservation
    await Payment.updateOne({ _id: pendFailPay._id }, { $set: { pendingRefundAmount: 0 } });
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_pendfail_${batchATs}_${amountInPaise}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    await reconcilePendingCancellationOperations(pendFailOrder._id.toString());
    const finalOrd20 = await Order.findById(pendFailOrder._id);
    const finalOp20 = finalOrd20?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${pendFailOrder._id}`
    );
    const recRefund20 = await Refund.findOne({ orderId: pendFailOrder._id });
    check(
      midOp20?.status === 'PENDING' &&
        finalOp20?.status === 'COMPLETED' &&
        recRefund20?.amount === 500 &&
        recRefund20?.accountingSettlementStatus === 'FAILED',
      'T6.20: Pending refund failure/release after full cancel recovers ₹500 instead of prematurely completing',
      `midOp=${midOp20?.status}, finalOp=${finalOp20?.status}, recAmt=${recRefund20?.amount}, acct=${recRefund20?.accountingSettlementStatus}`
    );

    // T6.21a: Partial pending refund (₹150 of ₹500): cancel processes ₹350 -> op stays PENDING ->
    // ₹150 pending refund fails/releases -> concurrent recovery creates 1 residual ₹150 refund,
    // preserves INVOICE_OBLIGATION_REQUIRED, settles payment=500, order=REFUNDED, op=COMPLETED.
    const p21aOrder: any = await Order.create({
      orderNumber: `ORD-CN-P21A-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const p21aPay: any = await Payment.create({
      orderId: p21aOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 0,
      pendingRefundAmount: 150,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_p21a_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: p21aPay._id,
      orderId: p21aOrder._id,
      razorpayOrderId: `order_p21a_${batchATs}`,
      razorpayPaymentId: `pay_p21a_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    let gwCalls21a = 0;
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => {
      gwCalls21a++;
      return {
        id: `rfnd_p21a_${batchATs}_${gwCalls21a}_${amountInPaise}`,
        entity: 'refund',
        amount: amountInPaise,
        status: 'processed',
      } as any;
    };
    const cancelRes21a = await cancelOrderWithRefund({
      orderId: p21aOrder._id.toString(),
      reason: 'Cancel with ₹150 pending refund active',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    const midOp21a = cancelRes21a.order.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${p21aOrder._id}`
    );
    // While ₹150 is still pending/UNKNOWN, recovery must keep op PENDING and not over-refund
    await reconcilePendingCancellationOperations(p21aOrder._id.toString());
    const stillPendOrd21a = await Order.findById(p21aOrder._id);
    const stillPendOp21a = stillPendOrd21a?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${p21aOrder._id}`
    );
    // Now ₹150 pending refund fails & releases its reservation
    await Payment.updateOne({ _id: p21aPay._id }, { $set: { pendingRefundAmount: 0 } });
    let gwResCalls21a = 0;
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => {
      gwResCalls21a++;
      return {
        id: `rfnd_p21a_res_${batchATs}_${gwResCalls21a}_${amountInPaise}`,
        entity: 'refund',
        amount: amountInPaise,
        status: 'processed',
      } as any;
    };
    await Promise.all([
      reconcilePendingCancellationOperations(p21aOrder._id.toString()),
      reconcilePendingCancellationOperations(p21aOrder._id.toString()),
    ]);
    // Repeat recovery run must be a strict no-op
    await reconcilePendingCancellationOperations(p21aOrder._id.toString());
    const finalOrd21a = await Order.findById(p21aOrder._id);
    const finalPay21a = await Payment.findById(p21aPay._id);
    const finalOp21a = finalOrd21a?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${p21aOrder._id}`
    );
    const refunds21a = await Refund.find({ orderId: p21aOrder._id }).sort({ createdAt: 1 });
    check(
      midOp21a?.status === 'PENDING' &&
        stillPendOp21a?.status === 'PENDING' &&
        gwCalls21a === 1 &&
        gwResCalls21a === 1 &&
        refunds21a.length === 2 &&
        refunds21a[0].amount === 350 &&
        refunds21a[1].amount === 150 &&
        refunds21a[1].accountingSettlementStatus === 'FAILED' &&
        finalPay21a?.refundedAmount === 500 &&
        finalOrd21a?.paymentStatus === 'REFUNDED' &&
        finalOp21a?.status === 'COMPLETED',
      'T6.21a: Partial pending refund (₹150/₹500) release recovers residual ₹150 once under concurrent recovery',
      `mid=${midOp21a?.status}, still=${stillPendOp21a?.status}, gw=${gwCalls21a}/${gwResCalls21a}, refs=${refunds21a.map(r => r.amount)}, acct1=${refunds21a[1]?.accountingSettlementStatus}, payRef=${finalPay21a?.refundedAmount}, ordPay=${finalOrd21a?.paymentStatus}, op=${finalOp21a?.status}`
    );

    // T6.21b: Existing ₹150 pending refund succeeds -> op transitions to COMPLETED with zero extra refunds
    const p21bOrder: any = await Order.create({
      orderNumber: `ORD-CN-P21B-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const p21bPay: any = await Payment.create({
      orderId: p21bOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 0,
      pendingRefundAmount: 150,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_p21b_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: p21bPay._id,
      orderId: p21bOrder._id,
      razorpayOrderId: `order_p21b_${batchATs}`,
      razorpayPaymentId: `pay_p21b_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_p21b_${batchATs}_${amountInPaise}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    await cancelOrderWithRefund({
      orderId: p21bOrder._id.toString(),
      reason: 'Cancel then existing pending succeeds',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    // Simulate existing ₹150 pending refund succeeding
    await Payment.updateOne(
      { _id: p21bPay._id },
      { $set: { pendingRefundAmount: 0, refundedAmount: 500, status: 'REFUNDED' } }
    );
    let gwCalls21b = 0;
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => {
      gwCalls21b++;
      return { id: `rfnd_unexpected_${gwCalls21b}`, entity: 'refund', amount: amountInPaise, status: 'processed' } as any;
    };
    await reconcilePendingCancellationOperations(p21bOrder._id.toString());
    const finalOrd21b = await Order.findById(p21bOrder._id);
    const finalOp21b = finalOrd21b?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${p21bOrder._id}`
    );
    check(
      gwCalls21b === 0 && finalOp21b?.status === 'COMPLETED',
      'T6.21b: Settling existing ₹150 pending refund completes operation with zero extra gateway refunds',
      `gw=${gwCalls21b}, op=${finalOp21b?.status}`
    );

    // T6.21c: Multiple credit notes against same immutable invoice when residual ₹150 refund is recovered
    const p21cProdId = new mongoose.Types.ObjectId();
    const p21cVarId = new mongoose.Types.ObjectId();
    const p21cOrder: any = await Order.create({
      orderNumber: `ORD-CN-P21C-${batchATs}`,
      userId: batchAUserId,
      items: [{
        productId: p21cProdId,
        variantId: p21cVarId,
        productName: 'Test Kurta',
        productImage: '/og-image.jpg',
        sku: `SKU-21C-${batchATs}`,
        selectedColor: 'Navy',
        selectedSize: 'M',
        quantity: 1,
        unitPrice: 500,
        lineTotal: 500,
      }],
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const p21cPay: any = await Payment.create({
      orderId: p21cOrder._id,
      userId: batchAUserId,
      amount: 500,
      refundedAmount: 0,
      pendingRefundAmount: 150,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_p21c_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: p21cPay._id,
      orderId: p21cOrder._id,
      razorpayOrderId: `order_p21c_${batchATs}`,
      razorpayPaymentId: `pay_p21c_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    const p21cInv = await Invoice.create({
      invoiceNumber: `SF-INV-21C-${batchATs}`,
      orderId: p21cOrder._id,
      userId: batchAUserId,
      orderNumber: p21cOrder.orderNumber,
      status: InvoiceStatus.ISSUED,
      issuedAt: new Date(),
      customerSnapshot: { name: 'Test User', email: 'test21c@example.com' },
      billingAddressSnapshot: { fullName: 'Test User', phone: '9876543210', addressLine1: 'Test Street', city: 'Delhi', state: 'Delhi', postalCode: '110001', country: 'India' },
      shippingAddressSnapshot: { fullName: 'Test User', phone: '9876543210', addressLine1: 'Test Street', city: 'Delhi', state: 'Delhi', postalCode: '110001', country: 'India' },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      currency: 'INR',
      paymentSnapshot: { provider: 'RAZORPAY', status: 'PAID', amount: 500, currency: 'INR' },
      itemsSnapshot: [{
        invoiceLineId: p21cOrder.items[0]._id.toString(),
        productId: p21cProdId,
        variantId: p21cVarId,
        sku: `SKU-21C-${batchATs}`,
        selectedColor: 'Navy',
        selectedSize: 'M',
        productName: 'Test Kurta',
        quantity: 1,
        unitPrice: 500,
        lineTotal: 500,
      }],
    });
    let gw21c = 0;
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => {
      gw21c++;
      return { id: `rfnd_p21c_${batchATs}_${gw21c}_${amountInPaise}`, entity: 'refund', amount: amountInPaise, status: 'processed' } as any;
    };
    await cancelOrderWithRefund({
      orderId: p21cOrder._id.toString(),
      reason: 'Cancel with invoice + partial pending',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    await Payment.updateOne({ _id: p21cPay._id }, { $set: { pendingRefundAmount: 0 } });
    await reconcilePendingCancellationOperations(p21cOrder._id.toString());
    const cns21c = await CreditNote.find({ invoiceId: p21cInv._id, status: 'ISSUED' }).sort({ createdAt: 1 });
    const reloadedInv21c = await Invoice.findById(p21cInv._id);
    const cnSum21c = cns21c.reduce((s: number, c: any) => s + (c.totalRefundAmount || 0), 0);
    check(
      cns21c.length === 2 &&
        cnSum21c === 500 &&
        reloadedInv21c?.total === 500,
      'T6.21c: Residual recovery issues second idempotent credit note (₹350 + ₹150 = ₹500) preserving immutable invoice',
      `cnCount=${cns21c.length}, cnSum=${cnSum21c}, invTotal=${reloadedInv21c?.total}`
    );

    // T6.22a: Fail-closed when PAID order has missing Payment record during reconcilePendingCancellationOperations()
    const p22aOrder: any = await Order.create({
      orderNumber: `ORD-CN-P22A-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    await cancelOrderWithRefund({
      orderId: p22aOrder._id.toString(),
      reason: 'Missing payment record fail-closed check',
      source: 'CUSTOMER',
      actorId: batchAUserId.toString(),
      actorRole: 'CUSTOMER',
    });
    await reconcilePendingCancellationOperations(p22aOrder._id.toString());
    const p22aReloaded = await Order.findById(p22aOrder._id);
    const p22aOp = p22aReloaded?.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${p22aOrder._id}`
    );
    check(
      p22aOp?.status === 'PENDING',
      'T6.22a: PAID order with missing Payment record stays PENDING (fail-closed) in recovery',
      `opStatus=${p22aOp?.status}`
    );

    // T6.22b: Fail-closed when latestPayForBalance lookup fails after refund is PROCESSED
    const p22bOrder: any = await Order.create({
      orderNumber: `ORD-CN-P22B-${batchATs}`,
      userId: batchAUserId,
      items: [],
      subtotal: 500,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      shippingAddress: {
        fullName: 'Test User',
        phone: '9876543210',
        addressLine1: 'Test Street',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
      },
    });
    const p22bPay: any = await Payment.create({
      orderId: p22bOrder._id,
      userId: batchAUserId,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: `pay_p22b_${batchATs}`,
    });
    await PaymentAttempt.create({
      paymentId: p22bPay._id,
      orderId: p22bOrder._id,
      razorpayOrderId: `order_p22b_${batchATs}`,
      razorpayPaymentId: `pay_p22b_${batchATs}`,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
    });
    razorpayProvider.createRefund = async (_paymentId: string, amountInPaise: number) => ({
      id: `rfnd_p22b_${batchATs}_${amountInPaise}`,
      entity: 'refund',
      amount: amountInPaise,
      status: 'processed',
    } as any);
    const origPayFind22b = Payment.findOne.bind(Payment);
    let calls22b = 0;
    (Payment as any).findOne = (filter: any, ...rest: any[]) => {
      if (filter?.orderId?.toString() === p22bOrder._id.toString()) {
        calls22b++;
        // Call 1 = initialPayment, Call 2 = payment inside else, Call 3 = createInternalRefund, Call 4 = latestPayForBalance
        if (calls22b === 4) {
          return Promise.reject(new Error('SIMULATED_BALANCE_LOOKUP_FAILURE_22B'));
        }
      }
      return origPayFind22b(filter, ...rest);
    };
    let res22b: any;
    try {
      res22b = await cancelOrderWithRefund({
        orderId: p22bOrder._id.toString(),
        reason: 'Balance lookup failure after refund processed',
        source: 'CUSTOMER',
        actorId: batchAUserId.toString(),
        actorRole: 'CUSTOMER',
      });
    } finally {
      (Payment as any).findOne = origPayFind22b;
    }
    const p22bOp = res22b.order.cancellationOperations?.find(
      (op: any) => op.operationId === `full_cancel_${p22bOrder._id}`
    );
    check(
      res22b.refund?.status === 'PROCESSED' && p22bOp?.status === 'PENDING',
      'T6.22b: Failed latestPayForBalance lookup keeps cancellation operation PENDING (fail-closed)',
      `refundStatus=${res22b.refund?.status}, opStatus=${p22bOp?.status}`
    );

  } finally {
    razorpayProvider.createRefund = origCreateRefund;
  }

  console.log(`\nFix 6 Test Results: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal in test:', err);
  process.exit(1);
});
