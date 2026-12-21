import mongoose from 'mongoose';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { adminCreateOrderOnBehalf } from '../controllers/adminController';
import { cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { getCustomers, getCustomerById } from '../controllers/adminCustomerController';
import { updateProfile, verifyEmail } from '../controllers/authController';
import { assignStaffRole, removeStaffRole, updateStaffStatus } from '../controllers/adminTeamController';
import { razorpayProvider } from '../services/payment/RazorpayProvider';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { Category, CategoryStatus } from '../models/Category';
import { Coupon, CouponStatus, DiscountType } from '../models/Coupon';
import { CouponUsage, CouponUsageStatus } from '../models/CouponUsage';
import { StockReservation } from '../models/StockReservation';
import { Payment } from '../models/Payment';
import { Refund } from '../models/Refund';
import { User, UserRole, UserStatus } from '../models/User';
import { Role } from '../models/Role';
import { EmailVerificationToken } from '../models/EmailVerificationToken';
import { StoreSettings } from '../models/StoreSettings';
import { computeGstinCheckDigit } from '../utils/gstStateCodes';
import { connectSafeTestDb } from './testHelpers';

dotenv.config({ path: '.env' });

function mockReq(user: any, body: Record<string, any> = {}, query: Record<string, any> = {}, params: Record<string, any> = {}): any {
  return { user, body, query, params, headers: {}, ip: '127.0.0.1' };
}

function mockRes(): any {
  const res: any = {
    statusCode: 200,
    data: null,
    cookies: {} as Record<string, any>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.data = data;
      return this;
    },
    cookie(name: string, val: any) {
      this.cookies[name] = val;
      return this;
    },
  };
  return res;
}

const sha256Hex = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║  Money + Security Medium Fixes (2026-12-21) Test Suite           ║');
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
      Product.deleteMany({ slug: /^msm-/ }),
      Category.deleteMany({ slug: /^msm-/ }),
      Coupon.deleteMany({ code: /^MSM/ }),
      CouponUsage.deleteMany({}),
      StockReservation.deleteMany({}),
      Payment.deleteMany({}),
      Refund.deleteMany({}),
      User.deleteMany({}),
      Role.deleteMany({ name: /^MSM_/ }),
      EmailVerificationToken.deleteMany({}),
      StoreSettings.deleteMany({}),
    ]);

    const gstinBase = '09AABCU9603R1Z';
    const validUpGstin = `${gstinBase}${computeGstinCheckDigit(gstinBase)}`;
    await StoreSettings.create({
      key: 'default',
      freeShippingThreshold: 399,
      standardShippingFee: 45,
      gstConfig: {
        registrationMode: 'REGULAR',
        confirmedByOwnerOrCA: true,
        legalBusinessName: 'Virasat Club Test',
        brandName: 'Virasat Club',
        gstin: validUpGstin,
        registeredAddress: { state: 'Uttar Pradesh', stateCode: '09', country: 'India' },
      },
    });

    const cat = await Category.create({
      name: 'MSM Jackets',
      slug: 'msm-jackets',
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

    const prod = await Product.create({
      name: 'MSM Nehru Jacket',
      slug: 'msm-nehru',
      description: 'Test',
      categoryId: cat._id,
      basePrice: 1000,
      mrp: 1500,
      images: ['https://example.com/j.jpg'],
      status: ProductStatus.ACTIVE,
      variants: [{ size: 'M', color: 'Brown', hexCode: '#654321', sku: 'MSM-1', stock: 10, isAvailable: true }],
    });
    const variantId = (prod.variants[0] as any)._id;

    const super1 = await User.create({
      name: 'MSM Super 1',
      email: `msm_super1_${Date.now()}@example.com`,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    const customer = await User.create({
      name: 'MSM Customer',
      email: `msm_cust_${Date.now()}@example.com`,
      phone: '+919876543210',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    // ────────────────────────────────────────────────────────────────
    // FIX 1: Assisted order coupon — reserve before save, no orphan order/stock
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 1: Assisted order coupon reservation rollback ---');
    const coupon = await Coupon.create({
      code: 'MSM100',
      discountType: DiscountType.FIXED,
      discountValue: 100,
      minOrderValue: 500,
      usageLimit: 10,
      perUserUsageLimit: 1,
      status: CouponStatus.ACTIVE,
      startsAt: new Date(Date.now() - 86400000),
      expiresAt: new Date(Date.now() + 86400000),
    });
    // Exhaust per-user limit (1)
    await CouponUsage.create({
      couponId: coupon._id,
      userId: customer._id,
      orderId: new mongoose.Types.ObjectId(),
      discountAmount: 100,
      usageSlot: 1,
      status: CouponUsageStatus.CONFIRMED,
    });

    const resF1 = mockRes();
    await adminCreateOrderOnBehalf(
      mockReq(
        { id: super1._id.toString(), role: UserRole.SUPER_ADMIN },
        {
          customer: { phone: '9876543210', name: 'MSM Customer', email: customer.email },
          items: [{ productId: prod._id.toString(), variantId: variantId.toString(), quantity: 1 }],
          shippingAddress: {
            fullName: 'MSM Customer',
            phone: '9876543210',
            addressLine1: '123 St',
            city: 'Raebareli',
            state: 'Uttar Pradesh',
            postalCode: '229001',
          },
          paymentMode: 'PAID_UPI',
          paymentReference: 'UPI-REF-1',
          couponCode: 'MSM100',
        }
      ),
      resF1
    );

    const orphanOrdersCount = await Order.countDocuments({ userId: customer._id });
    const prodAfterF1 = await Product.findById(prod._id).lean();
    const stockAfterF1 = (prodAfterF1?.variants?.[0] as any)?.stock;
    const paymentsAfterF1 = await Payment.countDocuments({ userId: customer._id });

    check(resF1.statusCode >= 400, `Assisted order with exhausted coupon fails with 4xx (got ${resF1.statusCode})`);
    check(orphanOrdersCount === 0, `No orphan CONFIRMED/PAID discounted order persisted (count=${orphanOrdersCount})`);
    check(stockAfterF1 === 10, `Inventory stock remains 10 after coupon failure (got ${stockAfterF1})`);
    check(paymentsAfterF1 === 0, `No Payment row created (count=${paymentsAfterF1})`);

    // ────────────────────────────────────────────────────────────────
    // FIX 2: Fully-cancel-via-items after FAILED partial refund
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 2: Full cancel via items after FAILED partial refund ---');
    const paidOrder = await Order.create({
      orderNumber: 'SF-MSM-F2',
      userId: customer._id,
      items: [
        {
          productId: prod._id,
          variantId,
          productName: 'MSM Nehru Jacket',
          productImage: 'https://example.com/j.jpg',
          sku: 'MSM-1',
          selectedSize: 'M',
          selectedColor: 'Brown',
          quantity: 1,
          unitPrice: 400,
          lineTotal: 400,
        },
        {
          productId: prod._id,
          variantId,
          productName: 'MSM Nehru Jacket',
          productImage: 'https://example.com/j.jpg',
          sku: 'MSM-1',
          selectedSize: 'M',
          selectedColor: 'Brown',
          quantity: 1,
          unitPrice: 600,
          lineTotal: 600,
        },
      ],
      shippingAddress: {
        fullName: 'MSM Customer',
        phone: '9876543210',
        addressLine1: '123 St',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      initialSubtotal: 1000,
      initialDiscount: 0,
      initialShipping: 0,
      initialTotal: 1000,
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      paymentMethod: 'RAZORPAY',
    });

    const payF2 = await Payment.create({
      orderId: paidOrder._id,
      userId: customer._id,
      amount: 1000,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
      razorpayPaymentId: 'pay_msm_f2',
      refundedAmount: 0,
      pendingRefundAmount: 0,
    });

    // Stub Razorpay refund: first call fails, second call succeeds
    const origCreateRefund = razorpayProvider.createRefund.bind(razorpayProvider);
    let refundCallIdx = 0;
    (razorpayProvider as any).createRefund = async (_paymentId: string, amountPaise: number) => {
      refundCallIdx++;
      if (refundCallIdx === 1) {
        throw new Error('Gateway refund failed');
      }
      return { id: `rfnd_msm_${refundCallIdx}`, amount: amountPaise, status: 'processed' };
    };

    try {
      // Partial cancel item 1 (₹400) -> refund fails
      await cancelOrderItemsWithRefund({
        orderId: paidOrder._id.toString(),
        items: [{ itemId: paidOrder.items[0]._id!.toString(), quantity: 1 }],
        actorId: super1._id.toString(),
        actorRole: 'SUPER_ADMIN',
        source: 'ADMIN',
        reason: 'Partial 1',
      });

      // Cancel remaining item 2 (₹600) -> since ₹400 failed (not PROCESSED), remaining refundable is ₹1,000!
      const secondOutcome = await cancelOrderItemsWithRefund({
        orderId: paidOrder._id.toString(),
        items: [{ itemId: paidOrder.items[1]._id!.toString(), quantity: 1 }],
        actorId: super1._id.toString(),
        actorRole: 'ADMIN',
        source: 'ADMIN',
        reason: 'Partial 2 (rest)',
      });

      check(
        secondOutcome.refundAmount === 1000,
        `Remaining cancel refunds ₹1,000 when prior ₹400 refund FAILED (got ₹${secondOutcome.refundAmount})`
      );
      await Payment.deleteOne({ _id: payF2._id });
    } finally {
      (razorpayProvider as any).createRefund = origCreateRefund;
    }

    // ────────────────────────────────────────────────────────────────
    // FIX 3: customers:view staff cannot enumerate/read SUPER_ADMIN
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 3: customers:view RBAC scope ---');
    const custViewRole = await Role.create({
      name: 'MSM_CUST_VIEW',
      description: 'Only customers:view',
      createdBy: super1._id,
      permissions: { customers: 'view' },
    });
    const staffCustView = await User.create({
      name: 'MSM Staff',
      email: `msm_staff_${Date.now()}@example.com`,
      role: UserRole.ADMIN,
      customRoleId: custViewRole._id,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    const listSuperRes = mockRes();
    let listSuperErr: any = null;
    try {
      await getCustomers(
        mockReq({ id: staffCustView._id.toString(), role: UserRole.ADMIN }, { role: UserRole.SUPER_ADMIN }),
        listSuperRes
      );
    } catch (e: any) {
      listSuperErr = e;
    }
    const listedSuperIds = (listSuperRes.data?.data?.items || []).map((u: any) => String(u._id));
    check(
      (listSuperErr && listSuperErr.statusCode === 403) || !listedSuperIds.includes(super1._id.toString()),
      `?role=SUPER_ADMIN is refused/blocked for customers:view-only staff (err=${listSuperErr?.statusCode})`
    );

    let detailErr: any = null;
    const detailRes = mockRes();
    try {
      await getCustomerById(
        mockReq({ id: staffCustView._id.toString(), role: UserRole.ADMIN }, {}, {}, { id: super1._id.toString() }),
        detailRes
      );
    } catch (e: any) {
      detailErr = e;
    }
    const detailStatus = detailErr?.statusCode ?? detailRes.statusCode;
    check(
      detailStatus === 403,
      `getCustomerById(SUPER_ADMIN) refused with 403 for customers:view-only staff (got ${detailStatus})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 4: Email enrolment requires recent-auth; verifyEmail checks email & status
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 4: Email enrolment recent-auth & verifyEmail checks ---');
    const phoneOnlyUser = await User.create({
      name: 'MSM Phone User',
      phone: '+919111111111',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: false,
      phoneVerified: true,
    });

    let staleAuthErr: any = null;
    await updateProfile(
      mockReq(
        { id: phoneOnlyUser._id.toString(), role: UserRole.CUSTOMER, authTime: Math.floor(Date.now() / 1000) - 3600 },
        { name: 'MSM Phone User', email: 'attacker@example.com' }
      ),
      mockRes(),
      (e?: any) => {
        staleAuthErr = e;
      }
    );
    check(
      Boolean(staleAuthErr && staleAuthErr.code === 'RECENT_AUTH_REQUIRED'),
      `Email enrolment without recent-auth rejected with RECENT_AUTH_REQUIRED (got ${staleAuthErr?.code})`
    );

    // Mismatched token email must fail verifyEmail
    const rawTok = 'msm-verify-token-1';
    await EmailVerificationToken.create({
      userId: phoneOnlyUser._id,
      email: 'old-other@example.com',
      otp: sha256Hex('123456'),
      token: sha256Hex(rawTok),
      failedAttempts: 0,
      expiresAt: new Date(Date.now() + 600000),
    });
    let mismatchErr: any = null;
    await verifyEmail(
      mockReq(null, { token: rawTok, userId: phoneOnlyUser._id.toString() }),
      mockRes(),
      (e?: any) => {
        mismatchErr = e;
      }
    );
    check(
      Boolean(mismatchErr && mismatchErr.statusCode === 400),
      `verifyEmail rejects token whose email does not match user's email (got ${mismatchErr?.statusCode})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 5: Last-SUPER_ADMIN guard counts only ACTIVE + atomic against races
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 5: Last ACTIVE SUPER_ADMIN guard ---');
    const suspendedSuper = await User.create({
      name: 'MSM Suspended Super',
      email: `msm_susp_super_${Date.now()}@example.com`,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.SUSPENDED,
      emailVerified: true,
      phoneVerified: true,
    });
    const super2 = await User.create({
      name: 'MSM Super 2',
      email: `msm_super2_${Date.now()}@example.com`,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    // First demote super2 -> succeeds (1 active super1 + 1 suspendedSuper remain)
    let demote2Err: any = null;
    await removeStaffRole(
      mockReq({ id: super1._id.toString(), role: UserRole.SUPER_ADMIN }, {}, {}, { userId: super2._id.toString() }),
      mockRes(),
      (e?: any) => {
        demote2Err = e;
      }
    );
    check(!demote2Err, `Demoting 1 of 2 ACTIVE SUPER_ADMINs succeeds`);

    // Now only super1 is ACTIVE (suspendedSuper is SUSPENDED) -> suspending super1 must fail!
    let suspendLastErr: any = null;
    await updateStaffStatus(
      mockReq({ id: suspendedSuper._id.toString(), role: UserRole.SUPER_ADMIN }, { status: UserStatus.SUSPENDED }, {}, { userId: super1._id.toString() }),
      mockRes(),
      (e?: any) => {
        suspendLastErr = e;
      }
    );
    check(
      Boolean(suspendLastErr && suspendLastErr.code === 'LAST_SUPER_ADMIN'),
      `Last ACTIVE SUPER_ADMIN cannot be suspended even when a SUSPENDED super exists (got ${suspendLastErr?.code})`
    );
    // Concurrent demotion race with 2 active SUPER_ADMINs: at most 1 may succeed
    const super3 = await User.create({
      name: 'MSM Super 3',
      email: `msm_super3_${Date.now()}@example.com`,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    const super4 = await User.create({
      name: 'MSM Super 4',
      email: `msm_super4_${Date.now()}@example.com`,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    // Temporarily suspend super1 so only super3 & super4 are active, then race demoting both
    await User.updateOne({ _id: super1._id }, { $set: { status: UserStatus.SUSPENDED } });
    const runDemote = (targetId: string) =>
      new Promise<void>((resolve, reject) => {
        const r = {
          statusCode: 200,
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json() {
            resolve();
            return this;
          },
        };
        removeStaffRole(
          mockReq({ id: super1._id.toString(), role: UserRole.SUPER_ADMIN }, {}, {}, { userId: targetId }),
          r as any,
          (e?: any) => (e ? reject(e) : resolve())
        );
      });
    const raceResults = await Promise.allSettled([
      runDemote(super3._id.toString()),
      runDemote(super4._id.toString()),
    ]);
    await User.updateOne({ _id: super1._id }, { $set: { status: UserStatus.ACTIVE } });
    const raceFulfilled = raceResults.filter((r) => r.status === 'fulfilled').length;
    const raceRejected = raceResults.filter((r) => r.status === 'rejected').length;
    check(
      raceFulfilled === 1 && raceRejected === 1,
      `Concurrent demotion of 2 active SUPER_ADMINs allows 1 and blocks 1 (fulfilled=${raceFulfilled}, rejected=${raceRejected})`
    );
    // Keep assignStaffRole referenced cleanly
    check(typeof assignStaffRole === 'function', 'assignStaffRole exported');

    // ────────────────────────────────────────────────────────────────
    // FIX 6: B2B assisted order GST with billingAddress
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 6: B2B assisted order with billingAddress ---');
    const resB2B = mockRes();
    await adminCreateOrderOnBehalf(
      mockReq(
        { id: super1._id.toString(), role: UserRole.SUPER_ADMIN },
        {
          customer: { phone: '9876543211', name: 'MSM B2B Buyer' },
          items: [{ productId: prod._id.toString(), variantId: variantId.toString(), quantity: 1 }],
          shippingAddress: {
            fullName: 'MSM B2B Buyer',
            phone: '9876543211',
            addressLine1: '123 St',
            city: 'Raebareli',
            state: 'Uttar Pradesh',
            postalCode: '229001',
          },
          billingAddress: {
            fullName: 'MSM B2B Buyer',
            phone: '9876543211',
            addressLine1: '123 St',
            city: 'Lucknow',
            state: 'Uttar Pradesh',
            postalCode: '226001',
          },
          customerGstin: validUpGstin,
          paymentMode: 'PAID_UPI',
          paymentReference: 'UPI-B2B-1',
        }
      ),
      resB2B
    );
    check(
      resB2B.statusCode === 201 &&
        resB2B.data?.data?.gstSummarySnapshot?.isB2B === true &&
        resB2B.data?.data?.gstSummarySnapshot?.cgst > 0 &&
        resB2B.data?.data?.gstSummarySnapshot?.sgst > 0,
      `Assisted B2B same-state order creates 201 with CGST+SGST (status=${resB2B.statusCode}, msg=${resB2B.data?.message || 'none'}, cgst=${resB2B.data?.data?.gstSummarySnapshot?.cgst})`
    );

    // Cleanup
    await Promise.all([
      Order.deleteMany({}),
      Product.deleteMany({ slug: /^msm-/ }),
      Category.deleteMany({ slug: /^msm-/ }),
      Coupon.deleteMany({ code: /^MSM/ }),
      CouponUsage.deleteMany({}),
      StockReservation.deleteMany({}),
      Payment.deleteMany({}),
      Refund.deleteMany({}),
      User.deleteMany({}),
      Role.deleteMany({ name: /^MSM_/ }),
      EmailVerificationToken.deleteMany({}),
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
