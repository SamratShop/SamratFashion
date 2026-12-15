import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Order } from "../models/Order";
import { Payment } from "../models/Payment";
import { PaymentAttempt } from "../models/PaymentAttempt";
import { Refund } from "../models/Refund";
import { Invoice } from "../models/Invoice";
import { CreditNote } from "../models/CreditNote";
import { WebhookEvent } from "../models/WebhookEvent";
import { issueCreditNoteForProcessedRefund, createIdempotentCreditNoteFromInvoice } from "../services/gst/creditNoteService";
import { createInternalRefund, tryIssueCreditNotePostCommit, reconcileOfflineManualRefunds } from "../services/payment/refundService";
import { processSupportedWebhookEvent } from "../controllers/webhookController";
import { razorpayProvider } from "../services/payment/RazorpayProvider";
import { retryAdminWebhook } from "../controllers/adminOperationsController";

async function runBatchFTests() {
  await connectSafeTestDb();
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_batch_f_secret_123456";

  const db = mongoose.connection.db!;
  await db.dropDatabase();
  await Refund.syncIndexes();

  try {
    const user = await User.create({
      name: "BatchF User",
      email: "batchf@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });

    const prodId = new mongoose.Types.ObjectId();

    // 1a. M-09: ₹500 refund / ₹0 shipping -> CN with line allocation & GST split, retry -> still 1 CN
    const ord1 = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BF-001",
      items: [{ productId: prodId, variantId: new mongoose.Types.ObjectId(), productName: "Kurta", productImage: "/k.jpg", selectedColor: "Ivory", selectedSize: "M", quantity: 1, unitPrice: 1050, lineTotal: 1050, sku: "SKU-K1" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001" },
      subtotal: 1050,
      discount: 0,
      shipping: 0,
      tax: 50,
      total: 1050,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    await Invoice.create({
      invoiceNumber: "INV-BF-001",
      documentType: "TAX_INVOICE",
      financialYear: "2026-27",
      orderId: ord1._id,
      userId: user._id,
      orderNumber: ord1.orderNumber,
      issuedAt: new Date(),
      supplierSnapshot: {
        legalName: "Samrat Fashion",
        gstin: "09AABCU9603R1ZM",
        registrationMode: "REGULAR",
        address: "Rae Bareli, UP",
        state: "Uttar Pradesh",
        stateCode: "09",
        confirmedByOwnerOrCA: true,
      },
      placeOfSupply: "Uttar Pradesh",
      placeOfSupplyStateCode: "09",
      isInterState: false,
      isUtgst: false,
      isB2B: false,
      customerSnapshot: { name: "Test", email: "batchf@example.com" },
      shippingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      billingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      paymentSnapshot: { provider: "UPI", status: "PAID", amount: 1050, currency: "INR" },
      itemsSnapshot: [
        {
          invoiceLineId: "LINE-1",
          productId: prodId,
          productName: "Kurta",
          sku: "SKU-K1",
          selectedSize: "M",
          selectedColor: "Ivory",
          quantity: 1,
          unitPrice: 1050,
          lineTotal: 1050,
          supplyValue: 1050,
          gstRate: 5,
          taxableValue: 1000,
          cgstAmount: 25,
          sgstAmount: 25,
          utgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalGst: 50,
        },
      ],
      taxBreakup: { taxableValue: 1000, cgst: 25, sgst: 25, utgst: 0, igst: 0, cess: 0, totalGst: 50, shippingTaxable: 0, shippingGst: 0 },
      subtotal: 1050,
      discount: 0,
      shipping: 0,
      tax: 50,
      total: 1050,
      currency: "INR",
    });

    const ref1Id = new mongoose.Types.ObjectId();
    const cn1 = await issueCreditNoteForProcessedRefund(
      { _id: ref1Id, orderId: ord1._id, userId: user._id, amount: 500, reason: "Goodwill partial refund" },
      "Goodwill partial refund"
    );
    assert(cn1, "CN1 must be created");
    assert.strictEqual(cn1!.totalRefundAmount, 500);
    assert.strictEqual(cn1!.items.length, 1, "CN1 must allocate to invoice line");
    assert.strictEqual(cn1!.taxRefunded, 23.8, "CN1 must have exact 5% inclusive CGST+SGST split (23.80)");
    assert.strictEqual(cn1!.items[0].cgstAmount, 11.9);
    assert.strictEqual(cn1!.items[0].sgstAmount, 11.9);

    // Retry -> idempotent, still 1 CN
    const cn1Retry = await issueCreditNoteForProcessedRefund(
      { _id: ref1Id, orderId: ord1._id, userId: user._id, amount: 500, reason: "Goodwill partial refund" },
      "Goodwill partial refund"
    );
    assert.strictEqual(cn1Retry!._id.toString(), cn1!._id.toString());
    assert.strictEqual(await CreditNote.countDocuments({ refundId: ref1Id }), 1);

    // 1a-i. Cancellation dedupe: same refundId with different operationId -> still 1 CN
    const inv1 = await Invoice.findOne({ orderId: ord1._id });
    const cnCancelDup = await createIdempotentCreditNoteFromInvoice({
      invoice: inv1!,
      orderId: ord1._id,
      orderNumber: ord1.orderNumber,
      userId: user._id,
      operationId: `CANCEL-DUP-${ref1Id}`,
      refundId: ref1Id,
      items: [],
      subtotalRefunded: 0,
      discountAdjusted: 0,
      totalRefundAmount: 500,
      reason: "Cancellation dedupe check",
    });
    assert.strictEqual(cnCancelDup!._id.toString(), cn1!._id.toString(), "Same refundId with different operationId must return existing CN");
    assert.strictEqual(await CreditNote.countDocuments({ refundId: ref1Id }), 1);

    // 1a-ii. Second partial refund on the same qty-1 line must succeed (no qty-1 cap crash)
    const ref1bId = new mongoose.Types.ObjectId();
    const cn1b = await issueCreditNoteForProcessedRefund(
      { _id: ref1bId, orderId: ord1._id, userId: user._id, amount: 200, reason: "Second partial refund" },
      "Second partial refund"
    );
    assert(cn1b, "Second partial CN on qty-1 line must succeed");
    assert.strictEqual(cn1b!.totalRefundAmount, 200);
    assert.strictEqual(await CreditNote.countDocuments({ orderId: ord1._id }), 2);

    // 1b. M-09: ₹500 refund / ₹79 shipping on ₹450 line -> ₹450 on line + ₹50 on shipping
    const ord2 = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BF-002",
      items: [{ productId: prodId, variantId: new mongoose.Types.ObjectId(), productName: "Coti", productImage: "/c.jpg", selectedColor: "Black", selectedSize: "L", quantity: 1, unitPrice: 450, lineTotal: 450, sku: "SKU-C1" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001" },
      subtotal: 450,
      discount: 0,
      shipping: 79,
      tax: 25,
      total: 529,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });
    await Invoice.create({
      invoiceNumber: "INV-BF-002",
      documentType: "TAX_INVOICE",
      financialYear: "2026-27",
      orderId: ord2._id,
      userId: user._id,
      orderNumber: ord2.orderNumber,
      issuedAt: new Date(),
      supplierSnapshot: {
        legalName: "Samrat Fashion",
        gstin: "09AABCU9603R1ZM",
        registrationMode: "REGULAR",
        address: "Rae Bareli, UP",
        state: "Uttar Pradesh",
        stateCode: "09",
        confirmedByOwnerOrCA: true,
      },
      placeOfSupply: "Uttar Pradesh",
      placeOfSupplyStateCode: "09",
      isInterState: false,
      isUtgst: false,
      isB2B: false,
      customerSnapshot: { name: "Test", email: "batchf@example.com" },
      shippingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      billingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      paymentSnapshot: { provider: "UPI", status: "PAID", amount: 1050, currency: "INR" },
      itemsSnapshot: [
        {
          invoiceLineId: "LINE-2",
          productId: prodId,
          productName: "Coti",
          sku: "SKU-C1",
          selectedSize: "L",
          selectedColor: "Black",
          quantity: 1,
          unitPrice: 450,
          lineTotal: 450,
          supplyValue: 450,
          gstRate: 5,
          taxableValue: 428.57,
          cgstAmount: 10.71,
          sgstAmount: 10.72,
          utgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalGst: 21.43,
        },
      ],
      taxBreakup: { taxableValue: 495.52, cgst: 16.74, sgst: 16.74, utgst: 0, igst: 0, cess: 0, totalGst: 33.48, shippingTaxable: 66.95, shippingGst: 12.05 },
      subtotal: 450,
      discount: 0,
      shipping: 79,
      tax: 33.48,
      total: 529,
      currency: "INR",
    });
    const ref2Id = new mongoose.Types.ObjectId();
    const cn2 = await issueCreditNoteForProcessedRefund(
      { _id: ref2Id, orderId: ord2._id, userId: user._id, amount: 500, reason: "Refund incl shipping" },
      "Refund incl shipping"
    );
    assert(cn2, "CN2 must be created");
    const expectedPropShip = Math.round((50000 * 7900) / 52900) / 100;
    assert.strictEqual(cn2!.shippingRefundAmount, expectedPropShip, "Proportional shipping share must match");
    assert.strictEqual(cn2!.items[0].refundAmount, Math.round((500 - expectedPropShip) * 100) / 100, "Line gets remaining proportional share");

    // 2. M-05: Concurrent same-key offline refunds -> 1 Refund doc, both resolve to same ID
    await Payment.create({
      orderId: ord1._id,
      userId: user._id,
      amount: 1050,
      currency: "INR",
      status: "CAPTURED",
      provider: "UPI",
      isOffline: true,
      manualPaymentMode: "UPI",
      manualReferenceId: "ORIGUTR0001",
    });

    const [rA, rB] = await Promise.all([
      createInternalRefund({
        orderId: ord1._id.toString(),
        operationId: "CONC-OP-1",
        amount: 200,
        reason: "Concurrent test",
        actorId: user._id.toString(),
        actorRole: "SUPER_ADMIN",
        offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "CONCUTR0001" },
      }),
      createInternalRefund({
        orderId: ord1._id.toString(),
        operationId: "CONC-OP-1",
        amount: 200,
        reason: "Concurrent test",
        actorId: user._id.toString(),
        actorRole: "SUPER_ADMIN",
        offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "CONCUTR0001" },
      }),
    ]);
    assert.strictEqual(rA._id.toString(), rB._id.toString(), "Concurrent same-key requests must return the same Refund");
    assert.strictEqual(await Refund.countDocuments({ orderId: ord1._id, idempotencyKey: "CONC-OP-1" }), 1);

    // 2c. M-05 payload mismatch (same key, different referenceId) -> 409 IDEMPOTENCY_KEY_MISMATCH
    let mismatchCode = "";
    try {
      await createInternalRefund({
        orderId: ord1._id.toString(),
        operationId: "CONC-OP-1",
        amount: 200,
        reason: "Mismatch UTR test",
        actorId: user._id.toString(),
        actorRole: "SUPER_ADMIN",
        offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "DIFFERENTUTR99" },
      });
    } catch (err: any) {
      mismatchCode = err?.code || "";
    }
    assert.strictEqual(mismatchCode, "IDEMPOTENCY_KEY_MISMATCH", "Same key with different referenceId must reject with 409 IDEMPOTENCY_KEY_MISMATCH");

    // 2b. M-05: Full-amount concurrent same-key offline refunds (remaining 850) -> loser polls & returns winner instead of 409
    const [rFullA, rFullB] = await Promise.all([
      createInternalRefund({
        orderId: ord1._id.toString(),
        operationId: "CONC-FULL-1",
        amount: 850,
        reason: "Full remaining concurrent test",
        actorId: user._id.toString(),
        actorRole: "SUPER_ADMIN",
        offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "CONCFULLUTR1" },
      }),
      createInternalRefund({
        orderId: ord1._id.toString(),
        operationId: "CONC-FULL-1",
        amount: 850,
        reason: "Full remaining concurrent test",
        actorId: user._id.toString(),
        actorRole: "SUPER_ADMIN",
        offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "CONCFULLUTR1" },
      }),
    ]);
    assert.strictEqual(rFullA._id.toString(), rFullB._id.toString(), "Full-amount concurrent same-key must return same Refund");
    assert.strictEqual(await Refund.countDocuments({ orderId: ord1._id, idempotencyKey: "CONC-FULL-1" }), 1);

    // 2d. FAILED refund must NEVER create a Credit Note
    const failedRefund = await Refund.create({
      orderId: ord1._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: user._id,
      amount: 100,
      currency: "INR",
      status: "FAILED",
      initiatedBy: user._id,
      initiatedByRole: "SUPER_ADMIN",
      accountingSettlementStatus: "PENDING",
    });
    await tryIssueCreditNotePostCommit(failedRefund, "Should not issue for FAILED");
    assert.strictEqual(await CreditNote.countDocuments({ refundId: failedRefund._id }), 0, "FAILED refund must produce 0 credit notes");

    // 2e. CN failure -> FAILED + accountingSettlementError, then replay retries -> COMPLETED
    const ordNoInv = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BF-CN-RETRY",
      items: [{ productId: prodId, variantId: new mongoose.Types.ObjectId(), productName: "Item", productImage: "/i.jpg", selectedColor: "Blue", selectedSize: "M", quantity: 1, unitPrice: 500, lineTotal: 500, sku: "SKU-RETRY" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001" },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });
    await Payment.create({
      orderId: ordNoInv._id,
      userId: user._id,
      amount: 500,
      currency: "INR",
      status: "CAPTURED",
      provider: "UPI",
      isOffline: true,
      manualPaymentMode: "UPI",
      manualReferenceId: "RETRYORIG001",
    });
    // Temporarily create an invalid/oversized refund on a non-invoice or bad invoice state:
    // Actually create invoice AFTER first CN attempt fails by making a Refund exceeding remaining CN capacity? No, missing invoice returns null;
    // force an error by creating a Refund > invoice.total, then fix or test FAILED -> retry with valid invoice:
    await Invoice.create({
      invoiceNumber: "INV-BF-RETRY",
      documentType: "TAX_INVOICE",
      financialYear: "2026-27",
      orderId: ordNoInv._id,
      userId: user._id,
      orderNumber: ordNoInv.orderNumber,
      issuedAt: new Date(),
      supplierSnapshot: { legalName: "Samrat Fashion", gstin: "09AABCU9603R1ZM", registrationMode: "REGULAR", address: "RBL", state: "Uttar Pradesh", stateCode: "09", confirmedByOwnerOrCA: true },
      placeOfSupply: "Uttar Pradesh",
      placeOfSupplyStateCode: "09",
      isInterState: false,
      isUtgst: false,
      isB2B: false,
      customerSnapshot: { name: "Test", email: "batchf@example.com" },
      shippingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      billingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      paymentSnapshot: { provider: "UPI", status: "PAID", amount: 500, currency: "INR" },
      itemsSnapshot: [{ invoiceLineId: "LINE-R1", productId: prodId, productName: "Item", sku: "SKU-RETRY", selectedSize: "M", selectedColor: "Blue", quantity: 1, unitPrice: 500, lineTotal: 500, supplyValue: 500, gstRate: 5, taxableValue: 476.19, cgstAmount: 11.9, sgstAmount: 11.91, utgstAmount: 0, igstAmount: 0, cessAmount: 0, totalGst: 23.81 }],
      taxBreakup: { taxableValue: 476.19, cgst: 11.9, sgst: 11.91, utgst: 0, igst: 0, cess: 0, totalGst: 23.81, shippingTaxable: 0, shippingGst: 0 },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 23.81,
      total: 500,
      currency: "INR",
    });
    // First attempt with invoice.total=100 < refund 250 -> throws & records FAILED + accountingSettlementError
    await Invoice.updateOne({ orderId: ordNoInv._id }, { $set: { total: 100 } });
    const retryRef = await createInternalRefund({
      orderId: ordNoInv._id.toString(),
      operationId: "OP-CN-RETRY-1",
      amount: 250,
      reason: "CN retry test",
      actorId: user._id.toString(),
      actorRole: "SUPER_ADMIN",
      offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "RETRYREF001" },
    });
    assert.strictEqual(retryRef.accountingSettlementStatus, "FAILED", "CN failure must persist FAILED status");
    assert(retryRef.accountingSettlementError, "accountingSettlementError must be persisted");

    // Restore valid invoice.total=500 and replay same operationId -> retries CN and marks COMPLETED
    await Invoice.updateOne({ orderId: ordNoInv._id }, { $set: { total: 500 } });
    const replayedRef = await createInternalRefund({
      orderId: ordNoInv._id.toString(),
      operationId: "OP-CN-RETRY-1",
      amount: 250,
      reason: "CN retry test",
      actorId: user._id.toString(),
      actorRole: "SUPER_ADMIN",
      offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "RETRYREF001" },
    });
    assert.strictEqual(replayedRef.accountingSettlementStatus, "COMPLETED", "Replay must retry CN and mark COMPLETED");
    assert.strictEqual(await CreditNote.countDocuments({ refundId: retryRef._id }), 1);

    // 3. M-08: Wrong-amount captured payment does NOT reconcile order to PAID
    const ord3 = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BF-003",
      items: [{ productId: prodId, variantId: new mongoose.Types.ObjectId(), productName: "Item", productImage: "/i.jpg", selectedColor: "Blue", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "SKU-I1" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001" },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      status: "PENDING",
      paymentStatus: "PENDING",
    });
    await PaymentAttempt.create({
      orderId: ord3._id,
      paymentId: new mongoose.Types.ObjectId(),
      razorpayOrderId: "order_rzp_wrong_amt",
      amount: 1000,
      currency: "INR",
      status: "PENDING",
    });
    const wh = await WebhookEvent.create({
      eventId: "evt_wrong_amt_1",
      eventType: "payment.captured",
      status: "FAILED",
      processingAttempts: 1,
      payload: {
        payload: {
          payment: {
            entity: {
              id: "pay_wrong_amt_1",
              order_id: "order_rzp_wrong_amt",
              status: "captured",
              amount: 10000,
              currency: "INR",
            },
          },
        },
      },
      expiresAt: new Date(Date.now() + 86400000),
    });

    const origFetch = razorpayProvider.fetchPayment.bind(razorpayProvider);
    (razorpayProvider as any).fetchPayment = async () => ({
      id: "pay_wrong_amt_1",
      order_id: "order_rzp_wrong_amt",
      status: "captured",
      amount: 10000, // ₹100 instead of ₹1000!
      currency: "INR",
    });
    let retryStatus = 0;
    let retryBody: any = null;
    try {
      await retryAdminWebhook(
        { params: { id: wh._id.toString() }, user: { id: user._id.toString(), role: "SUPER_ADMIN" } } as any,
        {
          status: (s: number) => {
            retryStatus = s;
            return { json: (b: any) => { retryBody = b; } };
          },
        } as any,
        (err: any) => {
          retryStatus = err?.statusCode || 500;
          retryBody = { code: err?.code, message: err?.message };
        }
      );
    } finally {
      (razorpayProvider as any).fetchPayment = origFetch;
    }
    assert.strictEqual(retryStatus, 409, "Wrong-amount webhook retry must return 409");
    assert.strictEqual(retryBody?.code, "LIVE_PAYMENT_MISMATCH");
    const whAfter = await WebhookEvent.findById(wh._id).lean();
    assert.strictEqual(whAfter?.status, "FAILED", "WebhookEvent must be marked FAILED");
    const ord3After = await Order.findById(ord3._id).lean();
    assert.strictEqual(ord3After?.paymentStatus, "PENDING", "Wrong-amount captured payment must NEVER mark order PAID");

    // 3b. M-08 orphan path: missing livePayment.order_id / missing currency -> 409 RECONCILIATION_REQUIRED
    const whOrphan = await WebhookEvent.create({
      eventId: "evt_orphan_no_order_id",
      eventType: "payment.captured",
      status: "FAILED",
      processingAttempts: 1,
      payload: {
        payload: {
          payment: {
            entity: {
              id: "pay_orphan_no_order_1",
              order_id: "order_rzp_orphan_1",
              status: "captured",
              amount: 100000,
              currency: "INR",
            },
          },
        },
      },
      expiresAt: new Date(Date.now() + 86400000),
    });
    let orphanStatus = 0;
    let orphanBody: any = null;
    (razorpayProvider as any).fetchPayment = async () => ({
      id: "pay_orphan_no_order_1",
      // order_id intentionally missing!
      status: "captured",
      amount: 100000,
      currency: "INR",
    });
    try {
      await retryAdminWebhook(
        { params: { id: whOrphan._id.toString() }, user: { id: user._id.toString(), role: "SUPER_ADMIN" } } as any,
        {
          status: (s: number) => {
            orphanStatus = s;
            return { json: (b: any) => { orphanBody = b; } };
          },
        } as any,
        (err: any) => {
          orphanStatus = err?.statusCode || 500;
          orphanBody = { code: err?.code, message: err?.message };
        }
      );
    } finally {
      (razorpayProvider as any).fetchPayment = origFetch;
    }
    assert.strictEqual(orphanStatus, 409, "Orphan webhook missing livePayment.order_id must return 409");
    assert.strictEqual(orphanBody?.code, "RECONCILIATION_REQUIRED");

    // 4. First refund.processed webhook on a PENDING refund must immediately create a Credit Note (not skip via stale in-memory status)
    const ordWh = await Order.create({
      userId: user._id,
      orderNumber: "ORD-BF-WH-CN",
      items: [{ productId: prodId, variantId: new mongoose.Types.ObjectId(), productName: "Item", productImage: "/i.jpg", selectedColor: "Blue", selectedSize: "M", quantity: 1, unitPrice: 500, lineTotal: 500, sku: "SKU-WH1" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001" },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 23.8,
      total: 500,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });
    await Invoice.create({
      invoiceNumber: "INV-BF-WH-CN",
      documentType: "TAX_INVOICE",
      financialYear: "2026-27",
      orderId: ordWh._id,
      userId: user._id,
      orderNumber: ordWh.orderNumber,
      issuedAt: new Date(),
      supplierSnapshot: { legalName: "Samrat Fashion", gstin: "09AABCU9603R1ZM", registrationMode: "REGULAR", address: "RBL", state: "Uttar Pradesh", stateCode: "09", confirmedByOwnerOrCA: true },
      placeOfSupply: "Uttar Pradesh",
      placeOfSupplyStateCode: "09",
      isInterState: false,
      isUtgst: false,
      isB2B: false,
      customerSnapshot: { name: "Test", email: "batchf@example.com" },
      shippingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      billingAddressSnapshot: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "Uttar Pradesh", postalCode: "226001", country: "India" },
      paymentSnapshot: { provider: "RAZORPAY", status: "PAID", amount: 500, currency: "INR" },
      itemsSnapshot: [{ invoiceLineId: "LINE-WH1", productId: prodId, productName: "Item", sku: "SKU-WH1", selectedSize: "M", selectedColor: "Blue", quantity: 1, unitPrice: 500, lineTotal: 500, supplyValue: 500, gstRate: 5, taxableValue: 476.2, cgstAmount: 11.9, sgstAmount: 11.9, utgstAmount: 0, igstAmount: 0, cessAmount: 0, totalGst: 23.8 }],
      taxBreakup: { taxableValue: 476.2, cgst: 11.9, sgst: 11.9, utgst: 0, igst: 0, cess: 0, totalGst: 23.8, shippingTaxable: 0, shippingGst: 0 },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 23.8,
      total: 500,
      currency: "INR",
    });
    const payWh = await Payment.create({
      orderId: ordWh._id,
      userId: user._id,
      amount: 500,
      currency: "INR",
      status: "CAPTURED",
      provider: "RAZORPAY",
      razorpayPaymentId: "pay_wh_cn_1",
      pendingRefundAmount: 500,
    });
    const refWh = await Refund.create({
      orderId: ordWh._id,
      paymentId: payWh._id,
      userId: user._id,
      amount: 500,
      currency: "INR",
      status: "PENDING",
      razorpayPaymentId: "pay_wh_cn_1",
      razorpayRefundId: "rfnd_wh_cn_1",
      initiatedBy: user._id,
      initiatedByRole: "SUPER_ADMIN",
      submissionState: "SUBMITTED",
      accountingSettlementStatus: "PENDING",
    });
    await Payment.updateOne(
      { _id: payWh._id },
      {
        $push: {
          refundReservations: {
            reservationId: "res_wh_cn_1",
            refundId: refWh._id,
            attemptNumber: 1,
            amount: 500,
            status: "PENDING",
            createdAt: new Date(),
          },
        },
      }
    );
    const whRes = await processSupportedWebhookEvent("refund.processed", {
      payload: {
        refund: {
          entity: {
            id: "rfnd_wh_cn_1",
            payment_id: "pay_wh_cn_1",
            amount: 50000,
            currency: "INR",
            status: "processed",
            notes: { internal_refund_id: refWh._id.toString() },
          },
        },
      },
    });
    assert.strictEqual(whRes.outcome, "PROCESSED", "refund.processed webhook must succeed");
    const refWhAfter = await Refund.findById(refWh._id).lean();
    assert.strictEqual(await CreditNote.countDocuments({ refundId: refWh._id }), 1, `First refund.processed webhook must create Credit Note (status=${refWhAfter?.accountingSettlementStatus}, err=${refWhAfter?.accountingSettlementError})`);
    assert.strictEqual(refWhAfter?.accountingSettlementStatus, "COMPLETED");

    // 5. Stale offline reservation without Refund doc (crash after Payment $inc) -> reconcileOfflineManualRefunds clears locked balance
    const stalePay = await Payment.create({
      orderId: new mongoose.Types.ObjectId(),
      userId: user._id,
      amount: 500,
      currency: "INR",
      status: "CAPTURED",
      provider: "UPI",
      isOffline: true,
      pendingRefundAmount: 300,
    });
    await Payment.collection.updateOne(
      { _id: stalePay._id },
      { $set: { updatedAt: new Date(Date.now() - 5 * 60 * 1000) } }
    );
    await reconcileOfflineManualRefunds();
    const stalePayAfter = await Payment.findById(stalePay._id).lean();
    assert.strictEqual(stalePayAfter?.pendingRefundAmount, 0, "Stale offline reservation with 0 Refund docs must be released");

    console.log("BATCH_F_RUNTIME_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runBatchFTests().catch((err) => {
  console.error("BATCH_F_RUNTIME_TESTS_FAILED:", err);
  process.exit(1);
});
