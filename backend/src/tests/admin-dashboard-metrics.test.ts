import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { getDashboardMetrics, getDashboardTrend, getDashboardSalesByRange, getLiveOrderPoll, markAdminSectionSeen, getOrders } from '../controllers/adminController';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { WebhookEvent } from '../models/WebhookEvent';
import { NotificationLog } from '../models/NotificationLog';
import { ReturnRequest } from '../models/ReturnRequest';
import { User, UserRole } from '../models/User';
import { Role } from '../models/Role';
import { connectSafeTestDb } from './testHelpers';

dotenv.config({ path: '.env' });

function mockReq(query: Record<string, any> = {}): any {
  return {
    query,
    user: { id: new mongoose.Types.ObjectId().toString(), role: 'ADMIN' },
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

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║  Admin Dashboard Metrics & Trend Verification Suite  ║');
  console.log('╚══════════════════════════════════════════════════════╝\n');

  await connectSafeTestDb();
  console.log('✅ Connected to MongoDB isolated test database\n');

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
    // Clean test collections before running
    await Order.deleteMany({ orderNumber: /^DASH-TEST-/ });
    await Product.deleteMany({ name: /^DashLowStockProd/ });
    await WebhookEvent.deleteMany({ eventId: /^dash_evt_/ });
    await NotificationLog.deleteMany({ recipientEmail: /^dash_notif_/ });
    await ReturnRequest.deleteMany({ customerNote: /^DASH-RET-/ });
    await User.deleteMany({ email: /^dash_test_.*@example\.com$/ });
    await Role.deleteMany({ name: /^DASH_TEST_ROLE_/ });

    // ────────────────────────────────────────────────────────────────
    // TEST 1: The trend endpoint returns 0 for empty days
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 1. Testing GET /admin/dashboard/trend (Empty Days Default to 0) ---');
    const resTrend7 = mockRes();
    await getDashboardTrend(mockReq({ days: '7' }), resTrend7);

    check(resTrend7.statusCode === 200, 'Trend 7-days returns HTTP 200');
    check(resTrend7.data?.success === true, 'Trend response success flag is true');
    check(resTrend7.data?.data?.days === 7, 'Trend response reflects 7 days');
    check(Array.isArray(resTrend7.data?.data?.items), 'Trend response items is an array');
    check(resTrend7.data?.data?.items?.length === 7, 'Trend items length exactly matches 7');

    const emptyDaysCount = resTrend7.data?.data?.items?.filter((d: any) => d.revenue === 0 && d.orders === 0).length;
    check(emptyDaysCount > 0, 'Empty days are present and report 0 revenue and 0 orders (never hidden)');

    // Insert an order for today to verify that non-cancelled orders aggregate into today while older empty days stay 0
    await Order.create({
      orderNumber: `DASH-TEST-${Date.now()}`,
      userId: new mongoose.Types.ObjectId(),
      items: [{
        productId: new mongoose.Types.ObjectId(),
        variantId: new mongoose.Types.ObjectId(),
        productName: 'Dashboard Test Item',
        productImage: 'https://example.com/item.jpg',
        selectedSize: 'M',
        selectedColor: 'Black',
        quantity: 1,
        unitPrice: 500,
        lineTotal: 500,
      }],
      shippingAddress: {
        fullName: 'Test Customer',
        phone: '9876543210',
        addressLine1: 'Road 1',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
    });

    // Also insert a FAILED payment order for today to verify trend excludes unpaid/failed orders
    await Order.create({
      orderNumber: `DASH-TEST-FAILED-${Date.now()}`,
      userId: new mongoose.Types.ObjectId(),
      items: [{
        productId: new mongoose.Types.ObjectId(),
        variantId: new mongoose.Types.ObjectId(),
        productName: 'Dashboard Failed Test Item',
        productImage: 'https://example.com/item.jpg',
        selectedSize: 'M',
        selectedColor: 'Black',
        quantity: 1,
        unitPrice: 1200,
        lineTotal: 1200,
      }],
      shippingAddress: {
        fullName: 'Test Customer',
        phone: '9876543210',
        addressLine1: 'Road 1',
        city: 'Delhi',
        state: 'Delhi',
        postalCode: '110001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1200,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1200,
      currency: 'INR',
      status: 'EXPIRED',
      paymentStatus: 'FAILED',
    });

    const resTrendWithOrder = mockRes();
    await getDashboardTrend(mockReq({ days: '7' }), resTrendWithOrder);
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const todayStr = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
    const todayBucket = resTrendWithOrder.data?.data?.items?.find((d: any) => d.date === todayStr);
    check(todayBucket !== undefined, 'Today date bucket exists in trend');
    check(todayBucket?.revenue === 500, 'Today revenue includes PAID order (500) and excludes FAILED order (1200)');
    check(todayBucket?.orders === 1, 'Today orders includes PAID order (1) and excludes FAILED order');

    // 30 days range check
    const resTrend30 = mockRes();
    await getDashboardTrend(mockReq({ days: '30' }), resTrend30);
    check(resTrend30.data?.data?.items?.length === 30, 'Trend 30-days returns exactly 30 items');
    const emptyDaysIn30 = resTrend30.data?.data?.items?.filter((d: any) => d.revenue === 0 && d.orders === 0).length;
    check(emptyDaysIn30 >= 20, 'Empty days in 30-day range correctly return 0');

    // ────────────────────────────────────────────────────────────────
    // TEST 2: The low-stock list returns at most 5 items
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 2. Testing Low-Stock List Capped at 5 Items ---');

    // Create 7 products with stock below threshold (reorderThreshold: 5, stock: 1)
    for (let i = 1; i <= 7; i++) {
      await Product.create({
        name: `DashLowStockProd ${i}`,
        description: `Description ${i}`,
        slug: `dash-low-stock-prod-${i}-${Date.now()}`,
        status: ProductStatus.ACTIVE,
        categoryId: new mongoose.Types.ObjectId(),
        basePrice: 500,
        images: ['https://example.com/p.jpg'],
        variants: [
          {
            sku: `DASH-SKU-${i}`,
            color: 'Navy',
            size: 'L',
            stock: 2, // low stock (<= 5)
            reorderThreshold: 5,
            additionalPrice: 0,
            images: [],
            isAvailable: true,
          },
        ],
      });
    }

    const resMetrics = mockRes();
    await getDashboardMetrics(mockReq(), resMetrics);

    check(resMetrics.statusCode === 200, 'getDashboardMetrics returns HTTP 200');
    check(typeof resMetrics.data?.data?.todayOrders === 'number', 'todayOrders count is returned as number');
    check(typeof resMetrics.data?.data?.todayRevenue === 'number', 'todayRevenue amount is returned as number');
    check(resMetrics.data?.data?.lowStockProducts >= 7, 'lowStockProducts count reflects total low stock variants');
    check(Array.isArray(resMetrics.data?.data?.lowStockList), 'lowStockList is returned as an array');
    check(resMetrics.data?.data?.lowStockList?.length <= 5, 'lowStockList is capped at at most 5 items');
    check(resMetrics.data?.data?.lowStockList?.length === 5, 'lowStockList contains exactly 5 items when > 5 exist');

    const firstItem = resMetrics.data?.data?.lowStockList?.[0];
    check(Boolean(firstItem?.id), 'Low stock item has id');
    check(Boolean(firstItem?.name), 'Low stock item has name');
    check(typeof firstItem?.stock === 'number', 'Low stock item has stock count');

    // ────────────────────────────────────────────────────────────────
    // TEST 3: Real System Health Operational Status (Database, Webhooks, Emails, Scheduler)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 3. Testing Real System Health Operational Services ---');

    check(resMetrics.data?.data?.services?.database?.connected === true, 'Database reports connected: true');
    check(typeof resMetrics.data?.data?.services?.razorpay?.configured === 'boolean', 'Razorpay configured boolean present');
    check(resMetrics.data?.data?.services?.razorpay?.lastWebhookAt !== undefined, 'Razorpay lastWebhookAt field present');
    check(resMetrics.data?.data?.services?.email?.configured !== undefined, 'Email configured field present');
    check(typeof resMetrics.data?.data?.services?.email?.recentFailures === 'boolean', 'Email recentFailures boolean present');
    check(typeof resMetrics.data?.data?.services?.recoveryScheduler?.running === 'boolean', 'Recovery scheduler running boolean present');

    // ────────────────────────────────────────────────────────────────
    // TEST 4: Payment Health Breakdown Counts
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 4. Testing Payment Health Widget Data Breakdown ---');
    check(typeof resMetrics.data?.data?.paymentHealth?.webhooks?.processed === 'number', 'Webhooks processed count present');
    check(typeof resMetrics.data?.data?.paymentHealth?.webhooks?.failed === 'number', 'Webhooks failed count present');
    check(typeof resMetrics.data?.data?.paymentHealth?.attempts?.captured === 'number', 'Attempts captured count present');
    check(typeof resMetrics.data?.data?.paymentHealth?.attempts?.pending === 'number', 'Attempts pending count present');
    check(typeof resMetrics.data?.data?.paymentHealth?.attempts?.failed === 'number', 'Attempts failed count present');

    // ────────────────────────────────────────────────────────────────
    // TEST 5: 6-Period Paid Aggregates, totalProducts & totalCustomers
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 5. Testing 6-Period Paid Aggregates, totalProducts & totalCustomers ---');
    const periods = resMetrics.data?.data?.periods;
    check(Boolean(periods), 'periods object is present in getDashboardMetrics');
    for (const key of ['today', 'yesterday', 'dayBefore', 'last7Days', 'last30Days', 'last365Days']) {
      check(typeof periods?.[key]?.orders === 'number', `periods.${key}.orders is a number`);
      check(typeof periods?.[key]?.revenue === 'number', `periods.${key}.revenue is a number`);
    }
    check(periods?.today?.revenue === 500, 'periods.today.revenue counts only PAID orders (500)');
    check(periods?.today?.orders === 1, 'periods.today.orders counts only PAID orders (1)');
    check(periods?.last7Days?.revenue === resMetrics.data?.data?.revenue, 'periods.last7Days.revenue matches total paid revenue');
    check(typeof resMetrics.data?.data?.totalProducts === 'number', 'totalProducts is returned as a number');
    check(resMetrics.data?.data?.totalProducts >= 7, 'totalProducts counts active products');
    check(typeof resMetrics.data?.data?.totalCustomers === 'number', 'totalCustomers is returned as a number');

    // ────────────────────────────────────────────────────────────────
    // TEST 6: getDashboardSalesByRange (presets + custom date range)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 6. Testing GET /admin/dashboard/sales (Presets & Custom Date Range) ---');
    const resSalesToday = mockRes();
    await getDashboardSalesByRange(mockReq({ preset: 'today' }), resSalesToday);
    check(resSalesToday.statusCode === 200, 'Sales preset today returns HTTP 200');
    check(resSalesToday.data?.data?.paidRevenue === 500, 'Sales preset today paidRevenue is 500 (excludes FAILED order)');
    check(resSalesToday.data?.data?.paidOrders === 1, 'Sales preset today paidOrders is 1');
    check(resSalesToday.data?.data?.totalOrders >= 2, 'Sales preset today totalOrders includes both PAID and FAILED');
    check(resSalesToday.data?.data?.granularity === 'hourly', 'Sales preset today uses hourly granularity');
    check(Array.isArray(resSalesToday.data?.data?.trend) && resSalesToday.data?.data?.trend.length === 24, 'Sales preset today returns 24 hourly trend buckets');
    check(typeof resSalesToday.data?.data?.confirmedOrders === 'number', 'Sales preset today returns confirmedOrders');

    const resSalesLast7 = mockRes();
    await getDashboardSalesByRange(mockReq({ preset: 'last_7_days' }), resSalesLast7);
    check(resSalesLast7.data?.data?.granularity === 'daily', 'Sales preset last_7_days uses daily granularity');
    check(resSalesLast7.data?.data?.trend?.length === 7, 'Sales preset last_7_days returns 7 daily trend buckets');

    const resSalesYear = mockRes();
    await getDashboardSalesByRange(mockReq({ preset: 'last_365_days' }), resSalesYear);
    check(resSalesYear.data?.data?.granularity === 'monthly', 'Sales preset last_365_days uses monthly granularity');
    check(Array.isArray(resSalesYear.data?.data?.trend) && resSalesYear.data?.data?.trend.length >= 12, 'Sales preset last_365_days returns monthly trend buckets');

    const istTodayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const resSalesCustom = mockRes();
    await getDashboardSalesByRange(
      mockReq({ preset: 'custom', startDate: istTodayStr, endDate: istTodayStr }),
      resSalesCustom
    );
    check(resSalesCustom.statusCode === 200, 'Sales custom range returns HTTP 200');
    check(resSalesCustom.data?.data?.paidRevenue === 500, 'Sales custom range paidRevenue matches today (500)');

    const resSalesInvalid = mockRes();
    await getDashboardSalesByRange(
      mockReq({ preset: 'custom', startDate: '2026-12-10', endDate: '2026-12-01' }),
      resSalesInvalid
    );
    check(resSalesInvalid.statusCode === 400, 'Sales custom range rejects startDate > endDate with HTTP 400');

    // ────────────────────────────────────────────────────────────────
    // TEST 7: Dashboard Return & Exchange Visibility, Live Poll & RBAC
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 7. Testing Dashboard Return & Exchange Visibility & Poll ---');
    const retCustomer = await User.create({
      name: 'Dash Return Buyer',
      email: `dash_test_buyer_${Date.now()}@example.com`,
      passwordHash: 'hash_test_123',
      role: UserRole.CUSTOMER,
      emailVerified: true,
    });
    const retOrder = await Order.create({
      orderNumber: `DASH-TEST-RET-${Date.now()}`,
      userId: retCustomer._id,
      items: [{
        productId: new mongoose.Types.ObjectId(),
        variantId: new mongoose.Types.ObjectId(),
        productName: 'Nehru Jacket',
        productImage: 'https://example.com/jacket.jpg',
        selectedSize: 'M',
        selectedColor: 'Sand Beige',
        quantity: 1,
        unitPrice: 1200,
        lineTotal: 1200,
      }],
      shippingAddress: {
        fullName: 'Dash Return Buyer',
        phone: '9876543210',
        addressLine1: '10 Test Street',
        city: 'Lucknow',
        state: 'UP',
        postalCode: '226001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1200,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1200,
      currency: 'INR',
      status: 'DELIVERED',
      paymentStatus: 'PAID',
    });

    // Create 4 newer APPROVED returns + 2 REQUESTED (one EXCHANGE, one RETURN) + 1 COMPLETED
    const baseItem = {
      productId: retOrder.items[0].productId,
      variantId: retOrder.items[0].variantId,
      quantity: 1,
      reason: 'WRONG_SIZE' as const,
    };

    const reqReturn = await ReturnRequest.create({
      orderId: retOrder._id,
      userId: retCustomer._id,
      requestType: 'RETURN',
      status: 'REQUESTED',
      customerNote: 'DASH-RET-REQ-1',
      items: [{ ...baseItem, reason: 'DEFECTIVE' }],
    });

    const reqExchange = await ReturnRequest.create({
      orderId: retOrder._id,
      userId: retCustomer._id,
      requestType: 'EXCHANGE',
      status: 'REQUESTED',
      customerNote: 'DASH-RET-EXC-1',
      items: [{
        ...baseItem,
        exchangeVariantId: new mongoose.Types.ObjectId(),
        exchangeSize: 'L',
        exchangeColor: 'Sand Beige',
      }],
    });

    for (let i = 0; i < 4; i++) {
      await ReturnRequest.create({
        orderId: retOrder._id,
        userId: retCustomer._id,
        requestType: 'RETURN',
        status: 'APPROVED',
        customerNote: `DASH-RET-APP-${i}`,
        items: [baseItem],
      });
    }

    const completedReturn = await ReturnRequest.create({
      orderId: retOrder._id,
      userId: retCustomer._id,
      requestType: 'RETURN',
      status: 'COMPLETED',
      customerNote: 'DASH-RET-COMP-1',
      items: [baseItem],
    });

    const resRetDash = mockRes();
    await getDashboardMetrics(mockReq(), resRetDash);
    const dashData = resRetDash.data?.data;

    check(resRetDash.statusCode === 200, 'Dashboard returns metrics returns HTTP 200');
    check(dashData?.pendingReturns >= 2, 'pendingReturns counts REQUESTED items (>= 2)');
    check(dashData?.inProgressReturns >= 4, 'inProgressReturns counts APPROVED/RECEIVED/INSPECTING items (>= 4)');
    check(dashData?.activeReturns >= 6, 'activeReturns combines pending + in-progress returns (>= 6)');
    check(dashData?.pendingExchanges >= 1, 'pendingExchanges counts REQUESTED exchanges (>= 1)');
    check(
      Array.isArray(dashData?.pendingReturnsList) && dashData.pendingReturnsList.length <= 5,
      'pendingReturnsList is capped at at most 5 items'
    );
    check(
      dashData?.pendingReturnsList?.[0]?.status === 'REQUESTED' &&
        dashData?.pendingReturnsList?.[1]?.status === 'REQUESTED',
      'pendingReturnsList prioritizes REQUESTED items ahead of APPROVED items'
    );
    const exchangeItem = dashData?.pendingReturnsList?.find(
      (r: any) => r._id === reqExchange._id.toString()
    );
    check(
      Boolean(exchangeItem) &&
        exchangeItem.requestType === 'EXCHANGE' &&
        exchangeItem.orderNumber === retOrder.orderNumber &&
        exchangeItem.customerName === 'Dash Return Buyer' &&
        exchangeItem.exchangeSummary === 'Sand Beige · L',
      'pendingReturnsList includes orderNumber, customerName, requestType, and exchangeSummary'
    );
    check(
      !dashData?.pendingReturnsList?.some((r: any) => r._id === completedReturn._id.toString()),
      'pendingReturnsList excludes COMPLETED returns'
    );

    const resPoll = mockRes();
    await getLiveOrderPoll(mockReq(), resPoll);
    const pollData = resPoll.data?.data;
    check(resPoll.statusCode === 200, 'getLiveOrderPoll returns HTTP 200');
    check(pollData?.pendingReturnCount >= 2, 'Live poll returns pendingReturnCount');
    check(pollData?.activeReturnCount >= 6, 'Live poll returns activeReturnCount');
    check(Boolean(pollData?.latestReturnId), 'Live poll returns latestReturnId');
    check(
      pollData?.latestReturnOrderNumber === retOrder.orderNumber,
      'Live poll returns latestReturnOrderNumber'
    );

    // RBAC check: custom role with dashboard:view but returns:none should NOT leak return metrics
    const restrictedRole = await Role.create({
      name: `DASH_TEST_ROLE_${Date.now()}`,
      description: 'Dashboard only without returns',
      permissions: { dashboard: 'view', returns: 'none' },
      createdBy: new mongoose.Types.ObjectId(),
    });
    const restrictedStaff = await User.create({
      name: 'Dash No Returns Staff',
      email: `dash_test_staff_${Date.now()}@example.com`,
      passwordHash: 'hash_test_123',
      role: UserRole.ADMIN,
      customRoleId: restrictedRole._id,
      emailVerified: true,
    });
    const resRestrictedDash = mockRes();
    await getDashboardMetrics(
      { query: {}, user: { id: restrictedStaff._id.toString(), role: 'ADMIN' } } as any,
      resRestrictedDash
    );
    check(
      resRestrictedDash.data?.data?.pendingReturns === 0 &&
        resRestrictedDash.data?.data?.activeReturns === 0 &&
        Array.isArray(resRestrictedDash.data?.data?.pendingReturnsList) &&
        resRestrictedDash.data?.data?.pendingReturnsList.length === 0,
      'Custom staff without returns permission receives empty return metrics on dashboard'
    );

    // Clean up Test 7 data before Test 8
    await ReturnRequest.deleteMany({ _id: { $in: [reqReturn._id, reqExchange._id, completedReturn._id] } });
    await ReturnRequest.deleteMany({ customerNote: /^DASH-RET-/ });
    await User.deleteMany({ email: /^dash_test_.*@example\.com$/ });
    await Role.deleteMany({ name: /^DASH_TEST_ROLE_/ });
    await Order.deleteMany({ orderNumber: /^DASH-TEST-/ });

    // ────────────────────────────────────────────────────────────────
    // TEST 8: Unread Counts, Admin Seen Checkpoints & Partial Cancel Filter
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- 8. Testing Unread Counts, Seen Persistence & Cancel Filter ---');
    const unreadAdmin = await User.create({
      name: 'Dash Unread Admin',
      email: `dash_test_unread_admin_${Date.now()}@example.com`,
      passwordHash: 'hash_test_123',
      role: UserRole.ADMIN,
      emailVerified: true,
    });
    const unreadBuyer = await User.create({
      name: 'Dash Unread Buyer',
      email: `dash_test_unread_buyer_${Date.now()}@example.com`,
      passwordHash: 'hash_test_123',
      role: UserRole.CUSTOMER,
      emailVerified: true,
    });

    const nowTs = Date.now();
    const pastTs = new Date(nowTs - 60000);
    // Seed initial seen checkpoint for orders & cancellations before creating test orders
    await User.updateOne(
      { _id: unreadAdmin._id },
      {
        $set: {
          'adminSeenAt.orders': pastTs,
          'adminSeenAt.returns': pastTs,
          'adminSeenAt.cancellations': pastTs,
        },
      }
    );

    const commonAddr = {
      fullName: 'Dash Unread Buyer',
      phone: '9876543210',
      addressLine1: '10 Test St',
      city: 'Lucknow',
      state: 'UP',
      postalCode: '226001',
      country: 'India',
      addressType: 'HOME' as const,
    };
    const commonItem = {
      productId: new mongoose.Types.ObjectId(),
      variantId: new mongoose.Types.ObjectId(),
      productName: 'Classic Kurta',
      productImage: 'https://example.com/kurta.jpg',
      selectedSize: 'M',
      selectedColor: 'White',
      quantity: 2,
      unitPrice: 700,
      lineTotal: 1400,
    };

    // 1 new unread confirmed order
    await Order.create({
      orderNumber: `DASH-TEST-UNREAD-ORD-${nowTs}`,
      userId: unreadBuyer._id,
      items: [commonItem],
      shippingAddress: commonAddr,
      subtotal: 1400,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1400,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
    });

    // 1 full customer cancellation + 1 partial customer cancellation + 1 admin cancellation
    await Order.create({
      orderNumber: `DASH-TEST-CANC-FULL-${nowTs}`,
      userId: unreadBuyer._id,
      items: [commonItem],
      shippingAddress: commonAddr,
      subtotal: 1400,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1400,
      currency: 'INR',
      status: 'CANCELLED',
      cancelledAt: new Date(nowTs - 3000),
      cancellationSource: 'CUSTOMER',
      paymentStatus: 'PAID',
    });

    await Order.create({
      orderNumber: `DASH-TEST-CANC-PARTIAL-${nowTs}`,
      userId: unreadBuyer._id,
      items: [{ ...commonItem, cancelledQuantity: 1, cancelledAt: new Date(nowTs - 2000), cancellationSource: 'CUSTOMER' }],
      shippingAddress: commonAddr,
      subtotal: 700,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 700,
      currency: 'INR',
      status: 'CONFIRMED',
      partiallyCancelled: true,
      paymentStatus: 'PAID',
    });

    await Order.create({
      orderNumber: `DASH-TEST-CANC-ADMIN-${nowTs}`,
      userId: unreadBuyer._id,
      items: [commonItem],
      shippingAddress: commonAddr,
      subtotal: 1400,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1400,
      currency: 'INR',
      status: 'CANCELLED',
      cancelledAt: new Date(nowTs - 1000),
      cancellationSource: 'ADMIN',
      paymentStatus: 'PAID',
    });

    await ReturnRequest.create({
      orderId: retOrder._id,
      userId: unreadBuyer._id,
      requestType: 'EXCHANGE',
      status: 'REQUESTED',
      customerNote: 'DASH-RET-UNREAD-1',
      items: [{ productId: commonItem.productId, variantId: commonItem.variantId, quantity: 1, reason: 'WRONG_SIZE' }],
    });

    const unreadAdminCtx = { id: unreadAdmin._id.toString(), role: 'ADMIN' };
    const resUnreadPoll = mockRes();
    await getLiveOrderPoll({ user: unreadAdminCtx } as any, resUnreadPoll);
    check(resUnreadPoll.statusCode === 200, 'Unread poll returns HTTP 200');
    check(resUnreadPoll.data?.data?.unreadOrders >= 2, 'unreadOrders counts newly placed non-cancelled orders (>= 2)');
    check(resUnreadPoll.data?.data?.unreadReturns >= 1, 'unreadReturns counts newly created return requests (>= 1)');
    check(
      resUnreadPoll.data?.data?.unreadCancellations === 2,
      'unreadCancellations counts customer full + partial cancellations and ignores ADMIN cancellations (exact 2)'
    );

    // Mark orders seen -> unreadOrders drops to 0 while cancellations & returns stay unread
    const resMarkOrders = mockRes();
    await markAdminSectionSeen({ user: unreadAdminCtx, body: { section: 'orders' } } as any, resMarkOrders);
    check(resMarkOrders.statusCode === 200, 'markAdminSectionSeen(orders) returns HTTP 200');
    check(resMarkOrders.data?.data?.unreadOrders === 0, 'unreadOrders resets to 0 after marking orders seen');
    check(resMarkOrders.data?.data?.unreadReturns >= 1, 'unreadReturns stays non-zero when only orders were marked seen');
    check(resMarkOrders.data?.data?.unreadCancellations === 2, 'unreadCancellations stays non-zero when only orders were marked seen');
    check(resMarkOrders.data?.data?.previousSeenAt === pastTs.toISOString(), 'previousSeenAt returns prior checkpoint timestamp');

    // Mark cancellations seen -> unreadCancellations resets to 0
    const resMarkCancels = mockRes();
    await markAdminSectionSeen({ user: unreadAdminCtx, body: { section: 'cancellations' } } as any, resMarkCancels);
    check(resMarkCancels.data?.data?.unreadCancellations === 0, 'unreadCancellations resets to 0 after marking cancellations seen');
    check(resMarkCancels.data?.data?.unreadReturns >= 1, 'unreadReturns stays untouched after marking cancellations seen');

    // Mark all seen -> all 3 become 0
    const resMarkAll = mockRes();
    await markAdminSectionSeen({ user: unreadAdminCtx, body: { section: 'all' } } as any, resMarkAll);
    check(
      resMarkAll.data?.data?.unreadOrders === 0 &&
        resMarkAll.data?.data?.unreadReturns === 0 &&
        resMarkAll.data?.data?.unreadCancellations === 0,
      'markAdminSectionSeen(all) resets orders, returns, and cancellations to 0'
    );

    // Verify getOrders({ status: 'CANCELLED' }) includes both full CANCELLED and partiallyCancelled orders
    const resCancelledList = mockRes();
    await getOrders({ query: { status: 'CANCELLED', search: `DASH-TEST-CANC-` }, user: unreadAdminCtx } as any, resCancelledList);
    const cancelledItemsList = resCancelledList.data?.data?.items || [];
    check(
      cancelledItemsList.some((o: any) => o.orderNumber === `DASH-TEST-CANC-PARTIAL-${nowTs}`) &&
        cancelledItemsList.some((o: any) => o.orderNumber === `DASH-TEST-CANC-FULL-${nowTs}`),
      'getOrders(status=CANCELLED) includes both full CANCELLED and partiallyCancelled orders'
    );

    // Invalid section returns 400
    const resInvalidSeen = mockRes();
    await markAdminSectionSeen({ user: unreadAdminCtx, body: { section: 'invalid' } } as any, resInvalidSeen);
    check(resInvalidSeen.statusCode === 400, 'markAdminSectionSeen rejects invalid section with HTTP 400');

    // Clean up all test data
    await ReturnRequest.deleteMany({ customerNote: /^DASH-RET-/ });
    await User.deleteMany({ email: /^dash_test_.*@example\.com$/ });
    await Role.deleteMany({ name: /^DASH_TEST_ROLE_/ });
    await Order.deleteMany({ orderNumber: /^DASH-TEST-/ });
    await Product.deleteMany({ name: /^DashLowStockProd/ });

  } catch (err) {
    console.error('Unexpected test runner error:', err);
    failed++;
  } finally {
    await mongoose.disconnect();
    console.log('\nDisconnected from MongoDB');
    console.log(`\nResults: ${passed} passed, ${failed} failed`);
    if (failed > 0) {
      process.exit(1);
    } else {
      console.log('All backend dashboard metrics checks passed successfully!');
      process.exit(0);
    }
  }
}

runTests();
