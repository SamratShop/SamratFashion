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
import { Order } from '../models/Order';
import {
  buildAssistedOrderItems,
  adminCreateOrderOnBehalf,
  adminPreviewOrderCoupon,
} from '../controllers/adminController';
import { validateAndCalculateCouponDiscount } from '../utils/couponEngine';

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

test('H2+H3: couponEngine throws instead of returning NaN, and assisted orders save with productImage + lineTotal + finite coupon', async () => {
  await connectSafeTestDb();

  const suffix = Date.now().toString().slice(-6);
  const adminUser = await User.create({
    name: 'Test Super Admin',
    email: `h23-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });

  const { productId, variantIds } = await createTestProduct({
    name: `Assisted Nehru ${suffix}`,
    basePrice: 1000,
    variants: [
      { size: 'M', color: 'Sage Green', stock: 20, additionalPrice: 0, isAvailable: true },
    ],
  });
  const variantId = variantIds[0];

  const coupon = await new Coupon({
    code: `ASSIST20_${suffix}`,
    description: '20% off',
    discountType: DiscountType.PERCENTAGE,
    discountValue: 20,
    minOrderValue: 500,
    status: CouponStatus.ACTIVE,
    startsAt: new Date(Date.now() - 3600_000),
    expiresAt: new Date(Date.now() + 86400_000),
    usageLimit: 10,
    perUserLimit: 5,
    createdBy: adminUser._id,
  }).save();

  // 1. couponEngine must throw on missing/NaN lineTotal instead of returning NaN
  await assert.rejects(
    () =>
      validateAndCalculateCouponDiscount(coupon.code, adminUser._id.toString(), [
        { productId, quantity: 1, totalPrice: 1000 } as any,
      ]),
    /Invalid item lineTotal/
  );

  // 2. buildAssistedOrderItems produces customer-checkout shape
  const built = await buildAssistedOrderItems([
    { productId, variantId, quantity: 1 },
  ]);
  assert.strictEqual(built.orderItems.length, 1);
  assert.ok(built.orderItems[0].productImage);
  assert.strictEqual(built.orderItems[0].lineTotal, 1000);
  assert.ok(built.orderItems[0].pricingSnapshot);
  assert.strictEqual(built.couponEligibleItems[0].productId._id.toString(), productId);

  // 3. adminPreviewOrderCoupon returns finite discount
  const previewMock = mockRes();
  await adminPreviewOrderCoupon(
    {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        couponCode: coupon.code,
        items: [{ productId, variantId, quantity: 1 }],
      },
    } as any,
    previewMock.res
  );
  assert.strictEqual(previewMock.out.statusCode, 200);
  assert.strictEqual(previewMock.out.body.data.discountAmount, 200);

  // 4. adminCreateOrderOnBehalf saves Order with productImage, lineTotal, and finite coupon discount
  const createMock = mockRes();
  await adminCreateOrderOnBehalf(
    {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        customer: { name: 'Ritesh Customer', phone: `9876${suffix}` },
        shippingAddress: {
          fullName: 'Ritesh Customer',
          phone: `9876${suffix}`,
          addressLine1: 'Jagatpur',
          city: 'Raebareli',
          state: 'Uttar Pradesh',
          postalCode: '229402',
        },
        items: [{ productId, variantId, quantity: 1 }],
        paymentMode: 'PENDING',
        couponCode: coupon.code,
      },
    } as any,
    createMock.res
  );

  assert.strictEqual(createMock.out.statusCode, 201);
  const saved = await Order.findById(createMock.out.body.data._id).lean();
  assert.ok(saved);
  assert.strictEqual(saved!.discount, 200);
  assert.strictEqual(saved!.couponCode, coupon.code);
  assert.ok(Number.isFinite(saved!.total));
  assert.strictEqual(saved!.items[0].lineTotal, 1000);
  assert.ok(saved!.items[0].productImage);

  await mongoose.disconnect();
});
