import mongoose from 'mongoose';
import dotenv from 'dotenv';
import {
  getDashboardMetrics,
  getDashboardSalesByRange,
  dismissFailedPaymentsAlert,
  getOrders,
} from '../controllers/adminController';
import { requirePermission } from '../middleware/rbac';
import { Order } from '../models/Order';
import { User, UserRole, UserStatus } from '../models/User';
import { Role } from '../models/Role';
import { connectSafeTestDb } from './testHelpers';

dotenv.config({ path: '.env' });

function mockReq(user: any, query: Record<string, any> = {}, body: Record<string, any> = {}): any {
  return {
    query,
    body,
    user,
    headers: {},
    originalUrl: '/api/admin/dashboard/dismiss-failed-payments',
    method: 'POST',
  };
}

function mockRes(): any {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    data: null,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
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

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function makeOrderPayload(
  orderNumber: string,
  opts: {
    status: 'PENDING' | 'EXPIRED' | 'DELIVERED';
    paymentStatus: 'PENDING' | 'FAILED' | 'PAID';
    createdAt: Date;
    total?: number;
  }
) {
  return {
    orderNumber,
    userId: new mongoose.Types.ObjectId(),
    items: [
      {
        productId: new mongoose.Types.ObjectId(),
        variantId: new mongoose.Types.ObjectId(),
        productName: 'Virasat Test Kurta',
        productImage: 'https://example.com/kurta.jpg',
        selectedSize: 'L',
        selectedColor: 'Ivory',
        quantity: 1,
        unitPrice: opts.total ?? 1299,
        lineTotal: opts.total ?? 1299,
      },
    ],
    shippingAddress: {
      fullName: 'Test Customer',
      phone: '9999999999',
      addressLine1: '123 Test Street',
      city: 'Jaipur',
      state: 'Rajasthan',
      postalCode: '302001',
      country: 'India',
      addressType: 'HOME' as const,
    },
    subtotal: opts.total ?? 1299,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: opts.total ?? 1299,
    status: opts.status,
    paymentStatus: opts.paymentStatus,
    createdAt: opts.createdAt,
    updatedAt: opts.createdAt,
  };
}

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║  Failed Payment Chip (7-Day Window & Server Dismiss) Test Suite  ║');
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
    await Order.deleteMany({});
    await User.deleteMany({ email: /^fp_chip_test_.*@example\.com$/ });
    await Role.deleteMany({ name: /^FP_CHIP_TEST_ROLE_/ });

    const adminUser = await User.create({
      name: 'FP Chip Test Admin',
      email: `fp_chip_test_admin_${Date.now()}@example.com`,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    const adminCtx = { id: adminUser._id.toString(), role: UserRole.ADMIN };

    // ────────────────────────────────────────────────────────────────
    // 1. 6 historical failed/expired orders older than 7 days, none recent
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 1. Historical (>7d) failed/expired orders only ---');
    const now = Date.now();
    const historicalOrders = [
      makeOrderPayload('FP-HIST-1', { status: 'EXPIRED', paymentStatus: 'PENDING', createdAt: new Date(now - 8 * ONE_DAY_MS) }),
      makeOrderPayload('FP-HIST-2', { status: 'EXPIRED', paymentStatus: 'FAILED', createdAt: new Date(now - 10 * ONE_DAY_MS) }),
      makeOrderPayload('FP-HIST-3', { status: 'PENDING', paymentStatus: 'FAILED', createdAt: new Date(now - 14 * ONE_DAY_MS) }),
      makeOrderPayload('FP-HIST-4', { status: 'EXPIRED', paymentStatus: 'PENDING', createdAt: new Date(now - 20 * ONE_DAY_MS) }),
      makeOrderPayload('FP-HIST-5', { status: 'PENDING', paymentStatus: 'FAILED', createdAt: new Date(now - 30 * ONE_DAY_MS) }),
      makeOrderPayload('FP-HIST-6', { status: 'EXPIRED', paymentStatus: 'FAILED', createdAt: new Date(now - 45 * ONE_DAY_MS) }),
    ];
    await Order.insertMany(historicalOrders);

    const resHist = mockRes();
    await getDashboardMetrics(mockReq(adminCtx), resHist);
    check(resHist.statusCode === 200, 'getDashboardMetrics returns HTTP 200');
    check(
      resHist.data?.data?.failedPaymentsLast7Days === 0,
      `failedPaymentsLast7Days is 0 when all 6 failed/expired orders are >7 days old (got ${resHist.data?.data?.failedPaymentsLast7Days})`
    );
    check(
      resHist.data?.data?.failedPayments === 6,
      `All-time metrics.failedPayments remains 6 for charts/buckets (got ${resHist.data?.data?.failedPayments})`
    );

    const resSalesHist = mockRes();
    await getDashboardSalesByRange(mockReq(adminCtx, { preset: 'last_365_days' }), resSalesHist);
    check(
      resSalesHist.data?.data?.failedPayments === 6,
      `getDashboardSalesByRange(last_365_days) still reports failedPayments=6 (got ${resSalesHist.data?.data?.failedPayments})`
    );

    const resOrdersList = mockRes();
    await getOrders(mockReq(adminCtx, { paymentStatus: 'FAILED' }), resOrdersList);
    const failedOrdersList = resOrdersList.data?.data?.items || [];
    check(
      resOrdersList.statusCode === 200 && failedOrdersList.length === 4,
      `Orders list paymentStatus=FAILED filter still returns historical failed orders (got ${failedOrdersList.length})`
    );

    // ────────────────────────────────────────────────────────────────
    // 2. 2 failed orders within 7 days + 6 older -> chip count 2, all-time 8
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 2. 2 recent (<7d) + 6 older failed orders ---');
    await Order.insertMany([
      makeOrderPayload('FP-REC-1', { status: 'PENDING', paymentStatus: 'FAILED', createdAt: new Date(now - 2 * ONE_DAY_MS) }),
      makeOrderPayload('FP-REC-2', { status: 'EXPIRED', paymentStatus: 'PENDING', createdAt: new Date(now - 1 * ONE_DAY_MS) }),
    ]);

    const resTwoRecent = mockRes();
    await getDashboardMetrics(mockReq(adminCtx), resTwoRecent);
    check(
      resTwoRecent.data?.data?.failedPaymentsLast7Days === 2,
      `failedPaymentsLast7Days is 2 when 2 recent + 6 older exist (got ${resTwoRecent.data?.data?.failedPaymentsLast7Days})`
    );
    check(
      resTwoRecent.data?.data?.failedPayments === 8,
      `All-time metrics.failedPayments is 8 (got ${resTwoRecent.data?.data?.failedPayments})`
    );

    // ────────────────────────────────────────────────────────────────
    // 3. Dismiss with 2 recent -> gone across reload/fresh session; 1 new -> reappears as 1
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 3. Server-persisted dismiss & new failure reappearance ---');
    const resDismiss = mockRes();
    await dismissFailedPaymentsAlert(mockReq(adminCtx), resDismiss);
    check(resDismiss.statusCode === 200 && resDismiss.data?.success === true, 'dismissFailedPaymentsAlert returns HTTP 200');
    check(resDismiss.data?.data?.failedPaymentsLast7Days === 0, 'Dismiss response returns failedPaymentsLast7Days=0');

    // Fresh session / reload (new request object, same admin user ID from DB)
    const resAfterDismiss = mockRes();
    await getDashboardMetrics(mockReq({ id: adminUser._id.toString(), role: UserRole.ADMIN }), resAfterDismiss);
    check(
      resAfterDismiss.data?.data?.failedPaymentsLast7Days === 0,
      `After reload/fresh session, failedPaymentsLast7Days is 0 (got ${resAfterDismiss.data?.data?.failedPaymentsLast7Days})`
    );
    check(
      resAfterDismiss.data?.data?.failedPayments === 8,
      `Dismissal did not alter all-time failedPayments=8 (got ${resAfterDismiss.data?.data?.failedPayments})`
    );

    const totalOrdersInDb = await Order.countDocuments({ isArchived: { $ne: true } });
    check(totalOrdersInDb === 8, `Dismissing did not delete or archive any orders (count=${totalOrdersInDb})`);

    // Insert 1 new failed order strictly after dismissal timestamp
    const dismissedAtMs = new Date(resDismiss.data.data.dismissedAt).getTime();
    await Order.create(
      makeOrderPayload('FP-NEW-AFTER-DISMISS', {
        status: 'PENDING',
        paymentStatus: 'FAILED',
        createdAt: new Date(dismissedAtMs + 2000),
      })
    );

    const resAfterNew = mockRes();
    await getDashboardMetrics(mockReq(adminCtx), resAfterNew);
    check(
      resAfterNew.data?.data?.failedPaymentsLast7Days === 1,
      `After 1 new failed order post-dismissal, chip reappears with count 1 (got ${resAfterNew.data?.data?.failedPaymentsLast7Days})`
    );
    check(
      resAfterNew.data?.data?.failedPayments === 9,
      `All-time failedPayments is now 9 (got ${resAfterNew.data?.data?.failedPayments})`
    );

    // ────────────────────────────────────────────────────────────────
    // 4. Boundary: failed order exactly at the 7-day edge (inclusive)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 4. Exact 7-day boundary (inclusive >=) ---');
    await Order.deleteMany({});
    await User.updateOne({ _id: adminUser._id }, { $unset: { 'adminSeenAt.failedPayments': '' } });

    const fixedNow = Date.now();
    const exactEdge = new Date(fixedNow - 7 * ONE_DAY_MS);
    const oneMsPastEdge = new Date(fixedNow - 7 * ONE_DAY_MS - 1);

    await Order.create(
      makeOrderPayload('FP-BOUNDARY-EXACT', {
        status: 'PENDING',
        paymentStatus: 'FAILED',
        createdAt: exactEdge,
      })
    );

    const origDateNow = Date.now;
    try {
      Date.now = () => fixedNow;
      const resExact = mockRes();
      await getDashboardMetrics(mockReq(adminCtx), resExact);
      check(
        resExact.data?.data?.failedPaymentsLast7Days === 1,
        `Order at exact 7-day edge (now - 7d) is INCLUDED (got ${resExact.data?.data?.failedPaymentsLast7Days})`
      );

      await Order.deleteMany({});
      await Order.create(
        makeOrderPayload('FP-BOUNDARY-OUTSIDE', {
          status: 'PENDING',
          paymentStatus: 'FAILED',
          createdAt: oneMsPastEdge,
        })
      );
      const resOutside = mockRes();
      await getDashboardMetrics(mockReq(adminCtx), resOutside);
      check(
        resOutside.data?.data?.failedPaymentsLast7Days === 0,
        `Order 1ms older than 7 days (now - 7d - 1ms) is EXCLUDED (got ${resOutside.data?.data?.failedPaymentsLast7Days})`
      );
    } finally {
      Date.now = origDateNow;
    }

    // ────────────────────────────────────────────────────────────────
    // 5. RBAC: Non-admin / staff without dashboard permission cannot dismiss
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 5. RBAC enforcement on dismiss ---');
    const resCustomer = mockRes();
    await dismissFailedPaymentsAlert(
      mockReq({ id: new mongoose.Types.ObjectId().toString(), role: UserRole.CUSTOMER }),
      resCustomer
    );
    check(resCustomer.statusCode === 403, `Customer role receives 403 on dismiss (got ${resCustomer.statusCode})`);

    const noDashRole = await Role.create({
      name: `FP_CHIP_TEST_ROLE_${Date.now()}`,
      description: 'Staff without dashboard permission',
      createdBy: adminUser._id,
      permissions: {
        dashboard: 'none',
        orders: 'view',
      },
    });
    const noDashStaff = await User.create({
      name: 'No Dashboard Staff',
      email: `fp_chip_test_staff_${Date.now()}@example.com`,
      role: UserRole.ADMIN,
      customRoleId: noDashRole._id,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    const resStaffCtrl = mockRes();
    await dismissFailedPaymentsAlert(
      mockReq({ id: noDashStaff._id.toString(), role: UserRole.ADMIN }),
      resStaffCtrl
    );
    check(resStaffCtrl.statusCode === 403, `Staff without dashboard permission receives 403 from controller (got ${resStaffCtrl.statusCode})`);

    let mwErr: any = null;
    await requirePermission('dashboard', 'view')(
      mockReq({ id: noDashStaff._id.toString(), role: UserRole.ADMIN }),
      mockRes(),
      (err?: any) => {
        mwErr = err;
      }
    );
    check(
      Boolean(mwErr && mwErr.statusCode === 403),
      `requirePermission('dashboard', 'view') middleware rejects staff without dashboard permission with 403`
    );

    // Cleanup
    await Order.deleteMany({});
    await User.deleteMany({ email: /^fp_chip_test_.*@example\.com$/ });
    await Role.deleteMany({ name: /^FP_CHIP_TEST_ROLE_/ });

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
