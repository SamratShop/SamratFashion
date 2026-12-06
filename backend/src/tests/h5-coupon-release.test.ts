process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config({ path: '../.env' });
dotenv.config();

import { connectSafeTestDb, createTestProduct } from './testHelpers';
import { User, UserRole } from '../models/User';
import { Coupon, CouponStatus, DiscountType } from '../models/Coupon';
import { CouponUsage, CouponUsageStatus } from '../models/CouponUsage';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { Refund } from '../models/Refund';
import { cancelOrderWithRefund, cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import {
  reserveCouponForOrder,
  confirmCouponReservation,
} from '../services/coupon/couponReservationService';

test('H5: PAID full cancel releases CONFIRMED coupon, and partial unpaid cancel updates/releases RESERVED coupon', async () => {
  await connectSafeTestDb();

  const suffix = Date.now().toString().slice(-6);
  const customerUser = await User.create({
    name: 'H5 Customer',
    email: `h5-cust-${suffix}@test.local`,
    phone: `9822${suffix}`,
    role: UserRole.CUSTOMER,
  });

  const { productId, variantIds } = await createTestProduct({
    name: `H5 Nehru ${suffix}`,
    basePrice: 1500,
    variants: [
      { size: 'M', color: 'Sage Green', stock: 20, additionalPrice: 0, isAvailable: true },
      { size: 'L', color: 'Sand Beige', stock: 20, additionalPrice: 0, isAvailable: true },
    ],
  });

  const coupon = await new Coupon({
    code: `H5ONCE_${suffix}`,
    description: 'Single-use coupon',
    discountType: DiscountType.FIXED,
    discountValue: 200,
    minOrderValue: 500,
    usageLimit: 5,
    perUserLimit: 1,
    status: CouponStatus.ACTIVE,
    startsAt: new Date(Date.now() - 86400000),
    expiresAt: new Date(Date.now() + 86400000),
  }).save();

  const createdOrderIds: mongoose.Types.ObjectId[] = [];

  try {
    // 1. PAID full cancel releases CONFIRMED coupon usage so user can reuse it
    const paidOrder = await new Order({
      orderNumber: `SF-H5-PAID-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId,
          variantId: variantIds[0],
          productName: `H5 Nehru ${suffix}`,
          sku: `SKU-H5-1-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/item1.jpg',
          unitPrice: 1000,
          quantity: 1,
          lineTotal: 1000,
        },
      ],
      shippingAddress: {
        fullName: 'H5 Customer',
        phone: `9822${suffix}`,
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 1000,
      discount: 200,
      shipping: 0,
      total: 800,
      couponCode: coupon.code,
      couponId: coupon._id,
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      paymentMethod: 'UPI',
      trackingTokenHash: `h5paid_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    createdOrderIds.push(paidOrder._id);

    await Payment.create({
      orderId: paidOrder._id,
      userId: customerUser._id,
      amount: 800,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'UPI',
      isOffline: true,
      manualPaymentMode: 'UPI',
      manualReferenceId: `UTRH5${suffix}1111`,
    });

    await reserveCouponForOrder({
      couponId: coupon._id,
      userId: customerUser._id,
      orderId: paidOrder._id,
      discountAmount: 200,
    });
    await confirmCouponReservation(paidOrder._id);

    await cancelOrderWithRefund({
      orderId: paidOrder._id.toString(),
      actorId: customerUser._id.toString(),
      actorRole: UserRole.CUSTOMER,
      source: 'CUSTOMER',
      reason: 'Changed mind',
    });

    const usageAfterPaidCancel = await CouponUsage.findOne({ orderId: paidOrder._id }).lean();
    assert.equal(usageAfterPaidCancel?.status, CouponUsageStatus.RELEASED, 'PAID full cancel must release CONFIRMED coupon');

    const couponAfterPaidCancel = await Coupon.findById(coupon._id).lean();
    assert.equal(couponAfterPaidCancel?.usedCount, 0, 'Coupon usedCount must decrement back to 0');

    // 2. Customer can now reuse the coupon on an unpaid order, then partially & fully cancel it
    const unpaidOrder = await new Order({
      orderNumber: `SF-H5-UNP-${suffix}`,
      userId: customerUser._id,
      items: [
        {
          productId,
          variantId: variantIds[0],
          productName: `H5 Nehru ${suffix}`,
          sku: `SKU-H5-1-${suffix}`,
          selectedSize: 'M',
          selectedColor: 'Sage Green',
          productImage: 'https://example.com/item1.jpg',
          unitPrice: 1500,
          quantity: 1,
          lineTotal: 1500,
        },
        {
          productId,
          variantId: variantIds[1],
          productName: `H5 Nehru ${suffix}`,
          sku: `SKU-H5-2-${suffix}`,
          selectedSize: 'L',
          selectedColor: 'Sand Beige',
          productImage: 'https://example.com/item2.jpg',
          unitPrice: 1500,
          quantity: 1,
          lineTotal: 1500,
        },
      ],
      shippingAddress: {
        fullName: 'H5 Customer',
        phone: `9822${suffix}`,
        addressLine1: '101 Civil Lines',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
      },
      subtotal: 3000,
      discount: 200,
      shipping: 0,
      total: 2800,
      couponCode: coupon.code,
      couponId: coupon._id,
      status: 'PENDING',
      paymentStatus: 'PENDING',
      paymentMethod: 'RAZORPAY',
      trackingTokenHash: `h5unp_${suffix}`,
      trackingTokenExpiresAt: new Date(Date.now() + 86400000),
    }).save();
    createdOrderIds.push(unpaidOrder._id);

    await reserveCouponForOrder({
      couponId: coupon._id,
      userId: customerUser._id,
      orderId: unpaidOrder._id,
      discountAmount: 200,
    });

    // Partial cancel 1 of 2 items -> discount becomes 100, CouponUsage.discountAmount syncs to 100
    const firstItemId = unpaidOrder.items[0]._id!.toString();
    const secondItemId = unpaidOrder.items[1]._id!.toString();

    await cancelOrderItemsWithRefund({
      orderId: unpaidOrder._id.toString(),
      items: [{ itemId: firstItemId, quantity: 1 }],
      actorId: customerUser._id.toString(),
      actorRole: UserRole.CUSTOMER,
      source: 'CUSTOMER',
      reason: 'Remove first item',
    });

    const usageAfterPartial = await CouponUsage.findOne({ orderId: unpaidOrder._id }).lean();
    assert.equal(usageAfterPartial?.status, CouponUsageStatus.RESERVED);
    assert.equal(usageAfterPartial?.discountAmount, 100, 'Partial unpaid cancel must sync CouponUsage.discountAmount to reduced discount');

    // Cancel remaining item -> fullyCancelled -> CouponUsage becomes RELEASED
    await cancelOrderItemsWithRefund({
      orderId: unpaidOrder._id.toString(),
      items: [{ itemId: secondItemId, quantity: 1 }],
      actorId: customerUser._id.toString(),
      actorRole: UserRole.CUSTOMER,
      source: 'CUSTOMER',
      reason: 'Remove second item',
    });

    const usageAfterFullPartial = await CouponUsage.findOne({ orderId: unpaidOrder._id }).lean();
    assert.equal(usageAfterFullPartial?.status, CouponUsageStatus.RELEASED);

    const couponFinal = await Coupon.findById(coupon._id).lean();
    assert.equal(couponFinal?.reservedCount, 0);
  } finally {
    await CouponUsage.deleteMany({ orderId: { $in: createdOrderIds } });
    await Refund.deleteMany({ orderId: { $in: createdOrderIds } });
    await Payment.deleteMany({ orderId: { $in: createdOrderIds } });
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await Coupon.deleteOne({ _id: coupon._id });
    await User.deleteOne({ _id: customerUser._id });
    await mongoose.connection.collection('products').deleteOne({ _id: new mongoose.Types.ObjectId(productId) });
    await mongoose.disconnect();
  }
});
