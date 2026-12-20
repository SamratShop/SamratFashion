import { Invoice, IInvoice } from '../../models/Invoice';
import { CreditNote, ICreditNote } from '../../models/CreditNote';
import { Order } from '../../models/Order';
import { Payment } from '../../models/Payment';
import { Refund } from '../../models/Refund';
import { Category, CategoryStatus, ICategory } from '../../models/Category';
import { getStoreSettings } from '../storeSettingsService';
import { getIndianFinancialYear, getFinancialYearRangeUtc } from '../../utils/gstStateCodes';
import { resolveCanonicalPaymentDisplay } from '../payment/paymentDisplayHelper';
import { resolveCategoryTaxConfig } from './taxConfigResolver';

export type AccountingPeriodPreset =
  | 'current_month'
  | 'previous_month'
  | 'current_quarter'
  | 'previous_quarter'
  | 'financial_year'
  | 'custom';

export interface AccountingFilterParams {
  preset?: AccountingPeriodPreset;
  financialYear?: string;
  startDate?: string;
  endDate?: string;
  documentType?: string;
  registrationMode?: string;
  hsnCode?: string;
  stateCode?: string;
  gstRate?: number;
  isB2B?: boolean;
  paymentMethod?: string;
  paymentStatus?: string;
  documentStatus?: string;
}

const IST_OFFSET_MS = 330 * 60 * 1000;
const toPaise = (n: number | undefined): number => Math.round((Number(n) || 0) * 100);
const fromPaise = (p: number): number => Number((p / 100).toFixed(2));

function istStartOfMonth(year: number, month1to12: number): Date {
  return new Date(Date.UTC(year, month1to12 - 1, 1, 0, 0, 0, 0) - IST_OFFSET_MS);
}

function istEndOfMonth(year: number, month1to12: number): Date {
  return new Date(Date.UTC(year, month1to12, 0, 23, 59, 59, 999) - IST_OFFSET_MS);
}

export function resolveAccountingDateRange(params: AccountingFilterParams): {
  start: Date;
  end: Date;
  label: string;
  financialYear: string;
} {
  const now = new Date();
  const fy = getIndianFinancialYear(now);
  const preset = params.preset || 'current_month';

  if (preset === 'custom' && params.startDate && params.endDate) {
    const start = new Date(`${params.startDate}T00:00:00.000+05:30`);
    const end = new Date(`${params.endDate}T23:59:59.999+05:30`);
    return {
      start,
      end,
      label: `${params.startDate}_to_${params.endDate}`,
      financialYear: getIndianFinancialYear(start).financialYear,
    };
  }

  if (preset === 'financial_year') {
    const targetFy = params.financialYear || fy.financialYear;
    const range = getFinancialYearRangeUtc(targetFy);
    return { ...range, label: `FY-${targetFy}`, financialYear: targetFy };
  }

  if (preset === 'previous_month') {
    const prevMonth = fy.istMonth === 1 ? 12 : fy.istMonth - 1;
    const prevYear = fy.istMonth === 1 ? fy.istYear - 1 : fy.istYear;
    const start = istStartOfMonth(prevYear, prevMonth);
    const end = istEndOfMonth(prevYear, prevMonth);
    const mName = start.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long', year: 'numeric' }).replace(/\s+/g, '-');
    return { start, end, label: mName, financialYear: getIndianFinancialYear(start).financialYear };
  }

  if (preset === 'current_quarter' || preset === 'previous_quarter') {
    // Indian FY quarters: Q1 Apr-Jun, Q2 Jul-Sep, Q3 Oct-Dec, Q4 Jan-Mar
    const fyMonthIdx = (fy.istMonth - 4 + 12) % 12; // 0..11
    let qIdx = Math.floor(fyMonthIdx / 3); // 0..3
    let targetFyStartYear = fy.startYear;
    if (preset === 'previous_quarter') {
      if (qIdx === 0) {
        qIdx = 3;
        targetFyStartYear -= 1;
      } else {
        qIdx -= 1;
      }
    }
    const qStartMonth = ((3 + qIdx * 3) % 12) + 1;
    const qStartCalYear = qStartMonth >= 4 ? targetFyStartYear : targetFyStartYear + 1;
    const qEndMonth = ((qStartMonth - 1 + 2) % 12) + 1;
    const qEndCalYear = qEndMonth >= 4 ? targetFyStartYear : targetFyStartYear + 1;
    const start = istStartOfMonth(qStartCalYear, qStartMonth);
    const end = istEndOfMonth(qEndCalYear, qEndMonth);
    const targetFyLabel = `${targetFyStartYear}-${String(targetFyStartYear + 1).slice(-2)}`;
    return {
      start,
      end,
      label: `Q${qIdx + 1}-FY${targetFyLabel}`,
      financialYear: targetFyLabel,
    };
  }

  // Default: current_month
  const start = istStartOfMonth(fy.istYear, fy.istMonth);
  const end = istEndOfMonth(fy.istYear, fy.istMonth);
  const mName = start.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long', year: 'numeric' }).replace(/\s+/g, '-');
  return { start, end, label: mName, financialYear: fy.financialYear };
}

export async function buildAccountingDataset(params: AccountingFilterParams) {
  const range = resolveAccountingDateRange(params);
  const settings = await getStoreSettings();

  const invQuery: Record<string, any> = {
    issuedAt: { $gte: range.start, $lte: range.end },
  };
  if (params.documentType) invQuery.documentType = params.documentType;
  if (params.documentStatus) invQuery.status = params.documentStatus;
  if (params.stateCode) invQuery.placeOfSupplyStateCode = params.stateCode;
  if (typeof params.isB2B === 'boolean') invQuery.isB2B = params.isB2B;
  if (params.registrationMode) invQuery['supplierSnapshot.registrationMode'] = params.registrationMode;

  const cnQuery: Record<string, any> = {
    issuedAt: { $gte: range.start, $lte: range.end },
  };

  const [invoicesRaw, creditNotesRaw, paymentsRaw, refundsRaw, ordersInPeriod, activeCategories] = await Promise.all([
    Invoice.find(invQuery).sort({ issuedAt: 1, invoiceNumber: 1 }).lean(),
    CreditNote.find(cnQuery).sort({ issuedAt: 1, creditNoteNumber: 1 }).lean(),
    Payment.find({ createdAt: { $gte: range.start, $lte: range.end } }).sort({ createdAt: 1 }).lean(),
    Refund.find({ createdAt: { $gte: range.start, $lte: range.end } }).sort({ createdAt: 1 }).lean(),
    Order.find({ createdAt: { $gte: range.start, $lte: range.end } })
      .select('orderNumber status paymentStatus paymentMethod total subtotal discount shipping tax createdAt shippingAddress items isArchived')
      .lean(),
    Category.find({ status: CategoryStatus.ACTIVE }).select('_id name slug parentCategory gstTaxConfig').lean(),
  ]);

  let invoices = invoicesRaw as unknown as IInvoice[];
  if (params.hsnCode) {
    invoices = invoices.filter((inv) =>
      (inv.itemsSnapshot || []).some((it) => it.hsnCode === params.hsnCode)
    );
  }
  if (typeof params.gstRate === 'number') {
    invoices = invoices.filter((inv) =>
      (inv.itemsSnapshot || []).some((it) => it.gstRate === params.gstRate)
    );
  }

  const creditNotes = creditNotesRaw as unknown as ICreditNote[];

  // Fetch linked Payments, Orders, and prior-period Invoices referenced by invoices/credit notes in this period
  const invoiceOrderIds = Array.from(new Set(invoices.map((i) => i.orderId?.toString()).filter(Boolean)));
  const cnInvoiceIds = Array.from(new Set(creditNotes.map((c) => c.invoiceId?.toString()).filter(Boolean)));
  const [linkedPayments, linkedOrders, linkedInvoices] = await Promise.all([
    invoiceOrderIds.length > 0 ? Payment.find({ orderId: { $in: invoiceOrderIds } }).lean() : Promise.resolve([]),
    invoiceOrderIds.length > 0
      ? Order.find({ _id: { $in: invoiceOrderIds } }).select('orderNumber status paymentStatus paymentMethod total').lean()
      : Promise.resolve([]),
    cnInvoiceIds.length > 0 ? Invoice.find({ _id: { $in: cnInvoiceIds } }).lean() : Promise.resolve([]),
  ]);

  const paymentByOrderId = new Map<string, any>();
  for (const p of [...(paymentsRaw as any[]), ...(linkedPayments as any[])]) {
    if (p.orderId) paymentByOrderId.set(p.orderId.toString(), p);
  }
  const orderById = new Map<string, any>();
  for (const o of [...(ordersInPeriod as any[]), ...(linkedOrders as any[])]) {
    if (o._id) orderById.set(o._id.toString(), o);
  }
  const invoiceById = new Map<string, IInvoice>();
  for (const inv of [...(linkedInvoices as unknown as IInvoice[]), ...invoices]) {
    if (inv._id) invoiceById.set(inv._id.toString(), inv);
  }

  // Apply the same register filters to Credit Notes (via their linked Invoice)
  // so filtered views never show negative phantom rows from excluded states/types.
  const hasRegisterFilter = Boolean(
    params.stateCode ||
      params.documentType ||
      params.documentStatus ||
      typeof params.isB2B === 'boolean' ||
      params.registrationMode ||
      params.hsnCode ||
      typeof params.gstRate === 'number' ||
      params.paymentMethod ||
      params.paymentStatus
  );
  const filteredCreditNotes = hasRegisterFilter
    ? creditNotes.filter((cn) => {
        const origInv = cn.invoiceId ? invoiceById.get(cn.invoiceId.toString()) : undefined;
        if (!origInv) return false;
        if (params.stateCode && origInv.placeOfSupplyStateCode !== params.stateCode) return false;
        if (params.documentType) {
          const origDocType = origInv.documentType || (Number(origInv.tax || 0) > 0 ? 'TAX_INVOICE' : 'COMMERCIAL_BILL');
          if (origDocType !== params.documentType) return false;
        }
        if (params.documentStatus && origInv.status !== params.documentStatus) return false;
        if (typeof params.isB2B === 'boolean' && Boolean(origInv.isB2B) !== params.isB2B) return false;
        if (params.registrationMode && origInv.supplierSnapshot?.registrationMode !== params.registrationMode) return false;
        if (
          params.hsnCode &&
          !(cn.items || []).some((it) => it.hsnCode === params.hsnCode) &&
          !(origInv.itemsSnapshot || []).some((it) => it.hsnCode === params.hsnCode)
        ) {
          return false;
        }
        if (
          typeof params.gstRate === 'number' &&
          !(cn.items || []).some((it) => it.gstRate === params.gstRate) &&
          !(origInv.itemsSnapshot || []).some((it) => it.gstRate === params.gstRate)
        ) {
          return false;
        }
        if (params.paymentMethod || params.paymentStatus) {
          const oid = origInv.orderId?.toString() || '';
          const canonical = resolveCanonicalPaymentDisplay({
            payment: oid ? paymentByOrderId.get(oid) : undefined,
            invoiceSnapshot: origInv.paymentSnapshot,
            order: oid ? orderById.get(oid) : undefined,
          });
          if (params.paymentMethod && canonical.method !== params.paymentMethod) return false;
          if (params.paymentStatus && canonical.status !== params.paymentStatus) return false;
        }
        return true;
      })
    : creditNotes;
  const settledRefundByOrderId = new Map<string, number>();
  for (const r of refundsRaw as any[]) {
    if (r.status === 'PROCESSED' && r.orderId) {
      const k = r.orderId.toString();
      settledRefundByOrderId.set(k, (settledRefundByOrderId.get(k) || 0) + Number(r.amount || 0));
    }
  }

  // Enrich invoices with canonical payment display (single source of truth across Sales Register, CSV, XLSX)
  invoices = invoices.map((inv) => {
    const oid = inv.orderId?.toString() || '';
    const canonical = resolveCanonicalPaymentDisplay({
      payment: oid ? paymentByOrderId.get(oid) : undefined,
      invoiceSnapshot: inv.paymentSnapshot,
      order: oid ? orderById.get(oid) : undefined,
      refundedAmount: oid ? settledRefundByOrderId.get(oid) || 0 : 0,
    });
    return {
      ...inv,
      paymentSnapshot: {
        ...(inv.paymentSnapshot || {}),
        provider: canonical.provider,
        method: canonical.method,
        status: canonical.status,
      },
    } as IInvoice;
  });

  if (params.paymentMethod) {
    invoices = invoices.filter((inv) => inv.paymentSnapshot?.method === params.paymentMethod);
  }
  if (params.paymentStatus) {
    invoices = invoices.filter((inv) => inv.paymentSnapshot?.status === params.paymentStatus);
  }
  const exceptions: Array<{ severity: 'HIGH' | 'MEDIUM' | 'LOW'; entity: string; ref: string; issue: string }> = [];

  // Fix 9: Flag active categories with unconfigured or unconfirmed HSN/GST rate
  const catCache = new Map<string, ICategory>();
  for (const cat of activeCategories as unknown as ICategory[]) {
    catCache.set(String(cat._id), cat);
  }
  for (const cat of activeCategories as unknown as ICategory[]) {
    try {
      const resolved = await resolveCategoryTaxConfig(cat._id, range.end, catCache);
      if (!resolved.isConfigured || !resolved.isConfirmed) {
        exceptions.push({
          severity: 'MEDIUM',
          entity: 'CATEGORY',
          ref: cat.name,
          issue: !resolved.isConfigured
            ? `Category "${cat.name}" has no HSN/GST rate configured (HSN Not Set). Configure GST before selling products in this category.`
            : `Category "${cat.name}" GST configuration (HSN ${resolved.hsnCode}) is Unconfirmed.`,
        });
      }
    } catch {
      // Ignore cycle errors here; handled elsewhere
    }
  }

  // Aggregate document-level & item-level totals in integer paise
  let grossSalesPaise = 0;
  let discountsPaise = 0;
  let supplyValuePaise = 0;
  let taxableSalesPaise = 0;
  let shippingPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let utgstPaise = 0;
  let igstPaise = 0;
  let cessPaise = 0;
  let totalGstPaise = 0;
  let documentTotalPaise = 0;
  let compositionTurnoverPaise = 0;
  let compositionLiabilityPaise = 0;
  let onlineCollectionsPaise = 0;
  let offlineCashCollectionsPaise = 0;
  let codOutstandingPaise = 0;
  let amountReceivedPaise = 0;
  let unverifiedHistoricalSalesPaise = 0;
  let unverifiedHistoricalInvoiceCount = 0;

  const hsnMap = new Map<string, any>();
  const stateMap = new Map<string, any>();
  const rateMap = new Map<number, any>();
  const itemWiseRows: Array<any> = [];

  let commercialBillAmountPaise = 0;
  let b2bGrossTaxablePaise = 0, b2bGrossCgstPaise = 0, b2bGrossSgstUtgstPaise = 0, b2bGrossIgstPaise = 0;
  let b2cGrossTaxablePaise = 0, b2cGrossCgstPaise = 0, b2cGrossSgstUtgstPaise = 0, b2cGrossIgstPaise = 0;

  for (const inv of invoices) {
    const docType = inv.documentType || (Number(inv.tax || 0) > 0 ? 'TAX_INVOICE' : 'COMMERCIAL_BILL');
    const regMode = inv.supplierSnapshot?.registrationMode || 'UNCONFIGURED';
    const isCancelledDoc = inv.status === 'VOID';
    if (isCancelledDoc) continue;

    if (docType === 'COMMERCIAL_BILL') {
      commercialBillAmountPaise += toPaise(inv.total);
    }

    grossSalesPaise += toPaise(inv.subtotal);
    discountsPaise += toPaise(inv.discount);
    shippingPaise += toPaise(inv.shipping);
    documentTotalPaise += toPaise(inv.total);

    const tb = inv.taxBreakup;
    const taxDataVerified = inv.taxDataStatus !== 'HISTORICAL_UNVERIFIED' && Boolean(tb);
    if (!taxDataVerified) {
      unverifiedHistoricalSalesPaise += toPaise(inv.total);
      unverifiedHistoricalInvoiceCount += 1;
      exceptions.push({ severity: 'HIGH', entity: 'INVOICE', ref: inv.invoiceNumber, issue: 'Historical tax evidence is missing; document total is retained but excluded from verified GST totals.' });
    }
    const invTaxable = taxDataVerified ? toPaise(tb!.taxableValue) : 0;
    const invCgst = taxDataVerified ? toPaise(tb!.cgst) : 0;
    const invSgst = taxDataVerified ? toPaise(tb!.sgst) : 0;
    const invUtgst = taxDataVerified ? toPaise(tb!.utgst) : 0;
    const invIgst = taxDataVerified ? toPaise(tb!.igst) : 0;
    const invCess = taxDataVerified ? toPaise(tb!.cess) : 0;
    const invGst = taxDataVerified ? toPaise(tb!.totalGst) : 0;

    taxableSalesPaise += invTaxable;
    cgstPaise += invCgst;
    sgstPaise += invSgst;
    utgstPaise += invUtgst;
    igstPaise += invIgst;
    cessPaise += invCess;
    totalGstPaise += invGst;
    if (taxDataVerified) {
      supplyValuePaise += toPaise(inv.subtotal - inv.discount);
      if (inv.isB2B) {
        b2bGrossTaxablePaise += invTaxable;
        b2bGrossCgstPaise += invCgst;
        b2bGrossSgstUtgstPaise += invSgst + invUtgst;
        b2bGrossIgstPaise += invIgst;
      } else {
        b2cGrossTaxablePaise += invTaxable;
        b2cGrossCgstPaise += invCgst;
        b2cGrossSgstUtgstPaise += invSgst + invUtgst;
        b2cGrossIgstPaise += invIgst;
      }
    }

    if (taxDataVerified && (docType === 'BILL_OF_SUPPLY' || regMode === 'COMPOSITION')) {
      compositionTurnoverPaise += toPaise(inv.total);
      compositionLiabilityPaise += toPaise(inv.compositionLiabilityWorking);
    }

    const ps = inv.paymentSnapshot;
    const authPay = inv.orderId ? paymentByOrderId.get(inv.orderId.toString()) : undefined;
    const recv = toPaise(ps?.amountReceived ?? (ps?.status === 'PAID' || ps?.status === 'REFUNDED' ? inv.total : 0));
    const outst = toPaise(ps?.amountOutstanding ?? Math.max(0, inv.total - fromPaise(recv)));
    amountReceivedPaise += recv;

    const isOfflineCash = Boolean(
      authPay?.isOffline ||
        authPay?.manualPaymentMode === 'CASH' ||
        authPay?.provider === 'CASH' ||
        ps?.method === 'OFFLINE_CASH' ||
        ps?.method === 'CASH'
    );
    const isCod = Boolean(
      !isOfflineCash &&
        (authPay?.provider === 'COD' || ps?.method === 'CASH_ON_DELIVERY' || ps?.provider === 'COD')
    );

    if (isOfflineCash) {
      offlineCashCollectionsPaise += recv;
    } else if (isCod) {
      codOutstandingPaise += outst;
    } else {
      onlineCollectionsPaise += recv;
    }

    // Check missing accounting fields
    if (!inv.supplierSnapshot?.gstin && regMode === 'REGULAR') {
      exceptions.push({ severity: 'HIGH', entity: 'INVOICE', ref: inv.invoiceNumber, issue: 'Missing Supplier GSTIN on Regular Tax Invoice' });
    }
    if (!inv.placeOfSupplyStateCode) {
      exceptions.push({ severity: 'MEDIUM', entity: 'INVOICE', ref: inv.invoiceNumber, issue: 'Missing Place of Supply State Code' });
    }

    // Historical totals without immutable tax evidence are deliberately kept
    // out of every statutory working, including state-wise supply tables.
    if (!taxDataVerified) continue;

    // State-wise aggregation
    const stKey = `${inv.placeOfSupplyStateCode || 'NA'}-${inv.placeOfSupply || inv.shippingAddressSnapshot?.state || 'Unknown'}`;
    if (!stateMap.has(stKey)) {
      stateMap.set(stKey, {
        stateCode: inv.placeOfSupplyStateCode || '',
        stateName: inv.placeOfSupply || inv.shippingAddressSnapshot?.state || 'Unknown',
        supplyType: inv.isInterState ? 'Inter-State' : 'Intra-State',
        invoiceCount: 0,
        taxableValue: 0,
        cgst: 0,
        sgst: 0,
        utgst: 0,
        igst: 0,
        totalGst: 0,
        invoiceTotal: 0,
      });
    }
    const stAgg = stateMap.get(stKey);
    stAgg.invoiceCount += 1;
    stAgg.taxableValue = fromPaise(toPaise(stAgg.taxableValue) + invTaxable);
    stAgg.cgst = fromPaise(toPaise(stAgg.cgst) + invCgst);
    stAgg.sgst = fromPaise(toPaise(stAgg.sgst) + invSgst);
    stAgg.utgst = fromPaise(toPaise(stAgg.utgst) + invUtgst);
    stAgg.igst = fromPaise(toPaise(stAgg.igst) + invIgst);
    stAgg.totalGst = fromPaise(toPaise(stAgg.totalGst) + invGst);
    stAgg.invoiceTotal = fromPaise(toPaise(stAgg.invoiceTotal) + toPaise(inv.total));

    // Item-wise & HSN & Rate aggregation
    for (const it of inv.itemsSnapshot || []) {
      if (!it.hsnCode && regMode === 'REGULAR') {
        exceptions.push({
          severity: 'HIGH',
          entity: 'INVOICE_ITEM',
          ref: `${inv.invoiceNumber} / ${it.sku || it.productName}`,
          issue: 'Missing HSN Code on Tax Invoice item',
        });
      }

      const itemTaxable = it.taxableValue ?? it.lineTotal;
      const itemGst = it.totalGst ?? 0;
      const itemSupply = it.supplyValue ?? it.lineTotal;

      itemWiseRows.push({
        invoiceNumber: inv.invoiceNumber,
        documentType: docType,
        issuedAt: inv.issuedAt,
        orderNumber: inv.orderNumber,
        customerName: inv.customerSnapshot?.name,
        customerGstin: inv.customerSnapshot?.gstin || '',
        isB2B: Boolean(inv.isB2B),
        placeOfSupply: inv.placeOfSupply || inv.shippingAddressSnapshot?.state || '',
        stateCode: inv.placeOfSupplyStateCode || '',
        productName: it.productName,
        sku: it.sku || '',
        variant: [it.selectedSize, it.selectedColor].filter(Boolean).join(' / '),
        hsnCode: it.hsnCode || '',
        uqc: it.uqc || 'PCS',
        quantity: it.quantity,
        unitSellingPrice: it.unitPrice,
        grossItemValue: it.lineTotal,
        productDiscount: it.productDiscount || 0,
        allocatedOrderDiscount: it.allocatedOrderDiscount || 0,
        supplyValue: itemSupply,
        taxableValue: itemTaxable,
        gstRate: it.gstRate ?? 0,
        cgstRate: it.cgstRate ?? 0,
        cgstAmount: it.cgstAmount ?? 0,
        sgstRate: it.sgstRate ?? 0,
        sgstAmount: it.sgstAmount ?? 0,
        utgstRate: it.utgstRate ?? 0,
        utgstAmount: it.utgstAmount ?? 0,
        igstRate: it.igstRate ?? 0,
        igstAmount: it.igstAmount ?? 0,
        totalGst: itemGst,
        taxConfigSource: it.taxConfigSource || '',
      });

      const hsnKey = `${it.hsnCode || 'UNSPECIFIED'}|${it.uqc || 'PCS'}|${it.gstRate ?? 0}|${inv.isB2B ? 'B2B' : 'B2C'}`;
      if (!hsnMap.has(hsnKey)) {
        hsnMap.set(hsnKey, {
          hsnCode: it.hsnCode || 'UNSPECIFIED',
          uqc: it.uqc || 'PCS',
          gstRate: it.gstRate ?? 0,
          segment: inv.isB2B ? 'B2B' : 'B2C',
          totalQuantity: 0,
          totalValue: 0,
          taxableValue: 0,
          cgst: 0,
          sgst: 0,
          utgst: 0,
          igst: 0,
          totalGst: 0,
        });
      }
      const hAgg = hsnMap.get(hsnKey);
      hAgg.totalQuantity += it.quantity;
      hAgg.totalValue = fromPaise(toPaise(hAgg.totalValue) + toPaise(itemSupply));
      hAgg.taxableValue = fromPaise(toPaise(hAgg.taxableValue) + toPaise(itemTaxable));
      hAgg.cgst = fromPaise(toPaise(hAgg.cgst) + toPaise(it.cgstAmount));
      hAgg.sgst = fromPaise(toPaise(hAgg.sgst) + toPaise(it.sgstAmount));
      hAgg.utgst = fromPaise(toPaise(hAgg.utgst) + toPaise(it.utgstAmount));
      hAgg.igst = fromPaise(toPaise(hAgg.igst) + toPaise(it.igstAmount));
      hAgg.totalGst = fromPaise(toPaise(hAgg.totalGst) + toPaise(itemGst));

      const rateKey = it.gstRate ?? 0;
      if (!rateMap.has(rateKey)) {
        rateMap.set(rateKey, {
          gstRate: rateKey,
          itemCount: 0,
          taxableValue: 0,
          cgst: 0,
          sgst: 0,
          utgst: 0,
          igst: 0,
          totalGst: 0,
          grossValue: 0,
        });
      }
      const rAgg = rateMap.get(rateKey);
      rAgg.itemCount += it.quantity;
      rAgg.taxableValue = fromPaise(toPaise(rAgg.taxableValue) + toPaise(itemTaxable));
      rAgg.cgst = fromPaise(toPaise(rAgg.cgst) + toPaise(it.cgstAmount));
      rAgg.sgst = fromPaise(toPaise(rAgg.sgst) + toPaise(it.sgstAmount));
      rAgg.utgst = fromPaise(toPaise(rAgg.utgst) + toPaise(it.utgstAmount));
      rAgg.igst = fromPaise(toPaise(rAgg.igst) + toPaise(it.igstAmount));
      rAgg.totalGst = fromPaise(toPaise(rAgg.totalGst) + toPaise(itemGst));
      rAgg.grossValue = fromPaise(toPaise(rAgg.grossValue) + toPaise(itemSupply));
    }
  }

  // Credit & Debit Notes (net GST-eligible credit notes across summary, HSN, State, Rate, Item-wise & Return Working)
  let creditNoteAdjPaise = 0;
  let debitNoteAdjPaise = 0;
  let creditNoteTaxAdjPaise = 0;
  let creditNoteTaxableAdjPaise = 0;
  let creditNoteCgstAdjPaise = 0;
  let creditNoteSgstAdjPaise = 0;
  let creditNoteUtgstAdjPaise = 0;
  let creditNoteIgstAdjPaise = 0;
  let creditNoteCessAdjPaise = 0;
  let commercialCreditNoteAdjPaise = 0;
  let b2bCnTaxablePaise = 0, b2bCnCgstPaise = 0, b2bCnSgstUtgstPaise = 0, b2bCnIgstPaise = 0;
  let b2cCnTaxablePaise = 0, b2cCnCgstPaise = 0, b2cCnSgstUtgstPaise = 0, b2cCnIgstPaise = 0;

  for (const cn of filteredCreditNotes) {
    if (cn.status === 'VOID') continue;
    if (cn.documentType === 'DEBIT_NOTE') {
      debitNoteAdjPaise += toPaise(cn.totalRefundAmount);
    } else {
      creditNoteAdjPaise += toPaise(cn.totalRefundAmount);
      if (!cn.gstAdjustmentEligible) {
        commercialCreditNoteAdjPaise += toPaise(cn.totalRefundAmount);
      }
      if (cn.gstAdjustmentEligible) {
        const origInv = cn.invoiceId ? invoiceById.get(cn.invoiceId.toString()) : undefined;
        const tb = cn.taxBreakup;
        const cnItems = cn.items || [];
        const cnTaxable = tb
          ? toPaise(tb.taxableRefunded)
          : cnItems.reduce((s, it) => s + toPaise(it.taxableAmount), 0);
        const cnCgst = tb
          ? toPaise(tb.cgstRefunded)
          : cnItems.reduce((s, it) => s + toPaise(it.cgstAmount), 0);
        const cnSgst = tb
          ? toPaise(tb.sgstRefunded)
          : cnItems.reduce((s, it) => s + toPaise(it.sgstAmount), 0);
        const cnUtgst = tb
          ? toPaise(tb.utgstRefunded)
          : cnItems.reduce((s, it) => s + toPaise(it.utgstAmount), 0);
        const cnIgst = tb
          ? toPaise(tb.igstRefunded)
          : cnItems.reduce((s, it) => s + toPaise(it.igstAmount), 0);
        const cnCess = tb
          ? toPaise(tb.cessRefunded)
          : cnItems.reduce((s, it) => s + toPaise(it.cessAmount), 0);
        const cnGst = toPaise(cn.taxRefunded) || (cnCgst + cnSgst + cnUtgst + cnIgst + cnCess);

        creditNoteTaxableAdjPaise += cnTaxable;
        creditNoteCgstAdjPaise += cnCgst;
        creditNoteSgstAdjPaise += cnSgst;
        creditNoteUtgstAdjPaise += cnUtgst;
        creditNoteIgstAdjPaise += cnIgst;
        creditNoteCessAdjPaise += cnCess;
        creditNoteTaxAdjPaise += cnGst;

        if (origInv?.isB2B) {
          b2bCnTaxablePaise += cnTaxable;
          b2bCnCgstPaise += cnCgst;
          b2bCnSgstUtgstPaise += cnSgst + cnUtgst;
          b2bCnIgstPaise += cnIgst;
        } else {
          b2cCnTaxablePaise += cnTaxable;
          b2cCnCgstPaise += cnCgst;
          b2cCnSgstUtgstPaise += cnSgst + cnUtgst;
          b2cCnIgstPaise += cnIgst;
        }

        // Net State-wise summary
        const stCode = origInv?.placeOfSupplyStateCode || '';
        const stName = origInv?.placeOfSupply || origInv?.shippingAddressSnapshot?.state || 'Unknown';
        const stKey = `${stCode || 'NA'}-${stName}`;
        if (!stateMap.has(stKey)) {
          stateMap.set(stKey, {
            stateCode: stCode,
            stateName: stName,
            supplyType: origInv?.isInterState ? 'Inter-State' : 'Intra-State',
            invoiceCount: 0,
            taxableValue: 0,
            cgst: 0,
            sgst: 0,
            utgst: 0,
            igst: 0,
            totalGst: 0,
            invoiceTotal: 0,
          });
        }
        const stAgg = stateMap.get(stKey);
        stAgg.taxableValue = fromPaise(toPaise(stAgg.taxableValue) - cnTaxable);
        stAgg.cgst = fromPaise(toPaise(stAgg.cgst) - cnCgst);
        stAgg.sgst = fromPaise(toPaise(stAgg.sgst) - cnSgst);
        stAgg.utgst = fromPaise(toPaise(stAgg.utgst) - cnUtgst);
        stAgg.igst = fromPaise(toPaise(stAgg.igst) - cnIgst);
        stAgg.totalGst = fromPaise(toPaise(stAgg.totalGst) - cnGst);
        stAgg.invoiceTotal = fromPaise(toPaise(stAgg.invoiceTotal) - toPaise(cn.totalRefundAmount));

        // Net HSN, Rate, and Item-wise rows
        for (const it of cnItems) {
          const origItem = (origInv?.itemsSnapshot || []).find(
            (oi) =>
              (it.invoiceLineId && oi.invoiceLineId === it.invoiceLineId) ||
              (it.sku && oi.sku === it.sku) ||
              (it.productId && oi.productId?.toString() === it.productId?.toString())
          );
          const hsnCode = it.hsnCode || origItem?.hsnCode || '';
          const uqc = it.uqc || origItem?.uqc || 'PCS';
          const gstRate = it.gstRate ?? origItem?.gstRate ?? 0;
          const itTaxable = toPaise(it.taxableAmount);
          const itCgst = toPaise(it.cgstAmount);
          const itSgst = toPaise(it.sgstAmount);
          const itUtgst = toPaise(it.utgstAmount);
          const itIgst = toPaise(it.igstAmount);
          const itCess = toPaise(it.cessAmount);
          const itGst = itCgst + itSgst + itUtgst + itIgst + itCess;
          const itSupply = toPaise(it.refundAmount) || (itTaxable + itGst);

          itemWiseRows.push({
            invoiceNumber: cn.creditNoteNumber,
            documentType: 'CREDIT_NOTE',
            issuedAt: cn.issuedAt,
            orderNumber: cn.orderNumber,
            customerName: origInv?.customerSnapshot?.name || '',
            customerGstin: origInv?.customerSnapshot?.gstin || '',
            isB2B: Boolean(origInv?.isB2B),
            placeOfSupply: stName,
            stateCode: stCode,
            productName: it.productName,
            sku: it.sku || '',
            variant: [it.selectedSize, it.selectedColor].filter(Boolean).join(' / '),
            hsnCode,
            uqc,
            quantity: -(it.quantity || 0),
            unitSellingPrice: it.unitPrice,
            grossItemValue: -fromPaise(toPaise(it.refundAmount)),
            productDiscount: 0,
            allocatedOrderDiscount: 0,
            supplyValue: -fromPaise(itSupply),
            taxableValue: -fromPaise(itTaxable),
            gstRate,
            cgstRate: origItem?.cgstRate ?? 0,
            cgstAmount: -fromPaise(itCgst),
            sgstRate: origItem?.sgstRate ?? 0,
            sgstAmount: -fromPaise(itSgst),
            utgstRate: origItem?.utgstRate ?? 0,
            utgstAmount: -fromPaise(itUtgst),
            igstRate: origItem?.igstRate ?? 0,
            igstAmount: -fromPaise(itIgst),
            totalGst: -fromPaise(itGst),
            taxConfigSource: 'CREDIT_NOTE',
          });

          const hsnKey = `${hsnCode || 'UNSPECIFIED'}|${uqc}|${gstRate}|${origInv?.isB2B ? 'B2B' : 'B2C'}`;
          if (!hsnMap.has(hsnKey)) {
            hsnMap.set(hsnKey, {
              hsnCode: hsnCode || 'UNSPECIFIED',
              uqc,
              gstRate,
              segment: origInv?.isB2B ? 'B2B' : 'B2C',
              totalQuantity: 0,
              totalValue: 0,
              taxableValue: 0,
              cgst: 0,
              sgst: 0,
              utgst: 0,
              igst: 0,
              totalGst: 0,
            });
          }
          const hAgg = hsnMap.get(hsnKey);
          hAgg.totalQuantity -= it.quantity || 0;
          hAgg.totalValue = fromPaise(toPaise(hAgg.totalValue) - itSupply);
          hAgg.taxableValue = fromPaise(toPaise(hAgg.taxableValue) - itTaxable);
          hAgg.cgst = fromPaise(toPaise(hAgg.cgst) - itCgst);
          hAgg.sgst = fromPaise(toPaise(hAgg.sgst) - itSgst);
          hAgg.utgst = fromPaise(toPaise(hAgg.utgst) - itUtgst);
          hAgg.igst = fromPaise(toPaise(hAgg.igst) - itIgst);
          hAgg.totalGst = fromPaise(toPaise(hAgg.totalGst) - itGst);

          if (!rateMap.has(gstRate)) {
            rateMap.set(gstRate, {
              gstRate,
              itemCount: 0,
              taxableValue: 0,
              cgst: 0,
              sgst: 0,
              utgst: 0,
              igst: 0,
              totalGst: 0,
              grossValue: 0,
            });
          }
          const rAgg = rateMap.get(gstRate);
          rAgg.itemCount -= it.quantity || 0;
          rAgg.taxableValue = fromPaise(toPaise(rAgg.taxableValue) - itTaxable);
          rAgg.cgst = fromPaise(toPaise(rAgg.cgst) - itCgst);
          rAgg.sgst = fromPaise(toPaise(rAgg.sgst) - itSgst);
          rAgg.utgst = fromPaise(toPaise(rAgg.utgst) - itUtgst);
          rAgg.igst = fromPaise(toPaise(rAgg.igst) - itIgst);
          rAgg.totalGst = fromPaise(toPaise(rAgg.totalGst) - itGst);
          rAgg.grossValue = fromPaise(toPaise(rAgg.grossValue) - itSupply);
        }
      }
    }
    if (cn.ineligibilityReason) {
      exceptions.push({
        severity: 'MEDIUM',
        entity: 'CREDIT_NOTE',
        ref: cn.creditNoteNumber,
        issue: cn.ineligibilityReason,
      });
    }
  }

  // Refunds (Fix 3: include failed-but-owed and pending refunds per order, excluding operations already settled as PROCESSED)
  let refundsSettledPaise = 0;
  let failedRefundAttemptsCount = 0;
  let reconciliationRequiredRefundsCount = 0;
  const processedOps = new Set<string>();
  for (const r of refundsRaw as any[]) {
    if (r.status === 'PROCESSED') {
      refundsSettledPaise += toPaise(r.amount);
      if (r.orderId && r.idempotencyKey) {
        processedOps.add(`${r.orderId.toString()}:${r.idempotencyKey}`);
      }
    }
  }
  const pendingObligationByOrder = new Map<string, number>();

  for (const r of refundsRaw as any[]) {
    const oid = r.orderId ? r.orderId.toString() : String(r._id);
    const opKey = r.orderId && r.idempotencyKey ? `${oid}:${r.idempotencyKey}` : '';
    if (r.status === 'FAILED') {
      failedRefundAttemptsCount += 1;
      if (!opKey || !processedOps.has(opKey)) {
        const amt = toPaise(r.amount);
        pendingObligationByOrder.set(oid, Math.max(pendingObligationByOrder.get(oid) || 0, amt));
      }
    } else if (r.status === 'PENDING' || r.status === 'PROCESSING' || r.status === 'UNKNOWN') {
      const amt = toPaise(r.amount);
      pendingObligationByOrder.set(oid, Math.max(pendingObligationByOrder.get(oid) || 0, amt));
    }
    if (r.accountingSettlementStatus === 'RECONCILIATION_REQUIRED') {
      reconciliationRequiredRefundsCount += 1;
    }
  }
  const refundsPendingPaise = Array.from(pendingObligationByOrder.values()).reduce((s, v) => s + v, 0);

  // Check orders missing invoices (e.g. PAID orders without Invoice)
  const invoicedOrderIds = new Set(invoices.map((i) => i.orderId.toString()));
  for (const ord of ordersInPeriod as any[]) {
    if (
      (ord.paymentStatus === 'PAID' || ord.paymentStatus === 'REFUNDED') &&
      !invoicedOrderIds.has(ord._id.toString())
    ) {
      exceptions.push({
        severity: 'HIGH',
        entity: 'ORDER',
        ref: ord.orderNumber,
        issue: `Order is ${ord.paymentStatus} but has no issued Invoice in this period`,
      });
    }
  }

  const netAccountingSalesPaise = documentTotalPaise - creditNoteAdjPaise + debitNoteAdjPaise;
  const netTaxableSalesPaise = taxableSalesPaise - creditNoteTaxableAdjPaise;
  const netCgstPaise = cgstPaise - creditNoteCgstAdjPaise;
  const netSgstPaise = sgstPaise - creditNoteSgstAdjPaise;
  const netUtgstPaise = utgstPaise - creditNoteUtgstAdjPaise;
  const netIgstPaise = igstPaise - creditNoteIgstAdjPaise;
  const netCessPaise = cessPaise - creditNoteCessAdjPaise;
  const netTotalGstPaise = totalGstPaise - creditNoteTaxAdjPaise;
  const netSupplyValuePaise = supplyValuePaise - (creditNoteTaxableAdjPaise + creditNoteTaxAdjPaise);

  const returnWorking = {
    b2b: {
      taxableValue: fromPaise(b2bGrossTaxablePaise - b2bCnTaxablePaise),
      cgst: fromPaise(b2bGrossCgstPaise - b2bCnCgstPaise),
      sgstUtgst: fromPaise(b2bGrossSgstUtgstPaise - b2bCnSgstUtgstPaise),
      igst: fromPaise(b2bGrossIgstPaise - b2bCnIgstPaise),
    },
    b2c: {
      taxableValue: fromPaise(b2cGrossTaxablePaise - b2cCnTaxablePaise),
      cgst: fromPaise(b2cGrossCgstPaise - b2cCnCgstPaise),
      sgstUtgst: fromPaise(b2cGrossSgstUtgstPaise - b2cCnSgstUtgstPaise),
      igst: fromPaise(b2cGrossIgstPaise - b2cCnIgstPaise),
    },
  };

  const summary = {
    periodLabel: range.label,
    financialYear: range.financialYear,
    startDate: range.start,
    endDate: range.end,
    registrationMode: settings.gstConfig?.registrationMode || 'UNCONFIGURED',
    confirmedByOwnerOrCA: Boolean(settings.gstConfig?.confirmedByOwnerOrCA),
    legalBusinessName: settings.gstConfig?.legalBusinessName || '',
    supplierGstin: settings.gstConfig?.gstin || '',
    issuedDocumentCount: invoices.length,
    taxInvoiceCount: invoices.filter((i) => i.documentType === 'TAX_INVOICE').length,
    billOfSupplyCount: invoices.filter((i) => i.documentType === 'BILL_OF_SUPPLY').length,
    commercialBillCount: invoices.filter((i) => !i.documentType || i.documentType === 'COMMERCIAL_BILL').length,
    commercialBillAmount: fromPaise(commercialBillAmountPaise),
    commercialCreditNoteAdjustments: fromPaise(commercialCreditNoteAdjPaise),
    netCommercialBillAmount: fromPaise(Math.max(0, commercialBillAmountPaise - commercialCreditNoteAdjPaise)),
    grossSales: fromPaise(grossSalesPaise),
    discounts: fromPaise(discountsPaise),
    grossSupplyValue: fromPaise(supplyValuePaise),
    supplyValue: fromPaise(netSupplyValuePaise),
    grossTaxableSales: fromPaise(taxableSalesPaise),
    taxableSales: fromPaise(netTaxableSalesPaise),
    shipping: fromPaise(shippingPaise),
    grossCgst: fromPaise(cgstPaise),
    grossSgst: fromPaise(sgstPaise),
    grossUtgst: fromPaise(utgstPaise),
    grossIgst: fromPaise(igstPaise),
    grossCess: fromPaise(cessPaise),
    grossTotalGst: fromPaise(totalGstPaise),
    cgst: fromPaise(netCgstPaise),
    sgst: fromPaise(netSgstPaise),
    utgst: fromPaise(netUtgstPaise),
    igst: fromPaise(netIgstPaise),
    cess: fromPaise(netCessPaise),
    totalGst: fromPaise(netTotalGstPaise),
    documentTotal: fromPaise(documentTotalPaise),
    verifiedStatutoryDocumentTotal: fromPaise(
      documentTotalPaise - unverifiedHistoricalSalesPaise - (creditNoteTaxableAdjPaise + creditNoteTaxAdjPaise)
    ),
    grossCollections: fromPaise(amountReceivedPaise),
    netCashRetained: fromPaise(Math.max(0, amountReceivedPaise - refundsSettledPaise)),
    failedRefundAttemptsCount,
    reconciliationRequiredRefundsCount,
    unverifiedHistoricalSales: fromPaise(unverifiedHistoricalSalesPaise),
    unverifiedHistoricalInvoiceCount,
    compositionTurnoverWorking: fromPaise(compositionTurnoverPaise),
    compositionLiabilityWorking: fromPaise(compositionLiabilityPaise),
    creditNoteAdjustments: fromPaise(creditNoteAdjPaise),
    creditNoteTaxableAdjustments: fromPaise(creditNoteTaxableAdjPaise),
    creditNoteCgstAdjustments: fromPaise(creditNoteCgstAdjPaise),
    creditNoteSgstAdjustments: fromPaise(creditNoteSgstAdjPaise),
    creditNoteUtgstAdjustments: fromPaise(creditNoteUtgstAdjPaise),
    creditNoteIgstAdjustments: fromPaise(creditNoteIgstAdjPaise),
    creditNoteCessAdjustments: fromPaise(creditNoteCessAdjPaise),
    creditNoteTaxAdjustments: fromPaise(creditNoteTaxAdjPaise),
    debitNoteAdjustments: fromPaise(debitNoteAdjPaise),
    netAccountingSales: fromPaise(netAccountingSalesPaise),
    onlineCollections: fromPaise(onlineCollectionsPaise),
    offlineCashCollections: fromPaise(offlineCashCollectionsPaise),
    codOutstanding: fromPaise(codOutstandingPaise),
    amountReceived: fromPaise(amountReceivedPaise),
    refundsPending: fromPaise(refundsPendingPaise),
    refundsSettled: fromPaise(refundsSettledPaise),
    reconciliationExceptionCount: exceptions.length,
  };

  return {
    range,
    summary,
    returnWorking,
    invoices,
    taxInvoices: invoices.filter((i) => i.documentType === 'TAX_INVOICE'),
    billsOfSupply: invoices.filter((i) => i.documentType === 'BILL_OF_SUPPLY'),
    b2bInvoices: invoices.filter((i) => i.isB2B),
    b2cInvoices: invoices.filter((i) => !i.isB2B),
    itemWiseRows,
    creditNotes: filteredCreditNotes.filter((c) => c.documentType !== 'DEBIT_NOTE'),
    debitNotes: filteredCreditNotes.filter((c) => c.documentType === 'DEBIT_NOTE'),
    hsnSummary: Array.from(hsnMap.values()).sort((a, b) => a.hsnCode.localeCompare(b.hsnCode)),
    stateSummary: Array.from(stateMap.values()).sort((a, b) => a.stateCode.localeCompare(b.stateCode)),
    rateSummary: Array.from(rateMap.values()).sort((a, b) => a.gstRate - b.gstRate),
    payments: paymentsRaw,
    codOrders: invoices.filter(
      (i) => i.paymentSnapshot?.method === 'CASH_ON_DELIVERY' || i.paymentSnapshot?.provider === 'COD'
    ),
    refunds: refundsRaw,
    exceptions,
    statutoryDisclaimer:
      'IMPORTANT: These sales-side GST working reports cover Virasat Club website transactions only. Complete statutory GST returns (GSTR-1, GSTR-3B, CMP-08, GSTR-4) may additionally require purchase invoices, Input Tax Credit (ITC), Reverse Charge (RCM), physical showroom sales, marketplace sales, and external CA adjustments.',
  };
}
