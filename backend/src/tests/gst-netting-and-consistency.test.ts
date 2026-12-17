import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { getVerifiedTestMongoUri, assertSafeTestDatabase } from '../config/testDbGuard';
import { User } from '../models/User';
import { Category } from '../models/Category';
import { Product } from '../models/Product';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { Refund } from '../models/Refund';
import { Invoice } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { ReturnRequest } from '../models/ReturnRequest';
import { StoreSettings } from '../models/StoreSettings';
import { NotificationLog } from '../models/NotificationLog';
import { buildAccountingDataset } from '../services/gst/accountingRegisterService';
import { generateCaAccountingWorkbookBuffer } from '../services/gst/excelWorkbookService';
import { createInternalRefund } from '../services/payment/refundService';
import { cancelOrderWithRefund } from '../services/orderCancellationService';
import { getAdminInvoices } from '../controllers/adminOperationsController';
import { getOrderById } from '../controllers/adminController';
import { getAdminReturns } from '../controllers/returnController';

let passed = 0;
let failed = 0;

function pass(name: string) {
  console.log(`  ✅ PASS: ${name}`);
  passed += 1;
}

function fail(name: string, err: unknown) {
  console.error(`  ❌ FAIL: ${name}:`, err);
  failed += 1;
}

async function run() {
  const mongoUri = getVerifiedTestMongoUri();
  await mongoose.connect(mongoUri);
  assertSafeTestDatabase(mongoose.connection);

  // Clean collections in isolated test DB
  await Promise.all([
    User.deleteMany({}),
    Category.deleteMany({}),
    Product.deleteMany({}),
    Order.deleteMany({}),
    Payment.deleteMany({}),
    Refund.deleteMany({}),
    Invoice.deleteMany({}),
    CreditNote.deleteMany({}),
    ReturnRequest.deleteMany({}),
    NotificationLog.deleteMany({}),
    StoreSettings.deleteMany({}),
  ]);

  await StoreSettings.create({
    key: 'default',
    gstConfig: {
      registrationMode: 'REGULAR',
      confirmedByOwnerOrCA: true,
      legalBusinessName: 'Samrat Fashion',
      gstin: '09AABCS1234F1Z5',
      registeredAddress: {
        addressLine1: 'Raebareli',
        city: 'Raebareli',
        state: 'Uttar Pradesh',
        stateCode: '09',
        postalCode: '229402',
      },
      documentNumbering: {
        useFinancialYearSeries: true,
        invoicePrefix: 'SFI',
        billOfSupplyPrefix: 'SFB',
        creditNotePrefix: 'SFC',
        debitNotePrefix: 'SFD',
        commercialNotePrefix: 'SFA',
      },
    },
  });

  const ts = Date.now();
  const customer: any = await User.create({
    name: 'GST Test Customer',
    email: `gst-cust-${ts}@example.com`,
    phone: '9876543210',
    passwordHash: 'hash',
    role: 'CUSTOMER',
    emailVerified: true,
    phoneVerified: true,
  } as any);

  const phoneOnlyCustomer: any = await User.create({
    name: 'WhatsApp Phone User',
    phone: '9876543299',
    role: 'CUSTOMER',
    phoneVerified: true,
  } as any);

  const configuredCat: any = await Category.create({
    name: 'Nehru Jackets',
    slug: `nehru-jackets-${ts}`,
    isActive: true,
    gstTaxConfig: {
      inheritanceMode: 'OVERRIDE',
      hsnCode: '6205',
      gstClassification: 'TAXABLE',
      calculationType: 'FIXED',
      fixedGstRate: 5,
      uqc: 'PCS',
      confirmationStatus: 'CONFIRMED',
    },
  } as any);

  await Category.create({
    name: 'Wall Stories',
    slug: `wall-stories-${ts}`,
    isActive: true,
  } as any);

  const product: any = await Product.create({
    name: 'Test Heritage Kurta',
    slug: `test-kurta-${ts}`,
    description: 'Test heritage kurta description',
    categoryId: configuredCat._id,
    basePrice: 36,
    status: 'ACTIVE',
    variants: [{ color: 'Ivory', size: 'M', sku: `SKU-${ts}`, stock: 20, additionalPrice: 0 }],
  } as any);

  // -------------------------------------------------------------------------
  // FIX 1 & FIX 5: Exact ₹36 UP + ₹32 KA - ₹32 CN + ₹10 Non-GST CN + Commercial Bills
  // -------------------------------------------------------------------------
  const decStart = '2026-12-01';
  const decEnd = '2026-12-31';
  const decDate = new Date('2026-12-17T06:00:00.000Z');

  const ordUp: any = await (Order as any).create({
    orderNumber: `SF-UP-${ts}`,
    userId: customer._id,
    items: [
      {
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        productImage: '/og-image.jpg',
        sku: `SKU-${ts}`,
        selectedColor: 'Ivory',
        selectedSize: 'M',
        quantity: 1,
        unitPrice: 36,
        lineTotal: 36,
      },
    ],
    shippingAddress: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    subtotal: 36,
    discount: 0,
    shipping: 0,
    tax: 1.71,
    total: 36,
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'PAID',
    status: 'CONFIRMED',
    createdAt: decDate,
  });

  const ordKa: any = await (Order as any).create({
    orderNumber: `SF-KA-${ts}`,
    userId: customer._id,
    items: [
      {
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        productImage: '/og-image.jpg',
        sku: `SKU-${ts}`,
        selectedColor: 'Ivory',
        selectedSize: 'M',
        quantity: 1,
        unitPrice: 36,
        lineTotal: 36,
      },
    ],
    shippingAddress: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '2 MG Rd',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
    },
    subtotal: 36,
    discount: 4,
    shipping: 0,
    tax: 1.52,
    total: 32,
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'REFUNDED',
    status: 'CANCELLED',
    createdAt: decDate,
  });

  await (Payment as any).create({
    orderId: ordKa._id,
    userId: customer._id,
    provider: 'RAZORPAY',
    razorpayOrderId: `order_ka_${ts}`,
    razorpayPaymentId: `pay_ka_${ts}`,
    amount: 32,
    refundedAmount: 32,
    status: 'REFUNDED',
    createdAt: decDate,
  });

  await (Invoice as any).create({
    invoiceNumber: 'SFI-26-27-000001',
    documentType: 'TAX_INVOICE',
    financialYear: '26-27',
    orderId: ordUp._id,
    orderNumber: ordUp.orderNumber,
    userId: customer._id,
    status: 'ISSUED',
    issuedAt: decDate,
    customerSnapshot: { name: customer.name, email: customer.email },
    billingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      stateCode: '09',
      postalCode: '226001',
      country: 'India',
    },
    shippingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      stateCode: '09',
      postalCode: '226001',
      country: 'India',
    },
    supplierSnapshot: {
      legalBusinessName: 'Samrat Fashion',
      gstin: '09AABCS1234F1Z5',
      registrationMode: 'REGULAR',
      state: 'Uttar Pradesh',
      stateCode: '09',
    },
    placeOfSupply: 'Uttar Pradesh',
    placeOfSupplyStateCode: '09',
    isInterState: false,
    isB2B: false,
    itemsSnapshot: [
      {
        invoiceLineId: 'line-up-1',
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        sku: `SKU-${ts}`,
        selectedSize: 'M',
        selectedColor: 'Ivory',
        quantity: 1,
        unitPrice: 36,
        lineTotal: 36,
        supplyValue: 36,
        taxableValue: 34.29,
        hsnCode: '6205',
        uqc: 'PCS',
        gstRate: 5,
        cgstRate: 2.5,
        cgstAmount: 0.85,
        sgstRate: 2.5,
        sgstAmount: 0.86,
        igstRate: 0,
        igstAmount: 0,
        totalGst: 1.71,
      },
    ],
    taxBreakup: {
      taxableValue: 34.29,
      cgst: 0.85,
      sgst: 0.86,
      utgst: 0,
      igst: 0,
      cess: 0,
      totalGst: 1.71,
    },
    subtotal: 36,
    discount: 0,
    shipping: 0,
    tax: 1.71,
    total: 36,
    paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 36, currency: 'INR' },
  });

  const invKa: any = await (Invoice as any).create({
    invoiceNumber: 'SFI-26-27-000002',
    documentType: 'TAX_INVOICE',
    financialYear: '26-27',
    orderId: ordKa._id,
    orderNumber: ordKa.orderNumber,
    userId: customer._id,
    status: 'ISSUED',
    issuedAt: decDate,
    customerSnapshot: { name: customer.name, email: customer.email },
    billingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '2 MG Rd',
      city: 'Bengaluru',
      state: 'Karnataka',
      stateCode: '29',
      postalCode: '560001',
      country: 'India',
    },
    shippingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '2 MG Rd',
      city: 'Bengaluru',
      state: 'Karnataka',
      stateCode: '29',
      postalCode: '560001',
      country: 'India',
    },
    supplierSnapshot: {
      legalBusinessName: 'Samrat Fashion',
      gstin: '09AABCS1234F1Z5',
      registrationMode: 'REGULAR',
      state: 'Uttar Pradesh',
      stateCode: '09',
    },
    placeOfSupply: 'Karnataka',
    placeOfSupplyStateCode: '29',
    isInterState: true,
    isB2B: false,
    itemsSnapshot: [
      {
        invoiceLineId: 'line-ka-1',
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        sku: `SKU-${ts}`,
        selectedSize: 'M',
        selectedColor: 'Ivory',
        quantity: 1,
        unitPrice: 36,
        lineTotal: 36,
        allocatedOrderDiscount: 4,
        supplyValue: 32,
        taxableValue: 30.48,
        hsnCode: '6205',
        uqc: 'PCS',
        gstRate: 5,
        cgstRate: 0,
        cgstAmount: 0,
        sgstRate: 0,
        sgstAmount: 0,
        igstRate: 5,
        igstAmount: 1.52,
        totalGst: 1.52,
      },
    ],
    taxBreakup: {
      taxableValue: 30.48,
      cgst: 0,
      sgst: 0,
      utgst: 0,
      igst: 1.52,
      cess: 0,
      totalGst: 1.52,
    },
    subtotal: 36,
    discount: 4,
    shipping: 0,
    tax: 1.52,
    total: 32,
    paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 32, currency: 'INR' },
  });

  await (CreditNote as any).create({
    creditNoteNumber: 'SFC-26-27-000001',
    documentType: 'CREDIT_NOTE',
    financialYear: '26-27',
    originalDocumentType: 'TAX_INVOICE',
    gstAdjustmentEligible: true,
    invoiceId: invKa._id,
    invoiceNumber: invKa.invoiceNumber,
    orderId: ordKa._id,
    orderNumber: ordKa.orderNumber,
    userId: customer._id,
    operationId: `CANCEL-${ordKa._id}`,
    status: 'ISSUED',
    issuedAt: decDate,
    items: [
      {
        invoiceLineId: 'line-ka-1',
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        sku: `SKU-${ts}`,
        selectedSize: 'M',
        selectedColor: 'Ivory',
        quantity: 1,
        unitPrice: 36,
        lineTotal: 36,
        refundAmount: 32,
        hsnCode: '6205',
        uqc: 'PCS',
        gstRate: 5,
        taxableAmount: 30.48,
        cgstAmount: 0,
        sgstAmount: 0,
        utgstAmount: 0,
        igstAmount: 1.52,
        cessAmount: 0,
      },
    ],
    subtotalRefunded: 36,
    discountAdjusted: 4,
    taxRefunded: 1.52,
    taxBreakup: {
      taxableRefunded: 30.48,
      cgstRefunded: 0,
      sgstRefunded: 0,
      utgstRefunded: 0,
      igstRefunded: 1.52,
      cessRefunded: 0,
    },
    totalRefundAmount: 32,
  });

  // Also add ₹10 Commercial Bill + Non-GST-Eligible Credit Note (Fix 1 non-GST CN rule + Fix 5)
  const ordComm: any = await (Order as any).create({
    orderNumber: `SF-COMM-${ts}`,
    userId: customer._id,
    items: [
      {
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        productImage: '/og-image.jpg',
        sku: `SKU-${ts}`,
        selectedColor: 'Ivory',
        selectedSize: 'M',
        quantity: 1,
        unitPrice: 10,
        lineTotal: 10,
      },
    ],
    shippingAddress: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    subtotal: 10,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 10,
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'REFUNDED',
    status: 'CANCELLED',
    createdAt: decDate,
  });

  const invComm: any = await (Invoice as any).create({
    invoiceNumber: 'SFM-26-27-000001',
    documentType: 'COMMERCIAL_BILL',
    financialYear: '26-27',
    orderId: ordComm._id,
    orderNumber: ordComm.orderNumber,
    userId: customer._id,
    status: 'ISSUED',
    issuedAt: decDate,
    taxDataStatus: 'HISTORICAL_UNVERIFIED',
    customerSnapshot: { name: customer.name, email: customer.email },
    billingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    shippingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'UNCONFIGURED' },
    itemsSnapshot: [],
    subtotal: 10,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 10,
    paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 10, currency: 'INR' },
  });

  await (CreditNote as any).create({
    creditNoteNumber: 'SF-CN-2026-000001',
    documentType: 'COMMERCIAL_ADJUSTMENT',
    financialYear: '26-27',
    originalDocumentType: 'COMMERCIAL_BILL',
    gstAdjustmentEligible: false,
    invoiceId: invComm._id,
    invoiceNumber: invComm.invoiceNumber,
    orderId: ordComm._id,
    orderNumber: ordComm.orderNumber,
    userId: customer._id,
    operationId: `CANCEL-${ordComm._id}`,
    status: 'ISSUED',
    issuedAt: decDate,
    items: [],
    subtotalRefunded: 10,
    discountAdjusted: 0,
    taxRefunded: 0,
    totalRefundAmount: 10,
  });

  // -------------------------------------------------------------------------
  // FIX 3: Failed ₹1 Razorpay refund visible in refundsPending & NOT REFUNDED in Invoice Register
  // -------------------------------------------------------------------------
  const ordFail: any = await (Order as any).create({
    orderNumber: `SF-FAIL-${ts}`,
    userId: customer._id,
    items: [
      {
        productId: product._id,
        variantId: product.variants[0]._id,
        productName: product.name,
        productImage: '/og-image.jpg',
        sku: `SKU-${ts}`,
        selectedColor: 'Ivory',
        selectedSize: 'M',
        quantity: 1,
        unitPrice: 1,
        lineTotal: 1,
      },
    ],
    shippingAddress: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    subtotal: 1,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 1,
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'PAID',
    status: 'CANCELLED',
    createdAt: decDate,
  });

  const payFail: any = await (Payment as any).create({
    orderId: ordFail._id,
    userId: customer._id,
    provider: 'RAZORPAY',
    razorpayOrderId: `order_fail_${ts}`,
    razorpayPaymentId: `pay_fail_${ts}`,
    amount: 1,
    refundedAmount: 0,
    status: 'CAPTURED',
    createdAt: decDate,
  });

  await (Refund as any).create({
    orderId: ordFail._id,
    paymentId: payFail._id,
    userId: customer._id,
    idempotencyKey: `FAIL-OP-${ts}`,
    amount: 1,
    currency: 'INR',
    status: 'FAILED',
    reason: 'Simulated gateway failure',
    initiatedBy: customer._id,
    initiatedByRole: 'CUSTOMER',
    createdAt: decDate,
  });

  await (Invoice as any).create({
    invoiceNumber: 'SFM-26-27-000002',
    documentType: 'COMMERCIAL_BILL',
    financialYear: '26-27',
    orderId: ordFail._id,
    orderNumber: ordFail.orderNumber,
    userId: customer._id,
    status: 'ISSUED',
    issuedAt: decDate,
    taxDataStatus: 'HISTORICAL_UNVERIFIED',
    customerSnapshot: { name: customer.name, email: customer.email },
    billingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    shippingAddressSnapshot: {
      fullName: 'Customer',
      phone: '9876543210',
      addressLine1: '1 Main Rd',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      postalCode: '226001',
      country: 'India',
    },
    supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'UNCONFIGURED' },
    itemsSnapshot: [],
    subtotal: 1,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 1,
    paymentSnapshot: { provider: 'RAZORPAY', method: 'ONLINE_PREPAID', status: 'PAID', amount: 1, currency: 'INR' },
  });

  // -------------------------------------------------------------------------
  // ASSERT FIX 1, 3, 4, 5, 9 on buildAccountingDataset & Excel Workbook
  // -------------------------------------------------------------------------
  const dataset = await buildAccountingDataset({
    preset: 'custom',
    startDate: decStart,
    endDate: decEnd,
  });

  try {
    assert.strictEqual(dataset.summary.taxableSales, 34.29);
    assert.strictEqual(dataset.summary.cgst, 0.85);
    assert.strictEqual(dataset.summary.sgst, 0.86);
    assert.strictEqual(dataset.summary.igst, 0);
    assert.strictEqual(dataset.summary.totalGst, 1.71);
    assert.strictEqual(dataset.summary.grossTaxableSales, 64.77);
    assert.strictEqual(dataset.summary.grossTotalGst, 3.23);
    assert.strictEqual(dataset.summary.creditNoteAdjustments, 42); // ₹32 + ₹10
    assert.strictEqual(dataset.summary.creditNoteTaxAdjustments, 1.52); // only GST-eligible ₹32 CN
    assert.strictEqual(dataset.summary.commercialBillAmount, 11); // ₹10 + ₹1
    assert.strictEqual(dataset.summary.netAccountingSales, 37); // (36 + 32 + 10 + 1) - (32 + 10)
    assert.strictEqual(dataset.returnWorking.b2c.taxableValue, 34.29);
    assert.strictEqual(dataset.returnWorking.b2c.igst, 0);
    assert.strictEqual(dataset.hsnSummary[0].taxableValue, 34.29);
    assert.strictEqual(dataset.hsnSummary[0].totalGst, 1.71);
    assert.strictEqual(dataset.rateSummary[0].taxableValue, 34.29);
    assert.strictEqual(dataset.rateSummary[0].totalGst, 1.71);
    pass('Fix 1 & 5: GST summary, HSN, State, Rate, ReturnWorking net ₹36+₹32-₹32 to ₹34.29 / ₹1.71 and exclude ₹10 non-GST CN from GST totals');
  } catch (err) {
    fail('Fix 1 & 5: GST netting', err);
  }

  try {
    const wbBuf = await generateCaAccountingWorkbookBuffer(dataset);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(wbBuf as any);
    const wsRet = wb.getWorksheet('Applicable GST Return Working')!;
    const gstr3bRow = wsRet.getRow(4);
    assert.strictEqual(gstr3bRow.getCell(3).value, 34.29);
    assert.strictEqual(gstr3bRow.getCell(4).value, 0.85);
    assert.strictEqual(gstr3bRow.getCell(5).value, 0.86);
    assert.strictEqual(gstr3bRow.getCell(6).value, 0);
    pass('Fix 1: Excel workbook Applicable GST Return Working exports net ₹34.29 / CGST ₹0.85 / SGST ₹0.86 / IGST ₹0');
  } catch (err) {
    fail('Fix 1: Excel workbook export netting', err);
  }

  try {
    assert.strictEqual(dataset.summary.refundsPending, 1);
    assert.strictEqual(dataset.summary.failedRefundAttemptsCount, 1);
    const invKaInDataset = dataset.invoices.find((i) => i.invoiceNumber === 'SFI-26-27-000002')!;
    assert.strictEqual(invKaInDataset.paymentSnapshot.status, 'REFUNDED');
    const invFailInDataset = dataset.invoices.find((i) => i.invoiceNumber === 'SFM-26-27-000002')!;
    assert.strictEqual(invFailInDataset.paymentSnapshot.status, 'PAID');
    pass('Fix 3 & 4: Failed ₹1 refund surfaces in refundsPending (₹1), refunded invoice shows REFUNDED, failed-refund invoice stays PAID');
  } catch (err) {
    fail('Fix 3 & 4: Failed refund & payment status consistency', err);
  }

  try {
    const wallWarning = dataset.exceptions.find((e) => e.entity === 'CATEGORY' && e.ref === 'Wall Stories');
    assert.ok(wallWarning, 'Expected Wall Stories unconfigured category warning');
    const configuredWarning = dataset.exceptions.find((e) => e.entity === 'CATEGORY' && e.ref === 'Nehru Jackets');
    assert.ok(!configuredWarning, 'Configured category must not warn');
    pass('Fix 9: Unconfigured category "Wall Stories" surfaces GST exception warning while configured category does not');
  } catch (err) {
    fail('Fix 9: Unconfigured category warning', err);
  }

  // -------------------------------------------------------------------------
  // FIX 2 & FIX 4 & FIX 7: Offline ₹990 cash order return/refund -> CN + reservation + terminal settlement
  // -------------------------------------------------------------------------
  try {
    const ordCash: any = await (Order as any).create({
      orderNumber: `SF-CASH-${ts}`,
      userId: customer._id,
      items: [
        {
          productId: product._id,
          variantId: product.variants[0]._id,
          productName: product.name,
          productImage: '/og-image.jpg',
          sku: `SKU-${ts}`,
          selectedColor: 'Ivory',
          selectedSize: 'M',
          quantity: 1,
          unitPrice: 990,
          lineTotal: 990,
        },
      ],
      shippingAddress: {
        fullName: 'Customer',
        phone: '9876543210',
        addressLine1: '1 Main Rd',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
      },
      subtotal: 990,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 990,
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      status: 'DELIVERED',
      createdAt: decDate,
    });

    const payCash: any = await (Payment as any).create({
      orderId: ordCash._id,
      userId: customer._id,
      provider: 'CASH',
      isOffline: true,
      manualPaymentMode: 'CASH',
      amount: 990,
      status: 'CAPTURED',
      createdAt: decDate,
    });

    const invCash: any = await (Invoice as any).create({
      invoiceNumber: 'SFM-26-27-000003',
      documentType: 'COMMERCIAL_BILL',
      financialYear: '26-27',
      orderId: ordCash._id,
      orderNumber: ordCash.orderNumber,
      userId: customer._id,
      status: 'ISSUED',
      issuedAt: decDate,
      taxDataStatus: 'HISTORICAL_UNVERIFIED',
      customerSnapshot: { name: customer.name, email: customer.email },
      billingAddressSnapshot: {
        fullName: 'Customer',
        phone: '9876543210',
        addressLine1: '1 Main Rd',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
      },
      shippingAddressSnapshot: {
        fullName: 'Customer',
        phone: '9876543210',
        addressLine1: '1 Main Rd',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
      },
      supplierSnapshot: { legalBusinessName: 'Samrat Fashion', registrationMode: 'UNCONFIGURED' },
      itemsSnapshot: [
        {
          invoiceLineId: 'line-cash-1',
          productId: product._id,
          variantId: product.variants[0]._id,
          productName: product.name,
          sku: `SKU-${ts}`,
          selectedSize: 'M',
          selectedColor: 'Ivory',
          quantity: 1,
          unitPrice: 990,
          lineTotal: 990,
        },
      ],
      subtotal: 990,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 990,
      paymentSnapshot: { provider: 'RAZORPAY', method: 'METHOD_NOT_RECORDED', status: 'PAID', amount: 990, currency: 'INR' },
    });

    const retDoc: any = await (ReturnRequest as any).create({
      orderId: ordCash._id,
      userId: customer._id,
      items: [{ productId: product._id, variantId: product.variants[0]._id, sku: `SKU-${ts}`, selectedSize: 'M', selectedColor: 'Ivory', quantity: 1, reason: 'WRONG_SIZE' }],
      reason: 'Size issue',
      status: 'ACCEPTED',
      calculatedRefundAmount: 990,
      creditNoteLines: [
        {
          invoiceLineId: 'line-cash-1',
          productId: product._id,
          variantId: product.variants[0]._id,
          productName: product.name,
          sku: `SKU-${ts}`,
          selectedSize: 'M',
          selectedColor: 'Ivory',
          quantity: 1,
          unitPrice: 990,
          lineTotal: 990,
          refundAmount: 990,
        },
      ],
      creditNoteSubtotalRefunded: 990,
      creditNoteDiscountAdjusted: 0,
      creditNoteTotalRefundAmount: 990,
    });

    const opKey = `OFFLINE-RET-${retDoc._id}`;
    const res1 = await createInternalRefund({
        orderId: ordCash._id.toString(),
      amount: 990,
      reason: 'Cash return refund',
      returnId: retDoc._id,
      operationId: opKey,
      actorId: customer._id.toString(),
      actorRole: 'ADMIN',
      offlineRefundDetails: { alreadyPaid: true, mode: 'CASH', referenceId: `CASH-REF-${ts}` },
    });

    // Idempotent retry
    await createInternalRefund({
        orderId: ordCash._id.toString(),
      amount: 990,
      reason: 'Cash return refund',
      returnId: retDoc._id,
      operationId: opKey,
      actorId: customer._id.toString(),
      actorRole: 'ADMIN',
      offlineRefundDetails: { alreadyPaid: true, mode: 'CASH', referenceId: `CASH-REF-${ts}` },
    });

    const cnsForCash = await CreditNote.find({ orderId: ordCash._id }).lean();
    assert.strictEqual(cnsForCash.length, 1);
    const updatedPayCash = await Payment.findById(payCash._id).lean();
    assert.strictEqual(updatedPayCash?.refundedAmount, 990);
    assert.strictEqual(updatedPayCash?.pendingRefundAmount || 0, 0);
    assert.strictEqual((updatedPayCash?.refundReservations || []).length, 1);
    assert.strictEqual(updatedPayCash?.refundReservations?.[0].status, 'PROCESSED');
    const updatedRefund = await Refund.findById(res1._id).lean();
    assert.strictEqual(updatedRefund?.accountingSettlementStatus, 'COMPLETED');

    // Fix 4 & 7: Verify getAdminInvoices, getOrderById, getAdminReturns
    let invResp: any;
    await getAdminInvoices(
      { query: { search: ordCash.orderNumber } } as any,
      { status: () => ({ json: (d: any) => { invResp = d; } }) } as any,
      () => {}
    );
    const cashInvRow = invResp.data.items[0];
    assert.strictEqual(cashInvRow.paymentSnapshot.method, 'CASH');
    assert.strictEqual(cashInvRow.paymentSnapshot.status, 'REFUNDED');
    assert.strictEqual(cashInvRow.status, 'REFUNDED');

    let ordDetailResp: any;
    await getOrderById(
      { params: { id: ordCash._id.toString() } } as any,
      { status: () => ({ json: (d: any) => { ordDetailResp = d; } }) } as any
    );
    assert.strictEqual(ordDetailResp.data.invoice.invoiceNumber, invCash.invoiceNumber);
    assert.strictEqual(ordDetailResp.data.creditNotes.length, 1);
    assert.strictEqual(ordDetailResp.data.order.resolvedPaymentDisplay.method, 'CASH');

    let retResp: any;
    await getAdminReturns(
      { query: { search: ordCash.orderNumber } } as any,
      { status: () => ({ json: (d: any) => { retResp = d; } }) } as any,
      () => {}
    );
    assert.strictEqual(retResp.data[0].creditNoteNumber, cnsForCash[0].creditNoteNumber);
    pass('Fix 2, 4, 7: Offline ₹990 return refund issues 1 idempotent CN, records reservation, settles COMPLETED, and surfaces consistent CASH/REFUNDED & doc refs');
  } catch (err) {
    fail('Fix 2, 4, 7: Offline refund & document refs', err);
  }

  // -------------------------------------------------------------------------
  // FIX 8: Cancellation + refund notifications logged even for phone-only user
  // -------------------------------------------------------------------------
  try {
    const ordPhoneCancel: any = await (Order as any).create({
      orderNumber: `SF-PH-${ts}`,
      userId: phoneOnlyCustomer._id,
      items: [
        {
          productId: product._id,
          variantId: product.variants[0]._id,
          productName: product.name,
          productImage: '/og-image.jpg',
          sku: `SKU-${ts}`,
          selectedColor: 'Ivory',
          selectedSize: 'M',
          quantity: 1,
          unitPrice: 100,
          lineTotal: 100,
        },
      ],
      shippingAddress: {
        fullName: 'Phone User',
        phone: '9876543299',
        addressLine1: '1 Main Rd',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
      },
      subtotal: 100,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 100,
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      status: 'CONFIRMED',
    });

    await (Payment as any).create({
      orderId: ordPhoneCancel._id,
      userId: phoneOnlyCustomer._id,
      provider: 'CASH',
      isOffline: true,
      manualPaymentMode: 'CASH',
      amount: 100,
      status: 'CAPTURED',
    });

    await cancelOrderWithRefund({
      orderId: ordPhoneCancel._id.toString(),
      reason: 'Customer cancelled phone order',
      actorId: phoneOnlyCustomer._id.toString(),
      actorRole: 'CUSTOMER',
      source: 'CUSTOMER',
      offlineRefundDetails: { alreadyPaid: true, mode: 'CASH', referenceId: `PH-CASH-${ts}` },
    });

    const logs = await NotificationLog.find({ entityId: ordPhoneCancel._id }).lean();
    const types = logs.map((l) => l.eventType).sort();
    assert.ok(types.includes('ORDER_CANCELLED'), 'Expected ORDER_CANCELLED NotificationLog');
    assert.ok(types.includes('REFUND_PROCESSED'), 'Expected REFUND_PROCESSED NotificationLog');
    pass('Fix 8: Cancellation & refund notifications create ORDER_CANCELLED and REFUND_PROCESSED NotificationLog entries for phone-only user');
  } catch (err) {
    fail('Fix 8: Cancellation & refund notifications', err);
  }

  await mongoose.disconnect();
  console.log(`\nGST Netting & Consistency Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
