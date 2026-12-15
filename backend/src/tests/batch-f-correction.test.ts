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
import { issueCreditNoteForProcessedRefund } from "../services/gst/creditNoteService";
import { createInternalRefund } from "../services/payment/refundService";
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
    assert(cn1!.taxRefunded > 0, "CN1 must have GST split");

    // Retry -> idempotent, still 1 CN
    const cn1Retry = await issueCreditNoteForProcessedRefund(
      { _id: ref1Id, orderId: ord1._id, userId: user._id, amount: 500, reason: "Goodwill partial refund" },
      "Goodwill partial refund"
    );
    assert.strictEqual(cn1Retry!._id.toString(), cn1!._id.toString());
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
