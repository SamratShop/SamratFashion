import PDFDocument from 'pdfkit';
import { ICreditNote } from '../models/CreditNote';
import { IInvoice } from '../models/Invoice';
import { registerInvoiceFonts, drawUnicodeText } from './fontLoader';
import { formatCurrency } from './pdfInvoiceGenerator';

function formatDateIst(d?: Date | string): string {
  const dt = d ? new Date(d) : new Date();
  return dt.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function generateCreditNotePDFStream(
  cn: ICreditNote,
  invoice?: IInvoice | null
): PDFKit.PDFDocument {
  const doc = new PDFDocument({ margin: 36, size: 'A4', bufferPages: true });
  registerInvoiceFonts(doc);

  const margin = 36;
  const pageWidth = 595.28;
  const contentWidth = pageWidth - margin * 2;
  const docType = cn.documentType || 'CREDIT_NOTE';
  const title =
    docType === 'DEBIT_NOTE'
      ? 'GST DEBIT NOTE'
      : docType === 'COMMERCIAL_ADJUSTMENT'
      ? 'COMMERCIAL ADJUSTMENT NOTE'
      : 'GST CREDIT NOTE';

  const supplier = invoice?.supplierSnapshot;
  const brandName = supplier?.brandName || 'Virasat Club';
  const legalName = supplier?.legalBusinessName || '';
  const supplierGstin = supplier?.gstin || '';

  doc.rect(0, 0, pageWidth, 6).fill('#004AC6');

  let y = 20;
  doc.font('Inter-Bold').fontSize(16).fillColor('#004AC6').text(brandName.toUpperCase(), margin, y);
  y += 18;
  if (legalName) {
    drawUnicodeText(doc, `Legal Entity: ${legalName}`, margin, y, { width: 300 });
    y = doc.y + 2;
  }
  if (supplierGstin) {
    doc.font('Inter-SemiBold').fontSize(8.5).fillColor('#0F172A').text(`GSTIN: ${supplierGstin}`, margin, y);
    y += 12;
  }

  const rightBoxX = margin + 315;
  const rightBoxW = contentWidth - 315;
  doc.rect(rightBoxX, margin, rightBoxW, 76).fillAndStroke('#F8FAFC', '#CBD5E1');
  doc.font('Inter-Bold').fontSize(12).fillColor('#0F172A').text(title, rightBoxX + 10, margin + 8, {
    width: rightBoxW - 20,
    align: 'right',
  });
  doc.font('Inter-SemiBold').fontSize(8.5).text(`Doc No: ${cn.creditNoteNumber}`, rightBoxX + 10, margin + 26, {
    width: rightBoxW - 20,
    align: 'right',
  });
  doc.font('Inter').fontSize(8).fillColor('#334155').text(`Issue Date: ${formatDateIst(cn.issuedAt)}`, rightBoxX + 10, margin + 39, {
    width: rightBoxW - 20,
    align: 'right',
  });
  doc.text(`Orig. Invoice: ${cn.invoiceNumber}`, rightBoxX + 10, margin + 51, {
    width: rightBoxW - 20,
    align: 'right',
  });
  if (invoice?.issuedAt) {
    doc.text(`Orig. Date: ${formatDateIst(invoice.issuedAt)}`, rightBoxX + 10, margin + 62, {
      width: rightBoxW - 20,
      align: 'right',
    });
  }

  y = Math.max(y, margin + 82) + 12;

  // Recipient & Reason
  if (invoice?.customerSnapshot) {
    doc.font('Inter-Bold').fontSize(8).fillColor('#64748B').text('RECIPIENT', margin, y);
    y += 11;
    drawUnicodeText(doc, invoice.customerSnapshot.name, margin, y, { width: 300, bold: true });
    y = doc.y + 2;
    if (invoice.customerSnapshot.gstin) {
      doc.font('Inter').fontSize(8).fillColor('#334155').text(`Customer GSTIN: ${invoice.customerSnapshot.gstin}`, margin, y);
      y += 11;
    }
    if (invoice.placeOfSupply) {
      doc.font('Inter').fontSize(8).fillColor('#334155').text(
        `Place of Supply: ${invoice.placeOfSupply}${invoice.placeOfSupplyStateCode ? ` (${invoice.placeOfSupplyStateCode})` : ''}`,
        margin,
        y
      );
      y += 12;
    }
  }

  if (cn.reason) {
    doc.font('Inter-SemiBold').fontSize(8).fillColor('#0F172A').text(`Reason: ${cn.reason}`, margin, y, {
      width: contentWidth,
    });
    y = doc.y + 8;
  }

  if (cn.ineligibilityReason) {
    doc.rect(margin, y, contentWidth, 22).fillAndStroke('#FEF2F2', '#FCA5A5');
    doc.font('Inter-SemiBold').fontSize(7.5).fillColor('#991B1B').text(
      `CA Review Notice: ${cn.ineligibilityReason}`,
      margin + 8,
      y + 6,
      { width: contentWidth - 16 }
    );
    y += 28;
  }

  // Items Table
  doc.rect(margin, y, contentWidth, 20).fill('#0A192F');
  doc.font('Inter-Bold').fontSize(7.5).fillColor('#FFFFFF');
  doc.text('#', margin + 4, y + 6, { width: 20 });
  doc.text('Product / SKU', margin + 24, y + 6, { width: 170 });
  doc.text('HSN', margin + 194, y + 6, { width: 46, align: 'center' });
  doc.text('Qty', margin + 240, y + 6, { width: 30, align: 'right' });
  doc.text('Taxable', margin + 270, y + 6, { width: 70, align: 'right' });
  doc.text('GST%', margin + 340, y + 6, { width: 40, align: 'right' });
  doc.text('Tax Adj.', margin + 380, y + 6, { width: 65, align: 'right' });
  doc.text('Total Adj.', margin + 445, y + 6, { width: 74, align: 'right' });
  y += 22;

  (cn.items || []).forEach((it, idx) => {
    const label = `${it.productName} (${[it.selectedSize, it.selectedColor].filter(Boolean).join(', ')})${it.sku ? ` · ${it.sku}` : ''}`;
    const taxAdj =
      (it.cgstAmount || 0) + (it.sgstAmount || 0) + (it.utgstAmount || 0) + (it.igstAmount || 0);
    doc.font('Inter').fontSize(8).fillColor('#0F172A');
    doc.text(String(idx + 1), margin + 4, y + 4, { width: 20 });
    drawUnicodeText(doc, label, margin + 24, y + 4, { width: 168 });
    const rowEnd = Math.max(y + 18, doc.y + 4);
    doc.font('Inter').fontSize(8).fillColor('#334155');
    doc.text(it.hsnCode || '-', margin + 194, y + 4, { width: 46, align: 'center' });
    doc.text(String(it.quantity), margin + 240, y + 4, { width: 30, align: 'right' });
    doc.text(formatCurrency(it.taxableAmount ?? it.refundAmount), margin + 270, y + 4, { width: 70, align: 'right' });
    doc.text(`${it.gstRate ?? 0}%`, margin + 340, y + 4, { width: 40, align: 'right' });
    doc.text(formatCurrency(taxAdj), margin + 380, y + 4, { width: 65, align: 'right' });
    doc.font('Inter-SemiBold').fillColor('#0F172A').text(formatCurrency(it.refundAmount), margin + 445, y + 4, { width: 74, align: 'right' });
    y = rowEnd;
    doc.moveTo(margin, y).lineTo(margin + contentWidth, y).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
  });

  y += 14;
  const tb = cn.taxBreakup;
  const summaryRows: Array<[string, string, boolean?]> = [
    ['Taxable Value Adjusted', formatCurrency(tb?.taxableRefunded ?? cn.subtotalRefunded)],
  ];
  if (tb && tb.cgstRefunded > 0) summaryRows.push(['CGST Adjusted', formatCurrency(tb.cgstRefunded)]);
  if (tb && tb.sgstRefunded > 0) summaryRows.push(['SGST Adjusted', formatCurrency(tb.sgstRefunded)]);
  if (tb && tb.utgstRefunded > 0) summaryRows.push(['UTGST Adjusted', formatCurrency(tb.utgstRefunded)]);
  if (tb && tb.igstRefunded > 0) summaryRows.push(['IGST Adjusted', formatCurrency(tb.igstRefunded)]);
  summaryRows.push(['Total Tax Adjusted', formatCurrency(cn.taxRefunded), true]);
  summaryRows.push(['Total Credit Note Amount', formatCurrency(cn.totalRefundAmount), true]);

  const rx = margin + contentWidth - 230;
  for (const [k, v, bold] of summaryRows) {
    doc.font(bold ? 'Inter-Bold' : 'Inter').fontSize(bold ? 9 : 8).fillColor('#0F172A');
    doc.text(k, rx, y, { width: 130 });
    doc.text(v, rx + 130, y, { width: 100, align: 'right' });
    y += bold ? 15 : 13;
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(margin, 778).lineTo(margin + contentWidth, 778).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
    doc.font('Inter').fontSize(7.2).fillColor('#64748B').text(
      `${brandName}  ·  ${title}  ·  Page ${i + 1} of ${range.count}`,
      margin,
      784,
      { width: contentWidth, align: 'center', lineBreak: false }
    );
  }

  doc.info.Title = `${title} ${cn.creditNoteNumber}`;
  doc.info.Author = legalName || brandName;
  return doc;
}
