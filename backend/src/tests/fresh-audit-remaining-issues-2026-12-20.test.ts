import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { getCart } from '../controllers/cartController';
import { getCustomers } from '../controllers/adminCustomerController';
import { getDashboardMetrics } from '../controllers/adminController';
import { updateAdminStoreSettings } from '../controllers/storeSettingsController';
import { updateProduct } from '../controllers/adminCatalogController';
import { getProducts, invalidateCatalogCache } from '../controllers/catalogController';
import { Cart } from '../models/Cart';
import { Product, ProductStatus } from '../models/Product';
import { Category, CategoryStatus } from '../models/Category';
import { Order } from '../models/Order';
import { User, UserRole, UserStatus } from '../models/User';
import { AuditLog } from '../models/AuditLog';
import { StoreSettings } from '../models/StoreSettings';
import { connectSafeTestDb } from './testHelpers';

dotenv.config({ path: '.env' });

function mockReq(user: any, query: Record<string, any> = {}, body: Record<string, any> = {}, params: Record<string, any> = {}): any {
  return {
    user,
    query,
    body,
    params,
    headers: {},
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

const nextFn = (err?: any) => {
  if (err) throw err;
};

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║  Fresh Audit Remaining Issues (2026-12-20) Backend Test Suite    ║');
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
    await Product.deleteMany({ slug: /^fa-test-/ });
    await Category.deleteMany({ slug: /^fa-test-/ });
    await User.deleteMany({ email: /^fa_test_.*@example\.com$/ });
    await AuditLog.deleteMany({ action: { $in: ['ADMIN_STORE_SETTINGS_UPDATED', 'ADMIN_PRODUCT_UPDATED'] } });

    const adminUser = await User.create({
      name: 'FA Test Admin',
      email: `fa_test_admin_${Date.now()}@example.com`,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });
    const customerUser = await User.create({
      name: 'FA Test Customer',
      email: `fa_test_cust_${Date.now()}@example.com`,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
      phoneVerified: true,
    });

    const cat1 = await Category.create({ name: 'FA Royal Attire', slug: 'fa-test-royal', status: CategoryStatus.ACTIVE, displayOrder: 1 });
    const cat2 = await Category.create({ name: 'FA Safari Jacket', slug: 'fa-test-safari', status: CategoryStatus.ACTIVE, displayOrder: 2 });

    // ────────────────────────────────────────────────────────────────
    // FIX 1: Cart revalidation (valid stale, deleted variant, archived product, zero stock)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 1: Cart Revalidation ---');
    const validProd = await Product.create({
      name: 'Nehru Jacket Refreshed',
      slug: 'fa-test-nehru',
      description: 'Test product',
      categoryId: cat1._id,
      basePrice: 899,
      mrp: 1798,
      images: ['https://example.com/collage.jpg'],
      status: ProductStatus.ACTIVE,
      variants: [
        {
          size: 'L',
          color: 'Ivory',
          hexCode: '#FFFFF0',
          sku: 'FA-NEHRU-L',
          stock: 15,
          isAvailable: true,
          images: ['https://example.com/ivory-l.jpg'],
        },
        {
          size: 'M',
          color: 'Navy',
          hexCode: '#000080',
          sku: 'FA-NEHRU-M',
          stock: 0,
          isAvailable: true,
          images: ['https://example.com/navy-m.jpg'],
        },
      ],
    });
    const archivedProd = await Product.create({
      name: 'Archived Jacket',
      slug: 'fa-test-archived',
      description: 'Archived product',
      categoryId: cat2._id,
      basePrice: 949,
      mrp: 1998,
      images: ['https://example.com/archived.jpg'],
      status: ProductStatus.ARCHIVED,
      variants: [
        { size: 'XL', color: 'Olive', hexCode: '#556B2F', sku: 'FA-ARCH-XL', stock: 5, isAvailable: true },
      ],
    });

    const validVariantId = (validProd.variants[0] as any)._id;
    const zeroStockVariantId = (validProd.variants[1] as any)._id;
    const deletedVariantId = new mongoose.Types.ObjectId();
    const archivedVariantId = (archivedProd.variants[0] as any)._id;

    // Seed cart with (a) valid variant with stale pricingSnapshot, (b) deleted variant, (c) archived product, (d) zero-stock variant
    await Cart.create({
      userId: customerUser._id,
      items: [
        {
          productId: validProd._id,
          variantId: validVariantId,
          quantity: 1,
          pricingSnapshot: {
            basePrice: 100,
            variantPrice: 100,
            fabricPrice: 0,
            printCharges: 0,
            customizationCharges: 0,
            bulkDiscount: 0,
            tax: 0,
            shipping: 0,
            subtotal: 100,
            total: 100,
            currency: 'INR',
            calculatedAt: new Date(Date.now() - 86400000),
          },
        },
        { productId: validProd._id, variantId: deletedVariantId, quantity: 1 },
        { productId: archivedProd._id, variantId: archivedVariantId, quantity: 1 },
        { productId: validProd._id, variantId: zeroStockVariantId, quantity: 1 },
      ],
    });

    const cartRes = mockRes();
    await getCart(mockReq({ id: customerUser._id.toString(), role: UserRole.CUSTOMER }), cartRes, nextFn);
    const cartItems = cartRes.data?.data?.items || [];
    const cartSummary = cartRes.data?.data?.summary;

    const itemA = cartItems.find((i: any) => String(i.variantId) === String(validVariantId));
    const itemB = cartItems.find((i: any) => String(i.variantId) === String(deletedVariantId));
    const itemC = cartItems.find((i: any) => String(i.variantId) === String(archivedVariantId));
    const itemD = cartItems.find((i: any) => String(i.variantId) === String(zeroStockVariantId));

    check(
      itemA?.isAvailable === true &&
        itemA?.unitPrice === 899 &&
        itemA?.variantDetails?.color === 'Ivory' &&
        itemA?.variantDetails?.size === 'L' &&
        itemA?.variantDetails?.image === 'https://example.com/ivory-l.jpg',
      'Case (a): Valid variant refreshes price (899), color (Ivory), size (L), and variant own image'
    );
    check(
      itemB?.isAvailable === false && itemB?.unavailableReason === 'VARIANT_DELETED' && Boolean(itemB?.unavailableMessage),
      'Case (b): Deleted variant is quarantined with VARIANT_DELETED and customer message'
    );
    check(
      itemC?.isAvailable === false && itemC?.unavailableReason === 'PRODUCT_UNAVAILABLE' && Boolean(itemC?.unavailableMessage),
      'Case (c): Archived product is quarantined with PRODUCT_UNAVAILABLE and customer message'
    );
    check(
      itemD?.isAvailable === false &&
        itemD?.unavailableReason === 'OUT_OF_STOCK' &&
        itemD?.variantDetails?.color === 'Navy' &&
        itemD?.variantDetails?.size === 'M',
      'Case (d): Zero-stock variant reports OUT_OF_STOCK with refreshed color/size details'
    );
    check(
      cartSummary?.subtotal === 899,
      `Cart subtotal reflects only valid lines (expected 899, got ${cartSummary?.subtotal})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 3: Customers page totals reconcile with dashboard/orders
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 3: Customers Reconciliation ---');
    const makeOrder = (userId: mongoose.Types.ObjectId, num: string, total: number, status: any, paymentStatus: any) => ({
      orderNumber: num,
      userId,
      items: [
        {
          productId: validProd._id,
          variantId: validVariantId,
          productName: 'Nehru Jacket',
          productImage: 'https://example.com/ivory-l.jpg',
          selectedSize: 'L',
          selectedColor: 'Ivory',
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
      status,
      paymentStatus,
    });

    await Order.insertMany([
      makeOrder(adminUser._id, 'FA-ORD-1', 500, 'DELIVERED', 'PAID'),
      makeOrder(customerUser._id, 'FA-ORD-2', 437, 'CONFIRMED', 'PAID'),
      makeOrder(customerUser._id, 'FA-ORD-3', 899, 'CANCELLED', 'PENDING'),
      makeOrder(customerUser._id, 'FA-ORD-4', 899, 'PENDING', 'FAILED'),
    ]);

    const dashRes = mockRes();
    await getDashboardMetrics(mockReq({ id: adminUser._id.toString(), role: UserRole.ADMIN }), dashRes);
    const custRes = mockRes();
    await getCustomers(mockReq({ id: adminUser._id.toString(), role: UserRole.ADMIN }, { limit: '50' }), custRes);
    const custItems = custRes.data?.data?.items || [];

    const adminRow = custItems.find((c: any) => String(c._id) === adminUser._id.toString());
    const sumPaidOrders = custItems.reduce((s: number, c: any) => s + (c.paidOrderCount || 0), 0);
    const sumPaidSpent = custItems.reduce((s: number, c: any) => s + (c.totalPaidAmount || 0), 0);

    check(Boolean(adminRow), 'Admin/staff user with a ₹500 paid order is included in Customers list');
    check(
      sumPaidOrders === dashRes.data?.data?.paidOrders && sumPaidOrders === 2,
      `Sum of customer paidOrderCount (${sumPaidOrders}) reconciles with dashboard paidOrders (${dashRes.data?.data?.paidOrders})`
    );
    check(
      sumPaidSpent === dashRes.data?.data?.revenue && sumPaidSpent === 937,
      `Sum of customer totalPaidAmount (₹${sumPaidSpent}) reconciles with dashboard Paid Sales (₹${dashRes.data?.data?.revenue})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 7: Audit log skips no-op saves
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 7: Audit Log No-Op Skip ---');
    await StoreSettings.deleteMany({});
    const adminReqCtx = { id: adminUser._id.toString(), role: UserRole.ADMIN };

    // Initial save
    await updateAdminStoreSettings(
      mockReq(adminReqCtx, {}, { freeShippingThreshold: 999, standardShippingFee: 100 }),
      mockRes(),
      nextFn
    );
    const settingsCountAfterInit = await AuditLog.countDocuments({ action: 'ADMIN_STORE_SETTINGS_UPDATED' });
    // No-op save (identical values)
    await updateAdminStoreSettings(
      mockReq(adminReqCtx, {}, { freeShippingThreshold: 999, standardShippingFee: 100 }),
      mockRes(),
      nextFn
    );
    const settingsCountAfterNoop = await AuditLog.countDocuments({ action: 'ADMIN_STORE_SETTINGS_UPDATED' });
    // Real change
    await updateAdminStoreSettings(
      mockReq(adminReqCtx, {}, { freeShippingThreshold: 799, standardShippingFee: 100 }),
      mockRes(),
      nextFn
    );
    const settingsCountAfterReal = await AuditLog.countDocuments({ action: 'ADMIN_STORE_SETTINGS_UPDATED' });

    check(
      settingsCountAfterNoop === settingsCountAfterInit,
      `No-op store settings save wrote 0 new audit rows (before=${settingsCountAfterInit}, after=${settingsCountAfterNoop})`
    );
    check(
      settingsCountAfterReal === settingsCountAfterNoop + 1,
      `Real store settings change wrote 1 new audit row`
    );

    // Product no-op vs real update
    const prodBeforeCount = await AuditLog.countDocuments({ action: 'ADMIN_PRODUCT_UPDATED', entityId: validProd._id });
    await updateProduct(
      mockReq(adminReqCtx, {}, { name: validProd.name, basePrice: validProd.basePrice }, { id: validProd._id.toString() }),
      mockRes(),
      nextFn
    );
    const prodAfterNoopCount = await AuditLog.countDocuments({ action: 'ADMIN_PRODUCT_UPDATED', entityId: validProd._id });
    await updateProduct(
      mockReq(adminReqCtx, {}, { name: validProd.name, basePrice: 949 }, { id: validProd._id.toString() }),
      mockRes(),
      nextFn
    );
    const prodAfterRealCount = await AuditLog.countDocuments({ action: 'ADMIN_PRODUCT_UPDATED', entityId: validProd._id });

    check(
      prodAfterNoopCount === prodBeforeCount,
      `No-op product update wrote 0 new audit rows (before=${prodBeforeCount}, after=${prodAfterNoopCount})`
    );
    check(
      prodAfterRealCount === prodAfterNoopCount + 1,
      `Real product price change wrote 1 new audit row`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 8: Shop filter counts reflect active filters (e.g. size=2XL)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 8: Shop Facet Counts Under Active Filter ---');
    const safariWith2XL = await Product.create({
      name: 'Safari 2XL Jacket',
      slug: 'fa-test-safari-2xl',
      description: 'Has 2XL',
      categoryId: cat2._id,
      basePrice: 949,
      mrp: 1998,
      images: ['https://example.com/safari.jpg'],
      status: ProductStatus.ACTIVE,
      variants: [
        { size: '2XL', color: 'Khaki', hexCode: '#C3B091', sku: 'FA-SAF-2XL', stock: 10, isAvailable: true },
      ],
    });
    invalidateCatalogCache();

    const shopRes = mockRes();
    await getProducts(mockReq(null, { size: '2XL' }), shopRes, nextFn);
    const catFacets = shopRes.data?.data?.facets?.categories || {};
    check(
      (catFacets[cat2._id.toString()] ?? 0) === 1 && (catFacets[cat1._id.toString()] ?? 0) === 0,
      `size=2XL facet counts show cat2=1 and cat1=0 (got cat2=${catFacets[cat2._id.toString()] ?? 0}, cat1=${catFacets[cat1._id.toString()] ?? 0})`
    );

    // Cleanup
    await Cart.deleteMany({});
    await Order.deleteMany({});
    await Product.deleteMany({ _id: { $in: [validProd._id, archivedProd._id, safariWith2XL._id] } });
    await Category.deleteMany({ _id: { $in: [cat1._id, cat2._id] } });
    await User.deleteMany({ email: /^fa_test_.*@example\.com$/ });
    await AuditLog.deleteMany({ action: { $in: ['ADMIN_STORE_SETTINGS_UPDATED', 'ADMIN_PRODUCT_UPDATED'] } });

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
