import PDFDocument from 'pdfkit';
import { IInvoice, IInvoiceItemSnapshot } from '../models/Invoice';
import { ICreditNote } from '../models/CreditNote';
import { registerInvoiceFonts, drawUnicodeText, hasDevanagari } from './fontLoader';

export function formatCurrency(amount: number): string {
  const num = Number(amount) || 0;
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Preserves full Unicode (including Hindi / Devanagari) without transliteration.
 */
export function resolvePdfSafeText(text?: string | null, fallback = ''): string {
  const clean = (text || '').trim();
  return clean || fallback;
}

export function resolvePdfSafeName(primary?: string, fallback?: string): string {
  const cleanPrimary = (primary || '').trim();
  const cleanFallback = (fallback || '').trim();
  return cleanPrimary || cleanFallback || 'Customer';
}

export interface InvoiceLineView {
  item: IInvoiceItemSnapshot;
  activeQuantity: number;
  activeLineTotal: number;
  cancelledQuantity: number;
}

export interface InvoiceAdjustments {
  lineViews: InvoiceLineView[];
  billedLines: InvoiceLineView[];
  activeSubtotal: number;
  fullyCancelled: boolean;
  creditNotes: ICreditNote[];
  refundedAmount: number;
  netTotal: number;
}

const toPaise = (amount: number | undefined): number => Math.round((Number(amount) || 0) * 100);
const fromPaise = (paise: number): number => paise / 100;

export function getInvoiceAdjustments(invoice: IInvoice, creditNotes: ICreditNote[] = []): InvoiceAdjustments {
  const lineViews: InvoiceLineView[] = (invoice.itemsSnapshot || []).map((item) => {
    const orderedQty = Math.max(0, Number(item.quantity) || 0);
    const cancelledQty = Math.min(orderedQty, Math.max(0, Number(item.cancelledQuantity) || 0));
    const activeQuantity = Math.max(0, orderedQty - cancelledQty);
    const orderedLinePaise = toPaise(item.lineTotal);
    const activeLinePaise =
      orderedQty > 0 ? Math.round((orderedLinePaise * activeQuantity) / orderedQty) : 0;

    return {
      item,
      activeQuantity,
      activeLineTotal: fromPaise(activeLinePaise),
      cancelledQuantity: cancelledQty,
    };
  });

  const billedLines = lineViews.filter((lv) => lv.activeQuantity > 0);
  const activeSubtotalPaise = billedLines.reduce((sum, lv) => sum + toPaise(lv.activeLineTotal), 0);
  const activeCreditNotes = (creditNotes || []).filter((cn) => cn.status !== 'VOID');
  const refundedPaise = activeCreditNotes.reduce((sum, cn) => sum + toPaise(cn.totalRefundAmount), 0);
  const invoiceTotalPaise = toPaise(invoice.total);
  const fullyCancelled =
    invoice.status === 'REFUNDED' ||
    (billedLines.length === 0 && (invoice.itemsSnapshot?.length || 0) > 0);
  const netTotalPaise = Math.max(0, invoiceTotalPaise - refundedPaise);

  return {
    lineViews,
    billedLines,
    activeSubtotal: fromPaise(activeSubtotalPaise),
    fullyCancelled,
    creditNotes: activeCreditNotes,
    refundedAmount: fromPaise(refundedPaise),
    netTotal: fromPaise(netTotalPaise),
  };
}

function numberToIndianWords(amount: number): string {
  const whole = Math.floor(Math.abs(Number(amount) || 0));
  const paise = Math.round((Math.abs(Number(amount) || 0) - whole) * 100);
  if (whole === 0 && paise === 0) return 'Rupees Zero Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const twoDigit = (n: number): string => {
    if (n === 0) return '';
    if (n < 20) return ones[n];
    return `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`;
  };

  const threeDigit = (n: number): string => {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    const parts: string[] = [];
    if (h > 0) parts.push(`${ones[h]} Hundred`);
    if (rem > 0) parts.push(twoDigit(rem));
    return parts.join(' ');
  };

  const crore = Math.floor(whole / 10000000);
  const lakh = Math.floor((whole % 10000000) / 100000);
  const thousand = Math.floor((whole % 100000) / 1000);
  const rest = whole % 1000;

  const words: string[] = [];
  if (crore > 0) words.push(`${twoDigit(crore)} Crore`);
  if (lakh > 0) words.push(`${twoDigit(lakh)} Lakh`);
  if (thousand > 0) words.push(`${twoDigit(thousand)} Thousand`);
  if (rest > 0) words.push(threeDigit(rest));

  let result = `Rupees ${words.join(' ') || 'Zero'}`;
  if (paise > 0) {
    result += ` and ${twoDigit(paise)} Paise`;
  }
  return `${result} Only`;
}

const COLORS = {
  ink: '#0F172A',
  slate: '#334155',
  muted: '#64748B',
  border: '#CBD5E1',
  lightBg: '#F8FAFC',
  headerBg: '#0F172A',
  accent: '#B45309',
  emerald: '#047857',
  crimson: '#B91C1C',
  amberBg: '#FFFBEB',
  amberBorder: '#F59E0B',
};

function formatDateIst(d?: Date | string): string {
  const dt = d ? new Date(d) : new Date();
  return dt.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatAddressLines(addr?: {
  fullName?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  stateCode?: string;
  postalCode?: string;
  country?: string;
  phone?: string;
}): string[] {
  if (!addr) return [];
  const lines: string[] = [];
  if (addr.fullName) lines.push(addr.fullName);
  if (addr.addressLine1) lines.push(addr.addressLine1);
  if (addr.addressLine2) lines.push(addr.addressLine2);
  const stateDisplay = addr.stateCode ? `${addr.state} (${addr.stateCode})` : addr.state;
  const cityStatePin = [addr.city, stateDisplay, addr.postalCode].filter(Boolean).join(', ');
  if (cityStatePin) lines.push(cityStatePin);
  if (addr.country) lines.push(addr.country);
  if (addr.phone) lines.push(`Ph: ${addr.phone}`);
  return lines;
}

export const renderInvoiceDocument = (
  doc: PDFKit.PDFDocument,
  invoice: IInvoice,
  creditNotes: ICreditNote[] = []
): PDFKit.PDFDocument => {
  registerInvoiceFonts(doc);

  const pageWidth = 595.28;
  const margin = 36;
  const contentWidth = pageWidth - margin * 2; // 523.28
  const pageBottom = 805;

  const adjustments = getInvoiceAdjustments(invoice, creditNotes);
  const docType =
    invoice.documentType ||
    (Number(invoice.tax || 0) > 0 ? 'TAX_INVOICE' : 'COMMERCIAL_BILL');

  const docTitle =
    docType === 'TAX_INVOICE'
      ? 'TAX INVOICE'
      : docType === 'BILL_OF_SUPPLY'
      ? 'BILL OF SUPPLY'
      : 'COMMERCIAL BILL';

  const supplier = invoice.supplierSnapshot;
  const brandName = supplier?.brandName || 'Virasat Club';
  const legalName = supplier?.legalBusinessName || '';
  const tradeName = supplier?.tradeName && supplier.tradeName !== legalName ? supplier.tradeName : '';
  const supplierGstin = supplier?.gstin || '';
  const supAddr = supplier?.registeredAddress;
  const supplierAddrStr = supAddr
    ? [
        supAddr.addressLine1,
        supAddr.addressLine2,
        [supAddr.city, supAddr.stateCode ? `${supAddr.state} (${supAddr.stateCode})` : supAddr.state, supAddr.postalCode]
          .filter(Boolean)
          .join(', '),
        supAddr.country,
      ]
        .filter(Boolean)
        .join(', ')
    : '';

  // ── HEADER ──
  let y = margin;
  doc.font('Inter-Bold').fontSize(16).fillColor(COLORS.ink).text(brandName.toUpperCase(), margin, y);
  y += 20;

  if (legalName) {
    drawUnicodeText(doc, `Legal Entity: ${legalName}${tradeName ? ` (Trade: ${tradeName})` : ''}`, margin, y, {
      width: 310,
      bold: false,
    });
    doc.fontSize(8.5).fillColor(COLORS.slate);
    y = doc.y + 2;
  } else {
    doc.font('Inter').fontSize(8.5).fillColor(COLORS.muted).text('Legal business profile pending configuration', margin, y);
    y += 12;
  }

  if (supplierGstin) {
    doc.font('Inter-SemiBold').fontSize(8.5).fillColor(COLORS.ink).text(`GSTIN: ${supplierGstin}`, margin, y);
    y += 12;
  }
  if (supplierAddrStr) {
    doc.font('Inter').fontSize(8).fillColor(COLORS.slate);
    drawUnicodeText(doc, `Regd. Address: ${supplierAddrStr}`, margin, y, { width: 310 });
    y = doc.y + 2;
  }
  const contactParts = [
    supplier?.contactPhone ? `Ph: ${supplier.contactPhone}` : '',
    `Support: ${supplier?.supportEmail || 'support@virasatclub.com'}`,
    supplier?.website || 'https://virasatclub.com',
  ].filter(Boolean);
  doc.font('Inter').fontSize(8).fillColor(COLORS.muted).text(contactParts.join('  ·  '), margin, y, { width: 310 });
  const leftHeaderEnd = doc.y;

  // Right Header Box: Document Title & Metadata
  const rightBoxX = margin + 325;
  const rightBoxW = contentWidth - 325;
  doc.rect(rightBoxX, margin, rightBoxW, 82).fillAndStroke(COLORS.lightBg, COLORS.border);
  doc.font('Inter-Bold').fontSize(13).fillColor(COLORS.ink).text(docTitle, rightBoxX + 10, margin + 8, {
    width: rightBoxW - 20,
    align: 'right',
  });
  doc.font('Inter').fontSize(8).fillColor(COLORS.muted).text('Invoice No:', rightBoxX + 10, margin + 27);
  doc.font('Inter-SemiBold').fontSize(8.5).fillColor(COLORS.ink).text(invoice.invoiceNumber, rightBoxX + 10, margin + 27, {
    width: rightBoxW - 20,
    align: 'right',
  });
  doc.font('Inter').fontSize(8).fillColor(COLORS.slate).text(`Order No: ${invoice.orderNumber}`, rightBoxX + 10, margin + 40, {
    width: rightBoxW - 20,
    align: 'right',
  });
  doc.text(`Date: ${formatDateIst(invoice.issuedAt)}`, rightBoxX + 10, margin + 52, {
    width: rightBoxW - 20,
    align: 'right',
  });
  if (invoice.financialYear) {
    doc.text(`FY: ${invoice.financialYear}  ·  Status: ${invoice.status}`, rightBoxX + 10, margin + 64, {
      width: rightBoxW - 20,
      align: 'right',
    });
  }

  y = Math.max(leftHeaderEnd, margin + 84) + 10;

  // Mandatory Declaration Banner (Composition / Tax-Inclusive)
  const declarationText =
    invoice.mandatoryDeclaration ||
    (docType === 'BILL_OF_SUPPLY'
      ? 'Composition taxable person, not eligible to collect tax on supplies'
      : docType === 'TAX_INVOICE'
      ? 'All prices are inclusive of applicable GST. Tax breakup is shown below for statutory compliance.'
      : 'Commercial Bill — GST registration not configured/unregistered.');

  doc.rect(margin, y, contentWidth, 20).fillAndStroke(COLORS.amberBg, COLORS.amberBorder);
  doc.font('Inter-SemiBold').fontSize(8).fillColor(COLORS.ink).text(declarationText, margin + 8, y + 6, {
    width: contentWidth - 16,
    align: 'center',
  });
  y += 28;

  // ── CUSTOMER, BILLING, SHIPPING & PLACE OF SUPPLY ──
  const colW = (contentWidth - 12) / 2;
  const billingLines = formatAddressLines(invoice.billingAddressSnapshot);
  const shippingLines = formatAddressLines(invoice.shippingAddressSnapshot);
  const customerName = resolvePdfSafeName(
    invoice.customerSnapshot?.name,
    invoice.shippingAddressSnapshot?.fullName
  );
  const posDisplay = invoice.placeOfSupply
    ? `${invoice.placeOfSupply}${invoice.placeOfSupplyStateCode ? ` (${invoice.placeOfSupplyStateCode})` : ''}`
    : invoice.shippingAddressSnapshot?.state || 'N/A';

  const blockStartY = y;
  doc.font('Inter-Bold').fontSize(8).fillColor(COLORS.muted).text('BILLED TO (RECIPIENT)', margin, y);
  doc.font('Inter-Bold').fontSize(8).fillColor(COLORS.muted).text('SHIPPED TO & PLACE OF SUPPLY', margin + colW + 12, y);
  y += 12;

  // Left: Billing
  doc.fontSize(8.5).fillColor(COLORS.ink);
  drawUnicodeText(doc, customerName, margin, y, { width: colW, bold: true });
  let leftY = doc.y + 2;
  if (invoice.customerSnapshot?.gstin) {
    doc.font('Inter-SemiBold').fontSize(8).fillColor(COLORS.ink).text(`Customer GSTIN: ${invoice.customerSnapshot.gstin}`, margin, leftY);
    leftY = doc.y + 2;
  }
  doc.fontSize(8).fillColor(COLORS.slate);
  for (const line of billingLines) {
    if (line.startsWith('Ph: ')) continue;
    drawUnicodeText(doc, line, margin, leftY, { width: colW });
    leftY = doc.y + 1;
  }
  if (invoice.customerSnapshot?.email && invoice.customerSnapshot.email !== 'N/A') {
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(`Email: ${invoice.customerSnapshot.email}`, margin, leftY, { width: colW });
    leftY = doc.y + 1;
  }
  const billingPhone = invoice.customerSnapshot?.phone || invoice.billingAddressSnapshot?.phone;
  if (billingPhone) {
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(`Phone: ${billingPhone}`, margin, leftY, { width: colW });
    leftY = doc.y + 1;
  }

  // Right: Shipping + Place of Supply
  let rightY = blockStartY + 12;
  doc.font('Inter-SemiBold').fontSize(8.5).fillColor(COLORS.ink);
  drawUnicodeText(doc, `Place of Supply: ${posDisplay}`, margin + colW + 12, rightY, { width: colW, semiBold: true });
  rightY = doc.y + 2;
  doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(
    `Supply Type: ${invoice.isB2B ? 'B2B' : 'B2C'}  ·  ${invoice.isInterState ? 'Inter-State (IGST)' : invoice.isUtgst ? 'Intra-State (CGST + UTGST)' : 'Intra-State (CGST + SGST)'}`,
    margin + colW + 12,
    rightY,
    { width: colW }
  );
  rightY = doc.y + 3;
  doc.fontSize(8).fillColor(COLORS.slate);
  for (const line of shippingLines) {
    if (line.startsWith('Ph: ')) continue;
    drawUnicodeText(doc, line, margin + colW + 12, rightY, { width: colW });
    rightY = doc.y + 1;
  }
  if (invoice.shippingAddressSnapshot?.phone) {
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(`Mobile: ${invoice.shippingAddressSnapshot.phone}`, margin + colW + 12, rightY, { width: colW });
    rightY = doc.y + 1;
  }

  y = Math.max(leftY, rightY) + 12;

  // ── PRODUCT TABLE ──
  const isTaxInvoice = docType === 'TAX_INVOICE';
  const cols = isTaxInvoice
    ? [
        { label: '#', w: 18, align: 'left' as const },
        { label: 'Item Description & Details', w: 145, align: 'left' as const },
        { label: 'HSN', w: 42, align: 'center' as const },
        { label: 'UQC', w: 28, align: 'center' as const },
        { label: 'Qty', w: 24, align: 'right' as const },
        { label: 'Rate', w: 50, align: 'right' as const },
        { label: 'Disc.', w: 40, align: 'right' as const },
        { label: 'Taxable', w: 54, align: 'right' as const },
        { label: 'GST%', w: 30, align: 'right' as const },
        { label: 'Tax', w: 42, align: 'right' as const },
        { label: 'Total', w: 50, align: 'right' as const },
      ]
    : [
        { label: '#', w: 22, align: 'left' as const },
        { label: 'Item Description & Details', w: 215, align: 'left' as const },
        { label: 'HSN', w: 52, align: 'center' as const },
        { label: 'UQC', w: 34, align: 'center' as const },
        { label: 'Qty', w: 32, align: 'right' as const },
        { label: 'Unit Price', w: 58, align: 'right' as const },
        { label: 'Disc.', w: 50, align: 'right' as const },
        { label: 'Total', w: 60, align: 'right' as const },
      ];

  const drawTableHeader = (startY: number): number => {
    doc.rect(margin, startY, contentWidth, 20).fill(COLORS.headerBg);
    let cx = margin + 4;
    doc.font('Inter-Bold').fontSize(7.5).fillColor('#FFFFFF');
    for (const c of cols) {
      doc.text(c.label, cx, startY + 6, { width: c.w - 4, align: c.align });
      cx += c.w;
    }
    return startY + 22;
  };

  y = drawTableHeader(y);

  const rowsToRender = adjustments.billedLines.length > 0 ? adjustments.billedLines : adjustments.lineViews;

  rowsToRender.forEach((lv, idx) => {
    const it = lv.item;
    const itemDesc = `${it.productName}${it.selectedSize || it.selectedColor ? ` (${[it.selectedSize, it.selectedColor].filter(Boolean).join(', ')})` : ''}${it.sku ? `\nSKU: ${it.sku}` : ''}`;

    doc.font(hasDevanagari(itemDesc) ? 'NotoDevanagari' : 'Inter').fontSize(8);
    const descW = cols[1].w - 6;
    const textHeight = doc.heightOfString(itemDesc, { width: descW });
    const rowHeight = Math.max(22, textHeight + 8);

    if (y + rowHeight > pageBottom - 40) {
      doc.addPage();
      y = drawTableHeader(margin);
    }

    if (idx % 2 === 1) {
      doc.rect(margin, y, contentWidth, rowHeight).fill(COLORS.lightBg);
    }

    const qty = adjustments.billedLines.length > 0 ? lv.activeQuantity : it.quantity;
    const disc = Number(it.allocatedOrderDiscount || 0);
    const lineTot = adjustments.billedLines.length > 0 ? lv.activeLineTotal : it.lineTotal;
    const taxableVal = it.taxableValue ?? lineTot;
    const gstAmt = it.totalGst ?? 0;

    let cx = margin + 4;
    doc.font('Inter').fontSize(8).fillColor(COLORS.ink);
    doc.text(String(idx + 1), cx, y + 4, { width: cols[0].w - 4, align: 'left' });
    cx += cols[0].w;

    drawUnicodeText(doc, itemDesc, cx, y + 4, { width: descW });
    cx += cols[1].w;

    doc.font('Inter').fontSize(8).fillColor(COLORS.slate);
    doc.text(it.hsnCode || '-', cx, y + 4, { width: cols[2].w - 4, align: 'center' });
    cx += cols[2].w;
    doc.text(it.uqc || 'PCS', cx, y + 4, { width: cols[3].w - 4, align: 'center' });
    cx += cols[3].w;
    doc.text(String(qty), cx, y + 4, { width: cols[4].w - 4, align: 'right' });
    cx += cols[4].w;
    doc.text(formatCurrency(it.unitPrice), cx, y + 4, { width: cols[5].w - 4, align: 'right' });
    cx += cols[5].w;
    doc.text(disc > 0 ? formatCurrency(disc) : '-', cx, y + 4, { width: cols[6].w - 4, align: 'right' });
    cx += cols[6].w;

    if (isTaxInvoice) {
      doc.text(formatCurrency(taxableVal), cx, y + 4, { width: cols[7].w - 4, align: 'right' });
      cx += cols[7].w;
      doc.text(`${it.gstRate ?? 0}%`, cx, y + 4, { width: cols[8].w - 4, align: 'right' });
      cx += cols[8].w;
      doc.text(formatCurrency(gstAmt), cx, y + 4, { width: cols[9].w - 4, align: 'right' });
      cx += cols[9].w;
      doc.font('Inter-SemiBold').fillColor(COLORS.ink).text(formatCurrency(lineTot), cx, y + 4, { width: cols[10].w - 4, align: 'right' });
    } else {
      doc.font('Inter-SemiBold').fillColor(COLORS.ink).text(formatCurrency(lineTot), cx, y + 4, { width: cols[7].w - 4, align: 'right' });
    }

    y += rowHeight;
    doc.moveTo(margin, y).lineTo(margin + contentWidth, y).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
  });

  y += 12;
  if (y + 185 > pageBottom) {
    doc.addPage();
    y = margin;
  }

  // ── FINANCIAL BREAKDOWN + PAYMENT & SETTLEMENT SUMMARY ──
  const summaryStartY = y;
  const leftSummaryW = 250;
  const rightSummaryX = margin + leftSummaryW + 18;
  const rightSummaryW = contentWidth - leftSummaryW - 18;

  // Left: Payment & Settlement Box
  const ps = invoice.paymentSnapshot;
  const amountReceived = ps?.amountReceived ?? (ps?.status === 'PAID' || ps?.status === 'REFUNDED' ? invoice.total : 0);
  const amountOutstanding = ps?.amountOutstanding ?? Math.max(0, invoice.total - amountReceived);
  const collectionStatus = ps?.collectionStatus || (ps?.status === 'PAID' ? 'COLLECTED' : ps?.status === 'REFUNDED' ? 'REFUNDED' : 'PENDING');

  doc.rect(margin, summaryStartY, leftSummaryW, 118).fillAndStroke(COLORS.lightBg, COLORS.border);
  doc.font('Inter-Bold').fontSize(8.5).fillColor(COLORS.ink).text('PAYMENT & SETTLEMENT SUMMARY', margin + 10, summaryStartY + 8);
  const payRows: Array<[string, string]> = [
    ['Payment Method', ps?.method || 'METHOD_NOT_RECORDED'],
    ['Payment Provider', ps?.provider || 'UNKNOWN'],
    ['Collection Status', collectionStatus],
    ['Amount Received', formatCurrency(amountReceived)],
    ['Amount Outstanding', formatCurrency(amountOutstanding)],
    ['Reference ID', ps?.referenceId || 'N/A'],
  ];
  let py = summaryStartY + 24;
  for (const [k, v] of payRows) {
    doc.font('Inter').fontSize(8).fillColor(COLORS.muted).text(k, margin + 10, py);
    doc.font('Inter-SemiBold').fontSize(8).fillColor(COLORS.ink).text(v, margin + 10, py, {
      width: leftSummaryW - 20,
      align: 'right',
    });
    py += 14;
  }

  // Right: Tax & Totals Box
  const tb = invoice.taxBreakup;
  const totalsRows: Array<[string, string, boolean?]> = [
    ['Subtotal (GST-Inclusive)', formatCurrency(invoice.subtotal)],
  ];
  if (invoice.discount > 0) {
    totalsRows.push(['Discounts Applied', `-${formatCurrency(invoice.discount)}`]);
  }
  totalsRows.push(['Shipping Charges', invoice.shipping > 0 ? formatCurrency(invoice.shipping) : 'FREE']);
  if (isTaxInvoice && tb) {
    totalsRows.push(['Taxable Value', formatCurrency(tb.taxableValue)]);
    if (tb.cgst > 0) totalsRows.push(['CGST (Included)', formatCurrency(tb.cgst)]);
    if (tb.sgst > 0) totalsRows.push(['SGST (Included)', formatCurrency(tb.sgst)]);
    if (tb.utgst > 0) totalsRows.push(['UTGST (Included)', formatCurrency(tb.utgst)]);
    if (tb.igst > 0) totalsRows.push(['IGST (Included)', formatCurrency(tb.igst)]);
    totalsRows.push(['Total GST (Included)', formatCurrency(tb.totalGst), true]);
  }
  totalsRows.push(['Issued Document Total', formatCurrency(invoice.total), true]);
  if (adjustments.refundedAmount > 0) {
    totalsRows.push(['Less: Credit Notes / Refunds', `-${formatCurrency(adjustments.refundedAmount)}`]);
    totalsRows.push(['Net Effective Value', formatCurrency(adjustments.netTotal), true]);
  }

  let ty = summaryStartY;
  for (const [label, val, bold] of totalsRows) {
    doc.font(bold ? 'Inter-Bold' : 'Inter').fontSize(bold ? 9 : 8).fillColor(bold ? COLORS.ink : COLORS.slate);
    doc.text(label, rightSummaryX, ty, { width: 150 });
    doc.text(val, rightSummaryX + 150, ty, { width: rightSummaryW - 150, align: 'right' });
    ty += bold ? 15 : 13;
  }

  y = Math.max(summaryStartY + 124, ty + 6);

  // Amount in words
  doc.font('Inter-SemiBold').fontSize(8).fillColor(COLORS.ink).text(
    `Amount in Words: ${numberToIndianWords(invoice.total)}`,
    margin,
    y,
    { width: contentWidth }
  );
  y = doc.y + 8;

  // Subsequent Credit Notes section
  if (adjustments.creditNotes.length > 0) {
    doc.font('Inter-Bold').fontSize(8.5).fillColor(COLORS.crimson).text('SUBSEQUENT ADJUSTMENTS / CREDIT NOTES', margin, y);
    y += 12;
    for (const cn of adjustments.creditNotes) {
      doc.font('Inter').fontSize(8).fillColor(COLORS.slate).text(
        `${cn.creditNoteNumber} (${formatDateIst(cn.issuedAt)}) — ${cn.reason || 'Adjustment'}: -${formatCurrency(cn.totalRefundAmount)}`,
        margin,
        y,
        { width: contentWidth }
      );
      y = doc.y + 2;
    }
  }

  // ── PAGE NUMBERS & FOOTER ──
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(
      `Generated by ${brandName}  ·  Computer-generated ${docTitle.toLowerCase()}  ·  Page ${i + 1} of ${range.count}`,
      margin,
      812,
      { width: contentWidth, align: 'center' }
    );
  }

  doc.info.Title = `${docTitle} ${invoice.invoiceNumber}`;
  doc.info.Author = legalName || brandName;
  doc.info.Creator = brandName;

  return doc;
};

export const generateInvoicePDFStream = (
  invoice: IInvoice,
  creditNotes: ICreditNote[] = []
): PDFKit.PDFDocument => {
  const doc = new PDFDocument({ margin: 36, size: 'A4', bufferPages: true });
  renderInvoiceDocument(doc, invoice, creditNotes);
  doc.end();
  return doc;
};
