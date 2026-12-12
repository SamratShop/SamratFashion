import mongoose from 'mongoose';
import { CreditNote, CreditNoteDocumentType, ICreditNote, generateCreditNoteNumber } from '../../models/CreditNote';
import { IInvoice, IInvoiceItemSnapshot } from '../../models/Invoice';
import { getIndianFinancialYear } from '../../utils/gstStateCodes';

const toPaise = (n: number | undefined): number => Math.round((Number(n) || 0) * 100);
const fromPaise = (p: number): number => Number((p / 100).toFixed(2));

/**
 * Checks CGST Section 34(2) statutory eligibility for GST output-tax reduction:
 * 1. Original document must be a TAX_INVOICE (not Bill of Supply / Commercial Bill).
 * 2. Credit Note must be issued on or before 30th November following the end of the FY of supply.
 */
export function evaluateGstCreditNoteEligibility(
  invoice: Pick<IInvoice, 'documentType' | 'issuedAt' | 'tax' | 'isB2B'>,
  adjustmentDate: Date = new Date()
): {
  documentType: CreditNoteDocumentType;
  gstAdjustmentEligible: boolean;
  ineligibilityReason?: string;
} {
  const origType = invoice.documentType || (Number(invoice.tax || 0) > 0 ? 'TAX_INVOICE' : 'COMMERCIAL_BILL');
  if (origType !== 'TAX_INVOICE') {
    return {
      documentType: 'COMMERCIAL_ADJUSTMENT',
      gstAdjustmentEligible: false,
      ineligibilityReason: `Original document type is ${origType}; GST output tax reduction applies only to TAX_INVOICE`,
    };
  }

  // A B2B output-tax reduction also depends on recipient ITC treatment. The
  // application does not hold authoritative recipient acknowledgement data, so
  // it may issue the commercial/credit document but must leave GST adjustment
  // pending for accounting review.
  if (invoice.isB2B) {
    return {
      documentType: 'CREDIT_NOTE',
      gstAdjustmentEligible: false,
      ineligibilityReason: 'B2B recipient ITC reversal/acknowledgement is not recorded; GST liability adjustment is pending accounting review.',
    };
  }

  const origFy = getIndianFinancialYear(new Date(invoice.issuedAt));
  // Deadline: 30th November following the end of the FY (e.g. FY 2026-27 ends Mar 31, 2027 -> Nov 30, 2027)
  const deadlineUtc = new Date(Date.UTC(origFy.endYear, 10, 30, 23, 59, 59, 999) - 330 * 60 * 1000);
  if (adjustmentDate.getTime() > deadlineUtc.getTime()) {
    return {
      documentType: 'CREDIT_NOTE',
      gstAdjustmentEligible: false,
      ineligibilityReason: `Issued after CGST Sec 34(2) statutory deadline (30 Nov ${origFy.endYear}) for FY ${origFy.financialYear}; requires CA review`,
    };
  }

  return {
    documentType: 'CREDIT_NOTE',
    gstAdjustmentEligible: true,
  };
}

export interface CreditNoteLineInput {
  productId: mongoose.Types.ObjectId;
  productName: string;
  productImage?: string;
  sku?: string;
  selectedSize: string;
  selectedColor: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  refundAmount: number;
}

/**
 * Builds GST-aware Credit Note fields strictly from the original immutable Invoice snapshot.
 * Never reads current Category/Product GST rates.
 */
export function computeCreditNoteTaxFromInvoice(
  invoice: IInvoice,
  lines: CreditNoteLineInput[],
  totalRefundAmount: number,
  issueDate: Date = new Date()
) {
  const eligibility = evaluateGstCreditNoteEligibility(invoice, issueDate);
  const fy = getIndianFinancialYear(issueDate);

  let totalTaxablePaise = 0;
  let totalCgstPaise = 0;
  let totalSgstPaise = 0;
  let totalUtgstPaise = 0;
  let totalIgstPaise = 0;

  const enrichedItems = lines.map((line) => {
    // Match original invoice line by productId + size + color (or sku)
    const invItem: IInvoiceItemSnapshot | undefined = invoice.itemsSnapshot.find(
      (ii) =>
        ii.productId.toString() === line.productId.toString() &&
        ((line.sku && ii.sku && line.sku === ii.sku) ||
          (ii.selectedSize === line.selectedSize && ii.selectedColor === line.selectedColor))
    );

    const refundPaise = toPaise(line.refundAmount);
    const gstRate = invItem?.gstRate || 0;

    let taxablePaise = refundPaise;
    let cgstPaise = 0;
    let sgstPaise = 0;
    let utgstPaise = 0;
    let igstPaise = 0;

    if (eligibility.documentType === 'CREDIT_NOTE' && gstRate > 0) {
      if (invItem && (invItem.totalGst || 0) > 0 && (invItem.supplyValue || invItem.lineTotal) > 0) {
        const origSupplyPaise = toPaise(invItem.supplyValue || invItem.lineTotal);
        const ratio = Math.min(1, refundPaise / Math.max(1, origSupplyPaise));
        cgstPaise = Math.round(toPaise(invItem.cgstAmount) * ratio);
        sgstPaise = Math.round(toPaise(invItem.sgstAmount) * ratio);
        utgstPaise = Math.round(toPaise(invItem.utgstAmount) * ratio);
        igstPaise = Math.round(toPaise(invItem.igstAmount) * ratio);
        const sumGst = cgstPaise + sgstPaise + utgstPaise + igstPaise;
        taxablePaise = Math.max(0, refundPaise - sumGst);
      } else {
        taxablePaise = Math.round((refundPaise * 100) / (100 + gstRate));
        const gstPaise = Math.max(0, refundPaise - taxablePaise);
        if (invoice.isInterState) {
          igstPaise = gstPaise;
        } else {
          cgstPaise = Math.floor(gstPaise / 2);
          if (invoice.isUtgst) utgstPaise = gstPaise - cgstPaise;
          else sgstPaise = gstPaise - cgstPaise;
        }
      }
    }

    totalTaxablePaise += taxablePaise;
    totalCgstPaise += cgstPaise;
    totalSgstPaise += sgstPaise;
    totalUtgstPaise += utgstPaise;
    totalIgstPaise += igstPaise;

    return {
      ...line,
      sku: line.sku || invItem?.sku,
      hsnCode: invItem?.hsnCode,
      uqc: invItem?.uqc || 'PCS',
      gstRate,
      taxableAmount: fromPaise(taxablePaise),
      cgstAmount: fromPaise(cgstPaise),
      sgstAmount: fromPaise(sgstPaise),
      utgstAmount: fromPaise(utgstPaise),
      igstAmount: fromPaise(igstPaise),
    };
  });

  // Handle any shipping/rounding remainder if totalRefundAmount > sum(lines.refundAmount)
  const totalRefundPaise = toPaise(totalRefundAmount);
  const itemsRefundPaise = lines.reduce((s, l) => s + toPaise(l.refundAmount), 0);
  if (
    eligibility.documentType === 'CREDIT_NOTE' &&
    totalRefundPaise > itemsRefundPaise &&
    invoice.taxBreakup &&
    (invoice.taxBreakup.shippingGst || 0) > 0 &&
    (invoice.shipping || 0) > 0
  ) {
    const extraPaise = Math.min(toPaise(invoice.shipping), totalRefundPaise - itemsRefundPaise);
    const shipRatio = Math.min(1, extraPaise / Math.max(1, toPaise(invoice.shipping)));
    const shipGstPaise = Math.round(toPaise(invoice.taxBreakup.shippingGst) * shipRatio);
    const shipTaxablePaise = Math.max(0, extraPaise - shipGstPaise);
    totalTaxablePaise += shipTaxablePaise;
    if (invoice.isInterState) {
      totalIgstPaise += shipGstPaise;
    } else {
      const half = Math.floor(shipGstPaise / 2);
      totalCgstPaise += half;
      if (invoice.isUtgst) totalUtgstPaise += shipGstPaise - half;
      else totalSgstPaise += shipGstPaise - half;
    }
  }

  const totalGstPaise = totalCgstPaise + totalSgstPaise + totalUtgstPaise + totalIgstPaise;

  return {
    documentType: eligibility.documentType,
    financialYear: fy.financialYear,
    originalDocumentType: invoice.documentType || 'COMMERCIAL_BILL',
    gstAdjustmentEligible: eligibility.gstAdjustmentEligible,
    ineligibilityReason: eligibility.ineligibilityReason,
    items: enrichedItems,
    taxRefunded: fromPaise(totalGstPaise),
    taxBreakup: {
      taxableRefunded: fromPaise(totalTaxablePaise),
      cgstRefunded: fromPaise(totalCgstPaise),
      sgstRefunded: fromPaise(totalSgstPaise),
      utgstRefunded: fromPaise(totalUtgstPaise),
      igstRefunded: fromPaise(totalIgstPaise),
      cessRefunded: 0,
    },
  };
}

export async function createIdempotentCreditNoteFromInvoice(params: {
  invoice: IInvoice;
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  userId: mongoose.Types.ObjectId;
  operationId: string;
  refundId?: mongoose.Types.ObjectId;
  items: CreditNoteLineInput[];
  subtotalRefunded: number;
  discountAdjusted: number;
  totalRefundAmount: number;
  reason?: string;
  session?: mongoose.ClientSession;
}): Promise<ICreditNote> {
  const existing = await CreditNote.findOne({ operationId: params.operationId }).session(params.session || null);
  if (existing) return existing;

  const issueDate = new Date();
  const computed = computeCreditNoteTaxFromInvoice(
    params.invoice,
    params.items,
    params.totalRefundAmount,
    issueDate
  );

  const creditNoteNumber = await generateCreditNoteNumber(computed.documentType, issueDate);

  const docs = await CreditNote.create(
    [
      {
        creditNoteNumber,
        documentType: computed.documentType,
        financialYear: computed.financialYear,
        originalDocumentType: computed.originalDocumentType,
        gstAdjustmentEligible: computed.gstAdjustmentEligible,
        ineligibilityReason: computed.ineligibilityReason,
        invoiceId: params.invoice._id,
        invoiceNumber: params.invoice.invoiceNumber,
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        userId: params.userId,
        operationId: params.operationId,
        refundId: params.refundId,
        status: 'ISSUED',
        issuedAt: issueDate,
        items: computed.items,
        subtotalRefunded: params.subtotalRefunded,
        discountAdjusted: params.discountAdjusted,
        taxRefunded: computed.taxRefunded,
        taxBreakup: computed.taxBreakup,
        totalRefundAmount: params.totalRefundAmount,
        currency: 'INR',
        reason: params.reason,
      },
    ],
    params.session ? { session: params.session } : undefined
  );

  return docs[0];
}
