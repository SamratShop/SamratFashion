import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { connectSafeTestDb, enforceTestRazorpayMock } from './testHelpers';
import {
  validateGstin,
  computeGstinCheckDigit,
  resolveIndianGstState,
  getIndianFinancialYear,
} from '../utils/gstStateCodes';
import {
  ensureHsnMasterSeeded,
  searchHsnMaster,
  suggestHsnForAttributes,
} from '../services/gst/hsnMasterService';
import { Category } from '../models/Category';
import { Product, ProductStatus } from '../models/Product';
import { User, UserRole } from '../models/User';
import { Order } from '../models/Order';
import { Invoice } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { ReturnRequest } from '../models/ReturnRequest';
import { InventoryTransaction } from '../models/InventoryTransaction';
import { StoreSettings } from '../models/StoreSettings';
import {
  resolveTaxConfigForProduct,
  previewCategoryTaxImpact,
  resolveApplicableGstRate,
} from '../services/gst/taxConfigResolver';
import { calculateOrderGst } from '../services/gst/gstCalculationEngine';
import { getOrCreateInvoiceForOrder } from '../controllers/invoiceController';
import { createIdempotentCreditNoteFromInvoice, evaluateGstCreditNoteEligibility } from '../services/gst/creditNoteService';
import { generateInvoicePDFStream } from '../utils/pdfInvoiceGenerator';
import { generateCreditNotePDFStream } from '../utils/pdfCreditNoteGenerator';
import { buildAccountingDataset } from '../services/gst/accountingRegisterService';
import { generateCaAccountingWorkbookBuffer, safeExcelStr } from '../services/gst/excelWorkbookService';
import { syncReturnRequestWithRefund } from '../services/payment/refundService';

let passed = 0;
let failed = 0;

function check(cond: boolean, label: string, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  ✅ PASS: ${label}`);
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function makeSyntheticGstin(stateCode: string, pan = 'AABCS1429B'): string {
  const base14 = `${stateCode}${pan}1Z`;
  return `${base14}${computeGstinCheckDigit(base14)}`;
}

async function pdfToBuffer(doc: PDFKit.PDFDocument, shouldEnd = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    if (shouldEnd) doc.end();
  });
}

async function run() {
  console.log('\n╔════════════════════════════════════════════════════════════════╗');
  console.log('║  Virasat Club — Complete GST Accounting System Test Suite      ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  await connectSafeTestDb();
  enforceTestRazorpayMock(null);

  const createdIds = {
    cats: [] as any[],
    prods: [] as any[],
    users: [] as any[],
    orders: [] as any[],
    invoices: [] as any[],
    cns: [] as any[],
    returns: [] as any[],
  };

  try {
    // ── 1. GSTIN, State Codes & Financial Year ──
    console.log('[1] GSTIN, State Codes & FY Boundaries');
    const validUp = makeSyntheticGstin('09');
    const gstinRes = validateGstin(validUp, '09');
    check(gstinRes.valid === true && gstinRes.stateCode === '09', 'Valid UP GSTIN passes checksum & state match');
    check(validateGstin(validUp, '27').valid === false, 'Mismatched state code in GSTIN is rejected');
    check(validateGstin('09AABCS1429B1Z0', '09').valid === false, 'Invalid GSTIN checksum digit is rejected');

    const chd = resolveIndianGstState('Chandigarh');
    check(Boolean(chd && chd.code === '04' && chd.usesUtgst === true), 'Chandigarh (04) flagged as UTGST');
    const dl = resolveIndianGstState('New Delhi');
    check(Boolean(dl && dl.code === '07' && dl.usesUtgst === false), 'Delhi (07) flagged as SGST (legislature)');

    const mar31 = getIndianFinancialYear(new Date('2027-03-31T18:00:00.000Z')); // 23:30 IST on 31 Mar 2027
    const apr01 = getIndianFinancialYear(new Date('2027-03-31T19:00:00.000Z')); // 00:30 IST on 1 Apr 2027
    check(mar31.financialYear === '2026-27', `31 Mar 23:30 IST belongs to FY 2026-27 (got ${mar31.financialYear})`);
    check(apr01.financialYear === '2027-28', `1 Apr 00:30 IST belongs to FY 2027-28 (got ${apr01.financialYear})`);

    // ── 2. HSN Master ──
    console.log('\n[2] Centralized HSN Master');
    const seedInfo = await ensureHsnMasterSeeded(true);
    check(seedInfo.seeded >= 20, `Seeded ${seedInfo.seeded} official HSN entries (${seedInfo.version})`);
    const search6205 = await searchHsnMaster({ q: '6205' });
    check(search6205.some((h) => h.code === '6205'), 'HSN search finds 6205 (Men woven shirts)');
    const suggestions = await suggestHsnForAttributes({ name: 'Safari Style Modi Jacket Cotton', construction: 'WOVEN' });
    check(suggestions.requiresAdminConfirmation === true && suggestions.suggestions.length > 0, 'HSN suggestion returns ranked matches requiring admin confirmation');

    // ── 3. Category, Subcategory, Product & Variant Inheritance ──
    console.log('\n[3] Category & Product Tax Inheritance');
    const ts = Date.now();
    const mensCat = await Category.create({
      name: `Mens Wear ${ts}`,
      slug: `mens-wear-${ts}`,
      gstTaxConfig: {
        inheritanceMode: 'OVERRIDE',
        hsnCode: '6205',
        hsnDescription: "Men's or boys' shirts, not knitted",
        gstClassification: 'TAXABLE',
        calculationType: 'VALUE_BASED_SLAB',
        slabRules: [
          { minUnitValue: 0, maxUnitValue: 2500, gstRate: 5 },
          { minUnitValue: 2500.01, maxUnitValue: null, gstRate: 18 },
        ],
        uqc: 'PCS',
        confirmationStatus: 'CONFIRMED',
        configVersion: 1,
      },
    });
    const nehruSub = await Category.create({
      name: `Nehru Jackets ${ts}`,
      slug: `nehru-jackets-${ts}`,
      parentCategory: mensCat._id,
      gstTaxConfig: {
        inheritanceMode: 'OVERRIDE',
        hsnCode: '620332',
        hsnDescription: 'Cotton jackets and blazers',
        gstClassification: 'TAXABLE',
        calculationType: 'FIXED',
        fixedGstRate: 5,
        uqc: 'PCS',
        confirmationStatus: 'CONFIRMED',
        configVersion: 1,
      },
    });
    const inheritedSub = await Category.create({
      name: `Casual Shirts ${ts}`,
      slug: `casual-shirts-${ts}`,
      parentCategory: mensCat._id,
      gstTaxConfig: { inheritanceMode: 'INHERIT', confirmationStatus: 'CONFIRMED', configVersion: 1 },
    });
    createdIds.cats.push(mensCat._id, nehruSub._id, inheritedSub._id);

    const prodInherited = await Product.create({
      name: `Mandarin Shirt ${ts}`,
      slug: `mandarin-shirt-${ts}`,
      description: 'Test inherited shirt',
      categoryId: inheritedSub._id,
      basePrice: 1050,
      status: ProductStatus.ACTIVE,
      variants: [
        { size: 'M', color: 'White', sku: `TST-MS-M-${ts}`, stock: 20, additionalPrice: 0, isAvailable: true, images: [] },
        {
          size: 'L',
          color: 'Gold',
          sku: `TST-MS-L-${ts}`,
          stock: 10,
          additionalPrice: 0,
          isAvailable: true,
          images: [],
          gstTaxConfig: {
            inheritanceMode: 'OVERRIDE',
            hsnCode: '621133',
            gstClassification: 'TAXABLE',
            calculationType: 'FIXED',
            fixedGstRate: 18,
            uqc: 'PCS',
            confirmationStatus: 'CONFIRMED',
            configVersion: 1,
          },
        },
      ],
    });
    createdIds.prods.push(prodInherited._id);

    const resInherited = await resolveTaxConfigForProduct(prodInherited, prodInherited.variants[0]._id);
    check(resInherited.hsnCode === '6205' && resInherited.sourceLevel === 'CATEGORY', 'Nested subcategory product inherits parent category HSN 6205');

    const resVariantOverride = await resolveTaxConfigForProduct(prodInherited, prodInherited.variants[1]._id);
    check(resVariantOverride.hsnCode === '621133' && resVariantOverride.sourceLevel === 'VARIANT', 'Variant override takes priority over category');

    const impact = await previewCategoryTaxImpact(mensCat._id.toString());
    check(impact.inheritingProductsCount >= 1, `Category impact preview counts ${impact.inheritingProductsCount} inheriting product(s)`);

    // ── 4. Reverse GST Calculation (Intra-state, Inter-state, UTGST, Rounding, Slabs) ──
    console.log('\n[4] Authoritative Reverse GST Calculation Engine');
    const regularCfg: any = {
      registrationMode: 'REGULAR',
      confirmedByOwnerOrCA: true,
      legalBusinessName: 'Samrat Fashion (Test)',
      tradeName: 'Samrat Fashion',
      brandName: 'Virasat Club',
      gstin: validUp,
      registeredAddress: {
        addressLine1: '101 Heritage Plaza',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        stateCode: '09',
        postalCode: '226001',
        country: 'India',
      },
      contactPhone: '+91 9000000000',
      supportEmail: 'support@virasatclub.com',
      website: 'https://virasatclub.com',
      turnoverAboveFiveCrore: false,
      compositionScheme: { compositionRatePercent: 1, restrictInterstateOutwardSupply: true, mandatoryDeclaration: '' },
      documentNumbering: { invoicePrefix: 'SFINV', billOfSupplyPrefix: 'SFBOS', creditNotePrefix: 'SFCN', debitNotePrefix: 'SFDN', commercialNotePrefix: 'SFCA', useFinancialYearSeries: true },
      configVersion: 1,
      registrationHistory: [],
    };

    const prodFixed5 = await Product.create({
      name: `Nehru Jacket ${ts}`,
      slug: `nehru-jacket-${ts}`,
      description: 'Test fixed 5% jacket',
      categoryId: nehruSub._id,
      basePrice: 1050,
      status: ProductStatus.ACTIVE,
      variants: [{ size: 'L', color: 'Navy', sku: `TST-NJ-${ts}`, stock: 20, additionalPrice: 0, isAvailable: true, images: [] }],
    });
    createdIds.prods.push(prodFixed5._id);

    // Intra-state ₹1,050 @ 5% -> Taxable 1000, CGST 25, SGST 25, Total 1050
    const intra = await calculateOrderGst(
      {
        items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 1050 }],
        orderDiscount: 0,
        shipping: 0,
        shippingAddress: { state: 'Uttar Pradesh', city: 'Lucknow', postalCode: '226001', addressLine1: 'Test' },
      },
      regularCfg
    );
    check(
      intra.documentType === 'TAX_INVOICE' &&
        intra.totals.taxableValue === 1000 &&
        intra.totals.cgst === 25 &&
        intra.totals.sgst === 25 &&
        intra.totals.igst === 0 &&
        intra.totals.grandTotal === 1050,
      'Intra-state ₹1,050 @ 5% -> Taxable ₹1,000, CGST ₹25, SGST ₹25, Payable ₹1,050'
    );

    // Inter-state ₹1,050 @ 5% -> Taxable 1000, IGST 50, Total 1050
    const inter = await calculateOrderGst(
      {
        items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 1050 }],
        orderDiscount: 0,
        shipping: 0,
        shippingAddress: { state: 'Maharashtra', city: 'Mumbai', postalCode: '400001', addressLine1: 'Test' },
      },
      regularCfg
    );
    check(
      inter.isInterState === true &&
        inter.totals.taxableValue === 1000 &&
        inter.totals.igst === 50 &&
        inter.totals.cgst === 0 &&
        inter.totals.grandTotal === 1050,
      'Inter-state ₹1,050 @ 5% -> Taxable ₹1,000, IGST ₹50, Payable ₹1,050'
    );

    // Paise rounding ₹999 @ 5% -> 951.43 + 47.57 = 999.00
    const ordinaryB2b = await calculateOrderGst(
      {
        items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 1050 }],
        orderDiscount: 0, shipping: 0,
        shippingAddress: { state: 'Uttar Pradesh', city: 'Lucknow', postalCode: '226001', addressLine1: 'Test' },
        billingAddress: { state: 'Uttar Pradesh', city: 'Lucknow', postalCode: '226001', addressLine1: 'Test' },
        customerGstin: makeSyntheticGstin('09'),
      }, regularCfg
    );
    check(ordinaryB2b.isB2B && ordinaryB2b.documentType === 'TAX_INVOICE', 'Ordinary B2B sale with matching recipient and delivery jurisdiction is supported');
    let billToShipToBlocked = false;
    try {
      await calculateOrderGst(
        {
          items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 1050 }],
          orderDiscount: 0, shipping: 0,
          shippingAddress: { state: 'Uttar Pradesh', city: 'Lucknow', postalCode: '226001', addressLine1: 'Test' },
          billingAddress: { state: 'Maharashtra', city: 'Mumbai', postalCode: '400001', addressLine1: 'Test' },
          customerGstin: makeSyntheticGstin('27'),
        }, regularCfg
      );
    } catch (e: any) {
      billToShipToBlocked = e?.code === 'B2B_BILL_TO_SHIP_TO_UNSUPPORTED';
    }
    check(billToShipToBlocked, 'Unsupported B2B bill-to/ship-to state split is rejected before payment');

    const round999 = await calculateOrderGst(
      {
        items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 999 }],
        orderDiscount: 0,
        shipping: 0,
        shippingAddress: { state: 'Uttar Pradesh', city: 'Kanpur', postalCode: '208001', addressLine1: 'Test' },
      },
      regularCfg
    );
    check(
      round999.totals.taxableValue === 951.43 &&
        round999.totals.totalGst === 47.57 &&
        round999.totals.grandTotal === 999,
      `Paise-level rounding ₹999 @ 5% -> Taxable ₹${round999.totals.taxableValue}, GST ₹${round999.totals.totalGst}`
    );

    // Value-based slab boundary: ₹3,540 (> 2500) -> 18% (Taxable 3000, IGST 540)
    const slabHigh = await calculateOrderGst(
      {
        items: [{ product: prodInherited, variantIdOrSku: prodInherited.variants[0]._id, productId: prodInherited._id.toString(), productName: prodInherited.name, sku: prodInherited.variants[0].sku, quantity: 1, effectiveUnitPrice: 3540 }],
        orderDiscount: 0,
        shipping: 0,
        shippingAddress: { state: 'Delhi', city: 'New Delhi', postalCode: '110001', addressLine1: 'Test' },
      },
      regularCfg
    );
    check(
      slabHigh.items[0].gstRate === 18 && slabHigh.totals.taxableValue === 3000 && slabHigh.totals.igst === 540,
      'Value-based slab ₹3,540 (> ₹2,500) resolves to 18% GST (Taxable ₹3,000, IGST ₹540)'
    );

    // ── 5. Composition Scheme ──
    console.log('\n[5] Composition Scheme & Interstate Restriction');
    const ambiguousSlab = resolveApplicableGstRate({
      isConfigured: true, isConfirmed: true, hasConflict: false, sourceLevel: 'PRODUCT', sourceId: 'test', sourceName: 'test',
      hsnCode: '6205', gstClassification: 'TAXABLE', calculationType: 'VALUE_BASED_SLAB', uqc: 'PCS', confirmationStatus: 'CONFIRMED', configVersion: 1,
      slabRules: [{ minUnitValue: 0, maxUnitValue: 2500, gstRate: 5 }, { minUnitValue: 2500, maxUnitValue: null, gstRate: 18 }],
    }, 2800);
    check(ambiguousSlab.ambiguous === true && ambiguousSlab.rate === 0, 'Ambiguous inclusive-price slab transition is rejected without selecting a GST rate');

    const compCfg = { ...regularCfg, registrationMode: 'COMPOSITION' as const, compositionScheme: { ...regularCfg.compositionScheme, restrictInterstateOutwardSupply: false } };
    const compIntra = await calculateOrderGst(
      {
        items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 1050 }],
        orderDiscount: 0,
        shipping: 0,
        shippingAddress: { state: 'Uttar Pradesh', city: 'Lucknow', postalCode: '226001', addressLine1: 'Test' },
      },
      compCfg
    );
    check(
      compIntra.documentType === 'BILL_OF_SUPPLY' &&
        compIntra.totals.customerTaxShown === 0 &&
        compIntra.totals.compositionLiabilityWorking === 10.5 &&
        Boolean(compIntra.mandatoryDeclaration?.includes('Composition taxable person')),
      'Composition intra-state issues Bill of Supply with mandatory declaration and ₹0 customer tax'
    );

    let compBlocked = false;
    try {
      await calculateOrderGst(
        {
          items: [{ product: prodFixed5, variantIdOrSku: prodFixed5.variants[0]._id, productId: prodFixed5._id.toString(), productName: prodFixed5.name, sku: prodFixed5.variants[0].sku, quantity: 1, effectiveUnitPrice: 1050 }],
          orderDiscount: 0,
          shipping: 0,
          shippingAddress: { state: 'Maharashtra', city: 'Mumbai', postalCode: '400001', addressLine1: 'Test' },
        },
        compCfg
      );
    } catch (e: any) {
      compBlocked = e?.code === 'COMPOSITION_INTERSTATE_RESTRICTED';
    }
    check(compBlocked, 'Composition interstate outward supply is blocked authoritatively');

    // ── 6. Invoice Issuance, Hindi Unicode PDF, COD & Credit Notes + 20-Sheet XLSX ──
    console.log('\n[6] Invoice Issuance, Hindi PDF, Credit Note & 20-Sheet CA XLSX');
    await StoreSettings.findOneAndUpdate({ key: 'default' }, { $set: { gstConfig: regularCfg } }, { upsert: true });

    const testUser = await User.create({
      name: 'राजेश कुमार शर्मा',
      email: `gst-test-${ts}@example.com`,
      phone: `99${String(ts).slice(-8)}`,
      role: UserRole.CUSTOMER,
    });
    createdIds.users.push(testUser._id);

    const ord = await Order.create({
      orderNumber: `SF-2026-${String(ts).slice(-6)}`,
      userId: testUser._id,
      items: [
        {
          productId: prodFixed5._id,
          variantId: prodFixed5.variants[0]._id,
          productName: prodFixed5.name,
          productImage: 'https://example.com/test.jpg',
          sku: prodFixed5.variants[0].sku,
          selectedSize: 'L',
          selectedColor: 'Navy',
          quantity: 1,
          unitPrice: 1050,
          lineTotal: 1050,
          gstSnapshot: intra.items[0],
        },
      ],
      shippingAddress: {
        fullName: 'राजेश कुमार शर्मा',
        phone: '9876543210',
        addressLine1: '42 हज़रतगंज रोड',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1050,
      discount: 0,
      shipping: 0,
      tax: intra.totals.customerTaxShown,
      total: 1050,
      currency: 'INR',
      status: 'CONFIRMED',
      paymentStatus: 'PENDING',
      paymentMethod: 'COD',
      gstSummarySnapshot: {
        registrationMode: intra.registrationMode,
        documentType: intra.documentType,
        financialYear: intra.financialYear,
        isB2B: false,
        supplierState: intra.supplierState,
        supplierStateCode: intra.supplierStateCode,
        placeOfSupply: intra.placeOfSupply,
        placeOfSupplyStateCode: intra.placeOfSupplyStateCode,
        isInterState: intra.isInterState,
        isUtgst: intra.isUtgst,
        taxableValue: intra.totals.taxableValue,
        cgst: intra.totals.cgst,
        sgst: intra.totals.sgst,
        utgst: intra.totals.utgst,
        igst: intra.totals.igst,
        cess: 0,
        totalGst: intra.totals.totalGst,
        shippingTaxable: 0,
        shippingGst: 0,
        compositionLiabilityWorking: 0,
        configVersion: 1,
        supplierSnapshot: intra.supplierSnapshot,
        taxDeterminationAt: new Date(),
      },
    });
    createdIds.orders.push(ord._id);

    const codInv = await getOrCreateInvoiceForOrder(ord._id.toString());
    createdIds.invoices.push(codInv._id);
    check(
      codInv.documentType === 'TAX_INVOICE' &&
        codInv.invoiceNumber.length <= 16 &&
        codInv.paymentSnapshot.method === 'CASH_ON_DELIVERY' &&
        codInv.paymentSnapshot.collectionStatus === 'PENDING' &&
        codInv.paymentSnapshot.amountOutstanding === 1050,
      `COD Invoice ${codInv.invoiceNumber} (<=16 chars) preserves PENDING collection & ₹1,050 outstanding`
    );

    // Credit Note from COD Invoice
    const cn = await createIdempotentCreditNoteFromInvoice({
      invoice: codInv,
      orderId: ord._id,
      orderNumber: ord.orderNumber,
      userId: testUser._id,
      operationId: `test_cn_${ts}`,
      items: [
        {
          productId: prodFixed5._id,
          productName: prodFixed5.name,
          productImage: 'https://example.com/test.jpg',
          sku: prodFixed5.variants[0].sku,
          selectedSize: 'L',
          selectedColor: 'Navy',
          quantity: 1,
          unitPrice: 1050,
          lineTotal: 1050,
          refundAmount: 1050,
        },
      ],
      subtotalRefunded: 1050,
      discountAdjusted: 0,
      totalRefundAmount: 1050,
      reason: 'Customer return test',
    });
    createdIds.cns.push(cn._id);
    check(
      cn.gstAdjustmentEligible === true &&
        cn.taxBreakup?.cgstRefunded === 25 &&
        cn.taxBreakup?.sgstRefunded === 25,
      `Credit Note ${cn.creditNoteNumber} uses original invoice tax snapshot (CGST ₹25, SGST ₹25)`
    );

    // Cumulative adjustment reservations use the immutable invoice line ID,
    // not a mutable product/SKU lookup. 1000 + 1100 exercises paise rounding
    // while reaching the original 2100 amount exactly.
    const adjustmentInvoiceRaw: any = codInv.toObject();
    delete adjustmentInvoiceRaw._id;
    delete adjustmentInvoiceRaw.id;
    delete adjustmentInvoiceRaw.__v;
    adjustmentInvoiceRaw.invoiceNumber = `SFI-ADJ-${String(ts).slice(-6)}`;
    adjustmentInvoiceRaw.orderId = new mongoose.Types.ObjectId();
    adjustmentInvoiceRaw.orderNumber = `SF-ADJ-${String(ts).slice(-6)}`;
    adjustmentInvoiceRaw.subtotal = 2100;
    adjustmentInvoiceRaw.total = 2100;
    adjustmentInvoiceRaw.tax = 100;
    adjustmentInvoiceRaw.itemsSnapshot = [{
      ...adjustmentInvoiceRaw.itemsSnapshot[0],
      invoiceLineId: new mongoose.Types.ObjectId().toString(),
      quantity: 2, lineTotal: 2100, supplyValue: 2100, taxableValue: 2000,
      cgstAmount: 50, sgstAmount: 50, totalGst: 100,
    }];
    adjustmentInvoiceRaw.taxBreakup = { ...adjustmentInvoiceRaw.taxBreakup, taxableValue: 2000, cgst: 50, sgst: 50, totalGst: 100, shippingTaxable: 0, shippingGst: 0 };
    const adjustmentInvoice = await Invoice.create(adjustmentInvoiceRaw);
    createdIds.invoices.push(adjustmentInvoice._id);
    const adjustmentLine = (amount: number, quantity: number) => ({
      invoiceLineId: adjustmentInvoice.itemsSnapshot[0].invoiceLineId,
      productId: adjustmentInvoice.itemsSnapshot[0].productId,
      productName: adjustmentInvoice.itemsSnapshot[0].productName,
      productImage: adjustmentInvoice.itemsSnapshot[0].productImage,
      sku: adjustmentInvoice.itemsSnapshot[0].sku,
      selectedSize: adjustmentInvoice.itemsSnapshot[0].selectedSize,
      selectedColor: adjustmentInvoice.itemsSnapshot[0].selectedColor,
      quantity, unitPrice: 1050, lineTotal: amount, refundAmount: amount,
    });
    const partialOne = await createIdempotentCreditNoteFromInvoice({ invoice: adjustmentInvoice, orderId: adjustmentInvoice.orderId, orderNumber: adjustmentInvoice.orderNumber, userId: testUser._id, operationId: `partial-one-${ts}`, items: [adjustmentLine(1000, 1)], subtotalRefunded: 1000, discountAdjusted: 0, totalRefundAmount: 1000 });
    const duplicatePartial = await createIdempotentCreditNoteFromInvoice({ invoice: adjustmentInvoice, orderId: adjustmentInvoice.orderId, orderNumber: adjustmentInvoice.orderNumber, userId: testUser._id, operationId: `partial-one-${ts}`, items: [adjustmentLine(1000, 1)], subtotalRefunded: 1000, discountAdjusted: 0, totalRefundAmount: 1000 });
    const partialTwo = await createIdempotentCreditNoteFromInvoice({ invoice: adjustmentInvoice, orderId: adjustmentInvoice.orderId, orderNumber: adjustmentInvoice.orderNumber, userId: testUser._id, operationId: `partial-two-${ts}`, items: [adjustmentLine(1100, 1)], subtotalRefunded: 1100, discountAdjusted: 0, totalRefundAmount: 1100 });
    createdIds.cns.push(partialOne._id, partialTwo._id);
    check(duplicatePartial._id.toString() === partialOne._id.toString() && partialTwo.totalRefundAmount === 1100, 'Duplicate operation is idempotent and sequential partial notes reserve the entire financial amount');
    let overAdjustmentBlocked = false;
    try {
      await createIdempotentCreditNoteFromInvoice({ invoice: adjustmentInvoice, orderId: adjustmentInvoice.orderId, orderNumber: adjustmentInvoice.orderNumber, userId: testUser._id, operationId: `partial-over-${ts}`, items: [adjustmentLine(1, 1)], subtotalRefunded: 1, discountAdjusted: 0, totalRefundAmount: 1 });
    } catch {
      overAdjustmentBlocked = true;
    }
    check(overAdjustmentBlocked, 'Credit note exceeding cumulative quantity/financial capacity is rejected');

    const concurrentRaw: any = adjustmentInvoice.toObject();
    delete concurrentRaw._id; delete concurrentRaw.id; delete concurrentRaw.__v;
    concurrentRaw.invoiceNumber = `SFI-CON-${String(ts).slice(-6)}`;
    concurrentRaw.orderId = new mongoose.Types.ObjectId();
    concurrentRaw.orderNumber = `SF-CON-${String(ts).slice(-6)}`;
    concurrentRaw.itemsSnapshot[0].invoiceLineId = new mongoose.Types.ObjectId().toString();
    concurrentRaw.creditNoteReservationVersion = 0;
    const concurrentInvoice = await Invoice.create(concurrentRaw);
    createdIds.invoices.push(concurrentInvoice._id);
    const concurrentLine = { ...adjustmentLine(1200, 1), invoiceLineId: concurrentInvoice.itemsSnapshot[0].invoiceLineId, productId: concurrentInvoice.itemsSnapshot[0].productId };
    const concurrentResults = await Promise.allSettled(['a', 'b'].map((suffix) => createIdempotentCreditNoteFromInvoice({ invoice: concurrentInvoice, orderId: concurrentInvoice.orderId, orderNumber: concurrentInvoice.orderNumber, userId: testUser._id, operationId: `concurrent-${suffix}-${ts}`, items: [concurrentLine], subtotalRefunded: 1200, discountAdjusted: 0, totalRefundAmount: 1200 })));
    const concurrentIssued = concurrentResults.filter((result) => result.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    createdIds.cns.push(...concurrentIssued.map((result) => result.value._id));
    check(concurrentIssued.length === 1, 'Concurrent credit-note attempts cannot both reserve the same invoice capacity');

    // Three partial adjustments across a non-divisible paise ratio must allocate
    // the final original GST paise, rather than rounding each note independently.
    const thirdsRaw: any = adjustmentInvoice.toObject();
    delete thirdsRaw._id; delete thirdsRaw.id; delete thirdsRaw.__v;
    thirdsRaw.invoiceNumber = `SFI-THIRDS-${String(ts).slice(-6)}`;
    thirdsRaw.orderId = new mongoose.Types.ObjectId();
    thirdsRaw.orderNumber = `SF-THIRDS-${String(ts).slice(-6)}`;
    thirdsRaw.itemsSnapshot[0].invoiceLineId = new mongoose.Types.ObjectId().toString();
    thirdsRaw.itemsSnapshot[0].quantity = 3;
    thirdsRaw.creditNoteReservationVersion = 0;
    const thirdsInvoice = await Invoice.create(thirdsRaw);
    createdIds.invoices.push(thirdsInvoice._id);
    const thirdsLine = { ...adjustmentLine(700, 1), invoiceLineId: thirdsInvoice.itemsSnapshot[0].invoiceLineId, productId: thirdsInvoice.itemsSnapshot[0].productId };
    const thirdsNotes = [];
    for (const part of [1, 2, 3]) {
      thirdsNotes.push(await createIdempotentCreditNoteFromInvoice({ invoice: thirdsInvoice, orderId: thirdsInvoice.orderId, orderNumber: thirdsInvoice.orderNumber, userId: testUser._id, operationId: `third-${part}-${ts}`, items: [thirdsLine], subtotalRefunded: 700, discountAdjusted: 0, totalRefundAmount: 700 }));
    }
    createdIds.cns.push(...thirdsNotes.map((note) => note._id));
    check(
      thirdsNotes.reduce((sum, note) => sum + note.taxRefunded, 0) === 100 &&
        thirdsNotes.reduce((sum, note) => sum + (note.taxBreakup?.cgstRefunded || 0), 0) === 50 &&
        thirdsNotes.reduce((sum, note) => sum + (note.taxBreakup?.sgstRefunded || 0), 0) === 50,
      'Sequential partial notes deterministically allocate all remaining original tax without rounding drift'
    );
    const noteComponentTotal = (note: any) =>
      (note.taxBreakup?.taxableRefunded || 0) +
      (note.taxBreakup?.cgstRefunded || 0) +
      (note.taxBreakup?.sgstRefunded || 0) +
      (note.taxBreakup?.utgstRefunded || 0) +
      (note.taxBreakup?.igstRefunded || 0) +
      (note.taxBreakup?.cessRefunded || 0);
    check(
      thirdsNotes.every((note) => Math.round(noteComponentTotal(note) * 100) === Math.round(note.totalRefundAmount * 100)),
      'Every sequential partial note balances taxable value plus tax components exactly to its adjustment amount'
    );

    // Partial item + shipping adjustments use the same cumulative paise
    // allocation and must finish at the immutable item and shipping capacity.
    const shippingRaw: any = adjustmentInvoice.toObject();
    delete shippingRaw._id; delete shippingRaw.id; delete shippingRaw.__v;
    shippingRaw.invoiceNumber = `SFI-SHIP-${String(ts).slice(-6)}`;
    shippingRaw.orderId = new mongoose.Types.ObjectId();
    shippingRaw.orderNumber = `SF-SHIP-${String(ts).slice(-6)}`;
    shippingRaw.subtotal = 1000;
    shippingRaw.shipping = 105;
    shippingRaw.tax = 52.62;
    shippingRaw.total = 1105;
    shippingRaw.itemsSnapshot = [{
      ...shippingRaw.itemsSnapshot[0],
      invoiceLineId: new mongoose.Types.ObjectId().toString(),
      quantity: 3, unitPrice: 333.33, lineTotal: 1000, supplyValue: 1000,
      taxableValue: 952.38, cgstAmount: 23.81, sgstAmount: 23.81, totalGst: 47.62,
    }];
    shippingRaw.taxBreakup = {
      ...shippingRaw.taxBreakup,
      taxableValue: 1052.38, cgst: 26.31, sgst: 26.31, utgst: 0, igst: 0, cess: 0,
      totalGst: 52.62, shippingTaxable: 100, shippingGst: 5, roundOff: 0,
    };
    shippingRaw.creditNoteReservationVersion = 0;
    const shippingInvoice = await Invoice.create(shippingRaw);
    createdIds.invoices.push(shippingInvoice._id);
    const shippingLine = (amount: number, quantity: number) => ({
      ...adjustmentLine(amount, quantity),
      invoiceLineId: shippingInvoice.itemsSnapshot[0].invoiceLineId,
      productId: shippingInvoice.itemsSnapshot[0].productId,
      unitPrice: 333.33,
      lineTotal: amount,
      refundAmount: amount,
    });
    const shippingPartialOne = await createIdempotentCreditNoteFromInvoice({
      invoice: shippingInvoice, orderId: shippingInvoice.orderId, orderNumber: shippingInvoice.orderNumber, userId: testUser._id,
      operationId: `shipping-one-${ts}`, items: [shippingLine(333.33, 1)], subtotalRefunded: 333.33,
      discountAdjusted: 0, totalRefundAmount: 368.33,
    });
    const shippingPartialTwo = await createIdempotentCreditNoteFromInvoice({
      invoice: shippingInvoice, orderId: shippingInvoice.orderId, orderNumber: shippingInvoice.orderNumber, userId: testUser._id,
      operationId: `shipping-two-${ts}`, items: [shippingLine(666.67, 2)], subtotalRefunded: 666.67,
      discountAdjusted: 0, totalRefundAmount: 736.67,
    });
    createdIds.cns.push(shippingPartialOne._id, shippingPartialTwo._id);
    const shippingNotes = [shippingPartialOne, shippingPartialTwo];
    check(
      shippingNotes.every((note) => Math.round(noteComponentTotal(note) * 100) === Math.round(note.totalRefundAmount * 100)) &&
        Math.round(shippingNotes.reduce((sum, note) => sum + noteComponentTotal(note), 0) * 100) === 110500 &&
        Math.round(shippingNotes.reduce((sum, note) => sum + (note.shippingRefundAmount || 0), 0) * 100) === 10500 &&
        Math.round(shippingNotes.reduce((sum, note) => sum + (note.shippingTaxRefunded || 0), 0) * 100) === 500,
      'Sequential partial shipping adjustments balance every note and reconcile exactly to final invoice capacity'
    );

    // A credit-note transaction error is injected after return settlement has
    // begun. It must remain outside the settlement session, leaving the
    // completed return and real stock restoration durable, then recover once.
    const isolationOrderId = new mongoose.Types.ObjectId();
    const isolationOrder = await Order.create({
      _id: isolationOrderId,
      orderNumber: `SF-ISO-${String(ts).slice(-6)}`,
      userId: testUser._id,
      items: [{ productId: prodFixed5._id, variantId: prodFixed5.variants[0]._id, productName: prodFixed5.name, productImage: 'https://example.com/test.jpg', sku: prodFixed5.variants[0].sku, selectedSize: 'L', selectedColor: 'Navy', quantity: 1, unitPrice: 1050, lineTotal: 1050 }],
      shippingAddress: { fullName: 'Isolation Customer', phone: '9876543210', addressLine1: 'Isolation Street', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India', addressType: 'HOME' },
      subtotal: 1050, discount: 0, shipping: 0, tax: 50, total: 1050, currency: 'INR', status: 'CONFIRMED', paymentStatus: 'PENDING', paymentMethod: 'COD',
    });
    createdIds.orders.push(isolationOrder._id);
    const isolationRaw: any = codInv.toObject();
    delete isolationRaw._id; delete isolationRaw.id; delete isolationRaw.__v;
    isolationRaw.invoiceNumber = `SFI-ISO-${String(ts).slice(-6)}`;
    isolationRaw.orderId = isolationOrder._id;
    isolationRaw.orderNumber = isolationOrder.orderNumber;
    isolationRaw.itemsSnapshot[0].invoiceLineId = new mongoose.Types.ObjectId().toString();
    isolationRaw.creditNoteReservationVersion = 0;
    const isolationInvoice = await Invoice.create(isolationRaw);
    createdIds.invoices.push(isolationInvoice._id);
    const isolationReturn = await ReturnRequest.create({
      orderId: isolationOrder._id, userId: testUser._id, requestType: 'RETURN',
      items: [{ productId: prodFixed5._id, variantId: prodFixed5.variants[0]._id, quantity: 1, reason: 'DEFECTIVE' }],
      creditNoteLines: [{ invoiceLineId: isolationRaw.itemsSnapshot[0].invoiceLineId, productId: prodFixed5._id, productName: prodFixed5.name, productImage: 'https://example.com/test.jpg', sku: prodFixed5.variants[0].sku, selectedSize: 'L', selectedColor: 'Navy', quantity: 1, unitPrice: 1050, lineTotal: 1050, refundAmount: 1050 }],
      creditNoteSubtotalRefunded: 1050, creditNoteDiscountAdjusted: 0, creditNoteTotalRefundAmount: 1050,
      status: 'ACCEPTED', refundStatus: 'PENDING', inventoryRestored: false,
    });
    createdIds.returns.push(isolationReturn._id);
    const stockBeforeCreditNoteFailure = (await Product.findById(prodFixed5._id))!.variants[0].stock;
    const creditNoteModule: any = await import('../services/gst/creditNoteService');
    const originalCreditNoteIssuer = creditNoteModule.createIdempotentCreditNoteFromInvoice;
    let creditNoteReceivedSettlementSession = false;
    creditNoteModule.createIdempotentCreditNoteFromInvoice = async (params: any) => {
      if (params.session) {
        creditNoteReceivedSettlementSession = true;
        if (params.session.inTransaction()) await params.session.abortTransaction();
      }
      throw new Error('Injected Mongo credit-note write conflict');
    };
    const isolationRefundId = new mongoose.Types.ObjectId();
    let isolationSync: any;
    try {
      isolationSync = await syncReturnRequestWithRefund({
        returnId: isolationReturn._id, refundId: isolationRefundId, orderId: isolationOrder._id,
        refundStatus: 'PROCESSED', attemptNumber: 1,
      });
    } finally {
      creditNoteModule.createIdempotentCreditNoteFromInvoice = originalCreditNoteIssuer;
    }
    const settledReturnAfterFailure = await ReturnRequest.findById(isolationReturn._id);
    const stockAfterCreditNoteFailure = (await Product.findById(prodFixed5._id))!.variants[0].stock;
    const restoredInventoryTx = await InventoryTransaction.findOne({ returnId: isolationReturn._id, type: 'RETURN', status: 'COMPLETED' });
    check(
      isolationSync?.success === true &&
        creditNoteReceivedSettlementSession === false &&
        settledReturnAfterFailure?.status === 'COMPLETED' &&
        settledReturnAfterFailure?.inventoryRestored === true &&
        settledReturnAfterFailure?.creditNoteRecoveryStatus === 'PENDING' &&
        stockAfterCreditNoteFailure === stockBeforeCreditNoteFailure + 1 && Boolean(restoredInventoryTx),
      'Injected credit-note transaction failure cannot compromise refund completion or inventory restoration'
    );
    const recoveryResults = await Promise.all([
      syncReturnRequestWithRefund({ returnId: isolationReturn._id, refundId: isolationRefundId, orderId: isolationOrder._id, refundStatus: 'PROCESSED', attemptNumber: 1 }),
      syncReturnRequestWithRefund({ returnId: isolationReturn._id, refundId: isolationRefundId, orderId: isolationOrder._id, refundStatus: 'PROCESSED', attemptNumber: 1 }),
    ]);
    const recoveredReturnNotes = await CreditNote.find({ operationId: `RETURN-${isolationReturn._id}` });
    createdIds.cns.push(...recoveredReturnNotes.map((note) => note._id));
    const settledReturnAfterRecovery = await ReturnRequest.findById(isolationReturn._id);
    check(
      recoveryResults.every((result) => result.success) && recoveredReturnNotes.length === 1 &&
        settledReturnAfterRecovery?.creditNoteRecoveryStatus === 'COMPLETED',
      'Concurrent post-settlement recovery issues one idempotent credit note without reopening the return'
    );

    // Simulate an initial legacy-line issuance failure, then concurrent recovery
    // after the immutable source id has been restored. The durable exception is
    // retained for CA review and the operation id prevents duplicate recovery.
    const recoveryRaw: any = adjustmentInvoice.toObject();
    delete recoveryRaw._id; delete recoveryRaw.id; delete recoveryRaw.__v;
    recoveryRaw.invoiceNumber = `SFI-REC-${String(ts).slice(-6)}`;
    recoveryRaw.orderId = new mongoose.Types.ObjectId();
    recoveryRaw.orderNumber = `SF-REC-${String(ts).slice(-6)}`;
    delete recoveryRaw.itemsSnapshot[0].invoiceLineId;
    recoveryRaw.creditNoteReservationVersion = 0;
    const recoveryInvoice = await Invoice.create(recoveryRaw);
    createdIds.invoices.push(recoveryInvoice._id);
    const recoveryOperationId = `recovery-${ts}`;
    const recoveryLineId = new mongoose.Types.ObjectId().toString();
    const failedRecoveryLine = { ...adjustmentLine(2100, 2), invoiceLineId: recoveryLineId, productId: recoveryInvoice.itemsSnapshot[0].productId };
    let initialRecoveryFailed = false;
    try {
      await createIdempotentCreditNoteFromInvoice({ invoice: recoveryInvoice, orderId: recoveryInvoice.orderId, orderNumber: recoveryInvoice.orderNumber, userId: testUser._id, operationId: recoveryOperationId, items: [failedRecoveryLine], subtotalRefunded: 2100, discountAdjusted: 0, totalRefundAmount: 2100 });
    } catch {
      initialRecoveryFailed = true;
    }
    const failedRecoveryInvoice = await Invoice.findById(recoveryInvoice._id);
    check(initialRecoveryFailed && Boolean(failedRecoveryInvoice?.accountingException?.includes('CREDIT_NOTE_CA_REVIEW_REQUIRED')), 'Legacy/ambiguous recovery failure records a durable CA-review accounting exception');
    await Invoice.updateOne({ _id: recoveryInvoice._id }, { $set: { 'itemsSnapshot.0.invoiceLineId': recoveryLineId } });
    const repairedRecoveryInvoice = await Invoice.findById(recoveryInvoice._id) as any;
    const recovered = await Promise.allSettled(['a', 'b'].map(() => createIdempotentCreditNoteFromInvoice({ invoice: repairedRecoveryInvoice, orderId: repairedRecoveryInvoice.orderId, orderNumber: repairedRecoveryInvoice.orderNumber, userId: testUser._id, operationId: recoveryOperationId, items: [{ ...failedRecoveryLine, invoiceLineId: recoveryLineId }], subtotalRefunded: 2100, discountAdjusted: 0, totalRefundAmount: 2100 })));
    const recoveredNotes = await CreditNote.find({ operationId: recoveryOperationId });
    createdIds.cns.push(...recoveredNotes.map((note) => note._id));
    check(recovered.some((result) => result.status === 'fulfilled') && recoveredNotes.length === 1, 'Initial issuance failure recovers idempotently and concurrent recovery creates one credit note');

    // Sec 34(2) deadline check (after 30 Nov following FY end)
    const lateElig = evaluateGstCreditNoteEligibility(codInv, new Date('2028-12-05T10:00:00Z'));
    check(lateElig.gstAdjustmentEligible === false, 'CGST Sec 34(2) deadline after 30 Nov flags gstAdjustmentEligible=false');

    const legacyOrder = await Order.create({
      orderNumber: `SF-LEGACY-${String(ts).slice(-6)}`,
      userId: testUser._id,
      items: [{ productId: prodFixed5._id, variantId: prodFixed5.variants[0]._id, productName: prodFixed5.name, productImage: 'https://example.com/test.jpg', sku: prodFixed5.variants[0].sku, selectedSize: 'L', selectedColor: 'Navy', quantity: 1, unitPrice: 1050, lineTotal: 1050 }],
      shippingAddress: { fullName: 'Legacy Customer', phone: '9876543210', addressLine1: 'Legacy Street', city: 'Lucknow', state: 'Uttar Pradesh', postalCode: '226001', country: 'India', addressType: 'HOME' },
      subtotal: 1050, discount: 0, shipping: 0, tax: 0, total: 1050, currency: 'INR', status: 'CONFIRMED', paymentStatus: 'PENDING', paymentMethod: 'COD',
    });
    createdIds.orders.push(legacyOrder._id);
    const legacyInvoice = await getOrCreateInvoiceForOrder(legacyOrder._id.toString());
    createdIds.invoices.push(legacyInvoice._id);
    check(legacyInvoice.documentType === 'COMMERCIAL_BILL' && legacyInvoice.taxDataStatus === 'HISTORICAL_UNVERIFIED' && !legacyInvoice.taxBreakup, 'Legacy order without GST snapshots is preserved as an unverified commercial bill without reconstructed tax');

    // Generate PDFs & 20-Sheet CA XLSX and verify structure
    const samplesDir = path.resolve(__dirname, '../../artifacts/gst-samples');
    fs.mkdirSync(samplesDir, { recursive: true });

    const invPdfBuf = await pdfToBuffer(generateInvoicePDFStream(codInv, [cn]), false);
    const cnPdfBuf = await pdfToBuffer(generateCreditNotePDFStream(cn, codInv), true);
    fs.writeFileSync(path.join(samplesDir, 'sample-intra-state-cod-hindi-invoice.pdf'), invPdfBuf);
    fs.writeFileSync(path.join(samplesDir, 'sample-credit-note.pdf'), cnPdfBuf);
    check(
      invPdfBuf.slice(0, 5).toString('utf8') === '%PDF-' && invPdfBuf.length > 5000,
      `Hindi/Unicode Tax Invoice PDF generated (${invPdfBuf.length} bytes)`
    );

    const dataset = await buildAccountingDataset({ preset: 'current_month' });
    check(dataset.summary.unverifiedHistoricalInvoiceCount >= 1 && dataset.summary.unverifiedHistoricalSales >= 1050, 'CA dataset keeps unverified historical sales separate from statutory GST totals');
    const xlsxBuf = await generateCaAccountingWorkbookBuffer(dataset);
    fs.writeFileSync(path.join(samplesDir, 'sample-ca-accounting-workbook.xlsx'), xlsxBuf);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as any);
    check(wb.worksheets.length === 20, `CA Excel Workbook contains all 20 sheets (got ${wb.worksheets.length})`);
    check(safeExcelStr('=SUM(A1:A2)') === "'=SUM(A1:A2)", 'Spreadsheet formula injection neutralized');
  } finally {
    // Cleanup synthetic test records
    if (createdIds.cns.length) await CreditNote.deleteMany({ _id: { $in: createdIds.cns } });
    if (createdIds.returns.length) {
      await InventoryTransaction.deleteMany({ returnId: { $in: createdIds.returns } });
      await ReturnRequest.deleteMany({ _id: { $in: createdIds.returns } });
    }
    if (createdIds.invoices.length) await Invoice.deleteMany({ _id: { $in: createdIds.invoices } });
    if (createdIds.orders.length) await Order.deleteMany({ _id: { $in: createdIds.orders } });
    if (createdIds.users.length) await User.deleteMany({ _id: { $in: createdIds.users } });
    if (createdIds.prods.length) await Product.deleteMany({ _id: { $in: createdIds.prods } });
    if (createdIds.cats.length) await Category.deleteMany({ _id: { $in: createdIds.cats } });
    await StoreSettings.findOneAndUpdate(
      { key: 'default' },
      { $set: { 'gstConfig.registrationMode': 'UNCONFIGURED', 'gstConfig.confirmedByOwnerOrCA': false } }
    );
    await mongoose.disconnect();
  }

  console.log(`\n════════════════════════════════════════════════════════════════`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log(`════════════════════════════════════════════════════════════════\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Test suite error:', err);
  process.exit(1);
});
