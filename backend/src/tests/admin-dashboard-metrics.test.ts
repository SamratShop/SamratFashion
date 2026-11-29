import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { getDashboardMetrics, getDashboardTrend, getDashboardSalesByRange } from '../controllers/adminController';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { WebhookEvent } from '../models/WebhookEvent';
import { NotificationLog } from '../models/NotificationLog';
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

    // Clean up test data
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
