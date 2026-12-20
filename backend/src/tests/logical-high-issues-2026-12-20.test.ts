import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { createPaymentOrder } from '../controllers/paymentController';
import { cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { expireStalePendingOrders } from '../services/orderExpiryService';
import { processSupportedWebhookEvent } from '../controllers/webhookController';
import { calculateOrderGst } from '../services/gst/gstCalculationEngine';
import { buildAccountingDataset } from '../services/gst/accountingRegisterService';
import { razorpayProvider } from '../services/payment/RazorpayProvider';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { Category, CategoryStatus } from '../models/Category';
import { StockReservation, StockReservationStatus } from '../models/StockReservation';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Refund } from '../models/Refund';
import { DuplicateCaptureRefund } from '../models/DuplicateCaptureRefund';
import { NotificationLog } from '../models/NotificationLog';
import { Invoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { User, UserRole, UserStatus } from '../models/User';
import { StoreSettings } from '../models/StoreSettings';
import { connectSafeTestDb } from './testHelpers';

dotenv.config({ path: '.env' });

function mockReq(user: any, body: Record<string, any> = {}): any {
  return { user, body, query: {}, params: {}, headers: {} };
}

function mockRes(): any {
  const res: any = {
    statusCode: 200,
    data: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.data = data;
      return this;
    },
  };
  return res;
}

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║  Logical High Issues (2026-12-20) Verification Test Suite        ║');
  console.log('╚══════════════════════════════════════════════════════════════════╝\n');

  await connectSafeTestDb();
  console.log('✅ Connected to isolated test MongoDB\n');

  let passed = 0;
  let failed = 0;

  const check = (condition: boolean, msg: string) => {
    if (condition) {
      console.log(`  ✅ PASS: ${msg}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${msg}`);
      failed++;
    }
  };

  try {
    await Promise.all([
      Order.deleteMany({}),
      Product.deleteMany({ slug: /^lhi-/ }),
      Category.deleteMany({ slug: /^lhi-/ }),
      StockReservation.deleteMany({}),
      Payment.deleteMany({}),
      PaymentAttempt.deleteMany({}),
      Refund.deleteMany({}),
      DuplicateCaptureRefund.deleteMany({}),
      NotificationLog.deleteMany({}),
      Invoice.deleteMany({}),
      CreditNote.deleteMany({}),
      User.deleteMany({ email: /^lhi_.*@example\.com$/ }),
      StoreSettings.deleteMany({}),
    ]);

    const user = await User.create({
      name: 'LHI Test Buyer',
      email: `lhi_buyer_${Date.now()}@example.com`,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    const admin = await User.create({
      name: 'LHI Test Admin',
      email: `lhi_admin_${Date.now()}@example.com`,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    const cat = await Category.create({
      name: 'LHI Jackets',
      slug: 'lhi-jackets',
      status: CategoryStatus.ACTIVE,
      displayOrder: 1,
      gstTaxConfig: {
        inheritanceMode: 'OVERRIDE',
        hsnCode: '6203',
        hsnDescription: 'Apparel',
        gstClassification: 'TAXABLE',
        calculationType: 'VALUE_BASED_SLAB',
        slabRules: [
          { minUnitValue: 0, maxUnitValue: 2500, gstRate: 5 },
          { minUnitValue: 2500.01, maxUnitValue: null, gstRate: 12 },
        ],
        uqc: 'PCS',
        confirmationStatus: 'CONFIRMED',
        configVersion: 1,
      },
    });

    const makeOrder = (opts: {
      orderNumber: string;
      variantId: mongoose.Types.ObjectId;
      productId: mongoose.Types.ObjectId;
      qty: number;
      unitPrice: number;
      total: number;
      status?: any;
      paymentStatus?: any;
      createdAt?: Date;
      loyaltyPointsUsed?: number;
    }) => ({
      orderNumber: opts.orderNumber,
      userId: user._id,
      items: [
        {
          productId: opts.productId,
          variantId: opts.variantId,
          productName: 'LHI Jacket',
          productImage: 'https://example.com/j.jpg',
          sku: 'LHI-SKU-1',
          selectedSize: 'M',
          selectedColor: 'Brown',
          quantity: opts.qty,
          unitPrice: opts.unitPrice,
          lineTotal: opts.unitPrice * opts.qty,
        },
      ],
      shippingAddress: {
        fullName: 'LHI Buyer',
        phone: '9999999999',
        addressLine1: '123 Street',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
        addressType: 'HOME' as const,
      },
      subtotal: opts.unitPrice * opts.qty,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: opts.total,
      loyaltyPointsUsed: opts.loyaltyPointsUsed ?? 0,
      status: opts.status ?? 'PENDING',
      paymentStatus: opts.paymentStatus ?? 'PENDING',
      ...(opts.createdAt ? { createdAt: opts.createdAt, updatedAt: opts.createdAt } : {}),
    });

    // Stub Razorpay provider calls so no external HTTP is made
    const origCreateOrder = razorpayProvider.createOrder.bind(razorpayProvider);
    const origCapture = razorpayProvider.capturePayment.bind(razorpayProvider);
    let captureCallCount = 0;
    (razorpayProvider as any).createOrder = async (amountPaise: number, receipt: string) => ({
      id: `rzp_ord_${receipt}_${Date.now()}`,
      amount: amountPaise,
      currency: 'INR',
      receipt,
      status: 'created',
    });
    (razorpayProvider as any).capturePayment = async (paymentId: string, amountPaise: number, currency: string) => {
      captureCallCount++;
      return { id: paymentId, status: 'captured', amount: amountPaise, currency };
    };

    try {
      // ────────────────────────────────────────────────────────────────
      // FIX 1: Last-unit / large orders can be paid
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 1: Last-unit / large order payment creation ---');
      const prod1 = await Product.create({
        name: 'LHI Last Unit Jacket',
        slug: 'lhi-last-unit',
        description: 'Test',
        categoryId: cat._id,
        basePrice: 1000,
        mrp: 1500,
        images: ['https://example.com/j.jpg'],
        status: ProductStatus.ACTIVE,
        variants: [{ size: 'M', color: 'Brown', hexCode: '#654321', sku: 'LHI-1', stock: 0, isAvailable: true }],
      });
      const v1 = (prod1.variants[0] as any)._id;
      const ordFull5 = await Order.create(makeOrder({ orderNumber: 'LHI-F1-5', productId: prod1._id, variantId: v1, qty: 5, unitPrice: 1000, total: 5000 }));
      await StockReservation.create({
        orderId: ordFull5._id,
        productId: prod1._id,
        variantId: v1,
        quantity: 5,
        status: StockReservationStatus.RESERVED,
        expiresAt: new Date(Date.now() + 900000),
      });

      const resF1Full = mockRes();
      await createPaymentOrder(mockReq({ id: user._id.toString(), role: 'CUSTOMER', emailVerified: true }, { orderId: ordFull5._id.toString() }), resF1Full);
      check(resF1Full.statusCode === 200, `Stock 5 / qty 5 order with own reservation can create payment (status=${resF1Full.statusCode})`);

      await Product.updateOne({ _id: prod1._id, 'variants._id': v1 }, { $set: { 'variants.$.stock': 2 } });
      const ordHalf3 = await Order.create(makeOrder({ orderNumber: 'LHI-F1-3', productId: prod1._id, variantId: v1, qty: 3, unitPrice: 1000, total: 3000 }));
      await StockReservation.create({
        orderId: ordHalf3._id,
        productId: prod1._id,
        variantId: v1,
        quantity: 3,
        status: StockReservationStatus.RESERVED,
        expiresAt: new Date(Date.now() + 900000),
      });
      const resF1Half = mockRes();
      await createPaymentOrder(mockReq({ id: user._id.toString(), role: 'CUSTOMER', emailVerified: true }, { orderId: ordHalf3._id.toString() }), resF1Half);
      check(resF1Half.statusCode === 200, `Stock 5 / qty 3 (>= half) order with own reservation can create payment (status=${resF1Half.statusCode})`);

      await Product.updateOne({ _id: prod1._id, 'variants._id': v1 }, { $set: { 'variants.$.stock': 0 } });
      const ordOversell = await Order.create(makeOrder({ orderNumber: 'LHI-F1-OVER', productId: prod1._id, variantId: v1, qty: 2, unitPrice: 1000, total: 2000 }));
      const resF1Over = mockRes();
      await createPaymentOrder(mockReq({ id: user._id.toString(), role: 'CUSTOMER', emailVerified: true }, { orderId: ordOversell._id.toString() }), resF1Over);
      check(resF1Over.statusCode === 400, `Genuine oversell without reservation still rejected (status=${resF1Over.statusCode})`);

      // ────────────────────────────────────────────────────────────────
      // FIX 2: Partial cancel must NOT double-restock expired orders
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 2: Expired order partial cancel ---');
      await Product.updateOne({ _id: prod1._id, 'variants._id': v1 }, { $set: { 'variants.$.stock': 10 } });
      const expiredOrd = await Order.create(
        makeOrder({
          orderNumber: 'LHI-F2-EXP',
          productId: prod1._id,
          variantId: v1,
          qty: 1,
          unitPrice: 1000,
          total: 1000,
          status: 'EXPIRED',
          paymentStatus: 'FAILED',
        })
      );
      await StockReservation.create({
        orderId: expiredOrd._id,
        productId: prod1._id,
        variantId: v1,
        quantity: 1,
        status: StockReservationStatus.RELEASED,
        releasedAt: new Date(),
        releaseReason: 'ORDER_EXPIRED',
      });
      let expCancelErr: any = null;
      try {
        await cancelOrderItemsWithRefund({
          orderId: expiredOrd._id.toString(),
          items: [{ itemId: expiredOrd.items[0]._id!.toString(), quantity: 1 }],
          actorId: admin._id.toString(),
          actorRole: 'ADMIN',
          source: 'ADMIN',
          reason: 'Test partial cancel on expired',
        });
      } catch (e: any) {
        expCancelErr = e;
      }
      const prodAfterExpCancel = await Product.findById(prod1._id).lean();
      const stockAfterExpCancel = (prodAfterExpCancel?.variants?.[0] as any)?.stock;
      check(
        Boolean(expCancelErr) && stockAfterExpCancel === 10,
        `Expire-then-partial-cancel is blocked and leaves stock at 10 (got stock=${stockAfterExpCancel}, err=${expCancelErr?.message || 'none'})`
      );

      // ────────────────────────────────────────────────────────────────
      // FIX 3: FAILED unpaid orders expire + do not starve batch
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 3: FAILED unpaid orders expiry ---');
      const oldTime = new Date(Date.now() - 30 * 60 * 1000);
      const failedOrd = await Order.create(
        makeOrder({
          orderNumber: 'LHI-F3-FAIL',
          productId: prod1._id,
          variantId: v1,
          qty: 1,
          unitPrice: 1000,
          total: 1000,
          status: 'PENDING',
          paymentStatus: 'FAILED',
          createdAt: oldTime,
        })
      );
      await StockReservation.create({
        orderId: failedOrd._id,
        productId: prod1._id,
        variantId: v1,
        quantity: 1,
        status: StockReservationStatus.RESERVED,
        expiresAt: oldTime,
      });

      const expiryRes = await expireStalePendingOrders({
        verifyGatewayPaymentState: async () => ({ state: 'UNPAID' as const, razorpayOrderIds: [] }),
      });
      const failedOrdAfter = await Order.findById(failedOrd._id).lean();
      const failedResAfter = await StockReservation.findOne({ orderId: failedOrd._id }).lean();
      check(
        failedOrdAfter?.status === 'EXPIRED' && failedResAfter?.status === StockReservationStatus.RELEASED,
        `FAILED unpaid order expires to EXPIRED and releases reservation (status=${failedOrdAfter?.status}, res=${failedResAfter?.status}, expiredCount=${expiryRes.expired})`
      );

      // ────────────────────────────────────────────────────────────────
      // FIX 4: refund.failed releases reservation + never sends REFUND_PROCESSED
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 4: refund.failed webhook ---');
      const ordRef = await Order.create(
        makeOrder({
          orderNumber: 'LHI-F4-REF',
          productId: prod1._id,
          variantId: v1,
          qty: 1,
          unitPrice: 1000,
          total: 1000,
          status: 'CANCELLED',
          paymentStatus: 'PAID',
        })
      );
      const refIdF4 = new mongoose.Types.ObjectId();
      const payRef = await Payment.create({
        orderId: ordRef._id,
        userId: user._id,
        amount: 1000,
        currency: 'INR',
        status: 'CAPTURED',
        razorpayPaymentId: 'pay_f4',
        pendingRefundAmount: 1000,
        refundedAmount: 0,
        refundReservations: [
          {
            reservationId: 'res_f4_1',
            refundId: refIdF4,
            amount: 1000,
            status: 'PENDING',
            attemptNumber: 1,
            createdAt: new Date(),
          },
        ],
      });
      await Refund.create({
        _id: refIdF4,
        orderId: ordRef._id,
        paymentId: payRef._id,
        userId: user._id,
        initiatedBy: admin._id,
        initiatedByRole: 'ADMIN',
        amount: 1000,
        currency: 'INR',
        status: 'PROCESSING',
        razorpayRefundId: 'rfnd_f4_1',
        reason: 'Customer cancel',
        attemptNumber: 1,
      });

      await processSupportedWebhookEvent('refund.failed', {
        payload: {
          refund: {
            entity: {
              id: 'rfnd_f4_1',
              payment_id: 'pay_f4',
              amount: 100000,
              currency: 'INR',
              error_description: 'Bank declined',
            },
          },
        },
      });
      // Replay webhook to verify idempotency
      await processSupportedWebhookEvent('refund.failed', {
        payload: {
          refund: {
            entity: {
              id: 'rfnd_f4_1',
              payment_id: 'pay_f4',
              amount: 100000,
              currency: 'INR',
              error_description: 'Bank declined',
            },
          },
        },
      });

      const payAfterFail = await Payment.findById(payRef._id).lean();
      const wrongNotifs = await NotificationLog.countDocuments({
        entityId: ordRef._id,
        eventType: 'REFUND_PROCESSED',
      });
      check(
        payAfterFail?.pendingRefundAmount === 0,
        `refund.failed releases pendingRefundAmount to 0 (got ${payAfterFail?.pendingRefundAmount})`
      );
      check(
        wrongNotifs === 0,
        `refund.failed never sends REFUND_PROCESSED notification (count=${wrongNotifs})`
      );

      // ────────────────────────────────────────────────────────────────
      // FIX 5: payment.authorized must not capture already-PAID order or mismatched amount
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 5: payment.authorized on PAID order / amount mismatch ---');
      const paidOrd = await Order.create(
        makeOrder({
          orderNumber: 'LHI-F5-PAID',
          productId: prod1._id,
          variantId: v1,
          qty: 1,
          unitPrice: 1000,
          total: 1000,
          status: 'CONFIRMED',
          paymentStatus: 'PAID',
        })
      );
      const paidPay = await Payment.create({
        orderId: paidOrd._id,
        userId: user._id,
        amount: 1000,
        currency: 'INR',
        status: 'CAPTURED',
        razorpayPaymentId: 'pay_f5_1',
      });
      await PaymentAttempt.create({
        orderId: paidOrd._id,
        paymentId: paidPay._id,
        amount: 1000,
        currency: 'INR',
        razorpayOrderId: 'rzp_ord_f5_2',
        status: 'PENDING',
      });

      captureCallCount = 0;
      const authDupRes = await processSupportedWebhookEvent('payment.authorized', {
        payload: {
          payment: {
            entity: {
              id: 'pay_f5_2',
              order_id: 'rzp_ord_f5_2',
              amount: 100000,
              currency: 'INR',
            },
          },
        },
      });
      check(
        captureCallCount === 0 && authDupRes.outcome === 'IGNORED',
        `Second payment.authorized on already-PAID order is NOT captured (captures=${captureCallCount}, outcome=${authDupRes.outcome})`
      );

      // ────────────────────────────────────────────────────────────────
      // FIX 6: Loyalty points as discount for GST
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 6: Loyalty points as GST discount (₹1,050 - ₹50 = ₹1,000) ---');
      const { computeGstinCheckDigit } = await import('../utils/gstStateCodes');
      const gstinBase = '09AABCU9603R1Z';
      const validTestGstin = `${gstinBase}${computeGstinCheckDigit(gstinBase)}`;
      await StoreSettings.create({
        key: 'default',
        freeShippingThreshold: 399,
        standardShippingFee: 45,
        gstConfig: {
          registrationMode: 'REGULAR',
          confirmedByOwnerOrCA: true,
          legalBusinessName: 'Virasat Club Test',
          brandName: 'Virasat Club',
          gstin: validTestGstin,
          registeredAddress: { state: 'Uttar Pradesh', stateCode: '09', country: 'India' },
        },
      });

      const gstRes = await calculateOrderGst({
        items: [
          {
            product: prod1 as any,
            productId: prod1._id.toString(),
            productName: 'LHI Jacket',
            quantity: 1,
            effectiveUnitPrice: 1050,
          },
        ],
        orderDiscount: 0,
        loyaltyPointsUsed: 50,
        shipping: 0,
        shippingAddress: { state: 'Uttar Pradesh' },
      });

      check(
        gstRes.totals.grandTotal === 1000 &&
          gstRes.totals.taxableValue === 952.38 &&
          gstRes.totals.totalGst === 47.62 &&
          gstRes.totals.cgst === 23.81 &&
          gstRes.totals.sgst === 23.81 &&
          (gstRes.totals as any).loyaltyDiscount === 50,
        `Loyalty ₹50 on ₹1,050 gives grandTotal=1000, taxable=952.38, GST=47.62 (CGST=23.81, SGST=23.81), loyaltyDiscount=50 (got grandTotal=${gstRes.totals.grandTotal}, taxable=${gstRes.totals.taxableValue}, gst=${gstRes.totals.totalGst}, loyalty=${(gstRes.totals as any).loyaltyDiscount})`
      );

      // ────────────────────────────────────────────────────────────────
      // FIX 7: GST register filters apply to credit notes too
      // ────────────────────────────────────────────────────────────────
      console.log('\n--- Fix 7: GST register state filter applies to credit notes ---');
      const kaInv = await Invoice.create({
        invoiceNumber: 'SFI-26-27-0099',
        orderId: new mongoose.Types.ObjectId(),
        userId: user._id,
        orderNumber: 'SF-TEST-KA',
        documentType: 'TAX_INVOICE',
        status: InvoiceStatus.ISSUED,
        issuedAt: new Date(),
        financialYear: '2026-27',
        placeOfSupply: 'Karnataka',
        placeOfSupplyStateCode: '29',
        isInterState: true,
        isB2B: false,
        taxDataStatus: 'VERIFIED',
        supplierSnapshot: { registrationMode: 'REGULAR', registeredAddress: { stateCode: '09', state: 'Uttar Pradesh' } },
        customerSnapshot: { name: 'KA Buyer', email: 'ka@example.com' },
        billingAddressSnapshot: { fullName: 'KA Buyer', phone: '9999999999', addressLine1: '123 St', city: 'Bengaluru', state: 'Karnataka', stateCode: '29', postalCode: '560001', country: 'India' },
        shippingAddressSnapshot: { fullName: 'KA Buyer', phone: '9999999999', addressLine1: '123 St', city: 'Bengaluru', state: 'Karnataka', stateCode: '29', postalCode: '560001', country: 'India' },
        subtotal: 32,
        discount: 0,
        shipping: 0,
        tax: 1.52,
        taxBreakup: { taxableValue: 30.48, cgst: 0, sgst: 0, utgst: 0, igst: 1.52, cess: 0, totalGst: 1.52, shippingTaxable: 0, shippingGst: 0, roundOff: 0 },
        total: 32,
        paymentSnapshot: { provider: 'RAZORPAY', method: 'UPI', status: 'CAPTURED', amount: 32, currency: 'INR' },
        itemsSnapshot: [],
      });
      await CreditNote.create({
        creditNoteNumber: 'SFC-26-27-0099',
        invoiceId: kaInv._id,
        invoiceNumber: kaInv.invoiceNumber,
        orderId: kaInv.orderId,
        orderNumber: kaInv.orderNumber,
        userId: user._id,
        operationId: 'op_lhi_ka',
        documentType: 'CREDIT_NOTE',
        status: 'ISSUED',
        issuedAt: new Date(),
        financialYear: '2026-27',
        reason: 'Full return',
        subtotalRefunded: 32,
        discountAdjusted: 0,
        taxRefunded: 1.52,
        taxBreakup: { taxableRefunded: 30.48, cgstRefunded: 0, sgstRefunded: 0, utgstRefunded: 0, igstRefunded: 1.52, cessRefunded: 0 },
        totalRefundAmount: 32,
        currency: 'INR',
        items: [],
      });

      const filteredUpDataset = await buildAccountingDataset({ preset: 'current_month', stateCode: '09' });
      check(
        filteredUpDataset.summary.taxableSales === 0 &&
          filteredUpDataset.summary.igst === 0 &&
          filteredUpDataset.creditNotes.length === 0,
        `State=09 filter excludes Karnataka credit note (taxableSales=${filteredUpDataset.summary.taxableSales}, igst=${filteredUpDataset.summary.igst}, cnCount=${filteredUpDataset.creditNotes.length})`
      );
    } finally {
      (razorpayProvider as any).createOrder = origCreateOrder;
      (razorpayProvider as any).capturePayment = origCapture;
    }

    // Cleanup
    await Promise.all([
      Order.deleteMany({}),
      Product.deleteMany({ slug: /^lhi-/ }),
      Category.deleteMany({ slug: /^lhi-/ }),
      StockReservation.deleteMany({}),
      Payment.deleteMany({}),
      PaymentAttempt.deleteMany({}),
      Refund.deleteMany({}),
      DuplicateCaptureRefund.deleteMany({}),
      NotificationLog.deleteMany({}),
      Invoice.deleteMany({}),
      CreditNote.deleteMany({}),
      User.deleteMany({ email: /^lhi_.*@example\.com$/ }),
      StoreSettings.deleteMany({}),
    ]);

    console.log(`\n═══════════════════════════════════════════`);
    console.log(`  Results: ${passed} passed, ${failed} failed`);
    console.log(`═══════════════════════════════════════════\n`);
    process.exit(failed > 0 ? 1 : 0);
  } catch (err) {
    console.error('Fatal test error:', err);
    process.exit(1);
  }
}

runTests();
