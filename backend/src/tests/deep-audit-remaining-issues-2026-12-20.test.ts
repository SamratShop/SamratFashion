import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { connectSafeTestDb } from './testHelpers';
import { AuditLog } from '../models/AuditLog';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { Category } from '../models/Category';
import { Refund } from '../models/Refund';
import { ReturnRequest } from '../models/ReturnRequest';
import { SupportTicket, SupportCategory, SupportPriority, SupportStatus } from '../models/SupportTicket';
import { Invoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { User, UserRole } from '../models/User';
import { getAdminAuditLogs } from '../controllers/adminOperationsController';
import { getOrders as getCustomerOrders } from '../controllers/orderController';
import { getAdminReturnById } from '../controllers/returnController';
import { getMyTickets } from '../controllers/supportController';
import { getCategoryTaxSummary } from '../controllers/adminGstController';
import { getDashboardMetrics } from '../controllers/adminController';
import { buildAccountingDataset } from '../services/gst/accountingRegisterService';
import { REDACTED_VALUE } from '../utils/auditMetadataRedactor';

dotenv.config({ path: '.env' });

function mockReq(opts: { query?: Record<string, any>; params?: Record<string, any>; user?: any } = {}): any {
  return {
    query: opts.query || {},
    params: opts.params || {},
    user: opts.user || { id: new mongoose.Types.ObjectId().toString(), role: 'ADMIN' },
  };
}

function mockRes(): any {
  const res: any = {
    statusCode: 200,
    data: null as any,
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
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  Virasat Club — Deep Audit Remaining Issues Test Suite (20 Dec 2026) ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝\n');

  await connectSafeTestDb();

  let passed = 0;
  let failed = 0;
  const check = (cond: boolean, msg: string) => {
    if (cond) {
      console.log(`  ✅ PASS: ${msg}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${msg}`);
      failed++;
    }
  };

  try {
    await Promise.all([
      AuditLog.deleteMany({ action: 'ADMIN_STORE_SETTINGS_UPDATED' }),
      Order.deleteMany({}),
      Product.deleteMany({ slug: /^deep-audit-/ }),
      Category.deleteMany({ slug: /^deep-audit-/ }),
      Refund.deleteMany({}),
      ReturnRequest.deleteMany({}),
      SupportTicket.deleteMany({}),
      Invoice.deleteMany({}),
      CreditNote.deleteMany({}),
      User.deleteMany({ email: /^deep_audit_.*@example\.com$/ }),
    ]);

    const adminUser = await User.create({
      name: 'Deep Audit Admin',
      email: 'deep_audit_admin@example.com',
      passwordHash: 'hash',
      role: UserRole.SUPER_ADMIN,
    });
    const custUser = await User.create({
      name: 'Deep Audit Customer',
      email: 'deep_audit_cust@example.com',
      passwordHash: 'hash',
      role: UserRole.CUSTOMER,
    });

    // ────────────────────────────────────────────────────────────────
    // FIX 1: Audit Logs redact GSTIN/PAN/address on write & display
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 1: Audit Logs Redact Sensitive Metadata (Write & Display) ---');
    // 1a. Historical raw row inserted directly into collection bypassing Mongoose pre-save
    await AuditLog.collection.insertOne({
      actorId: adminUser._id,
      actorRole: 'SUPER_ADMIN',
      action: 'ADMIN_STORE_SETTINGS_UPDATED',
      entityType: 'StoreSettings',
      entityId: new mongoose.Types.ObjectId(),
      metadata: {
        previous: {
          freeShippingThreshold: 399,
          gstConfig: {
            legalBusinessName: 'Samrat Fashion',
            gstin: '09AABCU9603R1ZM',
            pan: 'AABCU9603R',
            registeredAddress: { line1: 'Secret Lane 42', postalCode: '229402' },
            apiKey: 'rzp_live_secret_12345',
          },
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 1b. New row created via Mongoose AuditLog.create (must be redacted at write time)
    const createdAudit = await AuditLog.create({
      actorId: adminUser._id,
      actorRole: 'SUPER_ADMIN',
      action: 'ADMIN_STORE_SETTINGS_UPDATED',
      entityType: 'StoreSettings',
      entityId: new mongoose.Types.ObjectId(),
      metadata: {
        updated: {
          standardShippingFee: 45,
          gstConfig: {
            legalBusinessName: 'Samrat Fashion',
            gstin: '09AABCU9603R1ZM',
            pan: 'AABCU9603R',
            address: '123 Private Showroom Road',
          },
        },
      },
    });
    const rawStored = await AuditLog.collection.findOne({ _id: createdAudit._id });
    check(
      rawStored?.metadata?.updated?.gstConfig?.gstin === REDACTED_VALUE &&
        rawStored?.metadata?.updated?.gstConfig?.pan === REDACTED_VALUE &&
        rawStored?.metadata?.updated?.gstConfig?.address === REDACTED_VALUE &&
        rawStored?.metadata?.updated?.standardShippingFee === 45 &&
        rawStored?.metadata?.updated?.gstConfig?.legalBusinessName === 'Samrat Fashion',
      'New AuditLog.create stores redacted gstin/pan/address while preserving non-sensitive fields'
    );

    const auditRes = mockRes();
    await getAdminAuditLogs(mockReq({ query: { action: 'ADMIN_STORE_SETTINGS_UPDATED', limit: '10' } }), auditRes, (e) => { throw e; });
    const auditItems: any[] = auditRes.data?.data?.items || [];
    const serializedAudit = JSON.stringify(auditItems);
    check(
      !serializedAudit.includes('09AABCU9603R1ZM') &&
        !serializedAudit.includes('AABCU9603R') &&
        !serializedAudit.includes('Secret Lane 42') &&
        !serializedAudit.includes('rzp_live_secret_12345') &&
        serializedAudit.includes('"freeShippingThreshold":399'),
      'getAdminAuditLogs redacts historical unredacted rows on display while keeping non-sensitive diff fields'
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 2: Customer with 25 orders (23 active + 2 expired unpaid)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 2: Customer Orders Pagination Across 25 Orders ---');
    const orders25: any[] = [];
    for (let i = 1; i <= 25; i++) {
      const isExp = i <= 2;
      orders25.push({
        orderNumber: `SF-2026-25-${String(i).padStart(3, '0')}`,
        userId: custUser._id,
        items: [
          {
            productId: new mongoose.Types.ObjectId(),
            variantId: new mongoose.Types.ObjectId(),
            productName: 'Classic Nehru Jacket',
            productImage: 'https://example.com/p.jpg',
            selectedSize: 'M',
            selectedColor: 'Navy',
            quantity: 1,
            unitPrice: 899,
            lineTotal: 899,
          },
        ],
        shippingAddress: {
          fullName: 'Cust',
          phone: '9876543210',
          addressLine1: 'Line 1',
          city: 'Lucknow',
          state: 'Uttar Pradesh',
          postalCode: '226001',
          country: 'India',
          addressType: 'HOME',
        },
        subtotal: 899,
        discount: 0,
        shipping: 0,
        tax: 0,
        total: 899,
        currency: 'INR',
        paymentMethod: 'RAZORPAY',
        paymentStatus: isExp ? 'PENDING' : 'PAID',
        status: isExp ? 'EXPIRED' : 'DELIVERED',
        createdAt: new Date(Date.now() - i * 60000),
      });
    }
    await Order.insertMany(orders25);

    const p1Res = mockRes();
    await getCustomerOrders(
      mockReq({ query: { page: '1', limit: '20' }, user: { id: custUser._id.toString(), role: 'CUSTOMER' } }),
      p1Res,
      (e: any) => { if (e) throw e; }
    );
    const p2Res = mockRes();
    await getCustomerOrders(
      mockReq({ query: { page: '2', limit: '20' }, user: { id: custUser._id.toString(), role: 'CUSTOMER' } }),
      p2Res,
      (e: any) => { if (e) throw e; }
    );
    check(
      p1Res.data?.data?.length === 20 &&
        p2Res.data?.data?.length === 5 &&
        p1Res.data?.pagination?.total === 25 &&
        p1Res.data?.pagination?.activeTotal === 23 &&
        p1Res.data?.pagination?.totalPages === 2,
      `25 orders paginated across 2 pages (20 + 5), total=25, activeTotal=23`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 3: Return detail effectiveStatus + item name/colour/size/SKU
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 3: Return Detail Item Info & Completed/Refunded Status ---');
    const prodId = new mongoose.Types.ObjectId();
    const varId = new mongoose.Types.ObjectId();
    const catDoc = await Category.create({ name: 'Deep Audit Cat', slug: 'deep-audit-cat', displayOrder: 1 });
    await Product.create({
      _id: prodId,
      name: 'Classic Mandarin Collar Textured Nehru Jacket',
      slug: 'deep-audit-nehru-jacket',
      description: 'Test product',
      basePrice: 990,
      mrp: 1599,
      categoryId: catDoc._id,
      status: ProductStatus.ACTIVE,
      variants: [{ _id: varId, size: 'L', color: 'Sage Green', sku: 'VC-NJ-L-SG', stock: 10 }],
    } as any);
    const retOrd = await Order.create({
      orderNumber: 'SF-2026-608948',
      userId: custUser._id,
      items: [
        {
          productId: prodId,
          variantId: varId,
          sku: 'VC-NJ-L-SG',
          productName: 'Classic Mandarin Collar Textured Nehru Jacket',
          productImage: 'https://example.com/nj.jpg',
          selectedSize: 'L',
          selectedColor: 'Sage Green',
          quantity: 1,
          unitPrice: 990,
          lineTotal: 990,
        },
      ],
      shippingAddress: {
        fullName: 'Cust', phone: '9876543210', addressLine1: 'L1', city: 'Lucknow',
        state: 'Uttar Pradesh', postalCode: '226001', country: 'India', addressType: 'HOME',
      },
      subtotal: 990, discount: 0, shipping: 0, tax: 0, total: 990,
      currency: 'INR', paymentMethod: 'CASH', paymentStatus: 'REFUNDED', status: 'DELIVERED',
    } as any);
    const offRef = await Refund.create({
      orderId: retOrd._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: custUser._id,
      amount: 990,
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'CASH',
      status: 'PROCESSED',
      initiatedBy: adminUser._id,
      initiatedByRole: 'ADMIN',
    });
    const retDoc: any = await ReturnRequest.create({
      orderId: retOrd._id,
      userId: custUser._id,
      items: [{ productId: prodId, variantId: varId, quantity: 1, reason: 'WRONG_SIZE' }],
      status: 'ACCEPTED',
      refundStatus: 'PROCESSED',
      refundId: offRef._id,
    } as any);

    const retDetailRes = mockRes();
    await getAdminReturnById(mockReq({ params: { id: retDoc._id.toString() } }), retDetailRes, (e: any) => { if (e) throw e; });
    const retDetail = retDetailRes.data?.data;
    check(
      retDetail?.effectiveStatus === 'COMPLETED' &&
        retDetail?.refundAmount === 990 &&
        retDetail?.items?.[0]?.productName === 'Classic Mandarin Collar Textured Nehru Jacket' &&
        retDetail?.items?.[0]?.selectedColor === 'Sage Green' &&
        retDetail?.items?.[0]?.selectedSize === 'L' &&
        retDetail?.items?.[0]?.sku === 'VC-NJ-L-SG',
      `Return detail resolves effectiveStatus=COMPLETED, ₹990, and item name/colour/size/SKU`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 4: Support recentOrders excludes expired unpaid attempts
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 4: Support recentOrders Excludes Expired Unpaid Attempts ---');
    const supUser = await User.create({
      name: 'Support Test User',
      email: 'deep_audit_sup@example.com',
      passwordHash: 'hash',
      role: UserRole.CUSTOMER,
    });
    await Order.create([
      {
        orderNumber: 'SF-2026-538411',
        userId: supUser._id,
        items: [{ productId: prodId, variantId: varId, productName: 'Jacket', productImage: 'x', selectedSize: 'M', selectedColor: 'Blue', quantity: 1, unitPrice: 500, lineTotal: 500 }],
        shippingAddress: { fullName: 'S', phone: '9876543210', addressLine1: 'L1', city: 'Lucknow', state: 'UP', postalCode: '226001', country: 'India', addressType: 'HOME' },
        subtotal: 500, discount: 0, shipping: 0, tax: 0, total: 500, currency: 'INR',
        paymentMethod: 'RAZORPAY', paymentStatus: 'PENDING', status: 'PENDING',
      },
      {
        orderNumber: 'SF-2026-692268',
        userId: supUser._id,
        items: [{ productId: prodId, variantId: varId, productName: 'Jacket', productImage: 'x', selectedSize: 'M', selectedColor: 'Blue', quantity: 1, unitPrice: 500, lineTotal: 500 }],
        shippingAddress: { fullName: 'S', phone: '9876543210', addressLine1: 'L1', city: 'Lucknow', state: 'UP', postalCode: '226001', country: 'India', addressType: 'HOME' },
        subtotal: 500, discount: 0, shipping: 0, tax: 0, total: 500, currency: 'INR',
        paymentMethod: 'RAZORPAY', paymentStatus: 'PENDING', status: 'EXPIRED',
      },
    ] as any[]);

    const supRes = mockRes();
    await getMyTickets(mockReq({ user: { id: supUser._id.toString(), role: 'CUSTOMER' } }), supRes, (e) => { throw e; });
    const supOrders = supRes.data?.data?.recentOrders || [];
    check(
      supOrders.length === 1 && supOrders[0]?.orderNumber === 'SF-2026-538411',
      `Support recentOrders excludes EXPIRED unpaid attempt and returns only SF-2026-538411 (got ${supOrders.length})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 6: GST Tax Inheritance totalProducts excludes ARCHIVED
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 6: Active-only Product Count in GST Tax Inheritance ---');
    // Create 1 archived product; active count in our isolated test should exclude it
    const activeBefore = await Product.countDocuments({ status: { $ne: ProductStatus.ARCHIVED } });
    await Product.create({
      name: 'Archived Safari Shirt Jacket',
      slug: 'deep-audit-safari-archived',
      description: 'Archived',
      basePrice: 1200,
      mrp: 1500,
      categoryId: catDoc._id,
      status: ProductStatus.ARCHIVED,
      variants: [{ size: 'M', color: 'Olive Green', sku: 'VC-ARCH-1', stock: 10 }],
    } as any);
    const gstTaxSumRes = mockRes();
    await getCategoryTaxSummary(mockReq(), gstTaxSumRes, (e) => { throw e; });
    check(
      gstTaxSumRes.data?.data?.totalProducts === activeBefore,
      `getCategoryTaxSummary totalProducts (${gstTaxSumRes.data?.data?.totalProducts}) excludes ARCHIVED (active=${activeBefore})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 7: GST FY Commercial Bills nets commercial CNs to cross-foot
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 7: GST FY Commercial Bills Netting Cross-Foots to Net Accounting ---');
    const fyOrderTax = await Order.create({
      orderNumber: 'SF-2026-FYTAX',
      userId: custUser._id,
      items: [{ productId: prodId, variantId: varId, productName: 'Item', productImage: 'x', selectedSize: 'M', selectedColor: 'Navy', quantity: 1, unitPrice: 36, lineTotal: 36 }],
      shippingAddress: { fullName: 'C', phone: '9876543210', addressLine1: 'L1', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India', addressType: 'HOME' },
      subtotal: 36, discount: 0, shipping: 0, tax: 1.71, total: 36, currency: 'INR',
      paymentMethod: 'RAZORPAY', paymentStatus: 'PAID', status: 'DELIVERED',
    } as any);
    const fyInvTax = await Invoice.create({
      invoiceNumber: 'INV-FY-TAX',
      documentType: 'TAX_INVOICE',
      financialYear: '2026-27',
      orderId: fyOrderTax._id,
      orderNumber: fyOrderTax.orderNumber,
      userId: custUser._id,
      status: InvoiceStatus.ISSUED,
      issuedAt: new Date('2026-12-10T10:00:00.000Z'),
      subtotal: 36, discount: 0, shipping: 0, tax: 1.71, total: 36,
      taxBreakup: { taxableValue: 34.29, cgst: 0.85, sgst: 0.86, utgst: 0, igst: 0, cess: 0, totalGst: 1.71 },
      taxDataStatus: 'VERIFIED',
      itemsSnapshot: [],
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'REGULAR' },
      customerSnapshot: { name: 'C', email: 'c@example.com' },
      shippingAddressSnapshot: { fullName: 'C', phone: '9876543210', addressLine1: 'L1', city: 'L', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      billingAddressSnapshot: { fullName: 'C', phone: '9876543210', addressLine1: 'L1', city: 'L', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 36 },
    } as any);
    await Invoice.create({
      invoiceNumber: 'INV-FY-COMM',
      documentType: 'COMMERCIAL_BILL',
      financialYear: '2026-27',
      orderId: retOrd._id,
      orderNumber: retOrd.orderNumber,
      userId: custUser._id,
      status: InvoiceStatus.ISSUED,
      issuedAt: new Date('2026-11-15T10:00:00.000Z'),
      subtotal: 1901, discount: 0, shipping: 0, tax: 0, total: 1901,
      taxDataStatus: 'HISTORICAL_UNVERIFIED',
      itemsSnapshot: [],
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'UNCONFIGURED' },
      customerSnapshot: { name: 'C', email: 'c@example.com' },
      shippingAddressSnapshot: { fullName: 'C', phone: '9876543210', addressLine1: 'L1', city: 'L', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      billingAddressSnapshot: { fullName: 'C', phone: '9876543210', addressLine1: 'L1', city: 'L', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      paymentSnapshot: { provider: 'CASH', method: 'CASH', status: 'PAID', amount: 1901 },
    } as any);
    await CreditNote.create({
      creditNoteNumber: 'SFA-26-27-000001',
      documentType: 'CREDIT_NOTE',
      financialYear: '2026-27',
      operationId: 'COMM-ADJ-1',
      orderId: retOrd._id,
      orderNumber: retOrd.orderNumber,
      invoiceId: fyInvTax._id,
      invoiceNumber: 'INV-FY-COMM',
      userId: custUser._id,
      status: 'ISSUED',
      issuedAt: new Date('2026-11-20T10:00:00.000Z'),
      subtotalRefunded: 10,
      totalRefundAmount: 10,
      taxRefunded: 0,
      cgstRefunded: 0,
      sgstRefunded: 0,
      igstRefunded: 0,
      gstAdjustmentEligible: false,
      itemsSnapshot: [],
    } as any);

    const fyReg = await buildAccountingDataset({ preset: 'financial_year', financialYear: '2026-27' });
    const crossFoot = Math.round((fyReg.summary.taxableSales + fyReg.summary.totalGst + fyReg.summary.netCommercialBillAmount) * 100) / 100;
    check(
      fyReg.summary.commercialBillAmount === 1901 &&
        fyReg.summary.commercialCreditNoteAdjustments === 10 &&
        fyReg.summary.netCommercialBillAmount === 1891 &&
        crossFoot === fyReg.summary.netAccountingSales,
      `FY Commercial Bills gross=1901, CN=10, net=1891; cross-foot (${crossFoot}) === netAccountingSales (${fyReg.summary.netAccountingSales})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 8: Dashboard metrics includes openSupportTickets, pendingRefunds, gstExceptions
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 8: Dashboard Metrics Includes Open Action Counts ---');
    await SupportTicket.create({
      ticketNumber: 'TKT-DEEP-1',
      userId: supUser._id,
      orderId: retOrd._id,
      subject: 'Open ticket',
      category: SupportCategory.OTHER,
      priority: SupportPriority.MEDIUM,
      status: SupportStatus.OPEN,
      messages: [{ senderId: supUser._id, senderRole: 'CUSTOMER', body: 'Help', createdAt: new Date() }],
    } as any);
    await Refund.create({
      orderId: fyOrderTax._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: custUser._id,
      amount: 1,
      refundMode: 'RAZORPAY',
      status: 'FAILED',
      initiatedBy: adminUser._id,
      initiatedByRole: 'ADMIN',
    });

    const dashRes = mockRes();
    await getDashboardMetrics(mockReq(), dashRes);
    const dm = dashRes.data?.data;
    check(
      dm?.openSupportTickets >= 1 &&
        dm?.pendingRefundsCount >= 1 &&
        dm?.pendingRefundsAmount >= 1 &&
        dm?.gstExceptionsCount >= 1,
      `getDashboardMetrics returns openSupportTickets=${dm?.openSupportTickets}, pendingRefunds=${dm?.pendingRefundsCount} (₹${dm?.pendingRefundsAmount}), gstExceptions=${dm?.gstExceptionsCount}`
    );

    console.log(`\n══════════════════════════════════════════════════════════════════════`);
    console.log(`  Results: ${passed} passed, ${failed} failed`);
    console.log(`══════════════════════════════════════════════════════════════════════\n`);
    if (failed > 0) process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Test suite error:', err);
  process.exit(1);
});
