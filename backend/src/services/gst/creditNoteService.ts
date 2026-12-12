import mongoose from 'mongoose';
import { CreditNote, CreditNoteDocumentType, ICreditNote, generateCreditNoteNumber } from '../../models/CreditNote';
import { Invoice, IInvoice, IInvoiceItemSnapshot } from '../../models/Invoice';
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
  invoiceLineId?: string;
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
    // SKU/variant matching is only a legacy fallback and must be unambiguous.
    // Every new invoice supplies an immutable invoiceLineId copied from Order.
    const matches = invoice.itemsSnapshot.filter(
      (ii) =>
        (!line.invoiceLineId || ii.invoiceLineId === line.invoiceLineId) &&
        ii.productId.toString() === line.productId.toString() &&
        ((line.sku && ii.sku && line.sku === ii.sku) ||
          (ii.selectedSize === line.selectedSize && ii.selectedColor === line.selectedColor))
    );
    if (matches.length !== 1 || !matches[0].invoiceLineId) {
      throw new Error('Credit-note adjustment requires one stable original invoice line identifier; ambiguous or legacy lines require CA review.');
    }
    const invItem: IInvoiceItemSnapshot = matches[0];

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
      invoiceLineId: invItem.invoiceLineId,
      sku: line.sku || invItem?.sku,
      hsnCode: invItem?.hsnCode,
      uqc: invItem?.uqc || 'PCS',
      gstRate,
      taxableAmount: fromPaise(taxablePaise),
      cgstAmount: fromPaise(cgstPaise),
      sgstAmount: fromPaise(sgstPaise),
      utgstAmount: fromPaise(utgstPaise),
      igstAmount: fromPaise(igstPaise),
      cessAmount: 0,
    };
  });

  // Handle any shipping/rounding remainder if totalRefundAmount > sum(lines.refundAmount)
  const totalRefundPaise = toPaise(totalRefundAmount);
  const itemsRefundPaise = lines.reduce((s, l) => s + toPaise(l.refundAmount), 0);
  let shippingRefundPaise = 0;
  let shippingTaxRefundedPaise = 0;
  if (totalRefundPaise > itemsRefundPaise && (invoice.shipping || 0) > 0) {
    const extraPaise = Math.min(toPaise(invoice.shipping), totalRefundPaise - itemsRefundPaise);
    shippingRefundPaise = extraPaise;
    if (eligibility.documentType === 'CREDIT_NOTE' && invoice.taxBreakup && (invoice.taxBreakup.shippingGst || 0) > 0) {
      const shipRatio = Math.min(1, extraPaise / Math.max(1, toPaise(invoice.shipping)));
      const shipGstPaise = Math.round(toPaise(invoice.taxBreakup.shippingGst) * shipRatio);
      shippingTaxRefundedPaise = shipGstPaise;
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
    shippingRefundAmount: fromPaise(shippingRefundPaise),
    shippingTaxRefunded: fromPaise(shippingTaxRefundedPaise),
  };
}

function sumPaise(notes: ICreditNote[], field: (note: ICreditNote) => number | undefined): number {
  return notes.reduce((sum, note) => sum + toPaise(field(note)), 0);
}

function assertCumulativeAdjustmentWithinInvoice(
  invoice: IInvoice,
  previous: ICreditNote[],
  computed: ReturnType<typeof computeCreditNoteTaxFromInvoice>,
  requestedTotal: number
): void {
  if (previous.some((note) => (note.items || []).some((item) => !item.invoiceLineId))) {
    throw new Error('Existing legacy credit-note adjustment lacks stable line identifiers; further adjustment requires CA review.');
  }
  const requestedByLine = new Map<string, { quantity: number; refundPaise: number }>();
  for (const item of computed.items) {
    if (!item.invoiceLineId) throw new Error('Credit-note computation did not resolve a stable invoice line identifier.');
    const used = requestedByLine.get(item.invoiceLineId) || { quantity: 0, refundPaise: 0 };
    used.quantity += item.quantity;
    used.refundPaise += toPaise(item.refundAmount);
    requestedByLine.set(item.invoiceLineId, used);
  }
  for (const original of invoice.itemsSnapshot) {
    if (!original.invoiceLineId) throw new Error('Credit-note adjustment for a legacy invoice without stable line identifiers requires CA review.');
    const requested = requestedByLine.get(original.invoiceLineId);
    if (!requested) continue;
    let priorQuantity = 0;
    let priorRefundPaise = 0;
    previous.forEach((note) => note.items.forEach((item) => {
      if (item.invoiceLineId === original.invoiceLineId) {
        priorQuantity += item.quantity || 0;
        priorRefundPaise += toPaise(item.refundAmount);
      }
    }));
    if (
      priorQuantity + requested.quantity > original.quantity ||
      priorRefundPaise + requested.refundPaise > toPaise(original.supplyValue ?? original.lineTotal)
    ) {
      throw new Error('Credit-note adjustment exceeds the original eligible quantity or financial amount for an invoice line.');
    }
  }
  const originalTaxes = invoice.taxBreakup || {
    taxableValue: invoice.itemsSnapshot.reduce((s, item) => s + (item.taxableValue ?? item.supplyValue ?? item.lineTotal), 0),
    cgst: invoice.itemsSnapshot.reduce((s, item) => s + (item.cgstAmount || 0), 0),
    sgst: invoice.itemsSnapshot.reduce((s, item) => s + (item.sgstAmount || 0), 0),
    utgst: invoice.itemsSnapshot.reduce((s, item) => s + (item.utgstAmount || 0), 0),
    igst: invoice.itemsSnapshot.reduce((s, item) => s + (item.igstAmount || 0), 0),
    cess: invoice.itemsSnapshot.reduce((s, item) => s + (item.cessAmount || 0), 0),
    shippingGst: 0,
  };
  const limits: Array<[string, number, number]> = [
    ['eligible financial amount', toPaise(invoice.total), sumPaise(previous, (n) => n.totalRefundAmount) + toPaise(requestedTotal)],
    ['taxable value', toPaise(originalTaxes.taxableValue), sumPaise(previous, (n) => n.taxBreakup?.taxableRefunded) + toPaise(computed.taxBreakup.taxableRefunded)],
    ['CGST', toPaise(originalTaxes.cgst), sumPaise(previous, (n) => n.taxBreakup?.cgstRefunded) + toPaise(computed.taxBreakup.cgstRefunded)],
    ['SGST', toPaise(originalTaxes.sgst), sumPaise(previous, (n) => n.taxBreakup?.sgstRefunded) + toPaise(computed.taxBreakup.sgstRefunded)],
    ['UTGST', toPaise(originalTaxes.utgst), sumPaise(previous, (n) => n.taxBreakup?.utgstRefunded) + toPaise(computed.taxBreakup.utgstRefunded)],
    ['IGST', toPaise(originalTaxes.igst), sumPaise(previous, (n) => n.taxBreakup?.igstRefunded) + toPaise(computed.taxBreakup.igstRefunded)],
    ['cess', toPaise(originalTaxes.cess), sumPaise(previous, (n) => n.taxBreakup?.cessRefunded) + toPaise(computed.taxBreakup.cessRefunded)],
    ['shipping amount', toPaise(invoice.shipping), sumPaise(previous, (n) => n.shippingRefundAmount) + toPaise(computed.shippingRefundAmount)],
    ['shipping tax', toPaise(originalTaxes.shippingGst), sumPaise(previous, (n) => n.shippingTaxRefunded) + toPaise(computed.shippingTaxRefunded)],
  ];
  limits.forEach(([label, limit, used]) => {
    if (used > limit) throw new Error(`Credit-note cumulative ${label} exceeds the original invoice.`);
  });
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
  const issue = async (session: mongoose.ClientSession): Promise<ICreditNote> => {
    const existing = await CreditNote.findOne({ operationId: params.operationId }).session(session);
    if (existing) return existing;

    const invoice = await Invoice.findById(params.invoice._id).session(session);
    if (!invoice) throw new Error('Original invoice no longer exists for credit-note adjustment.');
    const issueDate = new Date();
    const computed = computeCreditNoteTaxFromInvoice(invoice, params.items, params.totalRefundAmount, issueDate);
    const previous = await CreditNote.find({ invoiceId: invoice._id, status: 'ISSUED' }).session(session);
    assertCumulativeAdjustmentWithinInvoice(invoice, previous, computed, params.totalRefundAmount);

    // A shared write fence makes the cumulative check transaction-safe. A
    // concurrent issuer cannot both reserve capacity from the same snapshot.
    const reserved = await Invoice.updateOne(
      { _id: invoice._id, creditNoteReservationVersion: invoice.creditNoteReservationVersion || 0 },
      { $inc: { creditNoteReservationVersion: 1 } },
      { session }
    );
    if (reserved.modifiedCount !== 1) {
      throw new Error('Concurrent credit-note reservation changed; retry the accounting adjustment.');
    }

    const creditNoteNumber = await generateCreditNoteNumber(computed.documentType, issueDate, undefined, session);
    const docs = await CreditNote.create(
    [
      {
        creditNoteNumber,
        documentType: computed.documentType,
        financialYear: computed.financialYear,
        originalDocumentType: computed.originalDocumentType,
        gstAdjustmentEligible: computed.gstAdjustmentEligible,
        ineligibilityReason: computed.ineligibilityReason,
        invoiceId: invoice._id,
        invoiceNumber: invoice.invoiceNumber,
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
        shippingRefundAmount: computed.shippingRefundAmount,
        shippingTaxRefunded: computed.shippingTaxRefunded,
        totalRefundAmount: params.totalRefundAmount,
        currency: 'INR',
        reason: params.reason,
      },
    ],
      { session }
    );
    return docs[0];
  };

  if (params.session) return issue(params.session);
  const session = await mongoose.startSession();
  try {
    let created!: ICreditNote;
    await session.withTransaction(async () => {
      created = await issue(session);
    });
    return created;
  } finally {
    await session.endSession();
  }
}
