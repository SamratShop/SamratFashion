import PDFDocument from 'pdfkit';
import { IInvoice, IInvoiceItemSnapshot } from '../models/Invoice';
import { ICreditNote } from '../models/CreditNote';
import { registerInvoiceFonts } from './fontLoader';

export function formatCurrency(amount: number): string {
  const num = Number(amount) || 0;
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const HAS_UNSUPPORTED_PDF_GLYPHS = /[^\u0000-\u024F\u2000-\u206F\u20A0-\u20CF]/;
const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'ng',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh',
  ष: 'sh', स: 's', ह: 'h', ळ: 'l',
  क़: 'q', ख़: 'kh', ग़: 'gh', ज़: 'z', ड़: 'r', ढ़: 'rh', फ़: 'f',
};
const DEVANAGARI_VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri',
  ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au',
  'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ं': 'n', 'ँ': 'n', 'ः': 'h',
};

function transliterateDevanagari(input: string): string {
  let out = '';
  const chars = Array.from(input);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (ch === '्') continue;
    if (DEVANAGARI_CONSONANTS[ch]) {
      out += DEVANAGARI_CONSONANTS[ch];
      const hasMatraOrVirama = next === '्' || (next && next in DEVANAGARI_VOWELS && !'अआइईउऊऋएऐओऔ'.includes(next));
      if (!hasMatraOrVirama && next && next !== ' ') out += 'a';
    } else if (DEVANAGARI_VOWELS[ch]) {
      out += DEVANAGARI_VOWELS[ch];
    } else if (!HAS_UNSUPPORTED_PDF_GLYPHS.test(ch)) {
      out += ch;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Inter TTF bundled for PDFKit only covers Latin + ₹. When a customer profile
 * name uses Devanagari/non-Latin script, prefer a Latin fallback (e.g. shipping
 * name) or transliterate so the PDF never prints tofu boxes (▯▯▯).
 */
export function resolvePdfSafeText(text?: string | null, fallback = ''): string {
  const clean = (text || '').trim();
  if (!clean) return fallback;
  if (!HAS_UNSUPPORTED_PDF_GLYPHS.test(clean)) return clean;
  return transliterateDevanagari(clean) || fallback;
}

export function resolvePdfSafeName(primary?: string, fallback?: string): string {
  const cleanPrimary = (primary || '').trim();
  const cleanFallback = (fallback || '').trim();
  if (cleanPrimary && !HAS_UNSUPPORTED_PDF_GLYPHS.test(cleanPrimary)) {
    return cleanPrimary;
  }
  if (cleanFallback && !HAS_UNSUPPORTED_PDF_GLYPHS.test(cleanFallback)) {
    return cleanFallback;
  }
  const transliterated = transliterateDevanagari(cleanPrimary || cleanFallback);
  return transliterated || 'Customer';
}

export interface InvoiceLineView {
  item: IInvoiceItemSnapshot;
  /** Units still billed on this line (ordered quantity minus cancelled quantity). */
  activeQuantity: number;
  /** Amount billed for the active units, pro-rated from the immutable line total. */
  activeLineTotal: number;
  cancelledQuantity: number;
}

export interface InvoiceAdjustments {
  lineViews: InvoiceLineView[];
  /** Lines that still have at least one active unit and are therefore billed. */
  billedLines: InvoiceLineView[];
  activeSubtotal: number;
  fullyCancelled: boolean;
  creditNotes: ICreditNote[];
  refundedAmount: number;
  netTotal: number;
}

const toPaise = (amount: number | undefined): number => Math.round((Number(amount) || 0) * 100);
const fromPaise = (paise: number): number => paise / 100;

/**
 * Derives what is actually billable on an invoice. Cancelled units stay on the
 * stored snapshot for the audit trail but must never be billed again, so every
 * renderer works from active quantities only.
 */
export function getInvoiceAdjustments(invoice: IInvoice, creditNotes: ICreditNote[] = []): InvoiceAdjustments {
  const lineViews: InvoiceLineView[] = (invoice.itemsSnapshot || []).map((item) => {
    const quantity = Math.max(1, Number(item.quantity) || 1);
    const cancelledQuantity = Math.min(quantity, Math.max(0, Number(item.cancelledQuantity) || 0));
    const activeQuantity = quantity - cancelledQuantity;
    const linePaise = toPaise(item.lineTotal);
    const activeLineTotal = activeQuantity > 0
      ? fromPaise(Math.round((linePaise * activeQuantity) / quantity))
      : 0;
    return { item, activeQuantity, activeLineTotal, cancelledQuantity };
  });

  const billedLines = lineViews.filter((line) => line.activeQuantity > 0);
  const activeSubtotal = fromPaise(
    Math.round(billedLines.reduce((sum, line) => sum + toPaise(line.activeLineTotal), 0))
  );

  const issuedNotes = (creditNotes || []).filter((note) => note && note.status !== 'VOID');
  const refundedPaise = issuedNotes.reduce((sum, note) => sum + toPaise(note.totalRefundAmount), 0);
  const invoiceTotalPaise = toPaise(invoice.total);

  return {
    lineViews,
    billedLines,
    activeSubtotal,
    fullyCancelled: billedLines.length === 0,
    creditNotes: issuedNotes,
    refundedAmount: fromPaise(refundedPaise),
    // Never report a negative payable amount if refunds slightly exceed the
    // invoiced total through rounding.
    netTotal: fromPaise(Math.max(0, invoiceTotalPaise - refundedPaise)),
  };
}

export function renderInvoiceDocument(
  doc: InstanceType<typeof PDFDocument>,
  invoice: IInvoice,
  creditNotes: ICreditNote[] = []
): void {
  // Register Unicode fonts supporting U+20B9 (₹)
  registerInvoiceFonts(doc);
  doc.font('Inter');

  const pageWidth = 595.28;
  const leftX = 36;
  const rightX = 559;
  const contentWidth = rightX - leftX; // 523 points

  const adjustments = getInvoiceAdjustments(invoice, creditNotes);
  const { billedLines, fullyCancelled, refundedAmount, netTotal } = adjustments;
  const creditNoteNumbers = adjustments.creditNotes.map((note) => note.creditNoteNumber);

  // Helper for drawing top brand accent bar
  const drawTopBar = () => {
    doc.rect(0, 0, pageWidth, 6).fill('#004AC6');
  };

  // Helper for drawing legal footer
  const drawFooter = () => {
    const footerY = 765;
    doc
      .moveTo(leftX, footerY)
      .lineTo(rightX, footerY)
      .strokeColor('#E2E8F0')
      .lineWidth(0.8)
      .stroke();

    doc
      .fillColor('#0F172A')
      .fontSize(8.5)
      .font('Inter-Bold')
      .text('Thank you for choosing Virasat Club!', leftX, footerY + 8, { width: contentWidth, align: 'center' });

    doc
      .fillColor('#64748B')
      .fontSize(7.5)
      .font('Inter')
      .text(
        'This is an authorized computer-generated commercial tax invoice. For returns, exchanges, or support, contact support@virasatclub.com or visit your account dashboard at www.virasatclub.com.',
        leftX,
        footerY + 20,
        { width: contentWidth, align: 'center', lineGap: 1.5 }
      );
  };

  // 1. Top Decorative Brand Accent Bar
  drawTopBar();

  // 2. Header Section (Left Brand Column strictly bounded clear of Right Meta Card)
  const headerTopY = 28;
  const metaBoxWidth = 210;
  const metaBoxX = rightX - metaBoxWidth;
  const metaBoxY = headerTopY;
  const headerLeftWidth = metaBoxX - leftX - 16;

  // Left Column: Brand Identity
  let leftHeaderY = headerTopY;
  doc
    .fillColor('#004AC6')
    .fontSize(22)
    .font('Inter-Bold')
    .text('VIRASAT CLUB', leftX, leftHeaderY, { width: headerLeftWidth });
  leftHeaderY += doc.heightOfString('VIRASAT CLUB', { width: headerLeftWidth }) + 2;

  const taglineText = 'VIRASAT CLUB // PREMIUM INDIAN MENSWEAR';
  doc
    .fillColor('#475569')
    .fontSize(8.5)
    .font('Inter-SemiBold')
    .text(taglineText, leftX, leftHeaderY, { width: headerLeftWidth });
  leftHeaderY += doc.heightOfString(taglineText, { width: headerLeftWidth }) + 4;

  const brandLine1 = 'Sold by: Samrat Fashion  ·  Retail Composition Scheme';
  const brandLine2 = 'Support: support@virasatclub.com  ·  Web: www.virasatclub.com';
  const brandLine3 = 'Fulfillment Hub: Raebareli, Lucknow, India';
  doc.fillColor('#64748B').fontSize(8).font('Inter');
  for (const line of [brandLine1, brandLine2, brandLine3]) {
    doc.text(line, leftX, leftHeaderY, { width: headerLeftWidth });
    leftHeaderY += doc.heightOfString(line, { width: headerLeftWidth }) + 2;
  }

  // Right Column: Invoice Details Meta Box
  doc
    .fillColor('#0F172A')
    .fontSize(16)
    .font('Inter-Bold')
    .text('TAX INVOICE', metaBoxX, metaBoxY, { width: metaBoxWidth, align: 'right' });

  const metaCardY = metaBoxY + 22;
  const metaTextX = metaBoxX + 10;
  const metaTextWidth = metaBoxWidth - 20;
  const metaLabelWidth = 70;
  const metaValX = metaTextX + metaLabelWidth + 4;
  const metaValWidth = metaTextWidth - metaLabelWidth - 4;

  const formattedDate = new Date(invoice.issuedAt).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const statusLabel = invoice.status === 'ISSUED'
    ? (refundedAmount > 0 ? 'PARTIALLY REFUNDED' : 'PAID (ISSUED)')
    : invoice.status === 'REFUNDED'
    ? (fullyCancelled ? 'CANCELLED & REFUNDED' : 'REFUNDED')
    : invoice.status;
  const statusColor = invoice.status === 'ISSUED' && refundedAmount === 0
    ? '#059669'
    : invoice.status === 'ISSUED'
    ? '#D97706'
    : '#DC2626';

  const metaRows = [
    { label: 'Invoice No:', value: invoice.invoiceNumber, color: '#0F172A' },
    { label: 'Invoice Date:', value: formattedDate, color: '#0F172A' },
    { label: 'Order ID:', value: `#${invoice.orderNumber}`, color: '#004AC6' },
    { label: 'Payment Status:', value: statusLabel, color: statusColor },
  ];

  doc.fontSize(8);
  let metaCursorOffset = 8;
  const positionedMetaRows = metaRows.map((row) => {
    doc.font('Inter-Bold');
    const valH = doc.heightOfString(row.value, { width: metaValWidth });
    doc.font('Inter');
    const lblH = doc.heightOfString(row.label, { width: metaLabelWidth });
    const rowHeight = Math.max(10, valH, lblH);
    const yOffset = metaCursorOffset;
    metaCursorOffset += rowHeight + 3;
    return { ...row, yOffset };
  });

  const metaCardHeight = Math.max(60, metaCursorOffset + 4);
  doc
    .roundedRect(metaBoxX, metaCardY, metaBoxWidth, metaCardHeight, 6)
    .fillAndStroke('#F8FAFC', '#E2E8F0');

  positionedMetaRows.forEach((row) => {
    const rowY = metaCardY + row.yOffset;
    doc
      .fillColor('#475569')
      .fontSize(8)
      .font('Inter')
      .text(row.label, metaTextX, rowY, { width: metaLabelWidth })
      .font('Inter-Bold')
      .fillColor(row.color)
      .text(row.value, metaValX, rowY, { width: metaValWidth, align: 'right' });
  });

  // Header Divider Rule (strictly below both left brand block and right metadata box)
  const dividerY = Math.max(leftHeaderY + 4, metaCardY + metaCardHeight) + 10;
  doc
    .moveTo(leftX, dividerY)
    .lineTo(rightX, dividerY)
    .strokeColor('#E2E8F0')
    .lineWidth(0.8)
    .stroke();

  // 3. Billing & Shipping Address Section (Side-by-Side Uniform Cards, Dynamic Heights)
  const addressCardY = dividerY + 10;
  const addressCardWidth = (contentWidth - 14) / 2; // 254.5 points each
  const rightCardX = leftX + addressCardWidth + 14;
  const addressInnerWidth = addressCardWidth - 24;

  const ship = invoice.shippingAddressSnapshot;
  const cust = invoice.customerSnapshot;

  // Build Shipping Address lines (transliterate Devanagari/non-Latin glyphs to avoid tofu boxes)
  const addressParts: string[] = [resolvePdfSafeText(ship.addressLine1)];
  if (ship.addressLine2 && ship.addressLine2.trim()) {
    addressParts.push(resolvePdfSafeText(ship.addressLine2));
  }
  if (ship.landmark && ship.landmark.trim()) {
    addressParts.push(`Landmark: ${resolvePdfSafeText(ship.landmark)}`);
  }
  const citySafe = resolvePdfSafeText(ship.city);
  const stateSafe = resolvePdfSafeText(ship.state);
  addressParts.push(`${citySafe}, ${stateSafe} - ${ship.postalCode}`);
  addressParts.push(resolvePdfSafeText(ship.country || 'India', 'India'));
  const fullShippingAddress = addressParts.filter(Boolean).join(', ');

  const billedName = resolvePdfSafeName(cust.name, ship.fullName);
  const billedEmail = `Email: ${cust.email || 'N/A'}`;
  const billedPhone = `Phone: ${cust.phone || ship.phone || 'N/A'}`;

  const shipName = resolvePdfSafeName(ship.fullName, billedName);
  const shipMobile = `Mobile: ${ship.phone || 'N/A'}`;

  // Measure every line inside both cards to guarantee zero overlap for long names/emails/addresses
  doc.font('Inter-Bold').fontSize(10);
  const billedNameH = doc.heightOfString(billedName, { width: addressInnerWidth });
  const shipNameH = doc.heightOfString(shipName, { width: addressInnerWidth });

  doc.font('Inter').fontSize(8.5);
  const billedEmailH = doc.heightOfString(billedEmail, { width: addressInnerWidth, lineGap: 1.5 });
  const billedPhoneH = doc.heightOfString(billedPhone, { width: addressInnerWidth });
  const shippingAddressTextHeight = doc.heightOfString(fullShippingAddress, {
    width: addressInnerWidth,
    lineGap: 1.5,
  });

  doc.font('Inter-Bold').fontSize(8.5);
  const shipMobileH = doc.heightOfString(shipMobile, { width: addressInnerWidth });

  const leftCardRequiredH = 24 + billedNameH + 4 + billedEmailH + 4 + billedPhoneH + 12;
  const rightCardRequiredH = 24 + shipNameH + 4 + shippingAddressTextHeight + 5 + shipMobileH + 12;
  const addressCardHeight = Math.max(96, leftCardRequiredH, rightCardRequiredH);

  // Left Card: Billed To / Customer
  doc
    .roundedRect(leftX, addressCardY, addressCardWidth, addressCardHeight, 6)
    .fillAndStroke('#F8FAFC', '#E2E8F0');

  doc
    .fillColor('#004AC6')
    .fontSize(8.5)
    .font('Inter-Bold')
    .text('BILLED TO / CUSTOMER', leftX + 12, addressCardY + 10, { width: addressInnerWidth });

  const billedNameY = addressCardY + 24;
  doc
    .fillColor('#0F172A')
    .fontSize(10)
    .font('Inter-Bold')
    .text(billedName, leftX + 12, billedNameY, { width: addressInnerWidth });

  const billedEmailY = billedNameY + billedNameH + 4;
  doc
    .fillColor('#475569')
    .fontSize(8.5)
    .font('Inter')
    .text(billedEmail, leftX + 12, billedEmailY, { width: addressInnerWidth, lineGap: 1.5 });

  const billedPhoneY = billedEmailY + billedEmailH + 4;
  doc
    .fillColor('#475569')
    .fontSize(8.5)
    .font('Inter')
    .text(billedPhone, leftX + 12, billedPhoneY, { width: addressInnerWidth });

  // Right Card: Shipping Address
  doc
    .roundedRect(rightCardX, addressCardY, addressCardWidth, addressCardHeight, 6)
    .fillAndStroke('#F8FAFC', '#E2E8F0');

  doc
    .fillColor('#004AC6')
    .fontSize(8.5)
    .font('Inter-Bold')
    .text('SHIPPING ADDRESS (DELIVERY)', rightCardX + 12, addressCardY + 10, { width: addressInnerWidth });

  const shipNameY = addressCardY + 24;
  doc
    .fillColor('#0F172A')
    .fontSize(10)
    .font('Inter-Bold')
    .text(shipName, rightCardX + 12, shipNameY, { width: addressInnerWidth });

  const shipAddressY = shipNameY + shipNameH + 4;
  doc
    .fillColor('#334155')
    .fontSize(8.5)
    .font('Inter')
    .text(fullShippingAddress, rightCardX + 12, shipAddressY, {
      width: addressInnerWidth,
      lineGap: 1.5,
    });

  const phoneY = shipAddressY + shippingAddressTextHeight + 5;
  doc
    .font('Inter-Bold')
    .fillColor('#0F172A')
    .fontSize(8.5)
    .text(shipMobile, rightCardX + 12, phoneY, { width: addressInnerWidth });

  // 4. Products Table Section (Dynamically Positioned)
  const tableStartY = addressCardY + addressCardHeight + 14;

  // Table Columns Definition (Total contentWidth: 523, leftX: 36, rightX: 559)
  const colX = {
    num: leftX + 8, // X: 44, width 18 (align: center)
    desc: leftX + 30, // X: 66, width 205 (align: left)
    variant: leftX + 240, // X: 276, width 96 (align: left)
    price: leftX + 342, // X: 378, width 62 (align: right)
    qty: leftX + 410, // X: 446, width 30 (align: center)
    total: leftX + 446, // X: 482, width 69 (align: right)
  };

  const tableHeaderHeight = 24;

  const drawTableHeader = (y: number) => {
    doc
      .roundedRect(leftX, y, contentWidth, tableHeaderHeight, 4)
      .fill('#0A192F');

    doc
      .fillColor('#FFFFFF')
      .fontSize(8.5)
      .font('Inter-Bold')
      .text('#', colX.num, y + 7, { width: 18, align: 'center' })
      .text('Item Description & Details', colX.desc, y + 7, { width: 205 })
      .text('Variant (Color/Size)', colX.variant, y + 7, { width: 96 })
      .text('Price', colX.price, y + 7, { width: 62, align: 'right' })
      .text('Qty', colX.qty, y + 7, { width: 30, align: 'center' })
      .text('Line Total', colX.total, y + 7, { width: 69, align: 'right' });
  };

  // Table Header
  drawTableHeader(tableStartY);

  // Table Rows — only the units that were not cancelled are billed.
  let currentY = tableStartY + tableHeaderHeight + 3;

  if (billedLines.length === 0) {
    const emptyRowHeight = 30;
    doc
      .rect(leftX, currentY - 1, contentWidth, emptyRowHeight)
      .fill('#FEF2F2');

    doc
      .fillColor('#B91C1C')
      .fontSize(9)
      .font('Inter-Bold')
      .text('All items on this order were cancelled and refunded.', colX.desc, currentY + 10, { width: 380 })
      .text(formatCurrency(0), colX.total, currentY + 10, { width: 69, align: 'right' });

    doc
      .moveTo(leftX, currentY + emptyRowHeight - 1)
      .lineTo(rightX, currentY + emptyRowHeight - 1)
      .strokeColor('#FECACA')
      .lineWidth(0.5)
      .stroke();

    currentY += emptyRowHeight;
  }

  billedLines.forEach((line, index) => {
    const { item, activeQuantity, activeLineTotal, cancelledQuantity } = line;
    const title = item.productName;
    let customText = '';
    if (item.customizationSnapshot?.name) {
      customText = `Customization: ${item.customizationSnapshot.name}`;
      if (item.customizationSnapshot.printLocations && item.customizationSnapshot.printLocations.length > 0) {
        customText += ` (${item.customizationSnapshot.printLocations.join(', ')})`;
      }
    }
    const cancelledText = cancelledQuantity > 0
      ? `Cancelled & refunded: ${cancelledQuantity} of ${item.quantity} unit(s)`
      : '';
    const skuText = item.sku ? `SKU: ${item.sku}` : '';

    const variantText = `${item.selectedColor || '-'}  /  ${item.selectedSize || '-'}`;

    doc.font('Inter-Bold').fontSize(9);
    const titleHeight = doc.heightOfString(title, { width: 205 });
    doc.font('Inter').fontSize(7.5);
    const skuHeight = skuText ? doc.heightOfString(skuText, { width: 205 }) : 0;
    const customHeight = customText ? doc.heightOfString(customText, { width: 205 }) : 0;
    doc.font('Inter-SemiBold').fontSize(7.5);
    const cancelledHeight = cancelledText ? doc.heightOfString(cancelledText, { width: 205 }) : 0;
    doc.font('Inter').fontSize(8.5);
    const variantHeight = doc.heightOfString(variantText, { width: 96 });
    const detailsHeight =
      titleHeight +
      (skuText ? skuHeight + 2 : 0) +
      (customText ? customHeight + 2 : 0) +
      (cancelledText ? cancelledHeight + 2 : 0);
    const contentTextHeight = Math.max(detailsHeight, variantHeight);
    const rowHeight = Math.max(26, contentTextHeight + 8);

    // Overflow check for table rows
    if (currentY + rowHeight > 680) {
      drawFooter();
      doc.addPage();
      drawTopBar();
      currentY = 36;
      drawTableHeader(currentY);
      currentY += tableHeaderHeight + 3;
    }

    // Alternating Row Background
    if (index % 2 === 1) {
      doc
        .rect(leftX, currentY - 1, contentWidth, rowHeight)
        .fill('#F8FAFC');
    }

    // Row Number
    doc
      .fillColor('#64748B')
      .fontSize(8.5)
      .font('Inter')
      .text(String(index + 1), colX.num, currentY + 3, { width: 18, align: 'center' });

    // Item Title
    doc
      .fillColor('#0F172A')
      .fontSize(9)
      .font('Inter-Bold')
      .text(title, colX.desc, currentY + 3, { width: 205 });

    let detailY = currentY + titleHeight + 4;

    if (skuText) {
      doc
        .fillColor('#64748B')
        .fontSize(7.5)
        .font('Inter')
        .text(skuText, colX.desc, detailY, { width: 205 });
      detailY += skuHeight + 2;
    }

    if (customText) {
      doc
        .fillColor('#004AC6')
        .fontSize(7.5)
        .font('Inter')
        .text(customText, colX.desc, detailY, { width: 205 });
      detailY += customHeight + 2;
    }

    if (cancelledText) {
      doc
        .fillColor('#DC2626')
        .fontSize(7.5)
        .font('Inter-SemiBold')
        .text(cancelledText, colX.desc, detailY, { width: 205 });
    }

    // Variant (Color & Size)
    doc
      .fillColor('#334155')
      .fontSize(8.5)
      .font('Inter')
      .text(variantText, colX.variant, currentY + 3, { width: 96 });

    // Unit Price (Formatted with formatCurrency, strictly right-aligned)
    doc
      .fillColor('#334155')
      .fontSize(8.5)
      .font('Inter-SemiBold')
      .text(formatCurrency(item.unitPrice), colX.price, currentY + 3, { width: 62, align: 'right' });

    // Quantity (active units only)
    doc
      .fillColor('#0F172A')
      .fontSize(8.5)
      .font('Inter-Bold')
      .text(String(activeQuantity), colX.qty, currentY + 3, { width: 30, align: 'center' });

    // Line Total (active units only)
    doc
      .fillColor('#0F172A')
      .fontSize(8.5)
      .font('Inter-Bold')
      .text(formatCurrency(activeLineTotal), colX.total, currentY + 3, { width: 69, align: 'right' });

    // Bottom Border for Row
    doc
      .moveTo(leftX, currentY + rowHeight - 1)
      .lineTo(rightX, currentY + rowHeight - 1)
      .strokeColor('#E2E8F0')
      .lineWidth(0.5)
      .stroke();

    currentY += rowHeight;
  });

  // 5. Financial Summary & Payment Breakdown (Side-by-Side Cards)
  const summaryTopMargin = 14;
  let summaryTopY = currentY + summaryTopMargin;

  const hasDiscount = invoice.discount > 0;

  interface SummaryRow {
    label: string;
    value: string;
    valueColor: string;
  }

  const summaryRows: SummaryRow[] = [];
  if (!fullyCancelled) {
    summaryRows.push({
      label: 'Order Subtotal:',
      value: formatCurrency(invoice.subtotal),
      valueColor: '#0F172A',
    });
    if (hasDiscount) {
      summaryRows.push({
        label: 'Coupon Discount:',
        value: `- ${formatCurrency(invoice.discount)}`,
        valueColor: '#DC2626',
      });
    }
    summaryRows.push({
      label: 'Delivery / Shipping:',
      value: invoice.shipping === 0 ? 'FREE' : formatCurrency(invoice.shipping),
      valueColor: invoice.shipping === 0 ? '#059669' : '#0F172A',
    });
    summaryRows.push({
      label: invoice.tax > 0 ? `GST / Tax (${invoice.currency || 'INR'}):` : 'Taxes / GST:',
      value: invoice.tax > 0 ? formatCurrency(invoice.tax) : '₹0.00 (Included)',
      valueColor: '#0F172A',
    });
  }

  const showIssuedTotal = refundedAmount > 0 || fullyCancelled;
  if (showIssuedTotal) {
    summaryRows.push({
      label: 'Invoiced Total (as issued):',
      value: formatCurrency(invoice.total),
      valueColor: '#0F172A',
    });
  }
  if (refundedAmount > 0) {
    summaryRows.push({
      label: 'Cancelled & refunded:',
      value: `- ${formatCurrency(refundedAmount)}`,
      valueColor: '#DC2626',
    });
  }

  const summaryColWidth = (contentWidth - 14) / 2; // 254.5 points each
  const summaryInnerWidth = summaryColWidth - 24;
  const summaryRightX = leftX + summaryColWidth + 14;

  const payInfo = invoice.paymentSnapshot || { provider: 'ONLINE', status: 'PAID', currency: 'INR' };
  const providerLabel =
    payInfo.provider === 'RAZORPAY'
      ? 'Razorpay Secure Checkout (UPI / Cards)'
      : payInfo.provider === 'COD'
      ? 'Cash On Delivery (COD)'
      : payInfo.provider || 'Online Payment';
  const authLedgerText = '✓ This transaction is authorized and recorded in our digital ledger.';

  doc.font('Inter-Bold').fontSize(8);
  const providerH = doc.heightOfString(providerLabel, { width: summaryInnerWidth });
  doc.font('Inter-Italic').fontSize(7.5);
  const authLedgerH = doc.heightOfString(authLedgerText, { width: summaryInnerWidth, lineGap: 1.2 });

  const showCreditNoteRow = creditNoteNumbers.length > 0;
  const creditNoteLabel = creditNoteNumbers.length > 3
    ? `${creditNoteNumbers.slice(0, 3).join(', ')} +${creditNoteNumbers.length - 3} more`
    : creditNoteNumbers.join(', ');
  const creditNoteText = showCreditNoteRow ? `Credit Note(s): ${creditNoteLabel}` : '';
  doc.font('Inter').fontSize(7);
  const creditNoteH = showCreditNoteRow
    ? doc.heightOfString(creditNoteText, { width: summaryInnerWidth }) + 6
    : 0;

  const paymentCardRequiredH = 41 + providerH + 6 + 14 + 14 + 6 + authLedgerH + 10;
  const breakdownCardRequiredH = 30 + summaryRows.length * 16 + creditNoteH + 44;
  const summaryCardHeight = Math.max(122, paymentCardRequiredH, breakdownCardRequiredH);

  // Multi-page protection: Ensure summary card fits before footer
  if (summaryTopY + summaryCardHeight > 755) {
    drawFooter();
    doc.addPage();
    drawTopBar();
    summaryTopY = 36;
  }

  // Left Card: Payment Information Card
  doc
    .roundedRect(leftX, summaryTopY, summaryColWidth, summaryCardHeight, 6)
    .fillAndStroke('#F8FAFC', '#E2E8F0');

  doc
    .fillColor('#004AC6')
    .fontSize(8.5)
    .font('Inter-Bold')
    .text('PAYMENT & TRANSACTION DETAILS', leftX + 12, summaryTopY + 11, { width: summaryInnerWidth });

  doc
    .moveTo(leftX + 12, summaryTopY + 24)
    .lineTo(leftX + summaryColWidth - 12, summaryTopY + 24)
    .strokeColor('#E2E8F0')
    .lineWidth(0.5)
    .stroke();

  doc
    .fillColor('#64748B')
    .fontSize(8)
    .font('Inter')
    .text('Payment Gateway:', leftX + 12, summaryTopY + 30)
    .font('Inter-Bold')
    .fillColor('#0F172A')
    .text(providerLabel, leftX + 12, summaryTopY + 41, { width: summaryInnerWidth });

  const payStatusY = summaryTopY + 41 + providerH + 5;
  doc
    .fillColor('#64748B')
    .fontSize(8)
    .font('Inter')
    .text('Payment Status:', leftX + 12, payStatusY)
    .font('Inter-Bold')
    .fillColor(payInfo.status === 'PAID' ? '#059669' : '#D97706')
    .text(payInfo.status || 'PAID', leftX + 85, payStatusY, { width: summaryColWidth - 97 });

  const payCurrencyY = payStatusY + 14;
  doc
    .fillColor('#64748B')
    .fontSize(8)
    .font('Inter')
    .text('Currency:', leftX + 12, payCurrencyY)
    .font('Inter-Bold')
    .fillColor('#0F172A')
    .text(`${invoice.currency || 'INR'} (Indian Rupee)`, leftX + 85, payCurrencyY, { width: summaryColWidth - 97 });

  const payNoteY = payCurrencyY + 18;
  doc
    .fillColor('#64748B')
    .fontSize(7.5)
    .font('Inter-Italic')
    .text(authLedgerText, leftX + 12, payNoteY, {
      width: summaryInnerWidth,
      lineGap: 1.2,
    });

  // Right Card: Financial Breakdown Card
  doc
    .roundedRect(summaryRightX, summaryTopY, summaryColWidth, summaryCardHeight, 6)
    .fillAndStroke('#F8FAFC', '#E2E8F0');

  doc
    .fillColor('#004AC6')
    .fontSize(8.5)
    .font('Inter-Bold')
    .text('FINANCIAL BREAKDOWN', summaryRightX + 12, summaryTopY + 11, { width: summaryInnerWidth });

  doc
    .moveTo(summaryRightX + 12, summaryTopY + 24)
    .lineTo(summaryRightX + summaryColWidth - 12, summaryTopY + 24)
    .strokeColor('#E2E8F0')
    .lineWidth(0.5)
    .stroke();

  let rightRowY = summaryTopY + 30;
  const labelX = summaryRightX + 12;
  const summaryLabelWidth = 138;
  const valueX = summaryRightX + 12 + summaryLabelWidth;
  const valueWidth = summaryColWidth - 24 - summaryLabelWidth;

  summaryRows.forEach((row) => {
    doc
      .font('Inter')
      .fontSize(8.5)
      .fillColor('#475569')
      .text(row.label, labelX, rightRowY, { width: summaryLabelWidth })
      .font('Inter-SemiBold')
      .fillColor(row.valueColor)
      .text(row.value, valueX, rightRowY, { width: valueWidth, align: 'right' });
    rightRowY += 16;
  });

  if (showCreditNoteRow) {
    doc
      .font('Inter')
      .fontSize(7)
      .fillColor('#64748B')
      .text(creditNoteText, labelX, rightRowY, {
        width: summaryInnerWidth,
      });
  }

  // Prominent Cobalt Blue Total Highlight Block. Refunded/cancelled invoices
  // switch to a red block so the net retained amount is unmistakable.
  const fullyRefunded = fullyCancelled || (refundedAmount > 0 && netTotal === 0);
  const totalBoxY = summaryTopY + summaryCardHeight - 38;
  const totalBoxHeight = 32;
  doc
    .roundedRect(summaryRightX + 6, totalBoxY, summaryColWidth - 12, totalBoxHeight, 5)
    .fill(fullyRefunded ? '#B91C1C' : '#004AC6');

  const totalLabel = fullyCancelled
    ? 'NET AMOUNT RETAINED:'
    : refundedAmount > 0
    ? 'NET AMOUNT PAID:'
    : 'TOTAL AMOUNT PAID:';

  doc
    .fillColor('#FFFFFF')
    .fontSize(9)
    .font('Inter-Bold')
    .text(totalLabel, summaryRightX + 14, totalBoxY + 10, { width: 118 });

  doc
    .fillColor('#FFFFFF')
    .fontSize(13)
    .font('Inter-Bold')
    .text(formatCurrency(netTotal), summaryRightX + 130, totalBoxY + 8, { width: summaryColWidth - 142, align: 'right' });

  // 6. Professional Footer & Legal Notes
  drawFooter();
}

export function generateInvoicePDFStream(
  invoice: IInvoice,
  creditNotes: ICreditNote[] = []
): InstanceType<typeof PDFDocument> {
  // A4 dimensions: 595.28 x 841.89 points.
  // Set bottom margin to 25 so footer comfortably stays on single page for normal orders.
  const doc = new PDFDocument({
    margins: { top: 32, bottom: 25, left: 36, right: 36 },
    size: 'A4',
    info: {
      Title: `Tax Invoice - ${invoice.invoiceNumber}`,
      Author: 'Virasat Club',
      Subject: `Order Invoice #${invoice.orderNumber}`,
      Creator: 'Virasat Club E-Commerce Platform',
    },
  });

  renderInvoiceDocument(doc, invoice, creditNotes);
  doc.end();
  return doc;
}
