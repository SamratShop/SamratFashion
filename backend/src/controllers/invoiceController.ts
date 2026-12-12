import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Invoice, InvoiceStatus, IInvoice, InvoiceDocumentType } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { Order } from '../models/Order';
import { Payment } from '../models/Payment';
import { User } from '../models/User';
import { Product } from '../models/Product';
import { AppError } from '../utils/AppError';
import { generateInvoicePDFStream } from '../utils/pdfInvoiceGenerator';
import { ensureInvoiceFonts } from '../utils/fontLoader';
import { AuditLog } from '../models/AuditLog';
import { incrementCounter } from '../models/Counter';
import { backfillOrderItemSkus } from '../services/skuService';
import { normalizeSku } from '../utils/skuFormat';
import { getStoreSettings } from '../services/storeSettingsService';
import { getIndianFinancialYear, resolveIndianGstState } from '../utils/gstStateCodes';
import { calculateOrderGst } from '../services/gst/gstCalculationEngine';

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}
/**
 * Idempotent server-side invoice generation helper
 */
export async function getOrCreateInvoiceForOrder(orderId: string): Promise<IInvoice> {
  // 1. Check if invoice already issued
  const existingInvoice = await Invoice.findOne({ orderId });
  if (existingInvoice) {
    return existingInvoice;
  }

  // 2. Fetch authoritative Order
  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found', 404, 'NOT_FOUND');
  }

  // 3. Payment / Status Eligibility check (PAID/REFUNDED orders, or confirmed/dispatched COD orders)
  const isPaidOrRefunded = order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED';
  const isCodOrder =
    order.paymentMethod === 'COD' || order.paymentMethod === 'CASH_ON_DELIVERY';
  const isCodEligible =
    isCodOrder &&
    ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status);

  if (!isPaidOrRefunded && !isCodEligible) {
    throw new AppError('Invoice cannot be generated for an unpaid, failed, or cancelled order', 400, 'BAD_REQUEST');
  }

  // 3b. Legacy orders may predate SKU snapshots; resolve the product codes
  // once so every invoice/packing slip can print them from here on.
  await backfillOrderItemSkus(order);

  // 4. Fetch User, Payment, and StoreSettings for authoritative snapshots
  const [user, payment, storeSettings] = await Promise.all([
    User.findById(order.userId),
    Payment.findOne({ orderId: order._id }).lean(),
    getStoreSettings(),
  ]);

  const invoiceDate = (order as any).paidAt || order.createdAt || new Date();
  const fy = getIndianFinancialYear(invoiceDate);
  const gstCfg = storeSettings?.gstConfig;

  // Resolve GST calculation from order snapshot or compute deterministically if order predates snapshot
  let gstSummary = order.gstSummarySnapshot;
  let itemGstByIndex: Array<any> = order.items.map((it: any) => it.gstSnapshot);
  let mandatoryDeclaration: string | undefined;

  if (!gstSummary) {
    const products = await Product.find({
      _id: { $in: order.items.map((it) => it.productId) },
    });
    const prodMap = new Map(products.map((p) => [p._id.toString(), p]));
    const gstInputs = order.items
      .filter((it) => prodMap.has(it.productId.toString()))
      .map((it) => ({
        product: prodMap.get(it.productId.toString())!,
        variantIdOrSku: it.variantId || it.sku,
        productId: it.productId.toString(),
        productName: it.productName,
        sku: it.sku,
        selectedSize: it.selectedSize,
        selectedColor: it.selectedColor,
        quantity: it.quantity,
        effectiveUnitPrice: it.unitPrice,
        productDiscountAmount: 0,
      }));
    if (gstInputs.length === order.items.length && gstInputs.length > 0) {
      try {
        const computed = await calculateOrderGst(
          {
            items: gstInputs,
            orderDiscount: order.discount || 0,
            shipping: order.shipping || 0,
            shippingAddress: order.shippingAddress,
            billingAddress: order.billingAddress || order.shippingAddress,
            customerGstin: order.customerGstin,
            asOfDate: invoiceDate,
          },
          gstCfg
        );
        gstSummary = {
          registrationMode: computed.registrationMode,
          documentType: computed.documentType,
          financialYear: computed.financialYear,
          isB2B: computed.isB2B,
          customerGstin: computed.customerGstin,
          supplierState: computed.supplierState,
          supplierStateCode: computed.supplierStateCode,
          placeOfSupply: computed.placeOfSupply,
          placeOfSupplyStateCode: computed.placeOfSupplyStateCode,
          isInterState: computed.isInterState,
          isUtgst: computed.isUtgst,
          taxableValue: computed.totals.taxableValue,
          cgst: computed.totals.cgst,
          sgst: computed.totals.sgst,
          utgst: computed.totals.utgst,
          igst: computed.totals.igst,
          cess: computed.totals.cess,
          totalGst: computed.totals.totalGst,
          shippingTaxable: computed.totals.shippingTaxable,
          shippingGst: computed.totals.shippingGst,
          compositionLiabilityWorking: computed.totals.compositionLiabilityWorking,
          configVersion: computed.supplierSnapshot.configVersion,
          exceptions: computed.exceptions,
        };
        itemGstByIndex = computed.items;
        mandatoryDeclaration = computed.mandatoryDeclaration;
      } catch {
        // Keep safe fallback without failing historical invoice generation
      }
    }
  }

  const documentType: InvoiceDocumentType =
    gstSummary?.documentType ||
    (gstCfg?.registrationMode === 'REGULAR' && gstCfg?.confirmedByOwnerOrCA
      ? 'TAX_INVOICE'
      : gstCfg?.registrationMode === 'COMPOSITION' && gstCfg?.confirmedByOwnerOrCA
      ? 'BILL_OF_SUPPLY'
      : 'COMMERCIAL_BILL');

  if (!mandatoryDeclaration && documentType === 'BILL_OF_SUPPLY') {
    mandatoryDeclaration =
      gstCfg?.compositionScheme?.mandatoryDeclaration ||
      'Composition taxable person, not eligible to collect tax on supplies';
  }

  // 5. Generate consecutive Financial-Year document number (<= 16 chars per CGST Rule 46/49)
  // Format: SFI-26-27-000001 (Tax Invoice), SFB-26-27-000001 (Bill of Supply), SFM-26-27-000001 (Commercial Bill)
  const useFySeries = gstCfg?.documentNumbering?.useFinancialYearSeries ?? true;
  let invoiceNumber: string;
  if (useFySeries) {
    const rawPrefix =
      documentType === 'BILL_OF_SUPPLY'
        ? gstCfg?.documentNumbering?.billOfSupplyPrefix || 'SFB'
        : documentType === 'COMMERCIAL_BILL'
        ? 'SFM'
        : gstCfg?.documentNumbering?.invoicePrefix || 'SFI';
    const prefix = rawPrefix.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 3);
    const counterKey = `${documentType}_FY_${fy.shortCode}`;
    const existingForFy = await Invoice.countDocuments({
      invoiceNumber: new RegExp(`^${prefix}-${fy.fyLabel}-`),
    });
    const seq = await incrementCounter(counterKey, existingForFy);
    invoiceNumber = `${prefix}-${fy.fyLabel}-${String(seq).padStart(6, '0')}`;
  } else {
    const year = new Date().getFullYear();
    const existingForYear = await Invoice.countDocuments({
      invoiceNumber: new RegExp(`^SF-INV-${year}-`),
    });
    const seq = await incrementCounter(`INVOICE_${year}`, existingForYear);
    invoiceNumber = `SF-INV-${year}-${String(seq).padStart(6, '0')}`;
  }

  // 6. Snapshot Order, Supplier, Recipient & Payment state
  const isFullyCancelled =
    order.status === 'CANCELLED' ||
    order.items.every((item) => (item.cancelledQuantity || 0) >= item.quantity);

  const billingSrc = order.billingAddress || order.shippingAddress;
  const billingStateInfo = resolveIndianGstState(billingSrc.state);
  const shippingStateInfo = resolveIndianGstState(order.shippingAddress.state);

  const paymentProvider =
    payment?.provider || (isCodOrder ? 'COD' : order.paymentMethod || 'UNKNOWN');
  const paymentMethodLabel =
    payment?.manualPaymentMode ||
    (isCodOrder
      ? 'CASH_ON_DELIVERY'
      : payment?.razorpayPaymentId
      ? 'ONLINE_PREPAID'
      : order.paymentMethod || 'METHOD_NOT_RECORDED');
  const collectionStatus =
    order.paymentStatus === 'PAID'
      ? 'COLLECTED'
      : order.paymentStatus === 'REFUNDED'
      ? 'REFUNDED'
      : order.paymentStatus === 'FAILED'
      ? 'FAILED'
      : 'PENDING';
  const amountReceived =
    order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED' ? order.total : 0;
  const amountOutstanding = Math.max(0, order.total - amountReceived);

  const newInvoice = new Invoice({
    invoiceNumber,
    documentType,
    financialYear: gstSummary?.financialYear || fy.financialYear,
    orderId: order._id,
    userId: order.userId,
    orderNumber: order.orderNumber,
    status: isFullyCancelled ? InvoiceStatus.REFUNDED : InvoiceStatus.ISSUED,
    issuedAt: invoiceDate,
    supplierSnapshot: {
      legalBusinessName: gstCfg?.legalBusinessName || '',
      tradeName: gstCfg?.tradeName || '',
      brandName: gstCfg?.brandName || 'Virasat Club',
      gstin: gstCfg?.gstin || '',
      registrationMode: gstCfg?.registrationMode || 'UNCONFIGURED',
      registeredAddress: gstCfg?.registeredAddress || {},
      contactPhone: gstCfg?.contactPhone || '',
      supportEmail: gstCfg?.supportEmail || 'support@virasatclub.com',
      website: gstCfg?.website || 'https://virasatclub.com',
      logoUrl: gstCfg?.logoUrl || '',
      configVersion: gstCfg?.configVersion || 1,
    },
    customerSnapshot: {
      name: user?.name || order.shippingAddress.fullName,
      email: user?.email || 'N/A',
      phone: user?.phone || order.shippingAddress.phone,
      gstin: order.customerGstin || gstSummary?.customerGstin,
    },
    billingAddressSnapshot: {
      fullName: billingSrc.fullName,
      phone: billingSrc.phone,
      addressLine1: billingSrc.addressLine1,
      addressLine2: billingSrc.addressLine2,
      city: billingSrc.city,
      state: billingSrc.state,
      stateCode: billingStateInfo?.code,
      postalCode: billingSrc.postalCode,
      country: billingSrc.country || 'India',
      landmark: billingSrc.landmark,
    },
    shippingAddressSnapshot: {
      fullName: order.shippingAddress.fullName,
      phone: order.shippingAddress.phone,
      addressLine1: order.shippingAddress.addressLine1,
      addressLine2: order.shippingAddress.addressLine2,
      city: order.shippingAddress.city,
      state: order.shippingAddress.state,
      stateCode: shippingStateInfo?.code,
      postalCode: order.shippingAddress.postalCode,
      country: order.shippingAddress.country || 'India',
      landmark: order.shippingAddress.landmark,
    },
    placeOfSupply: gstSummary?.placeOfSupply || shippingStateInfo?.name || order.shippingAddress.state,
    placeOfSupplyStateCode: gstSummary?.placeOfSupplyStateCode || shippingStateInfo?.code,
    isB2B: Boolean(gstSummary?.isB2B || order.customerGstin),
    isInterState: Boolean(gstSummary?.isInterState),
    isUtgst: Boolean(gstSummary?.isUtgst),
    mandatoryDeclaration,
    itemsSnapshot: order.items.map((item, idx) => {
      const g = itemGstByIndex[idx];
      return {
        productId: item.productId,
        productName: item.productName,
        productImage: item.productImage,
        sku: item.sku,
        selectedSize: item.selectedSize,
        selectedColor: item.selectedColor,
        quantity: item.quantity,
        cancelledQuantity: Math.min(item.quantity, Math.max(0, item.cancelledQuantity || 0)),
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        hsnCode: g?.hsnCode,
        uqc: g?.uqc || 'PCS',
        productDiscount: g?.productDiscount ?? 0,
        allocatedOrderDiscount: g?.allocatedOrderDiscount ?? 0,
        supplyValue: g?.supplyValue ?? item.lineTotal,
        taxableValue: g?.taxableValue ?? item.lineTotal,
        gstRate: g?.gstRate ?? 0,
        cgstRate: g?.cgstRate ?? 0,
        cgstAmount: g?.cgstAmount ?? 0,
        sgstRate: g?.sgstRate ?? 0,
        sgstAmount: g?.sgstAmount ?? 0,
        utgstRate: g?.utgstRate ?? 0,
        utgstAmount: g?.utgstAmount ?? 0,
        igstRate: g?.igstRate ?? 0,
        igstAmount: g?.igstAmount ?? 0,
        cessAmount: g?.cessAmount ?? 0,
        totalGst: g?.totalGst ?? 0,
        taxConfigSource: g?.taxConfigSource,
        taxConfigVersion: g?.taxConfigVersion,
        customDesignId: item.customDesignId,
        customizationSnapshot: item.customizationSnapshot
          ? {
              name: item.customizationSnapshot.name,
              previewImage: item.customizationSnapshot.previewImage,
              printLocations: item.customizationSnapshot.printLocations,
              customFee: item.customizationSnapshot.customFee,
            }
          : undefined,
      };
    }),
    taxBreakup: gstSummary
      ? {
          taxableValue: gstSummary.taxableValue,
          cgst: gstSummary.cgst,
          sgst: gstSummary.sgst,
          utgst: gstSummary.utgst,
          igst: gstSummary.igst,
          cess: gstSummary.cess,
          totalGst: gstSummary.totalGst,
          shippingTaxable: gstSummary.shippingTaxable,
          shippingGst: gstSummary.shippingGst,
          roundOff: 0,
        }
      : undefined,
    compositionLiabilityWorking: gstSummary?.compositionLiabilityWorking ?? 0,
    subtotal: order.subtotal,
    discount: order.discount,
    shipping: order.shipping,
    tax: gstSummary && documentType === 'TAX_INVOICE' ? gstSummary.totalGst : order.tax,
    total: order.total,
    currency: order.currency || 'INR',
    paymentSnapshot: {
      provider: paymentProvider,
      method: paymentMethodLabel,
      status: order.paymentStatus,
      collectionStatus,
      amount: order.total,
      amountReceived,
      amountOutstanding,
      referenceId: payment?.razorpayPaymentId || payment?.manualReferenceId,
      collectedAt: (payment as any)?.updatedAt || (order as any).paidAt,
      currency: order.currency || 'INR',
    },
  });

  try {
    await newInvoice.save();
    return newInvoice;
  } catch (error: unknown) {
    // Two concurrent callers (e.g. webhook + verify) can both see no invoice.
    // The unique orderId index keeps a single invoice; return the winner.
    const isDuplicateKey =
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 11000;

    if (isDuplicateKey) {
      const concurrentInvoice = await Invoice.findOne({ orderId: order._id });
      if (concurrentInvoice) {
        return concurrentInvoice;
      }
    }

    throw error;
  }
}

/**
 * Repairs invoices that were snapshotted before cancellations were tracked on
 * the line items. Those documents still carry `cancelledQuantity: 0`, so the
 * PDF would keep billing units that were cancelled and refunded. Totals are
 * deliberately left untouched (money is reconciled through credit notes).
 */
async function reconcileInvoiceCancellations(invoice: IInvoice): Promise<IInvoice> {
  const order = await Order.findById(invoice.orderId);
  if (!order) return invoice;

  // Legacy orders may not carry SKUs yet either.
  await backfillOrderItemSkus(order);

  // Prefer positional matching when both sides describe the same lines; fall
  // back to the product/variant tuple used by the cancellation service.
  const matchByIndex = order.items.length === invoice.itemsSnapshot.length;

  let changed = false;
  invoice.itemsSnapshot.forEach((snapshot, index) => {
    const orderItem = matchByIndex
      ? order.items[index]
      : order.items.find(
          (item) =>
            item.productId.toString() === snapshot.productId.toString() &&
            item.selectedSize === snapshot.selectedSize &&
            item.selectedColor === snapshot.selectedColor
        );

    if (!orderItem) return;

    const sku = normalizeSku(orderItem.sku);
    if (sku && normalizeSku(snapshot.sku) !== sku) {
      snapshot.sku = sku;
      changed = true;
    }

    const cancelledQuantity = Math.min(orderItem.quantity, Math.max(0, orderItem.cancelledQuantity || 0));
    if ((snapshot.cancelledQuantity || 0) !== cancelledQuantity) {
      snapshot.cancelledQuantity = cancelledQuantity;
      changed = true;
    }
  });

  const fullyCancelled =
    order.status === 'CANCELLED' ||
    order.items.every((item) => (item.cancelledQuantity || 0) >= item.quantity);

  if (fullyCancelled && invoice.status === InvoiceStatus.ISSUED) {
    invoice.status = InvoiceStatus.REFUNDED;
    changed = true;
  }

  if (changed) {
    await invoice.save();
  }

  return invoice;
}

/**
 * GET /api/orders/:id/invoice - View Invoice JSON
 */
export async function getInvoiceByOrder(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const authUser = req.user;
    const orderIdStr = String(req.params.id);
    let order = null;
    if (mongoose.Types.ObjectId.isValid(orderIdStr)) {
      order = await Order.findById(orderIdStr);
    }
    if (!order) {
      order = await Order.findOne({ orderNumber: orderIdStr });
    }

    if (!order) {
      return next(new AppError('Order not found', 404, 'NOT_FOUND'));
    }

    // Ownership & Role Verification
    const isOwner = authUser?.id === order.userId.toString();
    const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(authUser?.role || '');

    if (!isOwner && !isAdmin) {
      return next(new AppError('Access denied to this invoice', 403, 'FORBIDDEN'));
    }

    const invoice = await getOrCreateInvoiceForOrder(order._id.toString());
    await reconcileInvoiceCancellations(invoice);

    // Audit Log for Admin invoice access
    if (isAdmin && authUser) {
      await AuditLog.create({
        actorId: authUser.id,
        actorRole: authUser.role,
        action: 'VIEW_INVOICE',
        entityType: 'Order',
        entityId: order._id,
        metadata: { invoiceNumber: invoice.invoiceNumber }
      }).catch(err => console.error('AuditLog error:', err));
    }

    res.status(200).json({
      success: true,
      data: invoice
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/orders/:id/invoice/pdf - Download Invoice PDF Stream
 */
export async function downloadInvoicePDF(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const authUser = req.user;
    const orderIdStr = String(req.params.id);
    let order = null;
    if (mongoose.Types.ObjectId.isValid(orderIdStr)) {
      order = await Order.findById(orderIdStr);
    }
    if (!order) {
      order = await Order.findOne({ orderNumber: orderIdStr });
    }

    if (!order) {
      return next(new AppError('Order not found', 404, 'NOT_FOUND'));
    }

    // Ownership & Role Verification
    const isOwner = authUser?.id === order.userId.toString();
    const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(authUser?.role || '');

    if (!isOwner && !isAdmin) {
      return next(new AppError('Access denied to this invoice', 403, 'FORBIDDEN'));
    }

    const invoice = await getOrCreateInvoiceForOrder(order._id.toString());
    await reconcileInvoiceCancellations(invoice);

    const creditNotes = await CreditNote.find({
      orderId: order._id,
      status: 'ISSUED',
    }).sort({ issuedAt: 1 });

    await ensureInvoiceFonts();
    const pdfDoc = generateInvoicePDFStream(invoice, creditNotes);

    // Buffer the PDF stream completely before sending headers so any generation error
    // returns a clean JSON error instead of a truncated/unreadable PDF blob.
    const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      pdfDoc.on('data', (chunk: Buffer | Uint8Array) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
      pdfDoc.on('error', (err: Error) => reject(err));
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Invoice-${invoice.invoiceNumber}.pdf"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.end(pdfBuffer);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/orders/:id/credit-notes - Get Credit Notes for an Order
 */
export async function getCreditNotesByOrder(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const authUser = req.user;
    const orderIdStr = String(req.params.id);
    let order = null;
    if (mongoose.Types.ObjectId.isValid(orderIdStr)) {
      order = await Order.findById(orderIdStr);
    }
    if (!order) {
      order = await Order.findOne({ orderNumber: orderIdStr });
    }

    if (!order) {
      return next(new AppError('Order not found', 404, 'NOT_FOUND'));
    }

    // Ownership & Role Verification
    const isOwner = authUser?.id === order.userId.toString();
    const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(authUser?.role || '');

    if (!isOwner && !isAdmin) {
      return next(new AppError('Access denied to credit notes', 403, 'FORBIDDEN'));
    }

    const creditNotes = await CreditNote.find({ orderId: order._id }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: creditNotes,
    });
  } catch (error) {
    next(error);
  }
}
