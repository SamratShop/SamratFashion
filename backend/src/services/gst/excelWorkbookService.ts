import ExcelJS from 'exceljs';
import { buildAccountingDataset } from './accountingRegisterService';
import { IInvoice } from '../../models/Invoice';

type AccountingDataset = Awaited<ReturnType<typeof buildAccountingDataset>>;

const INR_FMT = '₹#,##0.00';
const DATE_FMT = 'dd-mmm-yyyy';

/**
 * Prevents spreadsheet formula injection (CWE-1236) on all string cells.
 */
export function safeExcelStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function styleHeaderRow(ws: ExcelJS.Worksheet, colCount: number): void {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  row.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  row.height = 24;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (colCount > 0) {
    ws.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: colCount },
    };
  }
}

function addTotalRow(ws: ExcelJS.Worksheet, values: Record<number, string | number>, currencyCols: number[] = []): void {
  const row = ws.addRow([]);
  row.font = { bold: true, size: 10 };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  for (const [colIdxStr, val] of Object.entries(values)) {
    const colIdx = Number(colIdxStr);
    const cell = row.getCell(colIdx);
    cell.value = typeof val === 'string' ? safeExcelStr(val) : val;
    if (currencyCols.includes(colIdx) && typeof val === 'number') {
      cell.numFmt = INR_FMT;
    }
  }
}

function setInvoiceRegisterSheet(ws: ExcelJS.Worksheet, invoices: IInvoice[]): void {
  const headers = [
    'Document Number', 'Document Type', 'Document Date', 'Financial Year', 'Order Number',
    'Status', 'Customer Name', 'Customer GSTIN', 'Supplier GSTIN', 'Registration Mode',
    'Billing State', 'Shipping State', 'Place of Supply', 'State Code', 'B2B / B2C',
    'Supply Type', 'Subtotal (Incl.)', 'Discount', 'Shipping', 'Taxable Value',
    'CGST', 'SGST', 'UTGST', 'IGST', 'Total GST', 'Document Total',
    'Payment Method', 'Payment Provider', 'Payment Status', 'Amount Received', 'Amount Outstanding',
  ];
  ws.addRow(headers);
  styleHeaderRow(ws, headers.length);

  let sumSub = 0, sumDisc = 0, sumShip = 0, sumTaxbl = 0, sumCgst = 0, sumSgst = 0, sumUtgst = 0, sumIgst = 0, sumGst = 0, sumTot = 0, sumRecv = 0, sumOut = 0;

  for (const inv of invoices) {
    const tb = inv.taxBreakup;
    const ps = inv.paymentSnapshot;
    const recv = ps?.amountReceived ?? (ps?.status === 'PAID' || ps?.status === 'REFUNDED' ? inv.total : 0);
    const outst = ps?.amountOutstanding ?? Math.max(0, inv.total - recv);
    const taxDataVerified = inv.taxDataStatus !== 'HISTORICAL_UNVERIFIED' && Boolean(tb);
    // Blank is intentional: a historical total is not evidence of taxable value.
    const taxable = taxDataVerified ? tb!.taxableValue : null;
    const cgst = taxDataVerified ? tb!.cgst : null;
    const sgst = taxDataVerified ? tb!.sgst : null;
    const utgst = taxDataVerified ? tb!.utgst : null;
    const igst = taxDataVerified ? tb!.igst : null;
    const totGst = taxDataVerified ? tb!.totalGst : null;

    const row = ws.addRow([
      safeExcelStr(inv.invoiceNumber),
      safeExcelStr(inv.documentType || 'COMMERCIAL_BILL'),
      new Date(inv.issuedAt),
      safeExcelStr(inv.financialYear || ''),
      safeExcelStr(inv.orderNumber),
      safeExcelStr(inv.status),
      safeExcelStr(inv.customerSnapshot?.name),
      safeExcelStr(inv.customerSnapshot?.gstin || ''),
      safeExcelStr(inv.supplierSnapshot?.gstin || ''),
      safeExcelStr(inv.supplierSnapshot?.registrationMode || 'UNCONFIGURED'),
      safeExcelStr(inv.billingAddressSnapshot?.state || ''),
      safeExcelStr(inv.shippingAddressSnapshot?.state || ''),
      safeExcelStr(inv.placeOfSupply || inv.shippingAddressSnapshot?.state || ''),
      safeExcelStr(inv.placeOfSupplyStateCode || ''),
      inv.isB2B ? 'B2B' : 'B2C',
      inv.isInterState ? 'Inter-State' : 'Intra-State',
      inv.subtotal,
      inv.discount,
      inv.shipping,
      taxable,
      cgst,
      sgst,
      utgst,
      igst,
      totGst,
      inv.total,
      safeExcelStr(ps?.method || 'METHOD_NOT_RECORDED'),
      safeExcelStr(ps?.provider || 'UNKNOWN'),
      safeExcelStr(ps?.status || 'UNKNOWN'),
      recv,
      outst,
    ]);
    row.getCell(3).numFmt = DATE_FMT;
    for (let c = 17; c <= 26; c++) row.getCell(c).numFmt = INR_FMT;
    row.getCell(30).numFmt = INR_FMT;
    row.getCell(31).numFmt = INR_FMT;

    if (inv.status !== 'VOID') {
      sumSub += inv.subtotal;
      sumDisc += inv.discount;
      sumShip += inv.shipping;
      sumTaxbl += taxable || 0;
      sumCgst += cgst || 0;
      sumSgst += sgst || 0;
      sumUtgst += utgst || 0;
      sumIgst += igst || 0;
      sumGst += totGst || 0;
      sumTot += inv.total;
      sumRecv += recv;
      sumOut += outst;
    }
  }

  addTotalRow(
    ws,
    {
      1: 'TOTAL',
      17: Number(sumSub.toFixed(2)),
      18: Number(sumDisc.toFixed(2)),
      19: Number(sumShip.toFixed(2)),
      20: Number(sumTaxbl.toFixed(2)),
      21: Number(sumCgst.toFixed(2)),
      22: Number(sumSgst.toFixed(2)),
      23: Number(sumUtgst.toFixed(2)),
      24: Number(sumIgst.toFixed(2)),
      25: Number(sumGst.toFixed(2)),
      26: Number(sumTot.toFixed(2)),
      30: Number(sumRecv.toFixed(2)),
      31: Number(sumOut.toFixed(2)),
    },
    [17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 30, 31]
  );
  ws.columns.forEach((col) => { col.width = 18; });
}

function buildHsnSummarySheet(ws: ExcelJS.Worksheet, dataset: AccountingDataset): void {
  const headers = ['HSN Code', 'UQC', 'Segment', 'GST Rate (%)', 'Total Qty', 'Total Value', 'Taxable Value', 'CGST', 'SGST', 'UTGST', 'IGST', 'Total GST'];
  ws.addRow(headers);
  styleHeaderRow(ws, headers.length);

  for (const h of dataset.hsnSummary) {
    const r = ws.addRow([
      safeExcelStr(h.hsnCode),
      safeExcelStr(h.uqc),
      safeExcelStr(h.segment),
      h.gstRate,
      h.totalQuantity,
      h.totalValue,
      h.taxableValue,
      h.cgst,
      h.sgst,
      h.utgst,
      h.igst,
      h.totalGst,
    ]);
    for (let c = 6; c <= 12; c++) r.getCell(c).numFmt = INR_FMT;
  }
  ws.columns.forEach((col) => { col.width = 16; });
}

export async function generateCaAccountingWorkbookBuffer(dataset: AccountingDataset): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Virasat Club GST Accounting System';
  wb.created = new Date();

  const s = dataset.summary;

  // 1. Report Metadata
  const wsMeta = wb.addWorksheet('Report Metadata');
  wsMeta.addRow(['Field', 'Value']);
  styleHeaderRow(wsMeta, 2);
  const metaRows: Array<[string, string | Date]> = [
    ['Brand Name', 'Virasat Club'],
    ['Legal Business Name', s.legalBusinessName || 'Not Configured'],
    ['Supplier GSTIN', s.supplierGstin || 'Not Configured'],
    ['Registration Mode', `${s.registrationMode} (Confirmed: ${s.confirmedByOwnerOrCA ? 'YES' : 'NO'})`],
    ['Reporting Period', s.periodLabel],
    ['Financial Year', s.financialYear],
    ['Period Start (IST)', s.startDate],
    ['Period End (IST)', s.endDate],
    ['Generated At', new Date()],
    ['Statutory Scope Notice', dataset.statutoryDisclaimer],
  ];
  for (const [k, v] of metaRows) {
    const r = wsMeta.addRow([k, v instanceof Date ? v : safeExcelStr(v)]);
    if (v instanceof Date) r.getCell(2).numFmt = DATE_FMT;
  }
  wsMeta.getColumn(1).width = 28;
  wsMeta.getColumn(2).width = 75;

  // 2. Financial Summary
  const wsSum = wb.addWorksheet('Financial Summary');
  wsSum.addRow(['Metric', 'Amount / Count']);
  styleHeaderRow(wsSum, 2);
  const sumEntries: Array<[string, number, boolean]> = [
    ['Issued Document Count', s.issuedDocumentCount, false],
    ['Tax Invoices', s.taxInvoiceCount, false],
    ['Bills of Supply', s.billOfSupplyCount, false],
    ['Commercial Bills', s.commercialBillCount, false],
    ['Gross Sales (GST-Inclusive)', s.grossSales, true],
    ['Discounts Applied', s.discounts, true],
    ['Gross Supply Value (Excl. Shipping)', (s as any).grossSupplyValue ?? s.supplyValue, true],
    ['Net Supply Value (After Credit Notes)', s.supplyValue, true],
    ['Shipping Charges', s.shipping, true],
    ['Gross Taxable Sales (Tax Invoices)', (s as any).grossTaxableSales ?? s.taxableSales, true],
    ['Net Taxable Sales (After Credit Notes)', s.taxableSales, true],
    ['Net CGST', s.cgst, true],
    ['Net SGST', s.sgst, true],
    ['Net UTGST', s.utgst, true],
    ['Net IGST', s.igst, true],
    ['Net Total GST', s.totalGst, true],
    ['Commercial Bills Total (0% GST)', (s as any).commercialBillAmount ?? 0, true],
    ['Issued Document Total', s.documentTotal, true],
    ['Verified Statutory Document Total', s.verifiedStatutoryDocumentTotal, true],
    ['Unverified Historical Sales (excluded from GST totals)', s.unverifiedHistoricalSales, true],
    ['Unverified Historical Invoice Count', s.unverifiedHistoricalInvoiceCount, false],
    ['Composition Turnover Working', s.compositionTurnoverWorking, true],
    ['Composition Liability Working', s.compositionLiabilityWorking, true],
    ['Credit Note Adjustments', s.creditNoteAdjustments, true],
    ['Debit Note Adjustments', s.debitNoteAdjustments, true],
    ['Net Accounting Sales', s.netAccountingSales, true],
    ['Online Collections', s.onlineCollections, true],
    ['Offline Cash Collections', s.offlineCashCollections, true],
    ['COD Outstanding', s.codOutstanding, true],
    ['Refunds Settled', s.refundsSettled, true],
    ['Refunds Pending', s.refundsPending, true],
    ['Reconciliation Exceptions', s.reconciliationExceptionCount, false],
  ];
  for (const [label, val, isCurr] of sumEntries) {
    const r = wsSum.addRow([label, val]);
    if (isCurr) r.getCell(2).numFmt = INR_FMT;
  }
  wsSum.getColumn(1).width = 34;
  wsSum.getColumn(2).width = 22;

  // 3-5. Registers
  setInvoiceRegisterSheet(wb.addWorksheet('Sales Register'), dataset.invoices);
  setInvoiceRegisterSheet(wb.addWorksheet('Tax Invoice Register'), dataset.taxInvoices);
  setInvoiceRegisterSheet(wb.addWorksheet('Bill of Supply Register'), dataset.billsOfSupply);

  // 6. Item-wise Sales
  const wsItems = wb.addWorksheet('Item-wise Sales');
  const itemHeaders = [
    'Document Number', 'Document Type', 'Date', 'Order Number', 'Customer Name', 'Customer GSTIN',
    'B2B/B2C', 'Place of Supply', 'State Code', 'Product Name', 'SKU', 'Variant', 'HSN', 'UQC',
    'Qty', 'Unit Price', 'Gross Value', 'Product Disc.', 'Order Disc.', 'Supply Value',
    'Taxable Value', 'GST %', 'CGST', 'SGST', 'UTGST', 'IGST', 'Total GST', 'Tax Source',
  ];
  wsItems.addRow(itemHeaders);
  styleHeaderRow(wsItems, itemHeaders.length);
  for (const it of dataset.itemWiseRows) {
    const r = wsItems.addRow([
      safeExcelStr(it.invoiceNumber), safeExcelStr(it.documentType), new Date(it.issuedAt),
      safeExcelStr(it.orderNumber), safeExcelStr(it.customerName), safeExcelStr(it.customerGstin),
      it.isB2B ? 'B2B' : 'B2C', safeExcelStr(it.placeOfSupply), safeExcelStr(it.stateCode),
      safeExcelStr(it.productName), safeExcelStr(it.sku), safeExcelStr(it.variant),
      safeExcelStr(it.hsnCode), safeExcelStr(it.uqc), it.quantity, it.unitSellingPrice,
      it.grossItemValue, it.productDiscount, it.allocatedOrderDiscount, it.supplyValue,
      it.taxableValue, it.gstRate, it.cgstAmount, it.sgstAmount, it.utgstAmount, it.igstAmount,
      it.totalGst, safeExcelStr(it.taxConfigSource),
    ]);
    r.getCell(3).numFmt = DATE_FMT;
    for (const c of [16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27]) r.getCell(c).numFmt = INR_FMT;
  }
  wsItems.columns.forEach((c) => { c.width = 16; });

  // 7-8. B2B & B2C
  setInvoiceRegisterSheet(wb.addWorksheet('B2B Sales'), dataset.b2bInvoices);
  setInvoiceRegisterSheet(wb.addWorksheet('B2C Sales'), dataset.b2cInvoices);

  // 9-10. Credit Notes & Debit Notes
  const fillAdjSheet = (ws: ExcelJS.Worksheet, notes: any[]) => {
    const hdr = ['Note Number', 'Doc Type', 'Issue Date', 'FY', 'Original Invoice', 'Order Number', 'Status', 'GST Eligible', 'Taxable Adj.', 'CGST Adj.', 'SGST Adj.', 'UTGST Adj.', 'IGST Adj.', 'Total Tax Adj.', 'Total Amount', 'Reason'];
    ws.addRow(hdr);
    styleHeaderRow(ws, hdr.length);
    for (const cn of notes) {
      const tb = cn.taxBreakup || {};
      const r = ws.addRow([
        safeExcelStr(cn.creditNoteNumber), safeExcelStr(cn.documentType || 'CREDIT_NOTE'),
        new Date(cn.issuedAt), safeExcelStr(cn.financialYear || ''), safeExcelStr(cn.invoiceNumber),
        safeExcelStr(cn.orderNumber), safeExcelStr(cn.status), cn.gstAdjustmentEligible ? 'YES' : 'NO',
        tb.taxableRefunded ?? cn.subtotalRefunded, tb.cgstRefunded ?? 0, tb.sgstRefunded ?? 0,
        tb.utgstRefunded ?? 0, tb.igstRefunded ?? 0, cn.taxRefunded ?? 0, cn.totalRefundAmount,
        safeExcelStr(cn.reason || ''),
      ]);
      r.getCell(3).numFmt = DATE_FMT;
      for (let c = 9; c <= 15; c++) r.getCell(c).numFmt = INR_FMT;
    }
    ws.columns.forEach((c) => { c.width = 17; });
  };
  fillAdjSheet(wb.addWorksheet('Credit Notes'), dataset.creditNotes);
  fillAdjSheet(wb.addWorksheet('Debit Notes'), dataset.debitNotes);

  // 11. HSN Summary
  buildHsnSummarySheet(wb.addWorksheet('HSN Summary'), dataset);

  // 12. State-wise Supply Summary
  const wsState = wb.addWorksheet('State-wise Supply Summary');
  const stHdr = ['State Code', 'State Name', 'Supply Type', 'Invoice Count', 'Taxable Value', 'CGST', 'SGST', 'UTGST', 'IGST', 'Total GST', 'Invoice Total'];
  wsState.addRow(stHdr);
  styleHeaderRow(wsState, stHdr.length);
  for (const st of dataset.stateSummary) {
    const r = wsState.addRow([safeExcelStr(st.stateCode), safeExcelStr(st.stateName), safeExcelStr(st.supplyType), st.invoiceCount, st.taxableValue, st.cgst, st.sgst, st.utgst, st.igst, st.totalGst, st.invoiceTotal]);
    for (let c = 5; c <= 11; c++) r.getCell(c).numFmt = INR_FMT;
  }
  wsState.columns.forEach((c) => { c.width = 18; });

  // 13. GST Rate-wise Summary
  const wsRate = wb.addWorksheet('GST Rate-wise Summary');
  const rtHdr = ['GST Rate (%)', 'Units', 'Taxable Value', 'CGST', 'SGST', 'UTGST', 'IGST', 'Total GST', 'Gross Value'];
  wsRate.addRow(rtHdr);
  styleHeaderRow(wsRate, rtHdr.length);
  for (const rt of dataset.rateSummary) {
    const r = wsRate.addRow([rt.gstRate, rt.itemCount, rt.taxableValue, rt.cgst, rt.sgst, rt.utgst, rt.igst, rt.totalGst, rt.grossValue]);
    for (let c = 3; c <= 9; c++) r.getCell(c).numFmt = INR_FMT;
  }
  wsRate.columns.forEach((c) => { c.width = 17; });

  // 14. Payment Register
  const wsPay = wb.addWorksheet('Payment Register');
  const payHdr = ['Created At', 'Order ID', 'Provider', 'Method', 'Status', 'Amount', 'Reference ID', 'Offline', 'Reconciliation Required'];
  wsPay.addRow(payHdr);
  styleHeaderRow(wsPay, payHdr.length);
  for (const p of dataset.payments as any[]) {
    const r = wsPay.addRow([
      new Date(p.createdAt), safeExcelStr(p.orderId), safeExcelStr(p.provider),
      safeExcelStr(p.manualPaymentMode || (p.razorpayPaymentId ? 'ONLINE_PREPAID' : 'UNKNOWN')),
      safeExcelStr(p.status), p.amount, safeExcelStr(p.razorpayPaymentId || p.manualReferenceId || ''),
      p.isOffline ? 'YES' : 'NO', p.reconciliationRequired ? 'YES' : 'NO',
    ]);
    r.getCell(1).numFmt = DATE_FMT;
    r.getCell(6).numFmt = INR_FMT;
  }
  wsPay.columns.forEach((c) => { c.width = 20; });

  // 15. COD Collection Register
  setInvoiceRegisterSheet(wb.addWorksheet('COD Collection Register'), dataset.codOrders);

  // 16. Refund Register
  const wsRef = wb.addWorksheet('Refund Register');
  const refHdr = ['Created At', 'Order ID', 'Refund Mode', 'Status', 'Settlement Status', 'Amount', 'Gateway / Manual Ref', 'Processed At'];
  wsRef.addRow(refHdr);
  styleHeaderRow(wsRef, refHdr.length);
  for (const rf of dataset.refunds as any[]) {
    const r = wsRef.addRow([
      new Date(rf.createdAt), safeExcelStr(rf.orderId), safeExcelStr(rf.refundMode || 'RAZORPAY'),
      safeExcelStr(rf.status), safeExcelStr(rf.accountingSettlementStatus || 'PENDING'),
      rf.amount, safeExcelStr(rf.razorpayRefundId || rf.manualReferenceId || ''),
      rf.processedAt ? new Date(rf.processedAt) : '',
    ]);
    r.getCell(1).numFmt = DATE_FMT;
    r.getCell(6).numFmt = INR_FMT;
    if (rf.processedAt) r.getCell(8).numFmt = DATE_FMT;
  }
  wsRef.columns.forEach((c) => { c.width = 20; });

  // 17. Document Summary
  const wsDocSum = wb.addWorksheet('Document Summary');
  wsDocSum.addRow(['Document Type', 'Count', 'First Number', 'Last Number']);
  styleHeaderRow(wsDocSum, 4);
  const byType = new Map<string, string[]>();
  for (const inv of dataset.invoices) {
    const dt = inv.documentType || 'COMMERCIAL_BILL';
    if (!byType.has(dt)) byType.set(dt, []);
    byType.get(dt)!.push(inv.invoiceNumber);
  }
  for (const [dt, nums] of byType.entries()) {
    wsDocSum.addRow([dt, nums.length, nums[0] || '', nums[nums.length - 1] || '']);
  }
  wsDocSum.columns.forEach((c) => { c.width = 24; });

  // 18. Reconciliation Summary
  const wsRec = wb.addWorksheet('Reconciliation Summary');
  wsRec.addRow(['Check', 'Value A', 'Value B', 'Variance', 'Status']);
  styleHeaderRow(wsRec, 5);
  const taxSumCheck = Number((s.cgst + s.sgst + s.utgst + s.igst).toFixed(2));
  const taxVariance = Number((s.totalGst - taxSumCheck).toFixed(2));
  const verifiedDocTotal = Number((s.verifiedStatutoryDocumentTotal ?? s.documentTotal).toFixed(2));
  const supplyPlusShip = Number((s.taxableSales + s.totalGst).toFixed(2));
  const totalVariance = Number((verifiedDocTotal - supplyPlusShip).toFixed(2));
  const unverifiedHist = Number(((s as any).unverifiedHistoricalSales || 0).toFixed(2));
  wsRec.addRow(['Tax Component Sum vs Total GST', s.totalGst, taxSumCheck, taxVariance, Math.abs(taxVariance) <= 0.05 ? 'MATCHED' : 'VARIANCE']);
  wsRec.addRow(['Verified Taxable + GST vs Verified Document Total', verifiedDocTotal, supplyPlusShip, totalVariance, Math.abs(totalVariance) <= 0.5 ? 'MATCHED' : 'VARIANCE']);
  wsRec.addRow(['Historical Unverified Document Total', unverifiedHist, 0, unverifiedHist, unverifiedHist > 0 ? 'Historical Unverified — CA Review Required' : 'NONE']);
  wsRec.columns.forEach((c) => { c.width = 32; });

  // 19. Data Exceptions
  const wsExc = wb.addWorksheet('Data Exceptions');
  wsExc.addRow(['Severity', 'Entity', 'Reference', 'Issue']);
  styleHeaderRow(wsExc, 4);
  for (const ex of dataset.exceptions) {
    wsExc.addRow([safeExcelStr(ex.severity), safeExcelStr(ex.entity), safeExcelStr(ex.ref), safeExcelStr(ex.issue)]);
  }
  wsExc.getColumn(1).width = 14;
  wsExc.getColumn(2).width = 18;
  wsExc.getColumn(3).width = 26;
  wsExc.getColumn(4).width = 65;

  // 20. Applicable GST Return Working
  const wsRet = wb.addWorksheet('Applicable GST Return Working');
  wsRet.addRow(['Section / Table', 'Description', 'Taxable / Turnover', 'CGST', 'SGST/UTGST', 'IGST', 'Notes']);
  styleHeaderRow(wsRet, 7);
  if (s.registrationMode === 'COMPOSITION') {
    wsRet.addRow(['CMP-08 / GSTR-4', 'Outward Composition Turnover (Website Sales Only)', s.compositionTurnoverWorking, 0, 0, 0, `Est. Composition Liability: ₹${s.compositionLiabilityWorking.toFixed(2)}`]);
    wsRet.addRow(['NOTE', 'GSTR-1 and GSTR-3B are NOT applicable for Composition periods', 0, 0, 0, 0, 'Verify with CA before filing']);
  } else if (s.registrationMode === 'REGULAR') {
    const rw = (dataset as any).returnWorking;
    const b2bTaxable = rw?.b2b?.taxableValue ?? dataset.b2bInvoices.reduce((a, b) => a + (b.taxBreakup?.taxableValue || 0), 0);
    const b2bCgst = rw?.b2b?.cgst ?? dataset.b2bInvoices.reduce((a, b) => a + (b.taxBreakup?.cgst || 0), 0);
    const b2bSgst = rw?.b2b?.sgstUtgst ?? dataset.b2bInvoices.reduce((a, b) => a + (b.taxBreakup?.sgst || 0) + (b.taxBreakup?.utgst || 0), 0);
    const b2bIgst = rw?.b2b?.igst ?? dataset.b2bInvoices.reduce((a, b) => a + (b.taxBreakup?.igst || 0), 0);
    const b2cTaxable = rw?.b2c?.taxableValue ?? dataset.b2cInvoices.reduce((a, b) => a + (b.taxBreakup?.taxableValue || 0), 0);
    const b2cCgst = rw?.b2c?.cgst ?? dataset.b2cInvoices.reduce((a, b) => a + (b.taxBreakup?.cgst || 0), 0);
    const b2cSgst = rw?.b2c?.sgstUtgst ?? dataset.b2cInvoices.reduce((a, b) => a + (b.taxBreakup?.sgst || 0) + (b.taxBreakup?.utgst || 0), 0);
    const b2cIgst = rw?.b2c?.igst ?? dataset.b2cInvoices.reduce((a, b) => a + (b.taxBreakup?.igst || 0), 0);

    wsRet.addRow(['GSTR-1 Table 4 (B2B - Net)', 'Supplies to Registered Persons (Net of Credit Notes)', b2bTaxable, b2bCgst, b2bSgst, b2bIgst, '']);
    wsRet.addRow(['GSTR-1 Table 7 (B2CS - Net)', 'Supplies to Unregistered Persons (Net of Credit Notes)', b2cTaxable, b2cCgst, b2cSgst, b2cIgst, '']);
    wsRet.addRow(['GSTR-3B Table 3.1(a)', 'Outward Taxable Supplies (Net of Credit Notes)', s.taxableSales, s.cgst, s.sgst + s.utgst, s.igst, 'Website sales only (Net)']);
  } else {
    wsRet.addRow(['UNCONFIGURED', 'GST Registration Mode is not confirmed as Regular or Composition', s.documentTotal, 0, 0, 0, 'Configure GST settings first']);
  }
  wsRet.addRow(['DISCLAIMER', dataset.statutoryDisclaimer, '', '', '', '', '']);
  wsRet.columns.forEach((c) => { c.width = 24; });

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}

export async function generateFocusedXlsxBuffer(
  dataset: AccountingDataset,
  kind: 'sales-register' | 'invoice-register' | 'hsn-summary' | 'gst-return-working'
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Virasat Club GST Accounting System';
  wb.created = new Date();

  if (kind === 'sales-register' || kind === 'invoice-register') {
    setInvoiceRegisterSheet(
      wb.addWorksheet(kind === 'sales-register' ? 'Sales Register' : 'Invoice Register'),
      dataset.invoices
    );
  } else if (kind === 'hsn-summary') {
    buildHsnSummarySheet(wb.addWorksheet('HSN Summary'), dataset);
  } else {
    const full = await generateCaAccountingWorkbookBuffer(dataset);
    return full;
  }

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}
