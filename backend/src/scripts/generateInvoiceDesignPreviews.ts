import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import PDFDocument from 'pdfkit';
import { generateInvoicePDFStream } from '../utils/pdfInvoiceGenerator';
import { generateCreditNotePDFStream } from '../utils/pdfCreditNoteGenerator';
import { registerInvoiceFonts } from '../utils/fontLoader';
import { IInvoice, InvoiceStatus } from '../models/Invoice';
import { ICreditNote } from '../models/CreditNote';

const OUT_DIR = path.resolve(__dirname, '../../artifacts/invoice-design-preview');

function pdfToBuffer(doc: PDFKit.PDFDocument, autoEnd = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    if (autoEnd) doc.end();
  });
}

function baseInvoice(overrides: Partial<IInvoice> = {}): IInvoice {
  const oid = new mongoose.Types.ObjectId();
  return {
    _id: oid,
    invoiceNumber: 'SFI-26-27-000001',
    documentType: 'TAX_INVOICE',
    financialYear: '2026-27',
    orderId: oid,
    userId: oid,
    orderNumber: 'SF-2026-520159',
    status: InvoiceStatus.ISSUED,
    issuedAt: new Date('2026-12-10T10:30:00.000+05:30'),
    supplierSnapshot: {
      legalBusinessName: 'Samrat Fashion (Synthetic Test)',
      tradeName: 'Samrat Fashion',
      brandName: 'Virasat Club',
      gstin: '09AABCS1429B1Z5',
      registrationMode: 'REGULAR',
      registeredAddress: {
        addressLine1: '101 Heritage Textile Market',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        stateCode: '09',
        postalCode: '226001',
        country: 'India',
      },
      contactPhone: '+91 9000000000',
      supportEmail: 'support@virasatclub.com',
      website: 'https://virasatclub.com',
      configVersion: 1,
    },
    customerSnapshot: {
      name: 'Aarav Verma',
      email: 'aarav.verma@example.com',
      phone: '9876543210',
    },
    billingAddressSnapshot: {
      fullName: 'Aarav Verma',
      phone: '9876543210',
      addressLine1: '42 Gomti Nagar',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      stateCode: '09',
      postalCode: '226010',
      country: 'India',
    },
    shippingAddressSnapshot: {
      fullName: 'Aarav Verma',
      phone: '9876543210',
      addressLine1: '42 Gomti Nagar',
      city: 'Lucknow',
      state: 'Uttar Pradesh',
      stateCode: '09',
      postalCode: '226010',
      country: 'India',
    },
    placeOfSupply: 'Uttar Pradesh',
    placeOfSupplyStateCode: '09',
    isB2B: false,
    isInterState: false,
    isUtgst: false,
    itemsSnapshot: [
      {
        productId: oid,
        productName: 'Royal Mandarin Nehru Jacket',
        sku: 'VC-NJ-BLK-L',
        selectedSize: 'L',
        selectedColor: 'Black',
        quantity: 1,
        unitPrice: 1050,
        lineTotal: 1050,
        hsnCode: '620332',
        uqc: 'PCS',
        taxableValue: 1000,
        gstRate: 5,
        cgstRate: 2.5,
        cgstAmount: 25,
        sgstRate: 2.5,
        sgstAmount: 25,
        totalGst: 50,
      },
    ],
    taxBreakup: {
      taxableValue: 1000,
      cgst: 25,
      sgst: 25,
      utgst: 0,
      igst: 0,
      cess: 0,
      totalGst: 50,
      shippingTaxable: 0,
      shippingGst: 0,
      roundOff: 0,
    },
    subtotal: 1050,
    discount: 0,
    shipping: 0,
    tax: 50,
    total: 1050,
    currency: 'INR',
    paymentSnapshot: {
      provider: 'RAZORPAY',
      method: 'UPI',
      status: 'PAID',
      collectionStatus: 'COLLECTED',
      amount: 1050,
      amountReceived: 1050,
      amountOutstanding: 0,
      razorpayPaymentId: 'pay_TestSynthetic123456',
      razorpayOrderId: 'order_TestSynthetic7890',
      bankReferenceId: 'UTR432198765432',
      collectedAt: new Date('2026-12-10T10:31:00.000+05:30'),
      currency: 'INR',
    },
    ...overrides,
  } as unknown as IInvoice;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const samples: Array<{ name: string; buf: Buffer }> = [];

  // 1. Regular intra-state GST invoice
  samples.push({
    name: '01-regular-intra-state-gst.pdf',
    buf: await pdfToBuffer(generateInvoicePDFStream(baseInvoice())),
  });

  // 2. Regular inter-state GST invoice
  samples.push({
    name: '02-regular-inter-state-gst.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFI-26-27-000002',
          isInterState: true,
          placeOfSupply: 'Maharashtra',
          placeOfSupplyStateCode: '27',
          shippingAddressSnapshot: {
            fullName: 'Aarav Verma',
            phone: '9876543210',
            addressLine1: '18 Bandra West',
            city: 'Mumbai',
            state: 'Maharashtra',
            stateCode: '27',
            postalCode: '400050',
            country: 'India',
          },
          taxBreakup: {
            taxableValue: 1000,
            cgst: 0,
            sgst: 0,
            utgst: 0,
            igst: 50,
            cess: 0,
            totalGst: 50,
            shippingTaxable: 0,
            shippingGst: 0,
            roundOff: 0,
          },
        })
      )
    ),
  });

  // 3. Razorpay UPI payment with transaction ID
  samples.push({
    name: '03-razorpay-upi.pdf',
    buf: await pdfToBuffer(generateInvoicePDFStream(baseInvoice({ invoiceNumber: 'SFI-26-27-000003' }))),
  });

  // 4. Razorpay Card payment
  samples.push({
    name: '04-razorpay-card.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFI-26-27-000004',
          paymentSnapshot: {
            provider: 'RAZORPAY',
            method: 'CARD',
            status: 'PAID',
            collectionStatus: 'COLLECTED',
            amount: 1050,
            amountReceived: 1050,
            amountOutstanding: 0,
            razorpayPaymentId: 'pay_CardSynthetic998877',
            razorpayOrderId: 'order_CardSynthetic1122',
            collectedAt: new Date('2026-12-10T11:05:00.000+05:30'),
            currency: 'INR',
          },
        })
      )
    ),
  });

  // 5. COD with outstanding amount
  samples.push({
    name: '05-cod-outstanding.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFI-26-27-000005',
          paymentSnapshot: {
            provider: 'COD',
            method: 'CASH_ON_DELIVERY',
            status: 'PENDING',
            collectionStatus: 'PENDING',
            amount: 1050,
            amountReceived: 0,
            amountOutstanding: 1050,
            currency: 'INR',
          },
        })
      )
    ),
  });

  // 6. Offline Cash payment
  samples.push({
    name: '06-offline-cash.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFI-26-27-000006',
          paymentSnapshot: {
            provider: 'OFFLINE_CASH',
            method: 'OFFLINE_CASH',
            status: 'PAID',
            collectionStatus: 'COLLECTED',
            amount: 990,
            amountReceived: 990,
            amountOutstanding: 0,
            referenceId: 'CASH-RCPT-2026-019',
            collectedAt: new Date('2026-12-10T14:20:00.000+05:30'),
            currency: 'INR',
          },
          total: 990,
          subtotal: 990,
        })
      )
    ),
  });

  // 7. Fully refunded payment
  const cnFull = {
    creditNoteNumber: 'SFC-26-27-000001',
    documentType: 'CREDIT_NOTE',
    issuedAt: new Date('2026-12-11T12:00:00.000+05:30'),
    invoiceNumber: 'SFI-26-27-000007',
    orderNumber: 'SF-2026-520159',
    status: 'ISSUED',
    reason: 'Full order cancellation',
    subtotalRefunded: 1050,
    discountAdjusted: 0,
    taxRefunded: 50,
    totalRefundAmount: 1050,
    taxBreakup: { taxableRefunded: 1000, cgstRefunded: 25, sgstRefunded: 25, utgstRefunded: 0, igstRefunded: 0, cessRefunded: 0 },
    items: [
      {
        productName: 'Royal Mandarin Nehru Jacket',
        sku: 'VC-NJ-BLK-L',
        selectedSize: 'L',
        selectedColor: 'Black',
        quantity: 1,
        unitPrice: 1050,
        lineTotal: 1050,
        refundAmount: 1050,
        hsnCode: '620332',
        gstRate: 5,
        taxableAmount: 1000,
        cgstAmount: 25,
        sgstAmount: 25,
      },
    ],
  } as unknown as ICreditNote;

  const fullRefInv = baseInvoice({
    invoiceNumber: 'SFI-26-27-000007',
    status: InvoiceStatus.REFUNDED,
    paymentSnapshot: {
      provider: 'RAZORPAY',
      method: 'UPI',
      status: 'REFUNDED',
      collectionStatus: 'REFUNDED',
      amount: 1050,
      amountReceived: 1050,
      amountOutstanding: 0,
      refundedAmount: 1050,
      netAmountReceived: 0,
      razorpayPaymentId: 'pay_FullRefSynthetic01',
      currency: 'INR',
    },
  });
  samples.push({
    name: '07-fully-refunded.pdf',
    buf: await pdfToBuffer(generateInvoicePDFStream(fullRefInv, [cnFull])),
  });

  // 8. Partially refunded payment
  const cnPart = { ...cnFull, creditNoteNumber: 'SFC-26-27-000002', totalRefundAmount: 500, reason: 'Partial return' } as unknown as ICreditNote;
  samples.push({
    name: '08-partially-refunded.pdf',
    buf: await pdfToBuffer(generateInvoicePDFStream(baseInvoice({ invoiceNumber: 'SFI-26-27-000008' }), [cnPart])),
  });

  // 9. Composition Bill of Supply
  samples.push({
    name: '09-composition-bill-of-supply.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFB-26-27-000001',
          documentType: 'BILL_OF_SUPPLY',
          mandatoryDeclaration: 'Composition taxable person, not eligible to collect tax on supplies',
          tax: 0,
          taxBreakup: undefined,
        })
      )
    ),
  });

  // 10. Historical Commercial Bill (must fit on 1 page!)
  samples.push({
    name: '10-historical-commercial-bill.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SF-INV-2026-000003',
          documentType: 'COMMERCIAL_BILL',
          financialYear: '2026-27',
          supplierSnapshot: {
            legalBusinessName: 'Samrat Fashion',
            brandName: 'Virasat Club',
            registrationMode: 'UNCONFIGURED',
          },
          tax: 0,
          total: 400,
          subtotal: 400,
          taxBreakup: undefined,
        })
      )
    ),
  });

  // 11. Hindi customer name and address
  samples.push({
    name: '11-hindi-unicode-invoice.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFI-26-27-000011',
          customerSnapshot: { name: 'राजेश कुमार शर्मा', email: 'rajesh@example.com', phone: '9876543210' },
          billingAddressSnapshot: {
            fullName: 'राजेश कुमार शर्मा',
            phone: '9876543210',
            addressLine1: '42 हज़रतगंज रोड',
            city: 'लखनऊ',
            state: 'Uttar Pradesh',
            stateCode: '09',
            postalCode: '226001',
            country: 'India',
          },
          shippingAddressSnapshot: {
            fullName: 'राजेश कुमार शर्मा',
            phone: '9876543210',
            addressLine1: '42 हज़रतगंज रोड',
            city: 'लखनऊ',
            state: 'Uttar Pradesh',
            stateCode: '09',
            postalCode: '226001',
            country: 'India',
          },
        })
      )
    ),
  });

  // 12. Multipage invoice with multiple items
  const manyItems = Array.from({ length: 18 }, (_, i) => ({
    productId: new mongoose.Types.ObjectId(),
    productName: `Virasat Heritage Garment Item #${i + 1} — Handwoven Cotton`,
    sku: `VC-ITEM-${String(i + 1).padStart(2, '0')}`,
    selectedSize: 'L',
    selectedColor: 'Ivory',
    quantity: 1,
    unitPrice: 1050,
    lineTotal: 1050,
    hsnCode: '6205',
    uqc: 'PCS',
    taxableValue: 1000,
    gstRate: 5,
    totalGst: 50,
  }));
  samples.push({
    name: '12-multipage-multi-item.pdf',
    buf: await pdfToBuffer(
      generateInvoicePDFStream(
        baseInvoice({
          invoiceNumber: 'SFI-26-27-000012',
          itemsSnapshot: manyItems as any,
          subtotal: 18900,
          total: 18900,
        })
      )
    ),
  });

  // 13. Credit-note PDF
  samples.push({
    name: '13-credit-note.pdf',
    buf: await pdfToBuffer(generateCreditNotePDFStream(cnFull, fullRefInv), true),
  });

  // 14. GST Accounting Summary PDF
  const sumDoc = new PDFDocument({ margin: 36, size: 'A4' });
  registerInvoiceFonts(sumDoc);
  sumDoc.rect(0, 0, 595.28, 6).fill('#004AC6');
  sumDoc.font('Inter-Bold').fontSize(15).fillColor('#004AC6').text('VIRASAT CLUB — GST ACCOUNTING SUMMARY', 36, 24);
  sumDoc.font('Inter').fontSize(9).fillColor('#334155').text('Period: December 2026 (FY 2026-27) · Synthetic Preview', 36, 46);
  samples.push({
    name: '14-gst-accounting-summary.pdf',
    buf: await pdfToBuffer(sumDoc, true),
  });

  for (const s of samples) {
    const outPath = path.join(OUT_DIR, s.name);
    fs.writeFileSync(outPath, s.buf);
    const pageCount = (s.buf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
    console.log(`Generated ${s.name}: ${s.buf.length} bytes, ${pageCount} page(s)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
