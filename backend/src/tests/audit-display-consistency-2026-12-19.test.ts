import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { connectSafeTestDb } from './testHelpers';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { Refund } from '../models/Refund';
import { Invoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { ReturnRequest } from '../models/ReturnRequest';
import { User, UserRole } from '../models/User';
import { getDashboardMetrics, getDashboardSalesByRange, getOrders, getOrderById } from '../controllers/adminController';
import { getOrders as getCustomerOrders } from '../controllers/orderController';
import { getAdminReturns, getAdminReturnById } from '../controllers/returnController';
import { getAdminInvoices, exportAdminInvoicesCsv } from '../controllers/adminOperationsController';
import { getInvoiceByOrder } from '../controllers/invoiceController';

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
    headers: {} as Record<string, string>,
    data: null as any,
    csvBody: '' as string,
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
    send(body: any) {
      this.csvBody = String(body);
      return this;
    },
  };
  return res;
}

function makeOrderDoc(overrides: Record<string, any> = {}): any {
  const id = new mongoose.Types.ObjectId();
  return {
    _id: id,
    orderNumber: `SF-TEST-${id.toString().slice(-6).toUpperCase()}`,
    userId: new mongoose.Types.ObjectId(),
    items: [
      {
        productId: new mongoose.Types.ObjectId(),
        variantId: new mongoose.Types.ObjectId(),
        productName: 'Classic Mandarin Collar Textured Nehru Jacket',
        productImage: 'https://example.com/jacket.jpg',
        selectedSize: 'L',
        selectedColor: 'Navy',
        quantity: 1,
        unitPrice: 990,
        lineTotal: 990,
      },
    ],
    shippingAddress: {
      fullName: 'Audit Test User',
      phone: '9876543210',
      addressLine1: '123 Test St',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
      addressType: 'HOME' as const,
    },
    subtotal: 990,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 990,
    currency: 'INR',
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'PENDING',
    status: 'PENDING',
    isArchived: false,
    ...overrides,
  };
}

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║  Virasat Club — Production Audit Display/Consistency Test Suite  ║');
  console.log('╚══════════════════════════════════════════════════════════════════╝\n');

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
      Order.deleteMany({}),
      Payment.deleteMany({}),
      Refund.deleteMany({}),
      Invoice.deleteMany({}),
      CreditNote.deleteMany({}),
      ReturnRequest.deleteMany({}),
      User.deleteMany({ email: /^audit_disp_.*@example\.com$/ }),
    ]);

    const adminId = new mongoose.Types.ObjectId();

    // ────────────────────────────────────────────────────────────────
    // FIX 2: Admin dashboard status counts sum === Total Orders (13 = 8 active + 5 archived)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 2: Admin Dashboard Status Counts Sum === Total Orders ---');
    const now = new Date();
    const ordersMix = [
      makeOrderDoc({ status: 'PENDING', paymentStatus: 'PENDING', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'CONFIRMED', paymentStatus: 'PAID', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'DELIVERED', paymentStatus: 'PAID', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'DELIVERED', paymentStatus: 'PAID', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'DELIVERED', paymentStatus: 'REFUNDED', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'CANCELLED', paymentStatus: 'REFUNDED', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'CANCELLED', paymentStatus: 'PAID', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'CANCELLED', paymentStatus: 'FAILED', isArchived: false, createdAt: now }),
      makeOrderDoc({ status: 'EXPIRED', paymentStatus: 'FAILED', isArchived: true, createdAt: now }),
      makeOrderDoc({ status: 'EXPIRED', paymentStatus: 'FAILED', isArchived: true, createdAt: now }),
      makeOrderDoc({ status: 'EXPIRED', paymentStatus: 'FAILED', isArchived: true, createdAt: now }),
      makeOrderDoc({ status: 'PENDING', paymentStatus: 'FAILED', isArchived: true, createdAt: now }),
      makeOrderDoc({ status: 'PENDING', paymentStatus: 'FAILED', isArchived: true, createdAt: now }),
    ];
    await Order.insertMany(ordersMix);

    const dashRes = mockRes();
    await getDashboardMetrics(mockReq(), dashRes);
    const d = dashRes.data?.data;
    const dashSum =
      (d?.pendingOrders || 0) +
      (d?.confirmedOrders || 0) +
      (d?.processingOrders || 0) +
      (d?.shippedOrders || 0) +
      (d?.deliveredOrders || 0) +
      (d?.cancelledOrders || 0) +
      (d?.failedPayments || 0);

    check(dashRes.statusCode === 200, 'getDashboardMetrics returns 200');
    check(d?.totalOrders === 13, `Dashboard totalOrders === 13 (got ${d?.totalOrders})`);
    check(dashSum === d?.totalOrders, `Dashboard status sum (${dashSum}) === totalOrders (${d?.totalOrders})`);

    const salesRes = mockRes();
    await getDashboardSalesByRange(mockReq({ query: { preset: '30d' } }), salesRes);
    const s = salesRes.data?.data;
    const salesSum =
      (s?.pendingOrders || 0) +
      (s?.confirmedOrders || 0) +
      (s?.processingOrders || 0) +
      (s?.shippedOrders || 0) +
      (s?.deliveredOrders || 0) +
      (s?.cancelledOrders || 0) +
      (s?.failedPayments || 0);
    check(s?.totalOrders === 13, `Sales analytics totalOrders === 13 (got ${s?.totalOrders})`);
    check(salesSum === s?.totalOrders, `Sales analytics status sum (${salesSum}) === totalOrders (${s?.totalOrders})`);

    const ordersListRes = mockRes();
    await getOrders(mockReq(), ordersListRes);
    const listSummary = ordersListRes.data?.data?.summary;
    const listTotalAll = (listSummary?.totalOrders || 0) + (listSummary?.archivedOrders || 0);
    check(
      listSummary?.totalOrders === 8 && listSummary?.archivedOrders === 5 && listTotalAll === d?.totalOrders,
      `Orders list active (8) + archived (5) = ${listTotalAll} === Dashboard totalOrders (${d?.totalOrders})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 3: Account overview order count matches orders list (1 active + 1 expired)
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 3: Customer /orders activeTotal vs total ---');
    const custUser = await User.create({
      name: 'Audit Customer',
      email: 'audit_disp_cust@example.com',
      passwordHash: 'hash',
      role: UserRole.CUSTOMER,
    });
    await Order.insertMany([
      makeOrderDoc({
        orderNumber: 'SF-2026-538411',
        userId: custUser._id,
        status: 'PENDING',
        paymentStatus: 'FAILED',
      }),
      makeOrderDoc({
        orderNumber: 'SF-2026-538412',
        userId: custUser._id,
        status: 'EXPIRED',
        paymentStatus: 'PENDING',
      }),
    ]);

    const custOrdersRes = mockRes();
    await getCustomerOrders(
      mockReq({ query: { limit: '1' }, user: { id: custUser._id.toString(), role: 'USER' } }),
      custOrdersRes,
      (err: any) => { if (err) throw err; }
    );
    check(custOrdersRes.statusCode === 200, 'Customer getOrders returns 200');
    check(
      custOrdersRes.data?.pagination?.total === 2 && custOrdersRes.data?.pagination?.activeTotal === 1,
      `Customer pagination.total === 2 and pagination.activeTotal === 1 (got ${custOrdersRes.data?.pagination?.activeTotal})`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 4: Returns page shows real refund amount (online & offline) & CN reference
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 4: Returns Refund Amount & Credit Note Reference ---');
    const retOrderOffline = await Order.create(
      makeOrderDoc({
        orderNumber: 'SF-2026-608948',
        userId: custUser._id,
        status: 'DELIVERED',
        paymentStatus: 'REFUNDED',
        paymentMethod: 'CASH',
        total: 990,
      })
    );
    const offlinePaymentId = new mongoose.Types.ObjectId();
    const offlineRefund = await Refund.create({
      orderId: retOrderOffline._id,
      paymentId: offlinePaymentId,
      userId: custUser._id,
      amount: 990,
      refundMode: 'OFFLINE_MANUAL',
      manualPaymentMode: 'CASH',
      status: 'PROCESSED',
      reason: 'Customer return',
      initiatedBy: adminId,
      initiatedByRole: 'ADMIN',
    });
    const retOffline: any = await ReturnRequest.create({
      orderId: retOrderOffline._id,
      userId: custUser._id,
      items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'WRONG_SIZE' }],
      status: 'APPROVED',
      refundStatus: 'PROCESSED',
      refundId: offlineRefund._id,
      calculatedRefundAmount: 0,
    } as any);

    const retOrderCn = await Order.create(
      makeOrderDoc({
        orderNumber: 'SF-2026-644211',
        userId: custUser._id,
        status: 'DELIVERED',
        paymentStatus: 'REFUNDED',
        total: 32,
      })
    );
    const onlineRefund = await Refund.create({
      orderId: retOrderCn._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: custUser._id,
      amount: 32,
      refundMode: 'RAZORPAY',
      status: 'PROCESSED',
      reason: 'Return accepted',
      initiatedBy: adminId,
      initiatedByRole: 'ADMIN',
    });
    const retCn: any = await ReturnRequest.create({
      orderId: retOrderCn._id,
      userId: custUser._id,
      items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'DEFECTIVE' }],
      status: 'COMPLETED',
      refundStatus: 'PROCESSED',
      refundId: onlineRefund._id,
      calculatedRefundAmount: 32,
    } as any);
    await CreditNote.create({
      creditNoteNumber: 'SFC-26-27-000001',
      documentType: 'CREDIT_NOTE',
      financialYear: '2026-27',
      orderId: retOrderCn._id,
      orderNumber: retOrderCn.orderNumber,
      invoiceId: new mongoose.Types.ObjectId(),
      invoiceNumber: 'SF-26-27-000001',
      refundId: onlineRefund._id,
      operationId: `RETURN-${retCn._id}`,
      userId: custUser._id,
      status: 'ISSUED',
      issuedAt: new Date(),
      totalRefundAmount: 32,
      subtotalRefunded: 32,
      taxableRefunded: 30.48,
      taxRefunded: 1.52,
      cgstRefunded: 0.76,
      sgstRefunded: 0.76,
      igstRefunded: 0,
      gstAdjustmentEligible: true,
      itemsSnapshot: [],
    } as any);

    const retPending = await ReturnRequest.create({
      orderId: retOrderCn._id,
      userId: custUser._id,
      items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'OTHER' }],
      status: 'REQUESTED',
      refundStatus: 'PENDING',
    });

    const returnsRes = mockRes();
    await getAdminReturns(mockReq(), returnsRes, (err: any) => { if (err) throw err; });
    const retRows: any[] = returnsRes.data?.data || [];
    const foundOffline = retRows.find((r) => String(r._id) === String(retOffline._id));
    const foundCn = retRows.find((r) => String(r._id) === String(retCn._id));
    const foundPending = retRows.find((r) => String(r._id) === String(retPending._id));

    check(
      foundOffline?.refundAmount === 990 && foundOffline?.refundStatus === 'PROCESSED' && !foundOffline?.creditNoteNumber,
      `Offline return shows ₹990 PROCESSED with no CN (got ${foundOffline?.refundAmount}, ${foundOffline?.refundStatus})`
    );
    check(
      foundCn?.refundAmount === 32 && foundCn?.creditNoteNumber === 'SFC-26-27-000001',
      `CN return shows ₹32 and SFC-26-27-000001 (got ${foundCn?.refundAmount}, ${foundCn?.creditNoteNumber})`
    );
    check(
      foundPending?.refundAmount === null && foundPending?.refundStatus === 'PENDING',
      `Pending return shows null amount / PENDING (not ₹0-as-processed)`
    );
    check(
      returnsRes.data?.counts?.refundedAmount === 1022 &&
        returnsRes.data?.counts?.completed === 2 &&
        returnsRes.data?.counts?.approved === 0,
      `Returns counts show refundedAmount === 1022, completed === 2, approved === 0`
    );

    const singleRetRes = mockRes();
    await getAdminReturnById(
      mockReq({ params: { id: retOffline._id.toString() } }),
      singleRetRes,
      (err: any) => { if (err) throw err; }
    );
    check(
      singleRetRes.data?.data?.refundAmount === 990 && singleRetRes.data?.data?.refundStatus === 'PROCESSED',
      `getAdminReturnById also enriches offline return with ₹990 PROCESSED`
    );

    // ────────────────────────────────────────────────────────────────
    // FIX 5: Invoice Register must not show REFUNDED when refund FAILED
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 5: Invoice Display Status Derived From Actual Refunds ---');
    const invOrderFailed = await Order.create(
      makeOrderDoc({
        orderNumber: 'SF-2026-815567',
        userId: custUser._id,
        status: 'CANCELLED',
        paymentStatus: 'PAID',
        total: 1,
        initialTotal: 1,
      })
    );
    const invFailed = await Invoice.create({
      invoiceNumber: 'INV-FAIL-001',
      documentType: 'COMMERCIAL_BILL',
      financialYear: '2026-27',
      orderId: invOrderFailed._id,
      orderNumber: invOrderFailed.orderNumber,
      userId: custUser._id,
      status: InvoiceStatus.REFUNDED, // stale stored status!
      issuedAt: new Date(),
      subtotal: 1,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1,
      itemsSnapshot: [],
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'REGULAR' },
      customerSnapshot: { name: 'Audit Customer', email: 'audit_disp_cust@example.com' },
      shippingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      billingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 1 },
    });
    const failedRefundDoc = await Refund.create({
      orderId: invOrderFailed._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: custUser._id,
      amount: 1,
      refundMode: 'RAZORPAY',
      status: 'FAILED',
      reason: 'Cancel',
      initiatedBy: adminId,
      initiatedByRole: 'ADMIN',
    });

    const invOrderPartial = await Order.create(
      makeOrderDoc({
        orderNumber: 'SF-2026-PARTIAL1',
        userId: custUser._id,
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        total: 1000,
      })
    );
    const invPartial = await Invoice.create({
      invoiceNumber: 'INV-PART-001',
      documentType: 'TAX_INVOICE',
      financialYear: '2026-27',
      orderId: invOrderPartial._id,
      orderNumber: invOrderPartial.orderNumber,
      userId: custUser._id,
      status: InvoiceStatus.ISSUED,
      issuedAt: new Date(),
      subtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 47.62,
      total: 1000,
      itemsSnapshot: [],
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'REGULAR' },
      customerSnapshot: { name: 'Audit Customer', email: 'audit_disp_cust@example.com' },
      shippingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      billingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 1000 },
    });
    await Refund.create({
      orderId: invOrderPartial._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: custUser._id,
      amount: 500,
      refundMode: 'RAZORPAY',
      status: 'PROCESSED',
      reason: 'Partial cancel',
      initiatedBy: adminId,
      initiatedByRole: 'ADMIN',
    });

    const invListRes = mockRes();
    await getAdminInvoices(mockReq({ query: { page: '1', limit: '20' } }), invListRes, (e) => { throw e; });
    const invItems: any[] = invListRes.data?.data?.items || [];
    const foundInvFailed = invItems.find((i) => String(i._id) === String(invFailed._id));
    const foundInvPartial = invItems.find((i) => String(i._id) === String(invPartial._id));

    check(
      foundInvFailed?.status === 'ISSUED' && foundInvFailed?.paymentSnapshot?.status === 'PAID',
      `Invoice with FAILED refund shows status ISSUED (non-REFUNDED) and payment PAID (got ${foundInvFailed?.status})`
    );
    check(
      foundInvPartial?.status === 'ISSUED' && foundInvPartial?.paymentSnapshot?.status === 'PARTIALLY_REFUNDED',
      `Partially refunded invoice shows status ISSUED and payment PARTIALLY_REFUNDED`
    );

    const invSingleRes = mockRes();
    await getInvoiceByOrder(mockReq({ params: { id: invOrderFailed._id.toString() } }), invSingleRes, (e) => { throw e; });
    check(
      invSingleRes.data?.data?.status === 'ISSUED',
      `getInvoiceByOrder also derives ISSUED when refund FAILED`
    );

    await Refund.updateOne({ _id: failedRefundDoc._id }, { $set: { status: 'PROCESSED' } });
    const invListAfterRes = mockRes();
    await getAdminInvoices(mockReq({ query: { page: '1', limit: '20' } }), invListAfterRes, (e) => { throw e; });
    const foundInvAfter = (invListAfterRes.data?.data?.items || []).find((i: any) => String(i._id) === String(invFailed._id));
    check(
      foundInvAfter?.status === 'REFUNDED',
      `Same invoice after refund PROCESSED displays REFUNDED (got ${foundInvAfter?.status})`
    );

    const csvRes = mockRes();
    await exportAdminInvoicesCsv(mockReq(), csvRes, (e) => { throw e; });
    check(csvRes.statusCode === 200 && csvRes.csvBody.includes('INV-FAIL-001'), 'CSV export succeeds with derived status');

    // ────────────────────────────────────────────────────────────────
    // FIX 6 (backend): getOrderById includes returns for order detail
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Fix 6 (Backend): getOrderById includes returns ---');
    const orderDetailRes = mockRes();
    await getOrderById(mockReq({ params: { id: retOrderOffline._id.toString() } }), orderDetailRes);
    check(
      Array.isArray(orderDetailRes.data?.data?.returns) && orderDetailRes.data.data.returns.length === 1,
      'getOrderById returns linked ReturnRequest list'
    );

    // ────────────────────────────────────────────────────────────────
    // CORRECTION 1: Invoice status filter matches derived display status
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Correction 1: Invoice Status Filter Matches Derived Display Status ---');
    // Reset failedRefundDoc back to FAILED so INV-FAIL-001 (stored REFUNDED, ₹1) has only FAILED refund
    await Refund.updateOne({ _id: failedRefundDoc._id }, { $set: { status: 'FAILED' } });

    // Create a ₹32 fully refunded invoice (stored ISSUED, PROCESSED refund ₹32)
    const invOrderFull32 = await Order.create(
      makeOrderDoc({
        orderNumber: 'SF-2026-FULL32',
        userId: custUser._id,
        status: 'CANCELLED',
        paymentStatus: 'REFUNDED',
        total: 32,
      })
    );
    await Invoice.create({
      invoiceNumber: 'INV-FULL-032',
      documentType: 'TAX_INVOICE',
      financialYear: '2026-27',
      orderId: invOrderFull32._id,
      orderNumber: invOrderFull32.orderNumber,
      userId: custUser._id,
      status: InvoiceStatus.ISSUED,
      issuedAt: new Date('2026-12-18T10:00:00.000Z'),
      subtotal: 32,
      discount: 0,
      shipping: 0,
      tax: 1.52,
      total: 32,
      itemsSnapshot: [],
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'REGULAR' },
      customerSnapshot: { name: 'Audit Customer', email: 'audit_disp_cust@example.com' },
      shippingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      billingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'REFUNDED', amount: 32 },
    });
    await Refund.create({
      orderId: invOrderFull32._id,
      paymentId: new mongoose.Types.ObjectId(),
      userId: custUser._id,
      amount: 32,
      refundMode: 'RAZORPAY',
      status: 'PROCESSED',
      reason: 'Cancelled',
      initiatedBy: adminId,
      initiatedByRole: 'ADMIN',
    });

    // Create a VOID invoice
    const invOrderVoid = await Order.create(
      makeOrderDoc({
        orderNumber: 'SF-2026-VOID01',
        userId: custUser._id,
        status: 'CANCELLED',
        paymentStatus: 'PENDING',
        total: 500,
      })
    );
    await Invoice.create({
      invoiceNumber: 'INV-VOID-001',
      documentType: 'TAX_INVOICE',
      financialYear: '2026-27',
      orderId: invOrderVoid._id,
      orderNumber: invOrderVoid.orderNumber,
      userId: custUser._id,
      status: InvoiceStatus.VOID,
      issuedAt: new Date('2026-12-17T10:00:00.000Z'),
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 23.81,
      total: 500,
      itemsSnapshot: [],
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'REGULAR' },
      customerSnapshot: { name: 'Audit Customer', email: 'audit_disp_cust@example.com' },
      shippingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      billingAddressSnapshot: { fullName: 'Audit Customer', phone: '9876543210', addressLine1: '123 St', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India' },
      paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PENDING', amount: 500 },
    });

    // 1. status=ISSUED: includes INV-FAIL-001 (stored REFUNDED, FAILED refund) and INV-PART-001 (partial), excludes INV-FULL-032 & INV-VOID-001
    const issuedListRes = mockRes();
    await getAdminInvoices(mockReq({ query: { status: 'ISSUED', page: '1', limit: '20' } }), issuedListRes, (e) => { throw e; });
    const issuedNums = (issuedListRes.data?.data?.items || []).map((i: any) => i.invoiceNumber);
    check(
      issuedNums.includes('INV-FAIL-001') &&
        issuedNums.includes('INV-PART-001') &&
        !issuedNums.includes('INV-FULL-032') &&
        !issuedNums.includes('INV-VOID-001') &&
        issuedListRes.data?.data?.pagination?.total === issuedNums.length,
      `status=ISSUED includes INV-FAIL-001 & INV-PART-001, excludes REFUNDED/VOID, total=${issuedListRes.data?.data?.pagination?.total}`
    );

    const issuedCsvRes = mockRes();
    await exportAdminInvoicesCsv(mockReq({ query: { status: 'ISSUED' } }), issuedCsvRes, (e) => { throw e; });
    check(
      issuedCsvRes.csvBody.includes('INV-FAIL-001') &&
        issuedCsvRes.csvBody.includes('INV-PART-001') &&
        !issuedCsvRes.csvBody.includes('INV-FULL-032') &&
        !issuedCsvRes.csvBody.includes('INV-VOID-001'),
      'CSV status=ISSUED includes INV-FAIL-001 & INV-PART-001, excludes INV-FULL-032 & INV-VOID-001'
    );

    // 2. status=REFUNDED: includes INV-FULL-032 only, excludes INV-FAIL-001 & INV-PART-001 & INV-VOID-001
    const refundedListRes = mockRes();
    await getAdminInvoices(mockReq({ query: { status: 'REFUNDED', page: '1', limit: '20' } }), refundedListRes, (e) => { throw e; });
    const refundedNums = (refundedListRes.data?.data?.items || []).map((i: any) => i.invoiceNumber);
    check(
      refundedNums.includes('INV-FULL-032') &&
        !refundedNums.includes('INV-FAIL-001') &&
        !refundedNums.includes('INV-PART-001') &&
        !refundedNums.includes('INV-VOID-001') &&
        refundedListRes.data?.data?.pagination?.total === refundedNums.length,
      `status=REFUNDED includes INV-FULL-032, excludes INV-FAIL-001/INV-PART-001/INV-VOID-001, pagination.total=${refundedListRes.data?.data?.pagination?.total}`
    );

    const refundedCsvRes = mockRes();
    await exportAdminInvoicesCsv(mockReq({ query: { status: 'REFUNDED' } }), refundedCsvRes, (e) => { throw e; });
    check(
      refundedCsvRes.csvBody.includes('INV-FULL-032') && !refundedCsvRes.csvBody.includes('INV-FAIL-001'),
      'CSV status=REFUNDED includes INV-FULL-032 and excludes INV-FAIL-001'
    );

    // 3. status=VOID: includes INV-VOID-001 only
    const voidListRes = mockRes();
    await getAdminInvoices(mockReq({ query: { status: 'VOID', page: '1', limit: '20' } }), voidListRes, (e) => { throw e; });
    const voidNums = (voidListRes.data?.data?.items || []).map((i: any) => i.invoiceNumber);
    check(
      voidNums.length === 1 && voidNums[0] === 'INV-VOID-001' && voidListRes.data?.data?.pagination?.total === 1,
      `status=VOID returns only INV-VOID-001 with pagination.total=1`
    );

    // 4. Combined filter: status=ISSUED + search=INV-FAIL-001
    const comboSearchRes = mockRes();
    await getAdminInvoices(
      mockReq({ query: { status: 'ISSUED', search: 'INV-FAIL-001', page: '1', limit: '20' } }),
      comboSearchRes,
      (e) => { throw e; }
    );
    check(
      comboSearchRes.data?.data?.items?.length === 1 &&
        comboSearchRes.data?.data?.items?.[0]?.invoiceNumber === 'INV-FAIL-001' &&
        comboSearchRes.data?.data?.pagination?.total === 1,
      'Combined status=ISSUED + search=INV-FAIL-001 returns exact 1 invoice and total=1'
    );

    // 5. Combined filter: status=REFUNDED + date range matching INV-FULL-032 (2026-12-18)
    const comboDateRes = mockRes();
    await getAdminInvoices(
      mockReq({ query: { status: 'REFUNDED', startDate: '2026-12-18', endDate: '2026-12-18', page: '1', limit: '20' } }),
      comboDateRes,
      (e) => { throw e; }
    );
    check(
      comboDateRes.data?.data?.items?.length === 1 &&
        comboDateRes.data?.data?.items?.[0]?.invoiceNumber === 'INV-FULL-032' &&
        comboDateRes.data?.data?.pagination?.total === 1,
      'Combined status=REFUNDED + date range returns INV-FULL-032 and total=1'
    );

    // ────────────────────────────────────────────────────────────────
    // CORRECTION 2: Aggregation-based returns counters match exact semantics
    // ────────────────────────────────────────────────────────────────
    console.log('\n--- Correction 2: Aggregation-Based Returns Counters ---');
    // Currently we have:
    // 1. retOffline (APPROVED -> ACCEPTED shape, refundStatus PROCESSED, ₹990, no CN) => completed +1, refundedAmount +990
    // 2. retCn (COMPLETED, refundStatus PROCESSED, ₹32, with CN) => completed +1, refundedAmount +32
    // 3. retPending (REQUESTED on retOrderCn) => pending +1 (does NOT claim ₹32)
    // Add:
    // 4. pending return with no refund on its own order => pending +1
    // 5. rejected return (REJECTED) => rejected +1
    // 6. cancelled return (CANCELLED) => total only
    // 7. approved return (APPROVED, no refund yet) => approved +1
    await ReturnRequest.updateOne({ _id: retOffline._id }, { $set: { status: 'ACCEPTED' } });
    await ReturnRequest.create([
      {
        orderId: invOrderVoid._id,
        userId: custUser._id,
        items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'OTHER' }],
        status: 'REQUESTED',
        refundStatus: 'PENDING',
      },
      {
        orderId: invOrderVoid._id,
        userId: custUser._id,
        items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'DAMAGED' }],
        status: 'REJECTED',
      },
      {
        orderId: invOrderVoid._id,
        userId: custUser._id,
        items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'OTHER' }],
        status: 'CANCELLED',
      },
      {
        orderId: invOrderVoid._id,
        userId: custUser._id,
        items: [{ productId: new mongoose.Types.ObjectId(), variantId: new mongoose.Types.ObjectId(), quantity: 1, reason: 'WRONG_SIZE' }],
        status: 'APPROVED',
        refundStatus: 'PENDING',
      },
    ] as any[]);

    const aggReturnsRes = mockRes();
    await getAdminReturns(mockReq(), aggReturnsRes, (e) => { throw e; });
    const c = aggReturnsRes.data?.counts;
    check(
      c?.total === 7 &&
        c?.pending === 2 &&
        c?.approved === 1 &&
        c?.completed === 2 &&
        c?.rejected === 1 &&
        c?.refundedAmount === 1022,
      `Aggregated returns counts match exact expected (total=7, pending=2, approved=1, completed=2, rejected=1, refundedAmount=1022); got ${JSON.stringify(c)}`
    );

    console.log(`\n══════════════════════════════════════════════════════════════════`);
    console.log(`  Results: ${passed} passed, ${failed} failed`);
    console.log(`══════════════════════════════════════════════════════════════════\n`);
    if (failed > 0) process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Test suite error:', err);
  process.exit(1);
});
