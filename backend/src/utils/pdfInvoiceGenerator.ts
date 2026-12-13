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
  brandBlue: '#004AC6',
  tableNavy: '#0A192F',
  ink: '#0F172A',
  slate: '#334155',
  muted: '#64748B',
  border: '#E2E8F0',
  cardBg: '#F8FAFC',
  paidBg: '#ECFDF5',
  paidText: '#047857',
  pendingBg: '#FFFBEB',
  pendingText: '#B45309',
  refundBg: '#FEF2F2',
  refundText: '#B91C1C',
  discountRed: '#DC2626',
  freeGreen: '#059669',
};

function formatDateIst(d?: Date | string, includeTime = false): string {
  const dt = d ? new Date(d) : new Date();
  if (includeTime) {
    return (
      dt.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }) + ' IST'
    );
  }
  return dt.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatPaymentMethodLabel(raw?: string): string {
  const val = (raw || '').trim().toUpperCase();
  const map: Record<string, string> = {
    METHOD_NOT_RECORDED: 'Payment method not recorded',
    CASH_ON_DELIVERY: 'Cash on Delivery',
    COD: 'Cash on Delivery',
    OFFLINE_CASH: 'Cash',
    CASH: 'Cash',
    ONLINE_PREPAID: 'Online Prepaid',
    UPI: 'UPI',
    CARD: 'Card',
    CREDIT_CARD: 'Credit Card',
    DEBIT_CARD: 'Debit Card',
    NETBANKING: 'Net Banking',
    WALLET: 'Wallet',
    BANK_TRANSFER: 'Bank Transfer',
    UNKNOWN: 'Not recorded',
  };
  return map[val] || raw || 'Payment method not recorded';
}

function formatProviderLabel(raw?: string): string {
  const val = (raw || '').trim().toUpperCase();
  const map: Record<string, string> = {
    RAZORPAY: 'Razorpay',
    COD: 'Cash on Delivery',
    CASH: 'Offline Cash',
    OFFLINE_CASH: 'Offline Cash',
    BANK_TRANSFER: 'Bank Transfer',
    UPI: 'Offline UPI',
    UNKNOWN: 'Not recorded',
  };
  return map[val] || raw || 'Not recorded';
}

function formatStatusLabel(raw?: string): string {
  const val = (raw || '').trim().toUpperCase();
  const map: Record<string, string> = {
    PAID: 'Paid',
    COLLECTED: 'Collected',
    PENDING: 'Pending',
    FAILED: 'Failed',
    REFUNDED: 'Refunded',
    PARTIAL: 'Partially Paid',
    ISSUED: 'Issued',
    VOID: 'Void',
    UNKNOWN: 'Not recorded',
  };
  return map[val] || raw || 'Not recorded';
}

function getStatusBadgeStyle(status?: string): { bg: string; text: string } {
  const val = (status || '').trim().toUpperCase();
  if (val === 'PAID' || val === 'COLLECTED' || val === 'PROCESSED') {
    return { bg: COLORS.paidBg, text: COLORS.paidText };
  }
  if (val === 'REFUNDED' || val === 'FAILED' || val === 'VOID' || val === 'CANCELLED') {
    return { bg: COLORS.refundBg, text: COLORS.refundText };
  }
  return { bg: COLORS.pendingBg, text: COLORS.pendingText };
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
  const pageBottom = 772; // Leave room for footer at y=784 strictly inside 805.89 maxY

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

  // Top Royal Blue Accent Strip
  doc.rect(0, 0, pageWidth, 6).fill(COLORS.brandBlue);

  // ── HEADER ──
  let y = 20;
  doc.font('Inter-Bold').fontSize(17).fillColor(COLORS.brandBlue).text(brandName.toUpperCase(), margin, y);
  y += 21;

  if (legalName) {
    doc.fontSize(8.5).fillColor(COLORS.ink);
    drawUnicodeText(doc, `Sold by: ${legalName}${tradeName ? ` (Trade: ${tradeName})` : ''}`, margin, y, {
      width: 295,
      semiBold: true,
    });
    y = doc.y + 2;
  }
  if (supplierGstin) {
    doc.font('Inter-SemiBold').fontSize(8.5).fillColor(COLORS.ink).text(`GSTIN: ${supplierGstin}`, margin, y);
    y += 11;
  }
  if (supplierAddrStr) {
    doc.font('Inter').fontSize(7.8).fillColor(COLORS.slate);
    drawUnicodeText(doc, `Regd. Address: ${supplierAddrStr}`, margin, y, { width: 295 });
    y = doc.y + 2;
  }
  const contactParts = [
    supplier?.contactPhone ? `Ph: ${supplier.contactPhone}` : '',
    `Support: ${supplier?.supportEmail || 'support@virasatclub.com'}`,
    supplier?.website || 'https://virasatclub.com',
  ].filter(Boolean);
  doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(contactParts.join('  ·  '), margin, y, { width: 295 });
  const leftHeaderEnd = doc.y;

  // Right Header Metadata Card
  const metaBoxX = margin + 308;
  const metaBoxW = contentWidth - 308; // 215.28
  const metaCardH = 82;
  doc.roundedRect(metaBoxX, 20, metaBoxW, metaCardH, 6).fillAndStroke(COLORS.cardBg, COLORS.border);

  doc.font('Inter-Bold').fontSize(12).fillColor(COLORS.brandBlue).text(docTitle, metaBoxX + 10, 27, {
    width: metaBoxW - 20,
    align: 'right',
  });

  const metaRows: Array<{ label: string; value: string; color?: string }> = [
    { label: 'Invoice No:', value: invoice.invoiceNumber, color: COLORS.ink },
    { label: 'Order ID:', value: `#${invoice.orderNumber}`, color: COLORS.brandBlue },
    { label: 'Date:', value: formatDateIst(invoice.issuedAt), color: COLORS.slate },
    {
      label: 'FY / Status:',
      value: `${invoice.financialYear || '-'} · ${formatStatusLabel(invoice.status)}`,
      color: COLORS.slate,
    },
  ];
  let my = 44;
  for (const r of metaRows) {
    doc.font('Inter').fontSize(7.8).fillColor(COLORS.muted).text(r.label, metaBoxX + 10, my);
    doc.font('Inter-SemiBold').fontSize(8).fillColor(r.color || COLORS.ink).text(r.value, metaBoxX + 10, my, {
      width: metaBoxW - 20,
      align: 'right',
    });
    my += 12;
  }

  y = Math.max(leftHeaderEnd, 20 + metaCardH) + 8;

  // Mandatory Declaration Banner
  const isHistorical = docType === 'COMMERCIAL_BILL' && (!supplier?.registrationMode || supplier.registrationMode === 'UNCONFIGURED');
  const declarationText =
    invoice.mandatoryDeclaration ||
    (docType === 'BILL_OF_SUPPLY'
      ? 'Composition taxable person, not eligible to collect tax on supplies'
      : docType === 'TAX_INVOICE'
      ? 'All prices are inclusive of applicable GST. Tax breakup is shown below for statutory compliance.'
      : isHistorical
      ? 'Historical document — original GST information is not available in the system.'
      : 'Commercial Bill — Unregistered supplier.');

  doc.roundedRect(margin, y, contentWidth, 18, 4).fillAndStroke(COLORS.pendingBg, '#FDE68A');
  doc.font('Inter-SemiBold').fontSize(7.5).fillColor(COLORS.pendingText).text(declarationText, margin + 8, y + 5, {
    width: contentWidth - 16,
    align: 'center',
  });
  y += 25;

  // ── BILLING & SHIPPING ROUNDED CARDS ──
  const colW = (contentWidth - 12) / 2;
  const billingLines = formatAddressLines(invoice.billingAddressSnapshot);
  const shippingLines = formatAddressLines(invoice.shippingAddressSnapshot);
  const customerName = resolvePdfSafeName(
    invoice.customerSnapshot?.name,
    invoice.shippingAddressSnapshot?.fullName
  );
  const posDisplay = invoice.placeOfSupply
    ? `${invoice.placeOfSupply}${invoice.placeOfSupplyStateCode ? ` (${invoice.placeOfSupplyStateCode})` : ''}`
    : invoice.shippingAddressSnapshot?.state || 'Not recorded';

  const cardStartY = y;
  // Measure heights first
  let leftTextY = cardStartY + 22;
  doc.fontSize(8.5);
  drawUnicodeText(doc, customerName, margin + 10, leftTextY, { width: colW - 20, bold: true });
  leftTextY = doc.y + 2;
  if (invoice.customerSnapshot?.gstin) {
    doc.font('Inter-SemiBold').fontSize(7.8).fillColor(COLORS.ink).text(`Customer GSTIN: ${invoice.customerSnapshot.gstin}`, margin + 10, leftTextY, { width: colW - 20 });
    leftTextY = doc.y + 2;
  }
  doc.fontSize(7.8).fillColor(COLORS.slate);
  for (const line of billingLines) {
    drawUnicodeText(doc, line, margin + 10, leftTextY, { width: colW - 20 });
    leftTextY = doc.y + 1;
  }
  if (invoice.customerSnapshot?.email && invoice.customerSnapshot.email !== 'N/A') {
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(`Email: ${invoice.customerSnapshot.email}`, margin + 10, leftTextY, { width: colW - 20 });
    leftTextY = doc.y + 1;
  }
  const billingPhone = invoice.customerSnapshot?.phone || invoice.billingAddressSnapshot?.phone;
  if (billingPhone) {
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(`Phone: ${billingPhone}`, margin + 10, leftTextY, { width: colW - 20 });
    leftTextY = doc.y + 1;
  }

  let rightTextY = cardStartY + 22;
  const rightCardX = margin + colW + 12;
  doc.fontSize(8).fillColor(COLORS.ink);
  drawUnicodeText(doc, `Place of Supply: ${posDisplay}`, rightCardX + 10, rightTextY, { width: colW - 20, semiBold: true });
  rightTextY = doc.y + 2;
  doc.font('Inter').fontSize(7.4).fillColor(COLORS.muted).text(
    `Supply: ${invoice.isB2B ? 'B2B' : 'B2C'} · ${invoice.isInterState ? 'Inter-State (IGST)' : invoice.isUtgst ? 'Intra-State (CGST + UTGST)' : 'Intra-State (CGST + SGST)'}`,
    rightCardX + 10,
    rightTextY,
    { width: colW - 20 }
  );
  rightTextY = doc.y + 3;
  doc.fontSize(7.8).fillColor(COLORS.slate);
  for (const line of shippingLines) {
    drawUnicodeText(doc, line, rightCardX + 10, rightTextY, { width: colW - 20 });
    rightTextY = doc.y + 1;
  }
  if (invoice.shippingAddressSnapshot?.phone) {
    doc.font('Inter').fontSize(7.5).fillColor(COLORS.muted).text(`Mobile: ${invoice.shippingAddressSnapshot.phone}`, rightCardX + 10, rightTextY, { width: colW - 20 });
    rightTextY = doc.y + 1;
  }

  const cardH = Math.max(leftTextY, rightTextY) - cardStartY + 8;
  // Draw rounded card borders behind/around
  doc.roundedRect(margin, cardStartY, colW, cardH, 6).strokeColor(COLORS.border).lineWidth(0.8).stroke();
  doc.roundedRect(rightCardX, cardStartY, colW, cardH, 6).strokeColor(COLORS.border).lineWidth(0.8).stroke();
  doc.font('Inter-Bold').fontSize(7.8).fillColor(COLORS.brandBlue).text('BILLED TO', margin + 10, cardStartY + 8);
  doc.font('Inter-Bold').fontSize(7.8).fillColor(COLORS.brandBlue).text('SHIPPED TO & PLACE OF SUPPLY', rightCardX + 10, cardStartY + 8);

  y = cardStartY + cardH + 12;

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
    doc.rect(margin, startY, contentWidth, 20).fill(COLORS.tableNavy);
    let cx = margin + 4;
    doc.font('Inter-Bold').fontSize(7.5).fillColor('#FFFFFF');
    for (const c of cols) {
      doc.text(c.label, cx, startY + 6, { width: c.w - 4, align: c.align });
      cx += c.w;
    }
    return startY + 21;
  };

  y = drawTableHeader(y);

  const rowsToRender = adjustments.billedLines.length > 0 ? adjustments.billedLines : adjustments.lineViews;

  rowsToRender.forEach((lv, idx) => {
    const it = lv.item;
    const itemDesc = `${it.productName}${it.selectedSize || it.selectedColor ? ` (${[it.selectedSize, it.selectedColor].filter(Boolean).join(', ')})` : ''}${it.sku ? `\nSKU: ${it.sku}` : ''}`;

    doc.font(hasDevanagari(itemDesc) ? 'NotoDevanagari' : 'Inter').fontSize(7.8);
    const descW = cols[1].w - 6;
    const textHeight = doc.heightOfString(itemDesc, { width: descW });
    const rowHeight = Math.max(22, textHeight + 8);

    if (y + rowHeight > pageBottom - 20) {
      doc.addPage();
      doc.rect(0, 0, pageWidth, 4).fill(COLORS.brandBlue);
      y = drawTableHeader(24);
    }

    if (idx % 2 === 1) {
      doc.rect(margin, y, contentWidth, rowHeight).fill(COLORS.cardBg);
    }

    const qty = adjustments.billedLines.length > 0 ? lv.activeQuantity : it.quantity;
    const disc = Number(it.allocatedOrderDiscount || 0);
    const lineTot = adjustments.billedLines.length > 0 ? lv.activeLineTotal : it.lineTotal;
    const taxableVal = it.taxableValue ?? lineTot;
    const gstAmt = it.totalGst ?? 0;

    let cx = margin + 4;
    doc.font('Inter').fontSize(7.8).fillColor(COLORS.ink);
    doc.text(String(idx + 1), cx, y + 4, { width: cols[0].w - 4, align: 'left' });
    cx += cols[0].w;

    drawUnicodeText(doc, itemDesc, cx, y + 4, { width: descW });
    cx += cols[1].w;

    doc.font('Inter').fontSize(7.8).fillColor(COLORS.slate);
    doc.text(it.hsnCode || '-', cx, y + 4, { width: cols[2].w - 4, align: 'center' });
    cx += cols[2].w;
    doc.text(it.uqc || 'PCS', cx, y + 4, { width: cols[3].w - 4, align: 'center' });
    cx += cols[3].w;
    doc.text(String(qty), cx, y + 4, { width: cols[4].w - 4, align: 'right' });
    cx += cols[4].w;
    doc.text(formatCurrency(it.unitPrice), cx, y + 4, { width: cols[5].w - 4, align: 'right' });
    cx += cols[5].w;
    doc.fillColor(disc > 0 ? COLORS.discountRed : COLORS.muted).text(disc > 0 ? `-${formatCurrency(disc)}` : '-', cx, y + 4, { width: cols[6].w - 4, align: 'right' });
    cx += cols[6].w;

    if (isTaxInvoice) {
      doc.fillColor(COLORS.slate).text(formatCurrency(taxableVal), cx, y + 4, { width: cols[7].w - 4, align: 'right' });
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
    doc.moveTo(margin, y).lineTo(margin + contentWidth, y).strokeColor(COLORS.border).lineWidth(0.5).stroke();
  });

  y += 10;

  // Estimate space needed for Payment + Totals + Grand Total + Words
  const ps = invoice.paymentSnapshot;
  const hasRefunds = (ps?.refundDetails && ps.refundDetails.length > 0) || adjustments.creditNotes.length > 0;
  const neededHeight = hasRefunds ? 195 : 160;
  if (y + neededHeight > pageBottom) {
    doc.addPage();
    doc.rect(0, 0, pageWidth, 4).fill(COLORS.brandBlue);
    y = 24;
  }

  // ── PAYMENT & SETTLEMENT CARD (LEFT) + FINANCIAL BREAKDOWN (RIGHT) ──
  const summaryStartY = y;
  const leftSummaryW = 258;
  const rightSummaryX = margin + leftSummaryW + 16;
  const rightSummaryW = contentWidth - leftSummaryW - 16;

  const amountReceived = ps?.amountReceived ?? (ps?.status === 'PAID' || ps?.status === 'REFUNDED' ? invoice.total : 0);
  const amountOutstanding = ps?.amountOutstanding ?? Math.max(0, invoice.total - amountReceived);
  const refundedAmt = ps?.refundedAmount ?? adjustments.refundedAmount;
  const netReceived = ps?.netAmountReceived ?? Math.max(0, amountReceived - refundedAmt);
  const collectionStatus = ps?.collectionStatus || (ps?.status === 'PAID' ? 'COLLECTED' : ps?.status === 'REFUNDED' ? 'REFUNDED' : 'PENDING');
  const badge = getStatusBadgeStyle(collectionStatus);

  const payRows: Array<[string, string]> = [
    ['Payment Method', formatPaymentMethodLabel(ps?.method)],
    ['Payment Gateway', formatProviderLabel(ps?.provider)],
  ];
  if (ps?.razorpayPaymentId) payRows.push(['Transaction ID', ps.razorpayPaymentId]);
  else if (ps?.referenceId) payRows.push(['Reference ID', ps.referenceId]);
  if (ps?.razorpayOrderId) payRows.push(['Razorpay Order ID', ps.razorpayOrderId]);
  if (ps?.bankReferenceId) payRows.push(['Bank Ref / UTR', ps.bankReferenceId]);
  if (ps?.collectedAt) payRows.push(['Payment Date', formatDateIst(ps.collectedAt, true)]);
  payRows.push(['Amount Received', formatCurrency(amountReceived)]);
  payRows.push(['Amount Outstanding', formatCurrency(amountOutstanding)]);
  if (refundedAmt > 0) {
    payRows.push(['Refunded Amount', `-${formatCurrency(refundedAmt)}`]);
    payRows.push(['Net Amount Received', formatCurrency(netReceived)]);
  }

  const payCardH = 30 + payRows.length * 12.5;
  doc.roundedRect(margin, summaryStartY, leftSummaryW, payCardH, 6).fillAndStroke(COLORS.cardBg, COLORS.border);
  doc.font('Inter-Bold').fontSize(8).fillColor(COLORS.brandBlue).text('PAYMENT & SETTLEMENT', margin + 10, summaryStartY + 8);

  // Status Badge
  const statusLabel = formatStatusLabel(collectionStatus);
  const badgeW = Math.max(54, doc.widthOfString(statusLabel) + 14);
  doc.roundedRect(margin + leftSummaryW - badgeW - 10, summaryStartY + 6, badgeW, 14, 3).fill(badge.bg);
  doc.font('Inter-Bold').fontSize(7).fillColor(badge.text).text(statusLabel.toUpperCase(), margin + leftSummaryW - badgeW - 10, summaryStartY + 9, {
    width: badgeW,
    align: 'center',
  });

  let py = summaryStartY + 25;
  for (const [k, v] of payRows) {
    doc.font('Inter').fontSize(7.4).fillColor(COLORS.muted).text(k, margin + 10, py);
    doc.font('Inter-SemiBold').fontSize(7.4).fillColor(COLORS.ink).text(v, margin + 95, py, {
      width: leftSummaryW - 105,
      align: 'right',
    });
    py += 12.5;
  }

  // Right: Tax & Totals + Prominent Grand Total Card
  const tb = invoice.taxBreakup;
  const totalsRows: Array<{ label: string; val: string; color?: string; bold?: boolean }> = [
    { label: 'Subtotal (GST-Inclusive)', val: formatCurrency(invoice.subtotal) },
  ];
  if (invoice.discount > 0) {
    totalsRows.push({ label: 'Discounts Applied', val: `-${formatCurrency(invoice.discount)}`, color: COLORS.discountRed });
  }
  totalsRows.push({
    label: 'Shipping Charges',
    val: invoice.shipping > 0 ? formatCurrency(invoice.shipping) : 'FREE',
    color: invoice.shipping > 0 ? COLORS.slate : COLORS.freeGreen,
  });
  if (isTaxInvoice && tb) {
    totalsRows.push({ label: 'Taxable Value', val: formatCurrency(tb.taxableValue) });
    if (tb.cgst > 0) totalsRows.push({ label: 'CGST (Included)', val: formatCurrency(tb.cgst) });
    if (tb.sgst > 0) totalsRows.push({ label: 'SGST (Included)', val: formatCurrency(tb.sgst) });
    if (tb.utgst > 0) totalsRows.push({ label: 'UTGST (Included)', val: formatCurrency(tb.utgst) });
    if (tb.igst > 0) totalsRows.push({ label: 'IGST (Included)', val: formatCurrency(tb.igst) });
    totalsRows.push({ label: 'Total GST (Included)', val: formatCurrency(tb.totalGst), bold: true });
  }

  let ty = summaryStartY;
  for (const r of totalsRows) {
    doc.font(r.bold ? 'Inter-Bold' : 'Inter').fontSize(8).fillColor(r.color || (r.bold ? COLORS.ink : COLORS.slate));
    doc.text(r.label, rightSummaryX, ty, { width: 145 });
    doc.text(r.val, rightSummaryX + 145, ty, { width: rightSummaryW - 145, align: 'right' });
    ty += 13;
  }

  ty += 4;
  // Prominent Coloured Grand Total Card
  doc.roundedRect(rightSummaryX, ty, rightSummaryW, 28, 6).fill(COLORS.brandBlue);
  doc.font('Inter-Bold').fontSize(9.5).fillColor('#FFFFFF').text('INVOICE TOTAL', rightSummaryX + 10, ty + 9);
  doc.font('Inter-Bold').fontSize(11).fillColor('#FFFFFF').text(formatCurrency(invoice.total), rightSummaryX + 10, ty + 8, {
    width: rightSummaryW - 20,
    align: 'right',
  });
  ty += 34;

  if (adjustments.refundedAmount > 0) {
    doc.font('Inter').fontSize(8).fillColor(COLORS.refundText).text('Less: Credit Notes / Refunds', rightSummaryX, ty, { width: 145 });
    doc.font('Inter-SemiBold').text(`-${formatCurrency(adjustments.refundedAmount)}`, rightSummaryX + 145, ty, { width: rightSummaryW - 145, align: 'right' });
    ty += 13;
    doc.font('Inter-Bold').fontSize(8.5).fillColor(COLORS.ink).text('Net Effective Value', rightSummaryX, ty, { width: 145 });
    doc.text(formatCurrency(adjustments.netTotal), rightSummaryX + 145, ty, { width: rightSummaryW - 145, align: 'right' });
    ty += 14;
  }

  y = Math.max(summaryStartY + payCardH, ty) + 8;

  // Amount in Words
  doc.font('Inter-SemiBold').fontSize(7.8).fillColor(COLORS.ink).text(
    `Amount in Words: ${numberToIndianWords(invoice.total)}`,
    margin,
    y,
    { width: contentWidth }
  );
  y = doc.y + 6;

  // Subsequent Credit Notes / Refunds
  if (adjustments.creditNotes.length > 0) {
    doc.font('Inter-Bold').fontSize(8).fillColor(COLORS.refundText).text('SUBSEQUENT ADJUSTMENTS / CREDIT NOTES', margin, y);
    y += 11;
    for (const cn of adjustments.creditNotes) {
      doc.font('Inter').fontSize(7.5).fillColor(COLORS.slate).text(
        `${cn.creditNoteNumber} (${formatDateIst(cn.issuedAt)}) — ${cn.reason || 'Adjustment'}: -${formatCurrency(cn.totalRefundAmount)}`,
        margin,
        y,
        { width: contentWidth }
      );
      y = doc.y + 2;
    }
  }

  // Thank you note
  if (y + 22 <= pageBottom) {
    doc.font('Inter-SemiBold').fontSize(8).fillColor(COLORS.brandBlue).text(
      `Thank you for shopping with ${brandName}!`,
      margin,
      y + 4,
      { width: contentWidth, align: 'center' }
    );
  }

  // ── FOOTER (strictly inside printable A4 boundary y=784 < 805.89 with lineBreak: false) ──
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(margin, 778).lineTo(margin + contentWidth, 778).strokeColor(COLORS.border).lineWidth(0.5).stroke();
    doc.font('Inter').fontSize(7.2).fillColor(COLORS.muted).text(
      `${brandName}  ·  Computer-generated ${docTitle.toLowerCase()}  ·  Page ${i + 1} of ${range.count}`,
      margin,
      784,
      { width: contentWidth, align: 'center', lineBreak: false }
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
