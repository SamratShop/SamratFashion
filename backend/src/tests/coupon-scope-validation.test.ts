process.env.NODE_ENV = "test";

import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config({ path: "../.env" });
dotenv.config();

import { connectSafeTestDb, createTestProduct } from "./testHelpers";
import { User, UserRole } from "../models/User";
import { Category, CategoryStatus } from "../models/Category";
import { Coupon, DiscountType } from "../models/Coupon";
import { createCoupon, updateCoupon } from "../controllers/adminCouponController";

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

async function invokeController(
  fn: (req: any, res: any, next: (err?: any) => void) => Promise<void>,
  req: any
): Promise<{ statusCode: number; body: any; error: any }> {
  const { res, out } = mockRes();
  let capturedError: any = null;
  await fn(req, res, (err?: any) => {
    if (err) capturedError = err;
  });
  return { statusCode: out.statusCode, body: out.body, error: capturedError };
}

test("Coupon scope validation: existence checks and category/subcategory mixing rules", async () => {
  await connectSafeTestDb();

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const adminUser = await User.create({
    name: "Coupon Scope Test Admin",
    email: `scope-admin-${suffix}@test.local`,
    role: UserRole.SUPER_ADMIN,
  });

  const topCategory = await Category.create({
    name: `Top Cat ${suffix}`,
    slug: `top-cat-${suffix}`,
    status: CategoryStatus.ACTIVE,
  });

  const subCategory = await Category.create({
    name: `Sub Cat ${suffix}`,
    slug: `sub-cat-${suffix}`,
    parentCategory: topCategory._id,
    status: CategoryStatus.ACTIVE,
  });

  const { productId } = await createTestProduct({
    name: `Scope Test Product ${suffix}`,
    basePrice: 999,
  });

  const bogusProductId = new mongoose.Types.ObjectId().toString();
  const bogusCategoryId = new mongoose.Types.ObjectId().toString();
  const createdCouponIds: mongoose.Types.ObjectId[] = [];

  try {
    // 1. Bogus product ID rejected with 400 naming the bad ID
    const badProdRes = await invokeController(createCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        code: `BADPROD_${suffix}`.slice(0, 25),
        discountType: DiscountType.PERCENTAGE,
        discountValue: 10,
        applicableProductIds: [bogusProductId],
        applicableCategoryIds: [],
      },
    });
    assert.ok(badProdRes.error, "Expected error for bogus product ID");
    assert.strictEqual(badProdRes.error.statusCode, 400);
    assert.ok(
      badProdRes.error.message.includes(bogusProductId),
      `Expected error message to name ${bogusProductId}, got: ${badProdRes.error.message}`
    );

    // 2. Bogus category ID rejected with 400 naming the bad ID
    const badCatRes = await invokeController(createCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        code: `BADCAT_${suffix}`.slice(0, 25),
        discountType: DiscountType.PERCENTAGE,
        discountValue: 10,
        applicableProductIds: [],
        applicableCategoryIds: [bogusCategoryId],
      },
    });
    assert.ok(badCatRes.error, "Expected error for bogus category ID");
    assert.strictEqual(badCatRes.error.statusCode, 400);
    assert.ok(
      badCatRes.error.message.includes(bogusCategoryId),
      `Expected error message to name ${bogusCategoryId}, got: ${badCatRes.error.message}`
    );

    // 3. Mixing top-level category and subcategory in applicableCategoryIds rejected with 400
    const mixedCatRes = await invokeController(createCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        code: `MIXCAT_${suffix}`.slice(0, 25),
        discountType: DiscountType.PERCENTAGE,
        discountValue: 10,
        applicableProductIds: [],
        applicableCategoryIds: [topCategory._id.toString(), subCategory._id.toString()],
      },
    });
    assert.ok(mixedCatRes.error, "Expected error for mixing top-level and subcategory IDs");
    assert.strictEqual(mixedCatRes.error.statusCode, 400);

    // 4. Valid top-level CATEGORY scoped coupon create succeeds and stores only applicableCategoryIds
    const catCouponCode = `CAT_${suffix}`.slice(0, 25).toUpperCase();
    const catCreateRes = await invokeController(createCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        code: catCouponCode,
        discountType: DiscountType.PERCENTAGE,
        discountValue: 15,
        applicableCategoryIds: [topCategory._id.toString()],
        applicableProductIds: [],
      },
    });
    assert.strictEqual(catCreateRes.error, null);
    assert.strictEqual(catCreateRes.statusCode, 201);
    const createdCatCoupon = catCreateRes.body.data;
    createdCouponIds.push(createdCatCoupon._id);
    assert.deepStrictEqual(
      createdCatCoupon.applicableCategoryIds.map((id: any) => id.toString()),
      [topCategory._id.toString()]
    );
    assert.deepStrictEqual(createdCatCoupon.applicableProductIds, []);

    // 5. Valid SUBCATEGORY scoped coupon create succeeds and stores only applicableCategoryIds
    const subCouponCode = `SUB_${suffix}`.slice(0, 25).toUpperCase();
    const subCreateRes = await invokeController(createCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        code: subCouponCode,
        discountType: DiscountType.PERCENTAGE,
        discountValue: 20,
        applicableCategoryIds: [subCategory._id.toString()],
        applicableProductIds: [],
      },
    });
    assert.strictEqual(subCreateRes.error, null);
    assert.strictEqual(subCreateRes.statusCode, 201);
    const createdSubCoupon = subCreateRes.body.data;
    createdCouponIds.push(createdSubCoupon._id);
    assert.deepStrictEqual(
      createdSubCoupon.applicableCategoryIds.map((id: any) => id.toString()),
      [subCategory._id.toString()]
    );
    assert.deepStrictEqual(createdSubCoupon.applicableProductIds, []);

    // 6. Update coupon to PRODUCT scope succeeds and clears applicableCategoryIds
    const prodUpdateRes = await invokeController(updateCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      params: { id: createdCatCoupon._id.toString() },
      body: {
        applicableProductIds: [productId],
        applicableCategoryIds: [],
      },
    });
    assert.strictEqual(prodUpdateRes.error, null);
    assert.strictEqual(prodUpdateRes.statusCode, 200);
    assert.deepStrictEqual(
      prodUpdateRes.body.data.applicableProductIds.map((id: any) => id.toString()),
      [productId]
    );
    assert.deepStrictEqual(prodUpdateRes.body.data.applicableCategoryIds, []);

    // 7. Update with bogus product ID rejected with 400
    const badUpdateProdRes = await invokeController(updateCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      params: { id: createdCatCoupon._id.toString() },
      body: {
        applicableProductIds: [bogusProductId],
      },
    });
    assert.ok(badUpdateProdRes.error, "Expected error for bogus product ID on update");
    assert.strictEqual(badUpdateProdRes.error.statusCode, 400);

    // 8. Update with mixed category IDs rejected with 400
    const badUpdateMixRes = await invokeController(updateCoupon, {
      user: { id: adminUser._id.toString(), role: UserRole.SUPER_ADMIN },
      params: { id: createdSubCoupon._id.toString() },
      body: {
        applicableCategoryIds: [topCategory._id.toString(), subCategory._id.toString()],
      },
    });
    assert.ok(badUpdateMixRes.error, "Expected error for mixed category IDs on update");
    assert.strictEqual(badUpdateMixRes.error.statusCode, 400);
  } finally {
    if (createdCouponIds.length > 0) {
      await Coupon.deleteMany({ _id: { $in: createdCouponIds } });
    }
    await Category.deleteMany({ _id: { $in: [topCategory._id, subCategory._id] } });
    await User.deleteOne({ _id: adminUser._id });
    await mongoose.disconnect();
  }
});
