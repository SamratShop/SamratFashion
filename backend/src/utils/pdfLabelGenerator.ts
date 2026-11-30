import PDFDocument from 'pdfkit';
import bwipjs from 'bwip-js';
import { IShipment } from '../models/Shipment';
import { IOrder } from '../models/Order';

export type ShippingLabelSize = '4x6' | 'A4';

const LABEL_WIDTH = 288; // 4 inches in PDF points
const LABEL_HEIGHT = 432; // 6 inches in PDF points
const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;

export function normalizeShippingLabelSize(rawSize?: unknown): ShippingLabelSize {
  if (typeof rawSize === 'string' && rawSize.trim().toLowerCase() === 'a4') {
    return 'A4';
  }
  return '4x6';
}

function drawCode128Barcode(
  doc: PDFKit.PDFDocument,
  awb: string,
  boxX: number,
  boxY: number,
  boxWidth: number,
  boxHeight: number
): void {
  doc.rect(boxX, boxY, boxWidth, boxHeight).fillAndStroke('#FFFFFF', '#D1D5DB');

  const barcodeValue = awb.trim();
  let barsDrawn = false;

  if (barcodeValue && barcodeValue !== 'N/A') {
    try {
      const encoded = bwipjs.raw({ bcid: 'code128', text: barcodeValue });
      const firstSymbol = encoded[0];
      if (firstSymbol && 'sbs' in firstSymbol && Array.isArray(firstSymbol.sbs) && firstSymbol.sbs.length > 0) {
        const totalModules = firstSymbol.sbs.reduce((sum, w) => sum + w, 0);
        const quietModules = 10;
        const maxDrawableWidth = boxWidth - 12;
        const moduleWidth = Math.min(1.6, maxDrawableWidth / (totalModules + quietModules * 2));
        const barsWidth = totalModules * moduleWidth;
        const startX = boxX + (boxWidth - barsWidth) / 2;
        const barsY = boxY + 3;
        const barsHeight = boxHeight - 14;

        let cursorX = startX;
        for (let i = 0; i < firstSymbol.sbs.length; i++) {
          const barWidth = firstSymbol.sbs[i] * moduleWidth;
          if (i % 2 === 0 && barWidth > 0) {
            doc.rect(cursorX, barsY, barWidth, barsHeight).fill('#000000');
          }
          cursorX += barWidth;
        }
        barsDrawn = true;
      }
    } catch (err) {
      console.warn('[Label] Failed to render Code128 barcode for AWB:', err);
    }
  }

  doc
    .fillColor('#111827')
    .fontSize(7.5)
    .font('Helvetica-Bold')
    .text(barcodeValue || 'N/A', boxX, barsDrawn ? boxY + boxHeight - 10 : boxY + 15, {
      width: boxWidth,
      align: 'center',
      lineBreak: false,
    });
}

export function renderShippingLabelPDF(
  doc: PDFKit.PDFDocument,
  shipment: Partial<IShipment> | null | undefined,
  order: Partial<IOrder> | null | undefined,
  size: ShippingLabelSize = '4x6'
): void {
  const isA4 = size === 'A4';
  if (isA4) {
    const offsetX = (A4_WIDTH - LABEL_WIDTH) / 2;
    const offsetY = (A4_HEIGHT - LABEL_HEIGHT) / 2;
    doc.save();
    doc.translate(offsetX, offsetY);
    doc.rect(0, 0, LABEL_WIDTH, LABEL_HEIGHT).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
  }

  // Header Box
  doc.rect(18, 18, 252, 40).fill('#004ac6');
  doc.fillColor('#FFFFFF').fontSize(14).font('Helvetica-Bold').text('VIRASAT CLUB EXPRESS', 24, 30, { width: 240 });

  // AWB & Code128 Barcode
  const awb = shipment?.awbNumber || 'N/A';
  const carrier = String(shipment?.carrier || '').toUpperCase();
  const orderNumber = order?.orderNumber || 'N/A';

  const firstItem = order?.items && order.items.length > 0 ? order.items[0] : undefined;
  const itemSku = firstItem?.sku?.trim() || 'N/A';
  const itemColor = firstItem?.selectedColor?.trim() || 'N/A';
  const itemSize = firstItem?.selectedSize?.trim() || 'N/A';

  doc.fillColor('#000000').fontSize(10).font('Helvetica-Bold').text(`AWB: ${awb}`, 24, 66, { width: 240 });
  doc.fontSize(8).font('Helvetica').text(`CARRIER: ${carrier}`, 24, 79, { width: 240 });
  doc.fontSize(8).text(`ORDER NO: #${orderNumber}`, 24, 91, { width: 240 });
  doc.fontSize(8).text(`SKU: ${itemSku} | ${itemColor} / ${itemSize}`, 24, 103, { width: 240 });

  drawCode128Barcode(doc, awb, 24, 115, 240, 40);

  // Line Divider
  doc.moveTo(18, 159).lineTo(270, 159).strokeColor('#CCCCCC').stroke();

  // Ship To Address Box
  const shippingAddress = order?.shippingAddress;
  const fullName = shippingAddress?.fullName || 'N/A';
  const addressLine1 = shippingAddress?.addressLine1 || 'N/A';
  const addressLine2 = shippingAddress?.addressLine2 || '';
  const city = shippingAddress?.city || 'N/A';
  const state = shippingAddress?.state || 'N/A';
  const postalCode = shippingAddress?.postalCode || 'N/A';
  const phone = shippingAddress?.phone || 'N/A';
  const alternatePhone = shippingAddress?.alternatePhone || '';

  doc.fillColor('#000000').fontSize(10).font('Helvetica-Bold').text('SHIP TO:', 24, 167, { width: 240 });
  doc.fontSize(10).font('Helvetica-Bold').text(fullName, 24, 180, { width: 240 });
  doc.fontSize(9).font('Helvetica').text(addressLine1, 24, 194, { width: 240 });
  let currentY = 206;
  if (addressLine2) {
    doc.text(addressLine2, 24, currentY, { width: 240 });
    currentY += 12;
  }
  doc.text(`${city}, ${state} - ${postalCode}`, 24, currentY, { width: 240 });
  currentY += 12;
  doc.text(`Phone: ${phone}${alternatePhone ? ` | Alt: ${alternatePhone}` : ''}`, 24, currentY, { width: 240 });
  currentY += 18;

  // Line Divider
  doc.moveTo(18, currentY).lineTo(270, currentY).strokeColor('#CCCCCC').stroke();
  currentY += 10;

  // Payment Badge (COD or PREPAID)
  const isCod = order?.paymentStatus === 'PENDING' && (order?.total ?? 0) > 0;
  if (isCod) {
    doc.rect(24, currentY, 240, 36).fill('#FFF7ED');
    doc.fillColor('#C2410C').fontSize(12).font('Helvetica-Bold').text(`C.O.D. COLLECT: ₹${order?.total ?? 0}`, 34, currentY + 12, { width: 220 });
  } else {
    doc.rect(24, currentY, 240, 36).fill('#ECFDF5');
    doc.fillColor('#047857').fontSize(12).font('Helvetica-Bold').text(`PREPAID - DO NOT COLLECT CASH`, 34, currentY + 12, { width: 220 });
  }
  currentY += 46;

  // Return Address Footer
  doc.moveTo(18, currentY).lineTo(270, currentY).strokeColor('#CCCCCC').stroke();
  currentY += 10;
  doc.fillColor('#4B5563').fontSize(8).font('Helvetica-Bold').text('RETURN IF UNDELIVERED TO:', 24, currentY, { width: 240 });
  doc.fontSize(7).font('Helvetica').text('Virasat Club Logistics Center', 24, currentY + 12, { width: 240 });
  doc.text('Plot 404, Industrial Fashion Park, MIDC, Mumbai, MH - 400001', 24, currentY + 22, { width: 240 });

  if (isA4) {
    doc.restore();
  }
}

function createLabelDocument(size: ShippingLabelSize): PDFKit.PDFDocument {
  if (size === 'A4') {
    return new PDFDocument({ size: 'A4', margin: 0 });
  }
  return new PDFDocument({ size: [LABEL_WIDTH, LABEL_HEIGHT], margin: 18 }); // 4x6 inch thermal shipping label size
}

export function generateShippingLabelPDFStream(
  shipment: IShipment,
  order: IOrder,
  size: ShippingLabelSize = '4x6'
): PDFKit.PDFDocument {
  const doc = createLabelDocument(size);
  renderShippingLabelPDF(doc, shipment, order, size);
  doc.end();
  return doc;
}

export function generateShippingLabelPDFBuffer(
  shipment: IShipment,
  order: IOrder,
  size: ShippingLabelSize = '4x6'
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = createLabelDocument(size);
      const chunks: Buffer[] = [];
      doc.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(err));

      renderShippingLabelPDF(doc, shipment, order, size);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
