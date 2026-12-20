import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { addItemToCart, getCart } from '../controllers/cartController';
import { getDashboardMetrics } from '../controllers/adminController';
import { getCustomers } from '../controllers/adminCustomerController';
import { Cart } from '../models/Cart';
import { Product, ProductStatus } from '../models/Product';
import { Category, CategoryStatus } from '../models/Category';
import { Order } from '../models/Order';
import { User, UserRole, UserStatus } from '../models/User';
import { connectSafeTestDb } from './testHelpers';

dotenv.config({ path: '.env' });

function mockReq(user: any, query: Record<string, any> = {}, body: Record<string, any> = {}): any {
  return { user, query, body, params: {}, headers: {} };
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

const nextFn = (err?: any) => {
  if (err) throw err;
};

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║  Fresh Audit Corrections (2026-12-20) Backend Test Suite         ║');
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
    await Cart.deleteMany({});
    await Order.deleteMany({});
    await Product.deleteMany({ slug: /^fac-test-/ });
    await Category.deleteMany({ slug: /^fac-test-/ });
    await User.deleteMany({});

    const cat = await Category.create({
      name: 'FAC Nehru',
      slug: 'fac-test-nehru',
      status: CategoryStatus.ACTIVE,
      displayOrder: 1,
    });
    const prod = await Product.create({
      name: 'Classic Nehru Jacket',
      slug: 'fac-test-nehru-jacket',
      description: 'Test',
      categoryId: cat._id,
      basePrice: 899,
      mrp: 1798,
      images: ['https://example.com/collage.jpg'],
      status: ProductStatus.ACTIVE,
      variants: [
        {
          size: 'L',
          color: 'Midnight Navy',
          hexCode: '#112244',
          sku: 'FAC-NEHRU-NVY-L',
          stock: 10,
          isAvailable: true,
          images: ['https://example.com/navy-l.jpg'],
        },
      ],
    });
    const variantId = (prod.variants[0] as any)._id;

    // ────────────────────────────────────────────────────────────────
    // Correction 1: Cart variantDetails snapshot + legacy fallback
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Correction 1: Cart Variant Snapshot & Legacy Quarantine ---');
    const buyer = await User.create({
      name: 'FAC Buyer',
      email: `fac_buyer_${Date.now()}@example.com`,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    const addRes = mockRes();
    await addItemToCart(
      mockReq(
        { id: buyer._id.toString(), role: UserRole.CUSTOMER },
        {},
        { productId: prod._id.toString(), variantId: variantId.toString(), quantity: 1 }
      ),
      addRes,
      nextFn
    );
    check(addRes.statusCode === 200, 'addItemToCart returns HTTP 200');

    const storedCart = await Cart.findOne({ userId: buyer._id }).lean();
    const storedSnapshot = storedCart?.items?.[0]?.variantDetails;
    check(
      storedSnapshot?.color === 'Midnight Navy' &&
        storedSnapshot?.size === 'L' &&
        storedSnapshot?.sku === 'FAC-NEHRU-NVY-L' &&
        storedSnapshot?.image === 'https://example.com/navy-l.jpg',
      'addItemToCart persists variantDetails snapshot (color, size, sku, image) in Cart collection'
    );

    // Simulate redeploy/product edit deleting the variant
    await Product.updateOne({ _id: prod._id }, { $set: { variants: [] } });

    const cartAfterDeleteRes = mockRes();
    await getCart(mockReq({ id: buyer._id.toString(), role: UserRole.CUSTOMER }), cartAfterDeleteRes, nextFn);
    const quarantinedWithSnap = cartAfterDeleteRes.data?.data?.items?.[0];
    check(
      quarantinedWithSnap?.isAvailable === false &&
        quarantinedWithSnap?.unavailableReason === 'VARIANT_DELETED' &&
        quarantinedWithSnap?.variantDetails?.color === 'Midnight Navy' &&
        quarantinedWithSnap?.variantDetails?.size === 'L' &&
        quarantinedWithSnap?.variantDetails?.sku === 'FAC-NEHRU-NVY-L',
      'Quarantined item with stored snapshot preserves color, size, and SKU after variant deletion'
    );

    // Legacy line without stored variantDetails
    const legacyCartUser = await User.create({
      name: 'FAC Legacy Buyer',
      email: `fac_legacy_${Date.now()}@example.com`,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    await Cart.create({
      userId: legacyCartUser._id,
      items: [{ productId: prod._id, variantId: new mongoose.Types.ObjectId(), quantity: 2 }],
    });

    const legacyCartRes = mockRes();
    await getCart(mockReq({ id: legacyCartUser._id.toString(), role: UserRole.CUSTOMER }), legacyCartRes, nextFn);
    const legacyItem = legacyCartRes.data?.data?.items?.[0];
    check(
      legacyItem?.isAvailable === false &&
        legacyItem?.productId?.name === 'Classic Nehru Jacket' &&
        legacyItem?.variantDetails?.color === '' &&
        legacyItem?.variantDetails?.size === '',
      'Legacy line without snapshot quarantines cleanly with product name and no invented colour/size'
    );

    // ────────────────────────────────────────────────────────────────
    // Correction 3: 12 CUSTOMER users + 3 order-placing ADMIN accounts
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Correction 3: Registered Customers (12) vs Customers Page (15) & Paid ₹937 ---');
    // Already created 2 CUSTOMER users above; create 10 more = 12 CUSTOMER users total
    const extraCustomers = Array.from({ length: 10 }, (_, idx) => ({
      name: `FAC Customer ${idx + 3}`,
      email: `fac_cust_${idx + 3}_${Date.now()}@example.com`,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    }));
    const insertedExtra = await User.insertMany(extraCustomers);

    const adminBuyers = await User.insertMany(
      [1, 2, 3].map((n) => ({
        name: `FAC Admin Buyer ${n}`,
        email: `fac_admin_${n}_${Date.now()}@example.com`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
        emailVerified: true,
        phoneVerified: true,
      }))
    );

    const makePaidOrder = (userId: mongoose.Types.ObjectId, num: string, total: number) => ({
      orderNumber: num,
      userId,
      items: [
        {
          productId: prod._id,
          variantId,
          productName: 'Classic Nehru Jacket',
          productImage: 'https://example.com/navy-l.jpg',
          selectedSize: 'L',
          selectedColor: 'Midnight Navy',
          quantity: 1,
          unitPrice: total,
          lineTotal: total,
        },
      ],
      shippingAddress: {
        fullName: 'Buyer',
        phone: '9999999999',
        addressLine1: '123 Street',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        postalCode: '229001',
        country: 'India',
        addressType: 'HOME' as const,
      },
      subtotal: total,
      discount: 0,
      shipping: 0,
      tax: 0,
      total,
      status: 'DELIVERED',
      paymentStatus: 'PAID',
    });

    // 4 paid orders totalling ₹937 (₹500 on admin buyer + ₹200, ₹137, ₹100 on customer/admin buyers)
    await Order.insertMany([
      makePaidOrder(adminBuyers[0]._id, 'FAC-ORD-1', 500),
      makePaidOrder(adminBuyers[1]._id, 'FAC-ORD-2', 200),
      makePaidOrder(adminBuyers[2]._id, 'FAC-ORD-3', 137),
      makePaidOrder(insertedExtra[0]._id, 'FAC-ORD-4', 100),
    ]);

    const dashRes = mockRes();
    await getDashboardMetrics(mockReq({ id: adminBuyers[0]._id.toString(), role: UserRole.ADMIN }), dashRes);
    const custRes = mockRes();
    await getCustomers(mockReq({ id: adminBuyers[0]._id.toString(), role: UserRole.ADMIN }, { limit: '50' }), custRes);

    const custItems = custRes.data?.data?.items || [];
    const sumPaidOrders = custItems.reduce((s: number, c: any) => s + (c.paidOrderCount || 0), 0);
    const sumPaidAmount = custItems.reduce((s: number, c: any) => s + (c.totalPaidAmount || 0), 0);

    check(
      dashRes.data?.data?.totalCustomers === 12,
      `Dashboard totalCustomers (Registered Customers) is 12 (got ${dashRes.data?.data?.totalCustomers})`
    );
    check(
      custRes.data?.data?.summary?.total === 15,
      `Customers page summary.total (incl. order-placing accounts) is 15 (got ${custRes.data?.data?.summary?.total})`
    );
    check(
      sumPaidOrders === 4 && sumPaidAmount === 937 && dashRes.data?.data?.revenue === 937,
      `Paid orders (${sumPaidOrders}) and Paid spent (₹${sumPaidAmount}) reconcile with dashboard (₹${dashRes.data?.data?.revenue})`
    );

    // Cleanup
    await Cart.deleteMany({});
    await Order.deleteMany({});
    await Product.deleteMany({ _id: prod._id });
    await Category.deleteMany({ _id: cat._id });
    await User.deleteMany({});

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
