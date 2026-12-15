import mongoose from 'mongoose';
import { CreditNote, CreditNoteDocumentType, ICreditNote, generateCreditNoteNumber } from '../../models/CreditNote';
import { Invoice, IInvoice, IInvoiceItemSnapshot } from '../../models/Invoice';
import { getIndianFinancialYear } from '../../utils/gstStateCodes';
import { isTransactionSupported } from '../coupon/couponReservationService';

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
  issueDate: Date = new Date(),
  previous: ICreditNote[] = []
) {
  const eligibility = evaluateGstCreditNoteEligibility(invoice, issueDate);
  const fy = getIndianFinancialYear(issueDate);

  let totalTaxablePaise = 0;
  let totalCgstPaise = 0;
  let totalSgstPaise = 0;
  let totalUtgstPaise = 0;
  let totalIgstPaise = 0;
  let totalCessPaise = 0;

  const priorRefundPaiseForLine = (invoiceLineId: string) => previous.reduce(
    (sum, note) => sum + (note.items || []).reduce(
      (lineSum, item) => lineSum + (item.invoiceLineId === invoiceLineId ? toPaise(item.refundAmount) : 0),
      0
    ),
    0
  );
  // Allocate each paise from the original snapshot by cumulative position.
  // Taking the difference between two rounded cumulative targets means that
  // any final eligible adjustment receives the exact remaining original tax;
  // independent partial-note rounding can therefore never drift above it.
  const allocateRemainingPaise = (originalPaise: number, originalEligiblePaise: number, priorUsedPaise: number, requestedPaise: number) => {
    if (originalPaise <= 0 || originalEligiblePaise <= 0 || requestedPaise <= 0) return 0;
    const prior = Math.min(originalEligiblePaise, Math.max(0, priorUsedPaise));
    const cumulative = Math.min(originalEligiblePaise, prior + requestedPaise);
    return Math.max(0,
      Math.round((originalPaise * cumulative) / originalEligiblePaise) -
      Math.round((originalPaise * prior) / originalEligiblePaise)
    );
  };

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
    const originalSupplyPaise = toPaise(invItem.supplyValue || invItem.lineTotal);
    const priorRefundPaise = priorRefundPaiseForLine(invItem.invoiceLineId!);

    let taxablePaise = refundPaise;
    let cgstPaise = 0;
    let sgstPaise = 0;
    let utgstPaise = 0;
    let igstPaise = 0;
    let cessPaise = 0;

    if (eligibility.documentType === 'CREDIT_NOTE' && gstRate > 0) {
      if (invItem && (invItem.totalGst || 0) > 0 && (invItem.supplyValue || invItem.lineTotal) > 0) {
        cgstPaise = allocateRemainingPaise(toPaise(invItem.cgstAmount), originalSupplyPaise, priorRefundPaise, refundPaise);
        sgstPaise = allocateRemainingPaise(toPaise(invItem.sgstAmount), originalSupplyPaise, priorRefundPaise, refundPaise);
        utgstPaise = allocateRemainingPaise(toPaise(invItem.utgstAmount), originalSupplyPaise, priorRefundPaise, refundPaise);
        igstPaise = allocateRemainingPaise(toPaise(invItem.igstAmount), originalSupplyPaise, priorRefundPaise, refundPaise);
        cessPaise = allocateRemainingPaise(toPaise(invItem.cessAmount), originalSupplyPaise, priorRefundPaise, refundPaise);
        // Taxable value is the balancing component. The individual tax
        // components use cumulative rounded allocation; deriving taxable from
        // their exact remainder keeps every partial note in balance to paise
        // while the final note still reconciles to the immutable source line.
        taxablePaise = Math.max(0, refundPaise - cgstPaise - sgstPaise - utgstPaise - igstPaise - cessPaise);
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
    totalCessPaise += cessPaise;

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
      cessAmount: fromPaise(cessPaise),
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
    let shippingCgstPaise = 0;
    let shippingSgstPaise = 0;
    let shippingUtgstPaise = 0;
    let shippingIgstPaise = 0;
    let shippingCessPaise = 0;
    if (eligibility.documentType === 'CREDIT_NOTE' && invoice.taxBreakup && (invoice.taxBreakup.shippingGst || 0) > 0) {
      const priorShippingPaise = previous.reduce((sum, note) => sum + toPaise(note.shippingRefundAmount), 0);
      const componentSource = (field: 'cgst' | 'sgst' | 'utgst' | 'igst' | 'cess') =>
        Math.max(0, toPaise(invoice.taxBreakup?.[field]) - invoice.itemsSnapshot.reduce((sum, item) => sum + toPaise(item[`${field}Amount` as keyof IInvoiceItemSnapshot] as number | undefined), 0));
      let originalShippingCgst = componentSource('cgst');
      let originalShippingSgst = componentSource('sgst');
      let originalShippingUtgst = componentSource('utgst');
      let originalShippingIgst = componentSource('igst');
      let originalShippingCess = componentSource('cess');
      const knownShippingTax = originalShippingCgst + originalShippingSgst + originalShippingUtgst + originalShippingIgst + originalShippingCess;
      if (knownShippingTax === 0) {
        // Legacy snapshots stored only shippingGst. Split that source once,
        // then allocate each resulting component cumulatively (never per note).
        const originalShippingGst = toPaise(invoice.taxBreakup.shippingGst);
        if (invoice.isInterState) {
          originalShippingIgst = originalShippingGst;
        } else {
          originalShippingCgst = Math.floor(originalShippingGst / 2);
          if (invoice.isUtgst) originalShippingUtgst = originalShippingGst - originalShippingCgst;
          else originalShippingSgst = originalShippingGst - originalShippingCgst;
        }
      }
      shippingCgstPaise = allocateRemainingPaise(originalShippingCgst, toPaise(invoice.shipping), priorShippingPaise, extraPaise);
      shippingSgstPaise = allocateRemainingPaise(originalShippingSgst, toPaise(invoice.shipping), priorShippingPaise, extraPaise);
      shippingUtgstPaise = allocateRemainingPaise(originalShippingUtgst, toPaise(invoice.shipping), priorShippingPaise, extraPaise);
      shippingIgstPaise = allocateRemainingPaise(originalShippingIgst, toPaise(invoice.shipping), priorShippingPaise, extraPaise);
      shippingCessPaise = allocateRemainingPaise(originalShippingCess, toPaise(invoice.shipping), priorShippingPaise, extraPaise);
    }
    const shipTaxPaise = shippingCgstPaise + shippingSgstPaise + shippingUtgstPaise + shippingIgstPaise + shippingCessPaise;
    shippingTaxRefundedPaise = shipTaxPaise;
    totalTaxablePaise += Math.max(0, extraPaise - shipTaxPaise);
    totalCgstPaise += shippingCgstPaise;
    totalSgstPaise += shippingSgstPaise;
    totalUtgstPaise += shippingUtgstPaise;
    totalIgstPaise += shippingIgstPaise;
    totalCessPaise += shippingCessPaise;
  }

  if (totalRefundPaise > itemsRefundPaise + toPaise(invoice.shipping)) {
    throw new Error('Credit-note adjustment exceeds the original item and shipping financial amount.');
  }

  const totalGstPaise = totalCgstPaise + totalSgstPaise + totalUtgstPaise + totalIgstPaise + totalCessPaise;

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
      cessRefunded: fromPaise(totalCessPaise),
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
  const issue = async (session?: mongoose.ClientSession): Promise<ICreditNote> => {
    const existing = await CreditNote.findOne({
      $or: [
        { operationId: params.operationId },
        ...(params.refundId ? [{ refundId: params.refundId }] : []),
      ],
    }).session(session || null);
    if (existing) return existing;

    const invoice = await Invoice.findById(params.invoice._id).session(session || null);
    if (!invoice) throw new Error('Original invoice no longer exists for credit-note adjustment.');
    const previous = await CreditNote.find({ invoiceId: invoice._id, status: 'ISSUED' }).session(session || null);
    const issueDate = new Date();
    const computed = computeCreditNoteTaxFromInvoice(invoice, params.items, params.totalRefundAmount, issueDate, previous);
    assertCumulativeAdjustmentWithinInvoice(invoice, previous, computed, params.totalRefundAmount);

    // A shared write fence makes the cumulative check transaction-safe. A
    // concurrent issuer cannot both reserve capacity from the same snapshot.
    const reserved = await Invoice.updateOne(
      {
        _id: invoice._id,
        $or: [
          { creditNoteReservationVersion: invoice.creditNoteReservationVersion || 0 },
          { creditNoteReservationVersion: { $exists: false } },
        ],
      },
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

  const recordAccountingException = async (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    if (!/stable original invoice line identifier|ambiguous or legacy|legacy credit-note adjustment/i.test(message)) return;
    await Invoice.updateOne(
      { _id: params.invoice._id },
      { $set: { accountingException: `CREDIT_NOTE_CA_REVIEW_REQUIRED: ${message}` } },
      { session: params.session || undefined }
    ).catch(() => undefined);
  };

  if (params.session) {
    try {
      return await issue(params.session);
    } catch (err) {
      await recordAccountingException(err);
      throw err;
    }
  }
  if (!isTransactionSupported()) {
    try {
      return await issue(undefined);
    } catch (err) {
      await recordAccountingException(err);
      throw err;
    }
  }
  const session = await mongoose.startSession();
  try {
    let created!: ICreditNote;
    await session.withTransaction(async () => {
      created = await issue(session);
    });
    return created;
  } catch (err) {
    await recordAccountingException(err);
    throw err;
  } finally {
    await session.endSession();
  }
}

/**
 * Issues an idempotent Credit Note for any PROCESSED refund (manual, online, or offline)
 * by proportionally allocating refund.amount across remaining invoice lines and shipping.
 */
export async function issueCreditNoteForProcessedRefund(
  refund: {
    _id: mongoose.Types.ObjectId;
    orderId: mongoose.Types.ObjectId;
    userId: mongoose.Types.ObjectId;
    amount: number;
    returnId?: mongoose.Types.ObjectId;
    reason?: string;
  },
  customReason?: string
): Promise<ICreditNote | null> {
  const invoice = await Invoice.findOne({ orderId: refund.orderId });
  if (!invoice) {
    return null;
  }

  const existingByRefund = await CreditNote.findOne({ refundId: refund._id });
  if (existingByRefund) {
    return existingByRefund;
  }

  const previous = await CreditNote.find({
    invoiceId: invoice._id,
    status: 'ISSUED',
  }).lean();

  const priorLineStats = (invoiceLineId: string) =>
    previous.reduce(
      (acc, note) => {
        for (const it of note.items || []) {
          if (it.invoiceLineId === invoiceLineId) {
            acc.paise += toPaise(it.refundAmount);
            acc.qty += it.quantity || 0;
          }
        }
        return acc;
      },
      { paise: 0, qty: 0 }
    );

  const lineCapacities = (invoice.itemsSnapshot || []).map((ii) => {
    const origPaise = toPaise(ii.supplyValue || ii.lineTotal);
    const prior = ii.invoiceLineId ? priorLineStats(ii.invoiceLineId) : { paise: 0, qty: 0 };
    return {
      ii,
      origPaise,
      remainingPaise: Math.max(0, origPaise - prior.paise),
      remainingQty: Math.max(0, (ii.quantity || 0) - prior.qty),
    };
  });

  const priorShippingPaise = previous.reduce((sum, note) => sum + toPaise(note.shippingRefundAmount), 0);
  const remainingShippingPaise = Math.max(0, toPaise(invoice.shipping) - priorShippingPaise);
  const totalLineRemainingPaise = lineCapacities.reduce((s, c) => s + c.remainingPaise, 0);
  const totalRemainingCapacity = totalLineRemainingPaise + remainingShippingPaise;

  const refundPaise = toPaise(refund.amount);
  const shippingBudgetPaise =
    remainingShippingPaise > 0 && totalRemainingCapacity > 0
      ? Math.min(remainingShippingPaise, Math.round((refundPaise * remainingShippingPaise) / totalRemainingCapacity))
      : 0;
  const lineBudgetPaise = Math.min(totalLineRemainingPaise, Math.max(0, refundPaise - shippingBudgetPaise));

  const lineInputs: CreditNoteLineInput[] = [];
  if (lineBudgetPaise > 0 && totalLineRemainingPaise > 0) {
    const nonZero = lineCapacities.filter((c) => c.remainingPaise > 0);
    const allocations = nonZero.map((cap) =>
      Math.min(cap.remainingPaise, Math.floor((lineBudgetPaise * cap.remainingPaise) / totalLineRemainingPaise))
    );
    let remainder = lineBudgetPaise - allocations.reduce((s, a) => s + a, 0);
    for (let idx = 0; idx < nonZero.length && remainder > 0; idx++) {
      const spare = nonZero[idx].remainingPaise - allocations[idx];
      if (spare > 0) {
        const add = Math.min(spare, remainder);
        allocations[idx] += add;
        remainder -= add;
      }
    }
    for (let idx = 0; idx < nonZero.length; idx++) {
      const cap = nonZero[idx];
      const allocPaise = allocations[idx];
      if (allocPaise > 0) {
        const qty =
          allocPaise >= cap.remainingPaise
            ? cap.remainingQty
            : Math.min(
                cap.remainingQty,
                Math.floor(((cap.ii.quantity || 0) * allocPaise) / Math.max(1, cap.origPaise))
              );
        lineInputs.push({
          invoiceLineId: cap.ii.invoiceLineId,
          productId: cap.ii.productId,
          productName: cap.ii.productName,
          sku: cap.ii.sku,
          selectedSize: cap.ii.selectedSize,
          selectedColor: cap.ii.selectedColor,
          quantity: qty,
          unitPrice: cap.ii.unitPrice,
          lineTotal: cap.ii.lineTotal,
          refundAmount: fromPaise(allocPaise),
        });
      }
    }
  }

  return createIdempotentCreditNoteFromInvoice({
    invoice,
    orderId: refund.orderId,
    orderNumber: invoice.orderNumber,
    userId: refund.userId,
    operationId: `REFUND-${refund._id}`,
    refundId: refund._id,
    items: lineInputs,
    subtotalRefunded: fromPaise(lineBudgetPaise),
    discountAdjusted: 0,
    totalRefundAmount: refund.amount,
    reason: customReason || refund.reason || `Refund #${refund._id}`,
  });
}
