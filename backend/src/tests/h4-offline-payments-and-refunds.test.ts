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
import { adminCreateOrderOnBehalf, markOrderManuallyPaid, adminCancelOrderItems } from '../controllers/adminController';
import { createInternalRefund, settleOfflineRefund } from '../services/payment/refundService';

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

      // 7. Duplicate refund UTR across offline refunds is rejected with 409
      await assert.rejects(
        () =>
          createInternalRefund({
            orderId: paidOrderId.toString(),
            amount: 100,
            reason: 'Duplicate UTR attempt',
            actorId: adminUser._id.toString(),
            actorRole: UserRole.SUPER_ADMIN,
            offlineRefundDetails: {
              alreadyPaid: true,
              mode: 'BANK_TRANSFER',
              referenceId: `NEFT${suffix}7777`,
            },
          }),
        (err: any) => err?.statusCode === 409 || err?.statusCode === 400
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
    await mongoose.disconnect();
  }
});
