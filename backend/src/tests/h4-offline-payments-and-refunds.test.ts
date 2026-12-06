process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config({ path: '../.env' });
dotenv.config();

import { connectSafeTestDb, createTestProduct } from './testHelpers';
import { User, UserRole } from '../models/User';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { Refund } from '../models/Refund';
import { ReturnRequest } from '../models/ReturnRequest';
import { AuditLog } from '../models/AuditLog';
import { adminCreateOrderOnBehalf, markOrderManuallyPaid, adminCancelOrderItems } from '../controllers/adminController';
import {
  createInternalRefund,
  settleOfflineRefund,
  reconcileOfflineManualRefunds,
  reconcileIncompleteRefundOperations,
} from '../services/payment/refundService';

function mockRes() {
  const out: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res: any = {
    status(code: number) {
      out.statusCode = code;
      return res;
    },
    json(payload: any) {
      out.body = payload;
      return res;
    },
  };
  return { res, out };
}

test('H4: offline payment validation, EXPIRED guard in markOrderManuallyPaid, and offline manual refund path', async () => {
  await connectSafeTestDb();

  const suffix = Date.now().toString().slice(-6);
  const adminUser = await User.create({
    name: 'H4 Super Admin',
    email: `h4-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });

  const customerUser = await User.create({
    name: 'H4 Customer',
    email: `h4-cust-${suffix}@test.local`,
    phone: `9811${suffix}`,
    role: UserRole.CUSTOMER,
  });

  const { productId, variantIds } = await createTestProduct({
    name: `H4 Nehru ${suffix}`,
    basePrice: 1200,
    variants: [
      { size: 'M', color: 'Sage Green', stock: 15, additionalPrice: 0, isAvailable: true },
    ],
  });
  const variantId = variantIds[0];

  const validUtr = `UTR${suffix}123456`; // alphanumeric >= 12 chars
  const createdOrderIds: mongoose.Types.ObjectId[] = [];

  try {
    // 1. Invalid UPI reference is rejected
    {
      const { res, out } = mockRes();
      await adminCreateOrderOnBehalf(
        {
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            customer: { name: 'H4 Customer', phone: `9811${suffix}` },
            shippingAddress: {
              fullName: 'H4 Customer',
              phone: `9811${suffix}`,
              addressLine1: '101 Civil Lines',
              city: 'Raebareli',
              state: 'Uttar Pradesh',
              postalCode: '229001',
            },
            items: [{ productId: productId.toString(), variantId: variantId.toString(), quantity: 1 }],
            paymentMode: 'PAID_UPI',
            paymentReference: 'bad', // too short
          },
        } as any,
        res
      );
      assert.equal(out.statusCode, 400, 'Short/invalid UPI UTR must be rejected with 400');
    }

    // 2. Valid PAID_UPI assisted order succeeds & creates offline Payment
    let paidOrderId!: mongoose.Types.ObjectId;
    {
      const { res, out } = mockRes();
      await adminCreateOrderOnBehalf(
        {
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            customer: { name: 'H4 Customer', phone: `9811${suffix}` },
            shippingAddress: {
              fullName: 'H4 Customer',
              phone: `9811${suffix}`,
              addressLine1: '101 Civil Lines',
              city: 'Raebareli',
              state: 'Uttar Pradesh',
              postalCode: '229001',
            },
            items: [{ productId: productId.toString(), variantId: variantId.toString(), quantity: 1 }],
            paymentMode: 'PAID_UPI',
            paymentReference: validUtr,
          },
        } as any,
        res
      );
      assert.equal(out.statusCode, 201, `Expected 201, got ${out.statusCode}: ${JSON.stringify(out.body)}`);
      paidOrderId = new mongoose.Types.ObjectId(out.body.data._id);
      createdOrderIds.push(paidOrderId);

      const payment = await Payment.findOne({ orderId: paidOrderId }).lean();
      assert.ok(payment, 'Payment record should exist');
      assert.equal((payment as any).isOffline, true);
      assert.equal((payment as any).manualPaymentMode, 'UPI');
      assert.equal((payment as any).manualReferenceId, validUtr);
      assert.equal(payment!.razorpayPaymentId, undefined);
    }

    // 3. Duplicate payment reference on another order is rejected
    {
      const { res, out } = mockRes();
      await adminCreateOrderOnBehalf(
        {
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            customer: { name: 'H4 Customer', phone: `9811${suffix}` },
            shippingAddress: {
              fullName: 'H4 Customer',
              phone: `9811${suffix}`,
              addressLine1: '101 Civil Lines',
              city: 'Raebareli',
              state: 'Uttar Pradesh',
              postalCode: '229001',
            },
            items: [{ productId: productId.toString(), variantId: variantId.toString(), quantity: 1 }],
            paymentMode: 'PAID_UPI',
            paymentReference: validUtr, // duplicate!
          },
        } as any,
        res
      );
      assert.equal(out.statusCode, 409, 'Duplicate payment reference across orders must be rejected with 409');
    }

    // 4. markOrderManuallyPaid refuses EXPIRED orders
    {
      const expiredOrder = await new Order({
        orderNumber: `SF-H4-EXP-${suffix}`,
        userId: customerUser._id,
        items: [
          {
            productId,
            variantId,
            productName: `H4 Nehru ${suffix}`,
            sku: `SKU-H4-${suffix}`,
            selectedSize: 'M',
            selectedColor: 'Sage Green',
            productImage: 'https://example.com/test.jpg',
            unitPrice: 1200,
            quantity: 1,
            lineTotal: 1200,
          },
        ],
        shippingAddress: {
          fullName: 'H4 Customer',
          phone: `9811${suffix}`,
          addressLine1: '101 Civil Lines',
          city: 'Raebareli',
          state: 'Uttar Pradesh',
          postalCode: '229001',
          country: 'India',
        },
        subtotal: 1200,
        discount: 0,
        shipping: 0,
        total: 1200,
        status: 'EXPIRED',
        paymentStatus: 'PENDING',
        paymentMethod: 'RAZORPAY',
        trackingTokenHash: `h4exp_${suffix}`,
        trackingTokenExpiresAt: new Date(Date.now() + 86400000),
      }).save();
      createdOrderIds.push(expiredOrder._id);

      const { res, out } = mockRes();
      await markOrderManuallyPaid(
        {
          params: { id: expiredOrder._id.toString() },
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            paymentMode: 'UPI',
            referenceId: `UTR${suffix}999999`,
          },
        } as any,
        res
      );
      assert.equal(out.statusCode, 400, 'EXPIRED order must not be resurrected by markOrderManuallyPaid');
    }

    // 5. Offline refund path rejects reusing payment UTR, and succeeds with distinct refund UTR
    {
      await assert.rejects(
        () =>
          createInternalRefund({
            orderId: paidOrderId.toString(),
            amount: 1200,
            reason: 'Customer cancelled offline UPI order',
            actorId: adminUser._id.toString(),
            actorRole: UserRole.SUPER_ADMIN,
            offlineRefundDetails: {
              alreadyPaid: true,
              mode: 'UPI',
              referenceId: validUtr, // same as customer payment UTR!
            },
          }),
        (err: any) => err?.statusCode === 400
      );

      const refundUtr = `REF${validUtr}`;
      const refund = await createInternalRefund({
        orderId: paidOrderId.toString(),
        amount: 1200,
        reason: 'Customer cancelled offline UPI order',
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
        offlineRefundDetails: {
          alreadyPaid: true,
          mode: 'UPI',
          referenceId: refundUtr,
        },
      });

      assert.equal(refund.status, 'PROCESSED');
      assert.equal((refund as any).refundMode, 'OFFLINE_MANUAL');
      assert.equal((refund as any).manualPaymentMode, 'UPI');
      assert.equal((refund as any).manualReferenceId, refundUtr);
      assert.equal((refund as any).recordedByName, 'H4 Super Admin');

      const updatedOrder = await Order.findById(paidOrderId).lean();
      assert.equal(updatedOrder?.paymentStatus, 'REFUNDED');
    }

    // 6. Pending offline refund -> settleOfflineRefund with refund mode & refund UTR
    {
      const { res, out } = mockRes();
      const utr2 = `UTR${suffix}654321`;
      await adminCreateOrderOnBehalf(
        {
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            customer: { name: 'H4 Customer', phone: `9811${suffix}` },
            shippingAddress: {
              fullName: 'H4 Customer',
              phone: `9811${suffix}`,
              addressLine1: '101 Civil Lines',
              city: 'Raebareli',
              state: 'Uttar Pradesh',
              postalCode: '229001',
            },
            items: [{ productId: productId.toString(), variantId: variantId.toString(), quantity: 1 }],
            paymentMode: 'PAID_UPI',
            paymentReference: utr2,
          },
        } as any,
        res
      );
      assert.equal(out.statusCode, 201);
      const pendingOrderId = new mongoose.Types.ObjectId(out.body.data._id);
      createdOrderIds.push(pendingOrderId);

      // Automated / return / RTO path (without offlineRefundDetails) defaults to PENDING
      const pendingRefund = await createInternalRefund({
        orderId: pendingOrderId.toString(),
        amount: 1200,
        reason: 'Offline refund pending payout',
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      });
      assert.equal(pendingRefund.status, 'PENDING');
      assert.equal((pendingRefund as any).refundMode, 'OFFLINE_MANUAL');

      const settled = await settleOfflineRefund({
        orderId: pendingOrderId.toString(),
        refundId: pendingRefund._id.toString(),
        paymentMode: 'BANK_TRANSFER',
        referenceId: `NEFT${suffix}7777`,
        notes: 'Transferred via NEFT',
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      });
      assert.equal(settled.status, 'PROCESSED');
      assert.equal((settled as any).manualPaymentMode, 'BANK_TRANSFER');
      assert.equal((settled as any).manualReferenceId, `NEFT${suffix}7777`);

      const settledPayment = await Payment.findOne({ orderId: pendingOrderId }).lean();
      assert.equal(settledPayment?.pendingRefundAmount, 0);
      assert.equal(settledPayment?.refundedAmount, 1200);

      const settledOrder = await Order.findById(pendingOrderId).lean();
      assert.equal(settledOrder?.paymentStatus, 'REFUNDED');

      // 7. Duplicate refund UTR across offline refunds is rejected with 409 (using a fresh PAID order)
      const dupTargetRes = mockRes();
      await adminCreateOrderOnBehalf(
        {
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            customer: { name: 'H4 Customer', phone: `9811${suffix}` },
            shippingAddress: {
              fullName: 'H4 Customer',
              phone: `9811${suffix}`,
              addressLine1: '101 Civil Lines',
              city: 'Raebareli',
              state: 'Uttar Pradesh',
              postalCode: '229001',
            },
            items: [{ productId: productId.toString(), variantId: variantId.toString(), quantity: 1 }],
            paymentMode: 'PAID_UPI',
            paymentReference: `UTR${suffix}DUP777`,
          },
        } as any,
        dupTargetRes.res
      );
      assert.equal(dupTargetRes.out.statusCode, 201);
      const dupTargetOrderId = new mongoose.Types.ObjectId(dupTargetRes.out.body.data._id);
      createdOrderIds.push(dupTargetOrderId);

      await assert.rejects(
        () =>
          createInternalRefund({
            orderId: dupTargetOrderId.toString(),
            amount: 1200,
            reason: 'Duplicate UTR attempt',
            actorId: adminUser._id.toString(),
            actorRole: UserRole.SUPER_ADMIN,
            offlineRefundDetails: {
              alreadyPaid: true,
              mode: 'BANK_TRANSFER',
              referenceId: `NEFT${suffix}7777`,
            },
          }),
        (err: any) => err?.statusCode === 409
      );
    }

    // 8. adminCancelOrderItems passes offlineRefundDetails (PENDING & PROCESSED)
    {
      const { res, out } = mockRes();
      const utr3 = `UTR${suffix}888888`;
      await adminCreateOrderOnBehalf(
        {
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          body: {
            customer: { name: 'H4 Customer', phone: `9811${suffix}` },
            shippingAddress: {
              fullName: 'H4 Customer',
              phone: `9811${suffix}`,
              addressLine1: '101 Civil Lines',
              city: 'Raebareli',
              state: 'Uttar Pradesh',
              postalCode: '229001',
            },
            items: [{ productId: productId.toString(), variantId: variantId.toString(), quantity: 2 }],
            paymentMode: 'PAID_UPI',
            paymentReference: utr3,
          },
        } as any,
        res
      );
      assert.equal(out.statusCode, 201);
      const partialOrderId = new mongoose.Types.ObjectId(out.body.data._id);
      createdOrderIds.push(partialOrderId);
      const itemId = out.body.data.items[0]._id;

      const cancelRes = mockRes();
      await adminCancelOrderItems(
        {
          params: { id: partialOrderId.toString() },
          user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
          headers: {},
          body: {
            items: [{ itemId, quantity: 1 }],
            reason: 'Customer reduced qty',
            offlineRefundDetails: {
              alreadyPaid: false,
            },
          },
        } as any,
        cancelRes.res
      );
      assert.equal(cancelRes.out.statusCode, 200);
      assert.equal(cancelRes.out.body.refund?.status, 'PENDING');
      assert.equal(cancelRes.out.body.refund?.refundMode, 'OFFLINE_MANUAL');
    }

    // 9. RAZORPAY_MANUAL routes to Razorpay gateway path (throws 400 if razorpayPaymentId missing, never OFFLINE_MANUAL)
    {
      const rzpManualOrder = await new Order({
        orderNumber: `SF-H4-RZP-${suffix}`,
        userId: customerUser._id,
        items: [
          {
            productId,
            variantId,
            productName: `H4 Nehru ${suffix}`,
            sku: `SKU-H4-RZP-${suffix}`,
            selectedSize: 'M',
            selectedColor: 'Sage Green',
            productImage: 'https://example.com/test.jpg',
            unitPrice: 1200,
            quantity: 1,
            lineTotal: 1200,
          },
        ],
        shippingAddress: {
          fullName: 'H4 Customer',
          phone: `9811${suffix}`,
          addressLine1: '101 Civil Lines',
          city: 'Raebareli',
          state: 'Uttar Pradesh',
          postalCode: '229001',
          country: 'India',
        },
        subtotal: 1200,
        discount: 0,
        shipping: 0,
        total: 1200,
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        paymentMethod: 'RAZORPAY_MANUAL',
        trackingTokenHash: `h4rzp_${suffix}`,
        trackingTokenExpiresAt: new Date(Date.now() + 86400000),
      }).save();
      createdOrderIds.push(rzpManualOrder._id);

      await Payment.create({
        orderId: rzpManualOrder._id,
        userId: customerUser._id,
        amount: 1200,
        currency: 'INR',
        status: 'CAPTURED',
        provider: 'RAZORPAY_MANUAL',
        isOffline: false,
        manualPaymentMode: 'RAZORPAY_MANUAL',
        manualReferenceId: `RZP_MAN_${suffix}`,
        // intentionally omit razorpayPaymentId to verify gateway path (400) instead of OFFLINE_MANUAL fallback
      });

      await assert.rejects(
        () =>
          createInternalRefund({
            orderId: rzpManualOrder._id.toString(),
            amount: 1200,
            reason: 'RAZORPAY_MANUAL gateway check',
            actorId: adminUser._id.toString(),
            actorRole: UserRole.SUPER_ADMIN,
          }),
        (err: any) => err?.statusCode === 400 && /Valid Razorpay Payment ID not found/i.test(err?.message || '')
      );
    }
  } finally {
    await Refund.deleteMany({ orderId: { $in: createdOrderIds } });
    await Payment.deleteMany({ orderId: { $in: createdOrderIds } });
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
    await mongoose.connection.collection('products').deleteOne({ _id: new mongoose.Types.ObjectId(productId) });
  }
});

test('H4-race-11000: uniq_offline_manual_refund_ref index rejects direct duplicate insert (11000) and concurrent settles with same UTR (409)', async () => {
  await connectSafeTestDb();
  await Refund.collection.createIndex(
    { manualReferenceId: 1 },
    {
      unique: true,
      name: 'uniq_offline_manual_refund_ref',
      partialFilterExpression: {
        refundMode: 'OFFLINE_MANUAL',
        manualReferenceId: { $exists: true, $type: 'string' },
      },
    }
  );

  const suffix = `R1_${Date.now().toString().slice(-6)}`;
  const adminUser = await User.create({
    name: 'H4 Race Admin',
    email: `h4-race-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });
  const customerUser = await User.create({
    name: 'H4 Race Customer',
    email: `h4-race-cust-${suffix}@test.local`,
    phone: `9833${Date.now().toString().slice(-6)}`,
    role: UserRole.CUSTOMER,
  });

  const order1Id = new mongoose.Types.ObjectId();
  const order2Id = new mongoose.Types.ObjectId();
  const payment1Id = new mongoose.Types.ObjectId();
  const payment2Id = new mongoose.Types.ObjectId();
  const sharedRaceRef = `RACEUTR_${suffix}`;

  try {
    // 1. Direct insert bypassing assertDistinctOfflineRefundReference proves MongoDB partial unique index fires 11000
    await new Refund({
      orderId: order1Id,
      paymentId: payment1Id,
      userId: customerUser._id,
      amount: 500,
      currency: 'INR',
      status: 'PROCESSED',
      reason: 'Race index test 1',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      manualReferenceId: sharedRaceRef,
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    await assert.rejects(
      () =>
        new Refund({
          orderId: order2Id,
          paymentId: payment2Id,
          userId: customerUser._id,
          amount: 500,
          currency: 'INR',
          status: 'PROCESSED',
          reason: 'Race index test 2 (bypass findOne)',
          refundMode: 'OFFLINE_MANUAL',
          manualPaymentMode: 'UPI',
          manualReferenceId: sharedRaceRef,
          initiatedBy: adminUser._id,
          initiatedByRole: UserRole.SUPER_ADMIN,
        }).save(),
      (err: any) => err?.code === 11000
    );

    // 2. Duplicate-UTR concurrent race test (Option a): two concurrent settles on different PENDING refunds
    // with the SAME UTR. The loser may fail at either assertDistinctOfflineRefundReference's findOne (409)
    // or the 11000 partial unique index (409) — the guarantee proven is the 1-winner / 1-loser 409 outcome.
    // (Part 1 above proves the 11000 index directly; H4-race-settle below proves the atomic PENDING claim with different UTRs.)
    const oA = await new Order({
      orderNumber: `SF-RACE-A-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Race Item A',
          sku: `SKU-RA-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/a.jpg',
          unitPrice: 700,
          quantity: 1,
          lineTotal: 700,
        },
      ],
      shippingAddress: {
        fullName: 'Race Customer',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 700,
      discount: 0,
      shipping: 0,
      total: 700,
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `ra_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();

    const oB = await new Order({
      orderNumber: `SF-RACE-B-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Race Item B',
          sku: `SKU-RB-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/b.jpg',
          unitPrice: 700,
          quantity: 1,
          lineTotal: 700,
        },
      ],
      shippingAddress: {
        fullName: 'Race Customer',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 700,
      discount: 0,
      shipping: 0,
      total: 700,
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `rb_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();

    const pA = await Payment.create({
      orderId: oA._id,
      userId: customerUser._id,
      amount: 700,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYA_${suffix}`,
      pendingRefundAmount: 700,
    });

    const pB = await Payment.create({
      orderId: oB._id,
      userId: customerUser._id,
      amount: 700,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYB_${suffix}`,
      pendingRefundAmount: 700,
    });

    const rA = await new Refund({
      orderId: oA._id,
      paymentId: pA._id,
      userId: customerUser._id,
      amount: 700,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Concurrent UTR race A',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    const rB = await new Refund({
      orderId: oB._id,
      paymentId: pB._id,
      userId: customerUser._id,
      amount: 700,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Concurrent UTR race B',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    const concurrentRef = `CONCUTR_${suffix}`;
    const results = await Promise.allSettled([
      settleOfflineRefund({
        orderId: oA._id.toString(),
        refundId: rA._id.toString(),
        paymentMode: 'UPI',
        referenceId: concurrentRef,
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      }),
      settleOfflineRefund({
        orderId: oB._id.toString(),
        refundId: rB._id.toString(),
        paymentMode: 'UPI',
        referenceId: concurrentRef,
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent settle with same UTR should succeed');
    assert.equal(rejected.length, 1, 'Exactly one concurrent settle with same UTR should fail');
    assert.equal(rejected[0].reason?.statusCode, 409);

    await Refund.deleteMany({ orderId: { $in: [oA._id, oB._id] } });
    await Payment.deleteMany({ orderId: { $in: [oA._id, oB._id] } });
    await Order.deleteMany({ _id: { $in: [oA._id, oB._id] } });
  } finally {
    await Refund.deleteMany({ orderId: { $in: [order1Id, order2Id] } });
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
  }
});

test('H4-race-settle: concurrent settleOfflineRefund on the same PENDING refund allows only 1 winner and adjusts Payment once', async () => {
  await connectSafeTestDb();

  const suffix = `R2_${Date.now().toString().slice(-6)}`;
  const adminUser = await User.create({
    name: 'H4 Settle Race Admin',
    email: `h4-settle-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });
  const customerUser = await User.create({
    name: 'H4 Settle Race Cust',
    email: `h4-settle-cust-${suffix}@test.local`,
    phone: `9844${Date.now().toString().slice(-6)}`,
    role: UserRole.CUSTOMER,
  });

  let orderId!: mongoose.Types.ObjectId;
  try {
    const order = await new Order({
      orderNumber: `SF-SRACE-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Settle Race Item',
          sku: `SKU-SR-${suffix}`,
          selectedSize: 'L',
          selectedColor: 'Sand Beige',
          productImage: 'https://example.com/sr.jpg',
          unitPrice: 1200,
          quantity: 1,
          lineTotal: 1200,
        },
      ],
      shippingAddress: {
        fullName: 'Settle Race Cust',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 1200,
      discount: 0,
      shipping: 0,
      total: 1200,
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `sr_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    orderId = order._id;

    const payment = await Payment.create({
      orderId: order._id,
      userId: customerUser._id,
      amount: 1200,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYSR_${suffix}`,
      pendingRefundAmount: 1200,
    });

    const pendingRefund = await new Refund({
      orderId: order._id,
      paymentId: payment._id,
      userId: customerUser._id,
      amount: 1200,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Double settle race check',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    const results = await Promise.allSettled([
      settleOfflineRefund({
        orderId: order._id.toString(),
        refundId: pendingRefund._id.toString(),
        paymentMode: 'UPI',
        referenceId: `REFSR_A_${suffix}`,
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      }),
      settleOfflineRefund({
        orderId: order._id.toString(),
        refundId: pendingRefund._id.toString(),
        paymentMode: 'BANK_TRANSFER',
        referenceId: `REFSR_B_${suffix}`,
        actorId: adminUser._id.toString(),
        actorRole: UserRole.SUPER_ADMIN,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Only one concurrent settle of the same refund should succeed');
    assert.equal(rejected.length, 1, 'Second concurrent settle must fail');
    assert.equal(rejected[0].reason?.statusCode, 409);

    const updatedPayment = await Payment.findById(payment._id).lean();
    assert.equal(updatedPayment?.refundedAmount, 1200, 'refundedAmount must be incremented only once');
    assert.equal(updatedPayment?.pendingRefundAmount, 0, 'pendingRefundAmount must be decremented only once');

    const updatedOrder = await Order.findById(order._id).lean();
    assert.equal(updatedOrder?.paymentStatus, 'REFUNDED');
  } finally {
    if (orderId) {
      await Refund.deleteMany({ orderId });
      await Payment.deleteMany({ orderId });
      await Order.deleteOne({ _id: orderId });
    }
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
  }
});

test('H4-settle-atomicity: failure after Refund claim rolls back cleanly leaving PENDING refund and untouched Payment/Order', async () => {
  await connectSafeTestDb();

  const suffix = `A1_${Date.now().toString().slice(-6)}`;
  const adminUser = await User.create({
    name: 'H4 Atomicity Admin',
    email: `h4-atom-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });
  const customerUser = await User.create({
    name: 'H4 Atomicity Cust',
    email: `h4-atom-cust-${suffix}@test.local`,
    phone: `9855${Date.now().toString().slice(-6)}`,
    role: UserRole.CUSTOMER,
  });

  let orderId!: mongoose.Types.ObjectId;
  const origPaymentFindOneAndUpdate = Payment.findOneAndUpdate.bind(Payment);
  const origOrderUpdateOne = Order.updateOne.bind(Order);

  try {
    const order = await new Order({
      orderNumber: `SF-ATOM-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Atomicity Item',
          sku: `SKU-AT-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/at.jpg',
          unitPrice: 1200,
          quantity: 1,
          lineTotal: 1200,
        },
      ],
      shippingAddress: {
        fullName: 'Atomicity Cust',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 1200,
      discount: 0,
      shipping: 0,
      total: 1200,
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `at_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    orderId = order._id;

    const payment = await Payment.create({
      orderId: order._id,
      userId: customerUser._id,
      amount: 1200,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYAT_${suffix}`,
      pendingRefundAmount: 1200,
      refundedAmount: 0,
    });

    const pendingRefund = await new Refund({
      orderId: order._id,
      paymentId: payment._id,
      userId: customerUser._id,
      amount: 1200,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Atomicity failure check',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    // Force Payment.findOneAndUpdate to throw AFTER Refund.findOneAndUpdate claims the refund
    (Payment as any).findOneAndUpdate = async () => {
      throw new Error('Simulated Payment update crash');
    };

    await assert.rejects(
      () =>
        settleOfflineRefund({
          orderId: order._id.toString(),
          refundId: pendingRefund._id.toString(),
          paymentMode: 'BANK_TRANSFER',
          referenceId: `REFAT_${suffix}`,
          actorId: adminUser._id.toString(),
          actorRole: UserRole.SUPER_ADMIN,
        }),
      (err: any) => /Simulated Payment update crash/.test(err?.message || '')
    );

    const afterRefund = await Refund.findById(pendingRefund._id).lean();
    assert.equal(afterRefund?.status, 'PENDING', 'Refund status must roll back to PENDING');
    assert.equal((afterRefund as any)?.manualReferenceId, undefined, 'manualReferenceId must be unset on rollback');
    assert.equal(afterRefund?.processedAt, undefined, 'processedAt must be unset on rollback');

    const afterPayment = await Payment.findById(payment._id).lean();
    assert.equal(afterPayment?.pendingRefundAmount, 1200, 'pendingRefundAmount must remain untouched');
    assert.equal(afterPayment?.refundedAmount, 0, 'refundedAmount must remain untouched');
    assert.equal(afterPayment?.status, 'CAPTURED', 'Payment status must remain CAPTURED');

    const afterOrder = await Order.findById(order._id).lean();
    assert.equal(afterOrder?.paymentStatus, 'PAID', 'Order paymentStatus must remain PAID');

    // Case 2: Restore Payment.findOneAndUpdate, force Order.updateOne to throw AFTER Payment already moved
    (Payment as any).findOneAndUpdate = origPaymentFindOneAndUpdate;
    let orderCrashInjected = false;
    (Order as any).updateOne = async (...args: any[]) => {
      if (!orderCrashInjected) {
        orderCrashInjected = true;
        throw new Error('Simulated Order update crash');
      }
      return origOrderUpdateOne(...(args as [any, any, any]));
    };

    await assert.rejects(
      () =>
        settleOfflineRefund({
          orderId: order._id.toString(),
          refundId: pendingRefund._id.toString(),
          paymentMode: 'BANK_TRANSFER',
          referenceId: `REFAT2_${suffix}`,
          actorId: adminUser._id.toString(),
          actorRole: UserRole.SUPER_ADMIN,
        }),
      (err: any) => /Simulated Order update crash/.test(err?.message || '')
    );

    const afterRefund2 = await Refund.findById(pendingRefund._id).lean();
    assert.equal(afterRefund2?.status, 'PENDING', 'Refund status must roll back to PENDING after Order failure');
    assert.equal((afterRefund2 as any)?.manualReferenceId, undefined, 'manualReferenceId must be unset on rollback');

    const afterPayment2 = await Payment.findById(payment._id).lean();
    assert.equal(afterPayment2?.pendingRefundAmount, 1200, 'pendingRefundAmount must roll back to 1200');
    assert.equal(afterPayment2?.refundedAmount, 0, 'refundedAmount must roll back to 0');
    assert.equal(afterPayment2?.status, 'CAPTURED', 'Payment status must roll back to CAPTURED');

    const afterOrder2 = await Order.findById(order._id).lean();
    assert.equal(afterOrder2?.paymentStatus, 'PAID', 'Order paymentStatus must remain PAID');

    // Case 3: Retry after rollback succeeds and moves Payment exactly once
    (Order as any).updateOne = origOrderUpdateOne;
    const settled = await settleOfflineRefund({
      orderId: order._id.toString(),
      refundId: pendingRefund._id.toString(),
      paymentMode: 'BANK_TRANSFER',
      referenceId: `REFAT3_${suffix}`,
      actorId: adminUser._id.toString(),
      actorRole: UserRole.SUPER_ADMIN,
    });
    assert.equal(settled.status, 'PROCESSED');
    const finalPayment = await Payment.findById(payment._id).lean();
    assert.equal(finalPayment?.pendingRefundAmount, 0);
    assert.equal(finalPayment?.refundedAmount, 1200);
    assert.equal(finalPayment?.status, 'REFUNDED');
  } finally {
    (Payment as any).findOneAndUpdate = origPaymentFindOneAndUpdate;
    (Order as any).updateOne = origOrderUpdateOne;
    if (orderId) {
      await Refund.deleteMany({ orderId });
      await Payment.deleteMany({ orderId });
      await Order.deleteOne({ _id: orderId });
    }
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
  }
});

test('H4-init-index: db.ts Refund.init() startup path exposes uniq_offline_manual_refund_ref with expected partial filter', async () => {
  await connectSafeTestDb();

  // Exercise the same Refund.init() call db.ts runs at startup
  try {
    await Refund.init();
  } catch (err: any) {
    // If an unrelated legacy index (e.g. uniq_return_attempt) in the shared test DB fails on stale data,
    // fail if the error is on uniq_offline_manual_refund_ref itself.
    if (/uniq_offline_manual_refund_ref/i.test(err?.message || '')) {
      throw err;
    }
  }

  const indexes = await Refund.collection.indexes();
  const idx = indexes.find((i: any) => i.name === 'uniq_offline_manual_refund_ref');
  assert.ok(idx, 'uniq_offline_manual_refund_ref index must exist on refunds collection');
  assert.equal(idx.unique, true);
  assert.deepEqual(idx.key, { manualReferenceId: 1 });
  assert.deepEqual(idx.partialFilterExpression, {
    refundMode: 'OFFLINE_MANUAL',
    manualReferenceId: { $exists: true, $type: 'string' },
  });
});

test('H4-reconcile-offline: recoverPendingRefunds & reconcileOfflineManualRefunds repair forward and reverse standalone crash drift', async () => {
  await connectSafeTestDb();

  const suffix = `REC_${Date.now().toString().slice(-6)}`;
  const adminUser = await User.create({
    name: 'H4 Rec Admin',
    email: `h4-rec-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });
  const customerUser = await User.create({
    name: 'H4 Rec Cust',
    email: `h4-rec-cust-${suffix}@test.local`,
    phone: `9866${Date.now().toString().slice(-6)}`,
    role: UserRole.CUSTOMER,
  });

  const orderIds: mongoose.Types.ObjectId[] = [];
  const returnIds: mongoose.Types.ObjectId[] = [];

  try {
    // 1. Forward drift: Refund is PROCESSED, ReturnRequest/Payment/Order are still stale -> recoverPendingRefunds repairs all
    const o1 = await new Order({
      orderNumber: `SF-REC1-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Rec Item 1',
          sku: `SKU-REC1-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/r1.jpg',
          unitPrice: 900,
          quantity: 1,
          lineTotal: 900,
        },
      ],
      shippingAddress: {
        fullName: 'Rec Cust',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 900,
      discount: 0,
      shipping: 0,
      total: 900,
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `rec1_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    orderIds.push(o1._id);

    const p1 = await Payment.create({
      orderId: o1._id,
      userId: customerUser._id,
      amount: 900,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYREC1_${suffix}`,
      pendingRefundAmount: 900,
      refundedAmount: 0,
    });

    const ret1 = await new ReturnRequest({
      orderId: o1._id,
      userId: customerUser._id,
      requestType: 'RETURN',
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Rec Item 1',
          sku: `SKU-REC1-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          quantity: 1,
          unitPrice: 900,
          reason: 'WRONG_SIZE',
        },
      ],
      status: 'APPROVED',
      refundStatus: 'PENDING',
      refundAmount: 900,
    }).save();
    returnIds.push(ret1._id);

    await new Refund({
      orderId: o1._id,
      paymentId: p1._id,
      userId: customerUser._id,
      returnId: ret1._id,
      amount: 900,
      currency: 'INR',
      status: 'PROCESSED',
      reason: 'Forward drift',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      manualReferenceId: `REFREC1_${suffix}`,
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
      processedAt: new Date(),
    }).save();

    await reconcileIncompleteRefundOperations({
      executionMode: 'ADMINISTRATIVE',
      allowUnfencedAdmin: true,
    });

    const fixedP1 = await Payment.findById(p1._id).lean();
    assert.equal(fixedP1?.refundedAmount, 900);
    assert.equal(fixedP1?.pendingRefundAmount, 0);
    assert.equal(fixedP1?.status, 'REFUNDED');

    const fixedO1 = await Order.findById(o1._id).lean();
    assert.equal(fixedO1?.paymentStatus, 'REFUNDED');

    const fixedRet1 = await ReturnRequest.findById(ret1._id).lean();
    assert.equal(fixedRet1?.refundStatus, 'PROCESSED');

    // 2. Reverse drift: Refund is PENDING, Payment/Order drifted to REFUNDED -> reconcileOfflineManualRefunds repairs back
    const o2 = await new Order({
      orderNumber: `SF-REC2-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Rec Item 2',
          sku: `SKU-REC2-${suffix}`,
          selectedSize: 'L',
          selectedColor: 'Sand Beige',
          productImage: 'https://example.com/r2.jpg',
          unitPrice: 900,
          quantity: 1,
          lineTotal: 900,
        },
      ],
      shippingAddress: {
        fullName: 'Rec Cust',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 900,
      discount: 0,
      shipping: 0,
      total: 900,
      status: 'CANCELLED',
      paymentStatus: 'REFUNDED',
      paymentMethod: 'UPI',
      trackingTokenHash: `rec2_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    orderIds.push(o2._id);

    const p2 = await Payment.create({
      orderId: o2._id,
      userId: customerUser._id,
      amount: 900,
      currency: 'INR',
      status: 'REFUNDED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYREC2_${suffix}`,
      pendingRefundAmount: 0,
      refundedAmount: 900,
    });

    const ret2 = await new ReturnRequest({
      orderId: o2._id,
      userId: customerUser._id,
      requestType: 'RETURN',
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          quantity: 1,
          reason: 'WRONG_SIZE',
        },
      ],
      status: 'APPROVED',
      refundStatus: 'PROCESSED',
      refundAmount: 900,
    }).save();
    returnIds.push(ret2._id);

    const r2 = await new Refund({
      orderId: o2._id,
      paymentId: p2._id,
      userId: customerUser._id,
      returnId: ret2._id,
      amount: 900,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Reverse drift',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    await ReturnRequest.updateOne({ _id: ret2._id }, { $set: { refundId: r2._id } });

    // Guard case: ReturnRequest is PROCESSED for a different (still PROCESSED) refund — must NOT be reverted
    const otherProcessedRefund = await new Refund({
      orderId: o1._id,
      paymentId: p1._id,
      userId: customerUser._id,
      amount: 100,
      currency: 'INR',
      status: 'PROCESSED',
      reason: 'Other processed refund',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      manualReferenceId: `OTHER_${suffix}`,
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
      processedAt: new Date(),
    }).save();

    const ret3 = await new ReturnRequest({
      orderId: o2._id,
      userId: customerUser._id,
      requestType: 'RETURN',
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          quantity: 1,
          reason: 'WRONG_SIZE',
        },
      ],
      status: 'APPROVED',
      refundStatus: 'PROCESSED',
      refundId: otherProcessedRefund._id,
      refundAmount: 100,
    }).save();
    returnIds.push(ret3._id);

    await new Refund({
      orderId: o2._id,
      paymentId: p2._id,
      userId: customerUser._id,
      returnId: ret3._id,
      amount: 0,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Mismatched pending refund pointing at ret3',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    await reconcileOfflineManualRefunds();

    const fixedP2 = await Payment.findById(p2._id).lean();
    assert.equal(fixedP2?.refundedAmount, 0);
    assert.equal(fixedP2?.pendingRefundAmount, 900);
    assert.equal(fixedP2?.status, 'CAPTURED');

    const fixedO2 = await Order.findById(o2._id).lean();
    assert.equal(fixedO2?.paymentStatus, 'PAID');

    const fixedRet2 = await ReturnRequest.findById(ret2._id).lean();
    assert.equal(fixedRet2?.refundStatus, 'PENDING', 'Reverse drift must revert linked ReturnRequest to PENDING');
    assert.equal(fixedRet2?.refundId, undefined, 'Reverse drift must clear refundId on reverted ReturnRequest');

    const untouchedRet3 = await ReturnRequest.findById(ret3._id).lean();
    assert.equal(untouchedRet3?.refundStatus, 'PROCESSED', 'ReturnRequest owned by another PROCESSED refund must stay PROCESSED');
    assert.equal(
      untouchedRet3?.refundId?.toString(),
      otherProcessedRefund._id.toString(),
      'ReturnRequest owned by another PROCESSED refund must keep its refundId'
    );
  } finally {
    if (returnIds.length > 0) {
      await ReturnRequest.deleteMany({ _id: { $in: returnIds } });
    }
    if (orderIds.length > 0) {
      await Refund.deleteMany({ orderId: { $in: orderIds } });
      await Payment.deleteMany({ orderId: { $in: orderIds } });
      await Order.deleteMany({ _id: { $in: orderIds } });
    }
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
  }
});

test('H4-coordinator-isolation: failure in an earlier coordinator section does not skip reconcileOfflineManualRefunds', async () => {
  await connectSafeTestDb();

  const suffix = `ISO_${Date.now().toString().slice(-6)}`;
  const adminUser = await User.create({
    name: 'H4 Iso Admin',
    email: `h4-iso-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });
  const customerUser = await User.create({
    name: 'H4 Iso Cust',
    email: `h4-iso-cust-${suffix}@test.local`,
    phone: `9877${Date.now().toString().slice(-6)}`,
    role: UserRole.CUSTOMER,
  });

  let orderId!: mongoose.Types.ObjectId;
  const origReturnFind = ReturnRequest.find.bind(ReturnRequest);

  try {
    const order = await new Order({
      orderNumber: `SF-ISO-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Iso Item',
          sku: `SKU-ISO-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/iso.jpg',
          unitPrice: 500,
          quantity: 1,
          lineTotal: 500,
        },
      ],
      shippingAddress: {
        fullName: 'Iso Cust',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      total: 500,
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `iso_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    orderId = order._id;

    const payment = await Payment.create({
      orderId: order._id,
      userId: customerUser._id,
      amount: 500,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYISO_${suffix}`,
      pendingRefundAmount: 500,
      refundedAmount: 0,
    });

    await new Refund({
      orderId: order._id,
      paymentId: payment._id,
      userId: customerUser._id,
      amount: 500,
      currency: 'INR',
      status: 'PROCESSED',
      reason: 'Iso drift',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      manualReferenceId: `REFISO_${suffix}`,
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
      processedAt: new Date(),
    }).save();

    // Force Section 1 (orphanReturnRequests) to throw
    (ReturnRequest as any).find = () => {
      throw new Error('Simulated section 1 failure');
    };

    const res = await reconcileIncompleteRefundOperations({
      executionMode: 'ADMINISTRATIVE',
      allowUnfencedAdmin: true,
    });
    assert.ok(res.recoveredCount >= 1, 'Offline reconcile must still run and repair drift');

    const fixedPayment = await Payment.findById(payment._id).lean();
    assert.equal(fixedPayment?.refundedAmount, 500);
    assert.equal(fixedPayment?.pendingRefundAmount, 0);
    assert.equal(fixedPayment?.status, 'REFUNDED');
  } finally {
    (ReturnRequest as any).find = origReturnFind;
    if (orderId) {
      await Refund.deleteMany({ orderId });
      await Payment.deleteMany({ orderId });
      await Order.deleteOne({ _id: orderId });
    }
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
  }
});

test('H4-rollback-interleave: standalone rollback recomputes live Payment totals when another refund interleaves', async () => {
  await connectSafeTestDb();

  const suffix = `INT_${Date.now().toString().slice(-6)}`;
  const adminUser = await User.create({
    name: 'H4 Int Admin',
    email: `h4-int-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });
  const customerUser = await User.create({
    name: 'H4 Int Cust',
    email: `h4-int-cust-${suffix}@test.local`,
    phone: `9888${Date.now().toString().slice(-6)}`,
    role: UserRole.CUSTOMER,
  });

  let orderId!: mongoose.Types.ObjectId;
  const origAuditCreate = AuditLog.create.bind(AuditLog);

  try {
    const order = await new Order({
      orderNumber: `SF-INT-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Int Item',
          sku: `SKU-INT-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/int.jpg',
          unitPrice: 1000,
          quantity: 1,
          lineTotal: 1000,
        },
      ],
      shippingAddress: {
        fullName: 'Int Cust',
        phone: '9811111111',
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      total: 1000,
      status: 'CANCELLED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `int_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    orderId = order._id;

    const payment = await Payment.create({
      orderId: order._id,
      userId: customerUser._id,
      amount: 1000,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `PAYINT_${suffix}`,
      pendingRefundAmount: 1000,
      refundedAmount: 0,
    });

    const r1 = await new Refund({
      orderId: order._id,
      paymentId: payment._id,
      userId: customerUser._id,
      amount: 600,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Interleave R1',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    const r2 = await new Refund({
      orderId: order._id,
      paymentId: payment._id,
      userId: customerUser._id,
      amount: 400,
      currency: 'INR',
      status: 'PENDING',
      reason: 'Interleave R2',
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'UPI',
      initiatedBy: adminUser._id,
      initiatedByRole: UserRole.SUPER_ADMIN,
    }).save();

    // Simulate R2 completing concurrently right before R1's AuditLog.create throws
    let injected = false;
    (AuditLog as any).create = async (...args: any[]) => {
      if (!injected) {
        injected = true;
        await Refund.updateOne(
          { _id: r2._id },
          { $set: { status: 'PROCESSED', manualReferenceId: `REFINT2_${suffix}`, processedAt: new Date() } }
        );
        await Payment.updateOne(
          { _id: payment._id },
          { $set: { refundedAmount: 1000, pendingRefundAmount: 0, status: 'REFUNDED' } }
        );
        throw new Error('Simulated AuditLog crash after R2 interleaved');
      }
      return origAuditCreate(...(args as [any, any]));
    };

    await assert.rejects(
      () =>
        settleOfflineRefund({
          orderId: order._id.toString(),
          refundId: r1._id.toString(),
          paymentMode: 'UPI',
          referenceId: `REFINT1_${suffix}`,
          actorId: adminUser._id.toString(),
          actorRole: UserRole.SUPER_ADMIN,
        }),
      (err: any) => /Simulated AuditLog crash/.test(err?.message || '')
    );

    const afterR1 = await Refund.findById(r1._id).lean();
    assert.equal(afterR1?.status, 'PENDING');

    const afterR2 = await Refund.findById(r2._id).lean();
    assert.equal(afterR2?.status, 'PROCESSED');

    const afterPay = await Payment.findById(payment._id).lean();
    assert.equal(afterPay?.refundedAmount, 400, 'Live recompute must preserve R2 settled 400');
    assert.equal(afterPay?.pendingRefundAmount, 600, 'Live recompute must preserve R1 pending 600');
    assert.equal(afterPay?.status, 'CAPTURED');
  } finally {
    (AuditLog as any).create = origAuditCreate;
    if (orderId) {
      await Refund.deleteMany({ orderId });
      await Payment.deleteMany({ orderId });
      await Order.deleteOne({ _id: orderId });
    }
    await User.deleteMany({ _id: { $in: [adminUser._id, customerUser._id] } });
  }
});

test.after(async () => {
  await mongoose.disconnect();
});
