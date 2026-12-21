import mongoose from 'mongoose';
import crypto from 'crypto';
import { Order, IOrder, ICancellationOperation } from '../models/Order';
import { Shipment } from '../models/Shipment';
import { AuditLog } from '../models/AuditLog';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Refund, IRefund } from '../models/Refund';
import { Invoice, IInvoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { AppError } from '../utils/AppError';
import { createInternalRefund, reconcileUnknownRefund, OfflineRefundDetails } from './payment/refundService';
import { InventoryAllocationService } from './inventory/inventoryAllocationService';
import { InventoryTransaction } from '../models/InventoryTransaction';
import { StockReservation, StockReservationStatus } from '../models/StockReservation';
import { Product } from '../models/Product';
import { getStoreSettings } from './storeSettingsService';
import { releaseConfirmedCouponUsage, releaseCouponReservation, isTransactionSupported } from './coupon/couponReservationService';
import { CouponUsage, CouponUsageStatus } from '../models/CouponUsage';
import { restoreLoyaltyPointsForOrder } from './loyalty/loyaltyService';

export type CancellationSource = 'CUSTOMER' | 'ADMIN' | 'SYSTEM';

export interface CancelOrderInput {
  orderId: string;
  actorId?: string;
  actorRole?: string;
  reason?: string;
  source: CancellationSource;
  /**
   * Customer cancellations are blocked once production of a custom-printed item
   * has been confirmed. Admin cancellations keep the previous, more permissive
   * behaviour so operations staff can still resolve exceptional cases.
   */
  enforceCustomPrintLock?: boolean;
  offlineRefundDetails?: OfflineRefundDetails;
}

export interface CancelOrderOutcome {
  order: IOrder;
  refund: IRefund | null;
  refundError: string | null;
  inventoryError: string | null;
}

/** The immutable order-line id is copied into Invoice.itemsSnapshot.invoiceLineId. */
function invoiceLineIdForOrderItem(invoice: IInvoice, orderItemId?: mongoose.Types.ObjectId): string | undefined {
  if (!orderItemId) return undefined;
  return invoice.itemsSnapshot.find((line) => line.invoiceLineId === orderItemId.toString())?.invoiceLineId;
}

export interface CancelOrderItemRequest {
  itemId: string;
  quantity?: number;
}

export interface CancelOrderItemsInput {
  orderId: string;
  items: CancelOrderItemRequest[];
  actorId?: string;
  actorRole?: string;
  reason?: string;
  source: CancellationSource;
  enforceCustomPrintLock?: boolean;
  operationId?: string;
  allowBelowThreshold?: boolean;
  overrideReason?: string;
  offlineRefundDetails?: OfflineRefundDetails;
}

export interface CancelOrderItemsOutcome {
  order: IOrder;
  refund: IRefund | null;
  refundAmount: number;
  refundError: string | null;
  inventoryError: string | null;
  fullyCancelled: boolean;
  operationId: string;
}

const BLOCKED_ORDER_STATUSES = ['SHIPPED', 'DELIVERED', 'CANCELLED', 'EXPIRED'];
const HANDED_OFF_SHIPMENT_STATUSES = ['PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'];

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Cancels an order and, when it was paid, initiates the automatic refund.
 *
 * The order is marked CANCELLED *before* the gateway call. This is deliberate:
 * the cancellation must not be lost when Razorpay is slow, rejects the refund or
 * the network times out. Any refund failure is reported back to the admin panel
 * (and recorded as a refund/audit record) so it can be retried manually.
 */
export async function cancelOrderWithRefund(input: CancelOrderInput): Promise<CancelOrderOutcome> {
  const { orderId, actorId, actorRole, source } = input;
  const reason = (input.reason || '').trim() || (source === 'CUSTOMER' ? 'CUSTOMER_CANCELLED' : `${source}_CANCELLED`);

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found', 404);
  }

  if (BLOCKED_ORDER_STATUSES.includes(order.status)) {
    throw new AppError(`Order in ${order.status} status cannot be cancelled`, 400);
  }

  // An order must not be cancelled while an active (non-cancelled, non-failed) shipment exists.
  const shipment = await Shipment.findOne({
    orderId: order._id,
    status: { $nin: ['CANCELLED', 'FAILED'] as any },
  });
  if (shipment) {
    if (HANDED_OFF_SHIPMENT_STATUSES.includes(shipment.status)) {
      throw new AppError('Order has already been shipped and cannot be cancelled', 400);
    }
    throw new AppError(
      `Order has an active shipment (${shipment.status}). Cancel the shipment first before cancelling the order.`,
      400,
      'ACTIVE_SHIPMENT_EXISTS'
    );
  }

  const now = new Date();
  const fullCancelOpId = `full_cancel_${order._id}`;
  const missingInvoiceObligation =
    order.paymentStatus === 'PAID' &&
    ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.status) &&
    !(await Invoice.exists({ orderId: order._id }));
  const initialPayment =
    order.paymentStatus === 'PAID' ? await Payment.findOne({ orderId: order._id }) : null;
  const initialRemainingRefundable = initialPayment
    ? Math.max(0, initialPayment.amount - (initialPayment.refundedAmount || 0) - (initialPayment.pendingRefundAmount || 0))
    : (order.paymentStatus === 'PAID' ? (order.total || 0) : 0);
  const initialRefundAmount =
    order.paymentStatus === 'PAID'
      ? Math.min(order.total || 0, initialRemainingRefundable)
      : 0;
  const sanitizedOpReason = (reason || '').replace(/\[INVOICE_OBLIGATION_REQUIRED\]/gi, '').trim();
  const auditActorId = actorId ? new mongoose.Types.ObjectId(actorId) : order.userId;
  const initialFullCancelOp: ICancellationOperation = {
    operationId: fullCancelOpId,
    itemIds: order.items.map((it: any) => it._id as mongoose.Types.ObjectId),
    items: order.items.map((it: any) => ({
      itemId: it._id as mongoose.Types.ObjectId,
      productId: it.productId,
      variantId: it.variantId,
      quantity: it.quantity,
      refundAmount: it.lineTotal,
    })),
    refundAmount: initialRefundAmount,
    fullyCancelled: true,
    source,
    reason: missingInvoiceObligation ? `[INVOICE_OBLIGATION_REQUIRED] ${sanitizedOpReason}` : sanitizedOpReason,
    actorId: auditActorId,
    status: 'PENDING',
    inventoryRestored: false,
    creditNoteIssued: false,
    createdAt: now,
    updatedAt: now,
  };

  const updatedItems = order.items.map((it: any) => {
    const itemObj = typeof it?.toObject === 'function' ? it.toObject() : { ...it };
    itemObj.cancelledQuantity = itemObj.quantity;
    itemObj.cancelledAt = itemObj.cancelledAt || now;
    itemObj.cancellationReason = itemObj.cancellationReason || reason;
    itemObj.cancellationSource = itemObj.cancellationSource || source;
    return itemObj;
  });

  // Atomically flip the status and record the initial PENDING cancellation operation so
  // even a crash before createInternalRefund() is recoverable with invoice obligation intact.
  const cancelledOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: { $nin: BLOCKED_ORDER_STATUSES },
    } as any,
    {
      $set: {
        status: 'CANCELLED',
        cancelledAt: now,
        cancellationReason: reason,
        cancellationSource: source,
        partiallyCancelled: false,
        items: updatedItems,
      },
      $push: {
        cancellationOperations: initialFullCancelOp,
      },
    },
    { returnDocument: 'after', lean: false }
  );

  if (!cancelledOrder) {
    throw new AppError('Order status changed and can no longer be cancelled', 409, 'ORDER_NOT_CANCELLABLE');
  }

  let inventoryError: string | null = null;
  try {
    await InventoryAllocationService.restoreCancelledOrderInventory(cancelledOrder._id, {
      reason: `${source === 'CUSTOMER' ? 'Customer' : 'Admin'} Order Cancellation: ${reason}`,
    });
    // N-M16: Release any unconfirmed stock reservations
    await InventoryAllocationService.releaseInventoryReservation(
      cancelledOrder._id,
      `${source === 'CUSTOMER' ? 'Customer' : 'Admin'} Order Cancellation: ${reason}`
    );
  } catch (err) {
    inventoryError = errorMessage(err);
    console.error(`[CANCEL] Inventory restore failed for order ${cancelledOrder._id}:`, err);
  }

  // Restore any loyalty points redeemed on this order (idempotent across paid/unpaid)
  if ((cancelledOrder.loyaltyPointsUsed || 0) > 0) {
    await restoreLoyaltyPointsForOrder(
      cancelledOrder._id,
      `Order cancelled (${source}): ${reason}`
    ).catch((loyaltyErr: unknown) => {
      console.error(`[CANCEL] Failed to restore loyalty points for order ${cancelledOrder._id}:`, loyaltyErr);
    });
  }

  let refund: IRefund | null = null;
  let refundError: string | null = null;
  let hasRemainingPaymentBalance = false;

  if (cancelledOrder.paymentStatus !== 'PAID') {
    await PaymentAttempt.updateMany(
      { orderId: cancelledOrder._id, status: 'PENDING' },
      {
        $set: {
          status: 'FAILED',
          failureCode: 'ORDER_CANCELLED',
          failureReason: `Order cancelled (${source}): ${reason}`,
        },
      }
    ).catch((attemptErr: unknown) => {
      console.error(`[CANCEL] Failed to close pending PaymentAttempts for order ${cancelledOrder._id}:`, attemptErr);
    });
    await releaseCouponReservation(cancelledOrder._id, `${source}_CANCELLED`).catch((releaseErr: unknown) => {
      console.error(JSON.stringify({
        level: 'ERROR',
        event: 'COUPON_RELEASE_FAILURE',
        orderId: cancelledOrder._id.toString(),
        reason: `${source}_CANCELLED`,
        message: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
      }));
    });
  } else {
    try {
      const payment = await Payment.findOne({ orderId: cancelledOrder._id });
      const remainingRefundable = payment
        ? Math.max(0, payment.amount - (payment.refundedAmount || 0) - (payment.pendingRefundAmount || 0))
        : cancelledOrder.total;
      const refundAmount = Math.min(cancelledOrder.total, remainingRefundable);

      if (missingInvoiceObligation) {
        await AuditLog.create({
          actorId: auditActorId,
          actorRole: actorRole || source,
          action: 'INVOICE_OBLIGATION_MISSING_AT_CANCEL',
          entityType: 'ORDER',
          entityId: cancelledOrder._id,
          metadata: { priorStatus: order.status },
        }).catch(() => {});
      }

      if (refundAmount > 0) {
        refund = await createInternalRefund({
          orderId: cancelledOrder._id.toString(),
          operationId: fullCancelOpId,
          amount: refundAmount,
          reason: `${source === 'CUSTOMER' ? 'Customer' : 'Admin'} Order Cancellation: ${reason}`,
          actorId: actorId || cancelledOrder.userId.toString(),
          actorRole: actorRole || source,
          offlineRefundDetails: input.offlineRefundDetails,
          missingInvoiceObligation,
        });
      } else if (payment && (payment.pendingRefundAmount || 0) > 0) {
        refundError = 'A previous refund attempt is still pending and will be reconciled automatically.';
      }

      const latestPayForBalance = refund ? await Payment.findOne({ orderId: cancelledOrder._id }) : payment;
      if (latestPayForBalance) {
        const targetRefundable = Math.min(cancelledOrder.total || 0, latestPayForBalance.amount);
        hasRemainingPaymentBalance = (latestPayForBalance.refundedAmount || 0) < targetRefundable;
      } else if ((cancelledOrder.total || 0) > 0) {
        // Fail closed when Payment record is missing on a PAID order
        hasRemainingPaymentBalance = true;
      }

      if (refund) {
        const paymentAfterRefund = latestPayForBalance;
        const isFullyRefunded =
          refund.status === 'PROCESSED' &&
          Boolean(paymentAfterRefund) &&
          (paymentAfterRefund!.refundedAmount || 0) >= paymentAfterRefund!.amount;

        if (isFullyRefunded) {
          cancelledOrder.paymentStatus = 'REFUNDED';
          await cancelledOrder.save();
        }
      }
    } catch (err) {
      if (cancelledOrder.paymentStatus === 'PAID' && (cancelledOrder.total || 0) > 0) {
        hasRemainingPaymentBalance = true;
      }
      refundError = errorMessage(err);
      console.error(`[CANCEL] Automatic refund failed for order ${cancelledOrder._id}:`, err);

      try {
        refund = await Refund.findOne({ orderId: cancelledOrder._id }).sort({ createdAt: -1 });
      } catch (lookupErr) {
        console.error(`[CANCEL] Failed to load refund record for order ${cancelledOrder._id}:`, lookupErr);
      }

      try {
        await AuditLog.create({
          actorId: auditActorId,
          actorRole: actorRole || source,
          action: 'ORDER_CANCEL_REFUND_FAILED',
          entityType: 'ORDER',
          entityId: cancelledOrder._id,
          metadata: {
            reason,
            error: refundError,
            refundId: refund?._id,
            refundStatus: refund?.status,
          },
        });
      } catch (auditErr) {
        console.error(`[CANCEL] Failed to write refund failure audit log for order ${cancelledOrder._id}:`, auditErr);
      }
    }

    // H5: Release CONFIRMED (or any leftover RESERVED) coupon usage when a PAID order is fully cancelled
    await releaseConfirmedCouponUsage(cancelledOrder._id, `${source}_PAID_CANCELLED`).catch((releaseErr: unknown) => {
      console.error(JSON.stringify({
        level: 'ERROR',
        event: 'COUPON_CONFIRMED_RELEASE_FAILURE',
        orderId: cancelledOrder._id.toString(),
        reason: `${source}_PAID_CANCELLED`,
        message: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
      }));
    });
    await releaseCouponReservation(cancelledOrder._id, `${source}_PAID_CANCELLED`).catch((releaseErr: unknown) => {
      console.error(JSON.stringify({
        level: 'ERROR',
        event: 'COUPON_RELEASE_FAILURE',
        orderId: cancelledOrder._id.toString(),
        reason: `${source}_PAID_CANCELLED`,
        message: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
      }));
    });
  }

  // Preserve historical invoice integrity: never mutate subtotal, discount, or total.
  // Generate a formal Credit Note if an invoice was already issued and refund is PROCESSED.
  const creditNoteCreated = await issueFullCancelCreditNote(cancelledOrder, refund, reason);

  // Update the durable cancellationOperations entry recorded at status flip
  try {
    const refundIsSettled = Boolean(
      cancelledOrder.paymentStatus !== 'PAID' ||
      (refund?.status === 'PROCESSED' && !hasRemainingPaymentBalance)
    );
    const isOpComplete = !inventoryError && refundIsSettled;
    const opStatus: 'COMPLETED' | 'PENDING' | 'FAILED' = isOpComplete ? 'COMPLETED' : 'PENDING';

    const opUpdateSet: Record<string, any> = {
      'cancellationOperations.$.refundAmount': refund ? refund.amount : initialRefundAmount,
      'cancellationOperations.$.status': opStatus,
      'cancellationOperations.$.updatedAt': new Date(),
    };
    if (refund?._id) {
      opUpdateSet['cancellationOperations.$.refundId'] = refund._id;
    }
    if (!inventoryError) {
      opUpdateSet['cancellationOperations.$.inventoryRestored'] = true;
    }
    if (creditNoteCreated) {
      opUpdateSet['cancellationOperations.$.creditNoteIssued'] = true;
    }

    await Order.updateOne(
      {
        _id: cancelledOrder._id,
        cancellationOperations: {
          $elemMatch: { operationId: fullCancelOpId, status: { $ne: 'COMPLETED' } },
        },
      },
      { $set: opUpdateSet }
    );
  } catch (opRecordErr) {
    console.error(`[CANCEL] Failed to record full cancellation operation for order ${cancelledOrder._id}:`, opRecordErr);
  }

  try {
    await AuditLog.create({
      actorId: auditActorId,
      actorRole: actorRole || source,
      action: source === 'ADMIN' ? 'ADMIN_ORDER_CANCELLED' : 'ORDER_CANCELLED',
      entityType: 'ORDER',
      entityId: cancelledOrder._id,
      metadata: {
        reason,
        source,
        refundId: refund?._id,
        refundStatus: refund?.status,
        refundError,
        inventoryError,
      },
    });
  } catch (auditErr) {
    console.error(`[CANCEL] Failed to write cancellation audit log for order ${cancelledOrder._id}:`, auditErr);
  }

  // Dispatch customer cancellation & refund notifications (fail-safe)
  try {
    const User = mongoose.model('User');
    const customer = await User.findById(cancelledOrder.userId).select('name email phone');
    if (customer && (customer.email || customer.phone)) {
      const { notificationService } = require('./notifications/notificationService');
      const notifPromises: Promise<unknown>[] = [
        notificationService.notify({
          eventType: 'ORDER_CANCELLED',
          entityType: 'ORDER',
          entityId: cancelledOrder._id,
          recipientEmail: customer.email || undefined,
          recipientPhone: customer.phone || undefined,
          idempotencyKey: `ORDER_CANCELLED:${cancelledOrder._id}`,
          data: {
            customerName: customer.name || 'Customer',
            orderNumber: cancelledOrder.orderNumber,
            total: cancelledOrder.total,
            isRefundPending: refund ? refund.status !== 'PROCESSED' : false,
            userId: cancelledOrder.userId,
          },
        }),
      ];

      if (refund && refund.status === 'PROCESSED') {
        notifPromises.push(
          notificationService.notify({
            eventType: 'REFUND_PROCESSED',
            entityType: 'ORDER',
            entityId: cancelledOrder._id,
            recipientEmail: customer.email || undefined,
            recipientPhone: customer.phone || undefined,
            idempotencyKey: `REFUND_PROCESSED:${refund._id || cancelledOrder._id}`,
            data: {
              customerName: customer.name || 'Customer',
              orderNumber: cancelledOrder.orderNumber,
              amount: refund.amount,
              refundId: refund._id?.toString(),
              userId: cancelledOrder.userId,
            },
          })
        );
      }

      await Promise.allSettled(notifPromises);
    }
  } catch (notifErr) {
    console.warn('[CANCEL] Failed to dispatch cancellation notification:', notifErr);
  }

  return { order: cancelledOrder, refund, refundError, inventoryError };
}

/**
 * Shared helper to issue a Credit Note for a full order cancellation (normal cancel or RTO).
 */
async function issueFullCancelCreditNote(
  order: IOrder,
  refund: IRefund | null,
  reason: string
): Promise<boolean> {
  try {
    const existingInvoice = await Invoice.findOne({ orderId: order._id });
    if (!existingInvoice) return false;

    existingInvoice.status = InvoiceStatus.REFUNDED;
    for (const snap of existingInvoice.itemsSnapshot) {
      snap.cancelledQuantity = snap.quantity;
    }
    await existingInvoice.save();

    const fullCancelOpId = `full_cancel_${order._id}`;
    const existingCn = await CreditNote.findOne({ operationId: fullCancelOpId });
    const canIssueCreditNote = refund?.status === 'PROCESSED' || (order.paymentStatus !== 'PAID' && !refund);
    if (!existingCn && canIssueCreditNote) {
      const { createIdempotentCreditNoteFromInvoice } = await import('./gst/creditNoteService');
      const refundAmt = refund ? refund.amount : (order.total || 0);
      const previous = await CreditNote.find({ invoiceId: existingInvoice._id, status: 'ISSUED' });
      const remainingItems = existingInvoice.itemsSnapshot.map((is) => {
        const prior = previous.reduce((acc, note) => {
          for (const item of note.items || []) {
            if (item.invoiceLineId === is.invoiceLineId) {
              acc.quantity += item.quantity || 0;
              acc.refundAmount += Math.round((item.refundAmount || 0) * 100);
            }
          }
          return acc;
        }, { quantity: 0, refundAmount: 0 });
        const originalSupplyPaise = Math.round((is.supplyValue ?? is.lineTotal) * 100);
        return { is, remainingQuantity: Math.max(0, is.quantity - prior.quantity), remainingRefund: Math.max(0, originalSupplyPaise - prior.refundAmount) / 100 };
      }).filter(({ remainingQuantity, remainingRefund }) => remainingQuantity > 0 || remainingRefund > 0);
      await createIdempotentCreditNoteFromInvoice({
        invoice: existingInvoice,
        orderId: order._id,
        orderNumber: order.orderNumber,
        userId: order.userId,
        operationId: fullCancelOpId,
        refundId: refund?._id,
        items: remainingItems.map(({ is, remainingQuantity, remainingRefund }) => ({
          invoiceLineId: is.invoiceLineId,
          productId: is.productId,
          productName: is.productName,
          productImage: is.productImage,
          sku: is.sku,
          selectedSize: is.selectedSize,
          selectedColor: is.selectedColor,
          quantity: remainingQuantity,
          unitPrice: is.unitPrice,
          lineTotal: is.lineTotal,
          refundAmount: remainingRefund,
        })),
        subtotalRefunded: remainingItems.reduce((sum, { is, remainingQuantity }) => sum + ((is.lineTotal / Math.max(1, is.quantity)) * remainingQuantity), 0),
        discountAdjusted: 0,
        totalRefundAmount: refundAmt,
        reason,
      });
      return true;
    }
  } catch (invErr) {
    console.error(`[CANCEL] Invoice credit note handling failed for order ${order._id}:`, invErr);
  }
  return false;
}

/**
 * Settles an RTO / courier-cancelled order that has already been transitioned to CANCELLED.
 * Idempotent via full_cancel_<orderId> in order.cancellationOperations so concurrent webhook
 * and refreshTracking calls settle at most once and crashed runs are retried by reconcilePendingCancellationOperations.
 */
export async function settleRtoCancellation(
  order: IOrder,
  options: {
    source?: CancellationSource;
    reason?: string;
    actorId?: string;
    actorRole?: string;
  } = {}
): Promise<CancelOrderOutcome> {
  const source: CancellationSource = options.source || 'SYSTEM';
  const reason = (options.reason || 'Courier RTO (Return to Origin)').trim();
  const fullCancelOpId = `full_cancel_${order._id}`;
  const now = new Date();
  const auditActorId = options.actorId ? new mongoose.Types.ObjectId(options.actorId) : order.userId;

  // Idempotency: check if settlement operation already exists, and atomically claim PENDING slot
  const alreadyClaimed = await Order.findOne({
    _id: order._id,
    'cancellationOperations.operationId': fullCancelOpId,
  }).lean();
  if (alreadyClaimed) {
    return { order, refund: null, refundError: null, inventoryError: null };
  }

  const pendingOp: ICancellationOperation = {
    operationId: fullCancelOpId,
    itemIds: order.items.map((it: any) => it._id as mongoose.Types.ObjectId),
    items: order.items.map((it: any) => ({
      itemId: it._id as mongoose.Types.ObjectId,
      productId: it.productId,
      variantId: it.variantId,
      quantity: it.quantity,
      refundAmount: it.lineTotal,
    })),
    refundAmount: order.total || 0,
    fullyCancelled: true,
    source,
    reason,
    actorId: auditActorId,
    status: 'PENDING',
    inventoryRestored: false,
    creditNoteIssued: false,
    createdAt: now,
    updatedAt: now,
  };

  const claimRes = await Order.updateOne(
    { _id: order._id, 'cancellationOperations.operationId': { $ne: fullCancelOpId } },
    { $push: { cancellationOperations: pendingOp } }
  );
  if (claimRes.modifiedCount === 0) {
    return { order, refund: null, refundError: null, inventoryError: null };
  }

  // 1. Inventory restoration + reservation release
  let inventoryError: string | null = null;
  try {
    await InventoryAllocationService.restoreCancelledOrderInventory(order._id, {
      reason: `RTO Order Cancellation: ${reason}`,
    });
    await InventoryAllocationService.releaseInventoryReservation(
      order._id,
      `RTO Order Cancellation: ${reason}`
    );
  } catch (err) {
    inventoryError = errorMessage(err);
    console.error(`[RTO_SETTLEMENT] Inventory restore failed for order ${order._id}:`, err);
  }

  // 2. Restore redeemed loyalty points (idempotent)
  if ((order.loyaltyPointsUsed || 0) > 0) {
    await restoreLoyaltyPointsForOrder(
      order._id,
      `Order RTO cancelled (${source}): ${reason}`
    ).catch((loyaltyErr: unknown) => {
      console.error(`[RTO_SETTLEMENT] Failed to restore loyalty points for order ${order._id}:`, loyaltyErr);
    });
  }

  // 3. Release coupon (confirmed usage if PAID, or unconfirmed reservation otherwise)
  if (order.paymentStatus === 'PAID') {
    await releaseConfirmedCouponUsage(order._id, `${source}_RTO_CANCELLED`).catch((couponErr: unknown) => {
      console.error(`[RTO_SETTLEMENT] Failed to release confirmed coupon for order ${order._id}:`, couponErr);
    });
  }
  await releaseCouponReservation(order._id, `${source}_RTO_CANCELLED`).catch(() => {});

  // 4. Refund (only when PAID with CAPTURED payment & real razorpayPaymentId) + Credit Note
  let refund: IRefund | null = null;
  let refundError: string | null = null;
  let creditNoteCreated = false;
  let refundSkippedUnpaid = false;
  let refundSkippedNoCapture = false;
  let refundAlreadySettledElsewhere = false;

  if (order.paymentStatus !== 'PAID') {
    refundSkippedUnpaid = true;
    console.warn(`[RTO_SETTLEMENT] Skipping refund and credit note for unpaid order ${order.orderNumber}: order.paymentStatus=${order.paymentStatus}`);
  } else {
    const payment = await Payment.findOne({ orderId: order._id });
    const attempt = payment
      ? await PaymentAttempt.findOne({ paymentId: payment._id, status: 'CAPTURED' })
      : null;

    if (!payment || payment.status !== 'CAPTURED' || !attempt?.razorpayPaymentId) {
      refundSkippedNoCapture = true;
      console.warn(
        `[RTO_SETTLEMENT] Skipping refund and credit note for PAID order ${order.orderNumber} (no CAPTURED payment/razorpayPaymentId): paymentStatus=${payment?.status || 'NONE'}, hasRazorpayPaymentId=${Boolean(attempt?.razorpayPaymentId)}`
      );
    } else {
      try {
        const remainingRefundable = Math.max(
          0,
          payment.amount - (payment.refundedAmount || 0) - (payment.pendingRefundAmount || 0)
        );
        const refundAmount = Math.min(order.total, remainingRefundable);

        if (refundAmount > 0) {
          refund = await createInternalRefund({
            orderId: order._id.toString(),
            operationId: fullCancelOpId,
            amount: refundAmount,
            reason: `RTO Order Cancellation: ${reason}`,
            actorId: options.actorId || order.userId.toString(),
            actorRole: options.actorRole || source,
          });
        } else if ((payment.pendingRefundAmount || 0) > 0) {
          refundError = 'A previous refund attempt is still pending and will be reconciled automatically.';
        } else {
          // Payment was already fully refunded elsewhere (remainingRefundable === 0 and no pending refund)
          refundAlreadySettledElsewhere = true;
        }

        if (refund) {
          const paymentAfterRefund = await Payment.findOne({ orderId: order._id });
          const isFullyRefunded =
            refund.status === 'PROCESSED' &&
            Boolean(paymentAfterRefund) &&
            (paymentAfterRefund!.refundedAmount || 0) >= paymentAfterRefund!.amount;

          if (isFullyRefunded) {
            order.paymentStatus = 'REFUNDED';
            await order.save();
          }
        }
      } catch (err) {
        refundError = errorMessage(err);
        console.error(`[RTO_SETTLEMENT] Automatic refund failed for order ${order._id}:`, err);
        try {
          refund = await Refund.findOne({ orderId: order._id }).sort({ createdAt: -1 });
        } catch {}
      }

      creditNoteCreated = await issueFullCancelCreditNote(order, refund, reason);
    }
  }

  // 5. Update cancellationOperations entry status
  const refundIsSettled = Boolean(
    refundSkippedUnpaid || refundAlreadySettledElsewhere || refund?.status === 'PROCESSED'
  );
  const opStatus: 'COMPLETED' | 'PENDING' | 'FAILED' = refundSkippedNoCapture
    ? 'FAILED'
    : !inventoryError && refundIsSettled
      ? 'COMPLETED'
      : 'PENDING';
  await Order.updateOne(
    { _id: order._id, 'cancellationOperations.operationId': fullCancelOpId },
    {
      $set: {
        'cancellationOperations.$.refundAmount': refund ? refund.amount : (order.total || 0),
        'cancellationOperations.$.refundId': refund?._id,
        'cancellationOperations.$.status': opStatus,
        'cancellationOperations.$.inventoryRestored': !inventoryError,
        'cancellationOperations.$.creditNoteIssued': creditNoteCreated,
        'cancellationOperations.$.updatedAt': new Date(),
      },
    }
  ).catch((opErr: unknown) => {
    console.error(`[RTO_SETTLEMENT] Failed to update cancellation operation for order ${order._id}:`, opErr);
  });

  // 6. AuditLog
  try {
    await AuditLog.create({
      actorId: auditActorId,
      actorRole: options.actorRole || source,
      action: 'ORDER_CANCELLED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: {
        reason,
        source,
        rtoSettlement: true,
        refundId: refund?._id,
        refundStatus: refund?.status,
        refundSkippedUnpaid,
        refundSkippedNoCapture,
        refundAlreadySettledElsewhere,
        refundError,
        inventoryError,
      },
    });
  } catch (auditErr) {
    console.error(`[RTO_SETTLEMENT] Failed to write audit log for order ${order._id}:`, auditErr);
  }

  // 7. Notifications (reuse ORDER_CANCELLED + REFUND_PROCESSED)
  try {
    const User = mongoose.model('User');
    const customer = await User.findById(order.userId).select('name email phone');
    if (customer && (customer.email || customer.phone)) {
      const { notificationService } = require('./notifications/notificationService');
      const notifPromises: Promise<unknown>[] = [
        notificationService.notify({
          eventType: 'ORDER_CANCELLED',
          entityType: 'ORDER',
          entityId: order._id,
          recipientEmail: customer.email || undefined,
          recipientPhone: customer.phone || undefined,
          idempotencyKey: `ORDER_CANCELLED:${order._id}`,
          data: {
            customerName: customer.name || 'Customer',
            orderNumber: order.orderNumber,
            total: order.total,
            reason,
            isRefundPending: Boolean(refundSkippedNoCapture || (refund && refund.status !== 'PROCESSED')),
            ...(refundSkippedNoCapture
              ? { refundPendingReason: 'Refund requires manual review (no captured payment found)' }
              : {}),
            userId: order.userId,
          },
        }),
      ];

      if (refund && refund.status === 'PROCESSED') {
        notifPromises.push(
          notificationService.notify({
            eventType: 'REFUND_PROCESSED',
            entityType: 'ORDER',
            entityId: order._id,
            recipientEmail: customer.email || undefined,
            recipientPhone: customer.phone || undefined,
            idempotencyKey: `REFUND_PROCESSED:${refund._id || order._id}`,
            data: {
              customerName: customer.name || 'Customer',
              orderNumber: order.orderNumber,
              amount: refund.amount,
              refundId: refund._id?.toString(),
              userId: order.userId,
            },
          })
        );
      }

      await Promise.allSettled(notifPromises);
    }
  } catch (notifErr) {
    console.warn('[RTO_SETTLEMENT] Failed to dispatch cancellation notification:', notifErr);
  }

  return { order, refund, refundError, inventoryError };
}

/**
 * Cancels specific items (and quantities) within an order.
 * - Restores inventory only for the cancelled quantities.
 * - Computes prorated item refunds using invariant initial values and integer paise math.
 * - Preserves historical invoices as immutable financial records and generates CreditNotes.
 * - If all items in the order become cancelled, automatically transitions order to CANCELLED.
 */
export async function cancelOrderItemsWithRefund(input: CancelOrderItemsInput): Promise<CancelOrderItemsOutcome> {
  const { orderId, items, actorId, actorRole, source } = input;
  const reason = (input.reason || '').trim() || (source === 'CUSTOMER' ? 'CUSTOMER_PARTIAL_CANCELLED' : `${source}_PARTIAL_CANCELLED`);

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('At least one item must be specified for cancellation', 400);
  }

  for (const reqItem of items) {
    if (!reqItem || !reqItem.itemId || !mongoose.Types.ObjectId.isValid(String(reqItem.itemId))) {
      throw new AppError('Each item must have a valid itemId', 400);
    }
    if (reqItem.quantity !== undefined && reqItem.quantity !== null) {
      if (typeof reqItem.quantity !== 'number' || !Number.isInteger(reqItem.quantity) || reqItem.quantity <= 0) {
        throw new AppError('Cancellation quantity must be a positive integer', 400);
      }
    }
  }

  const opId = (input.operationId || '').trim() || new mongoose.Types.ObjectId().toString();

  // Retry loop for optimistic concurrency control on cancellationVersion
  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    attempts++;

    const order = await Order.findById(orderId);
    if (!order) {
      throw new AppError('Order not found', 404);
    }

    if (BLOCKED_ORDER_STATUSES.includes(order.status)) {
      throw new AppError(`Order in ${order.status} status cannot be cancelled`, 400);
    }

    const shipment = await Shipment.findOne({
      orderId: order._id,
      status: { $nin: ['CANCELLED', 'FAILED'] as any },
    });
    if (shipment) {
      if (HANDED_OFF_SHIPMENT_STATUSES.includes(shipment.status)) {
        throw new AppError('Order has already been shipped and cannot be cancelled', 400);
      }
      throw new AppError(
        `Order has an active shipment (${shipment.status}). Cancel the shipment first before cancelling the order.`,
        400,
        'ACTIVE_SHIPMENT_EXISTS'
      );
    }

    // Check for idempotent replay
    const existingOp = (order.cancellationOperations || []).find((op) => op.operationId === opId);
    if (existingOp) {
      let existingRefund: IRefund | null = null;
      let replayRefundError: string | null = null;
      let replayInventoryError: string | null = null;

      // Reconcile/verify inventory restock on replay if needed
      if (existingOp.items && existingOp.items.length > 0) {
        try {
          const itemsToRestore = existingOp.items.map((opItem) => {
            const ordItem = order.items.find((it) => it._id && it._id.toString() === opItem.itemId.toString());
            return {
              orderItemId: opItem.itemId,
              productId: opItem.productId || ordItem?.productId,
              variantId: opItem.variantId || ordItem?.variantId,
              quantity: opItem.quantity,
            };
          }).filter((it) => it.productId && it.variantId);

          if (itemsToRestore.length > 0) {
            await InventoryAllocationService.restoreCancelledItemQuantities(order._id, itemsToRestore as any, {
              operationId: existingOp.operationId,
              reason: `Replay Item Cancellation: ${existingOp.reason || ''}`,
            });
            await Order.updateOne(
              { _id: order._id, 'cancellationOperations.operationId': existingOp.operationId },
              { $set: { 'cancellationOperations.$.inventoryRestored': true } }
            );
          }
        } catch (invErr) {
          replayInventoryError = errorMessage(invErr);
          console.error(`[CANCEL-ITEMS-REPLAY] Inventory replay error for order ${order._id}:`, invErr);
        }
      }

      // Reconcile/verify refund on replay
      if (existingOp.refundId) {
        existingRefund = await Refund.findById(existingOp.refundId);
      }
      if (!existingRefund) {
        const opHash = crypto.createHash('sha256').update(`${order._id}_${existingOp.operationId}`).digest('hex').slice(0, 24);
        existingRefund = await Refund.findOne({
          orderId: order._id,
          $or: [
            { gatewayIdempotencyKey: `rfnd_op_${opHash}` },
            { idempotencyKey: new RegExp(`^rfnd_op_${opHash}`) },
          ],
        });
      }

      if (existingRefund && existingRefund.status === 'UNKNOWN') {
        try {
          existingRefund = await reconcileUnknownRefund(existingRefund._id.toString());
        } catch (recErr) {
          replayRefundError = errorMessage(recErr);
        }
      }

      if ((!existingRefund || existingRefund.status === 'FAILED') && order.paymentStatus === 'PAID' && existingOp.refundAmount > 0) {
        try {
          existingRefund = await createInternalRefund({
            orderId: order._id.toString(),
            operationId: existingOp.operationId,
            amount: existingOp.refundAmount,
            reason: `${source === 'CUSTOMER' ? 'Customer' : 'Admin'} Item Cancellation: ${existingOp.reason || reason}`,
            actorId: actorId || order.userId.toString(),
            actorRole: actorRole || source,
          });

          if (existingRefund) {
            await Order.updateOne(
              { _id: order._id, 'cancellationOperations.operationId': existingOp.operationId },
              { $set: { 'cancellationOperations.$.refundId': existingRefund._id } }
            );
          }
        } catch (rErr) {
          replayRefundError = errorMessage(rErr);
          console.error(`[CANCEL-ITEMS-REPLAY] Refund replay error for order ${order._id}:`, rErr);
        }
      }

      // Reconcile credit note if invoice exists
      try {
        const existingInvoice = await Invoice.findOne({ orderId: order._id });
        if (existingInvoice) {
          const existingCn = await CreditNote.findOne({ operationId: existingOp.operationId });
          const canIssueCreditNote = existingRefund?.status === 'PROCESSED' || (order.paymentStatus !== 'PAID' && !existingRefund);
          if (!existingCn && existingOp.items && existingOp.items.length > 0 && canIssueCreditNote) {
            const { createIdempotentCreditNoteFromInvoice } = await import('./gst/creditNoteService');
            await createIdempotentCreditNoteFromInvoice({
              invoice: existingInvoice,
              orderId: order._id,
              orderNumber: order.orderNumber,
              userId: order.userId,
              operationId: existingOp.operationId,
              refundId: existingRefund?._id,
              items: existingOp.items.map((opItem) => {
                const it = order.items.find((i) => i._id && i._id.toString() === opItem.itemId.toString());
                return {
                  invoiceLineId: invoiceLineIdForOrderItem(existingInvoice, opItem.itemId),
                  productId: (opItem.productId || it?.productId) as mongoose.Types.ObjectId,
                  productName: it?.productName || 'Product',
                  productImage: it?.productImage,
                  selectedSize: it?.selectedSize || '',
                  selectedColor: it?.selectedColor || '',
                  quantity: opItem.quantity,
                  unitPrice: it ? Math.round((it.lineTotal / (it.quantity || 1)) * 100) / 100 : 0,
                  lineTotal: it ? Math.round(((it.lineTotal / (it.quantity || 1)) * opItem.quantity) * 100) / 100 : 0,
                  refundAmount: opItem.refundAmount,
                };
              }),
              subtotalRefunded: existingOp.refundAmount,
              discountAdjusted: 0,
              totalRefundAmount: existingOp.refundAmount,
              reason: existingOp.reason,
            });
            await Order.updateOne(
              { _id: order._id, 'cancellationOperations.operationId': existingOp.operationId },
              {
                $set: {
                  'cancellationOperations.$.creditNoteIssued': true,
                  'cancellationOperations.$.status': 'COMPLETED',
                  'cancellationOperations.$.updatedAt': new Date(),
                }
              }
            );
          }
        }
      } catch (cnErr) {
        console.error(`[CANCEL-ITEMS-REPLAY] Credit note replay error for order ${order._id}:`, cnErr);
      }

      return {
        order,
        refund: existingRefund,
        refundAmount: existingOp.refundAmount,
        refundError: replayRefundError,
        inventoryError: replayInventoryError,
        fullyCancelled: existingOp.fullyCancelled,
        operationId: existingOp.operationId,
      };
    }

    // Validate requested items
    // Aggregate requests by itemId
    const requestMap = new Map<string, number>();
    for (const reqItem of items) {
      const idStr = String(reqItem.itemId);
      const prev = requestMap.get(idStr) || 0;
      requestMap.set(idStr, prev + (reqItem.quantity && reqItem.quantity > 0 ? reqItem.quantity : 0));
    }

    // Use invariant initial values to prevent decaying discount ratio over sequential cancellations
    const initialSubtotal = order.initialSubtotal !== undefined && order.initialSubtotal > 0
      ? order.initialSubtotal
      : order.items.reduce((s, it) => s + (it.lineTotal || 0), 0);
    const initialDiscount = order.initialDiscount !== undefined
      ? order.initialDiscount
      : (order.discount || 0);
    const initialTotal = order.initialTotal !== undefined
      ? order.initialTotal
      : order.total;

    const initialSubtotalPaise = Math.round(initialSubtotal * 100);
    const initialDiscountPaise = Math.round(initialDiscount * 100);

    interface LineCancellationPlan {
      itemIndex: number;
      itemId: mongoose.Types.ObjectId;
      productId: mongoose.Types.ObjectId;
      variantId: mongoose.Types.ObjectId;
      cancelQuantity: number;
      refundAmount: number;
      subtotalAmount: number;
      discountAmount: number;
    }

    const cancellationPlans: LineCancellationPlan[] = [];
    const updatedItems = order.items.map((it: any) =>
      typeof it?.toObject === 'function' ? it.toObject() : { ...it }
    );

    for (const [idStr, requestedQty] of requestMap.entries()) {
      const idx = updatedItems.findIndex((it) => it._id && it._id.toString() === idStr);
      if (idx === -1) {
        throw new AppError(`Order item not found: ${idStr}`, 400);
      }

      const item = updatedItems[idx];
      const currentlyCancelled = item.cancelledQuantity || 0;
      const remainingUncancelled = Math.max(0, item.quantity - currentlyCancelled);

      if (remainingUncancelled <= 0) {
        throw new AppError(`Item "${item.productName}" is already cancelled`, 400);
      }

      if (requestedQty > remainingUncancelled) {
        throw new AppError(
          `Cannot cancel ${requestedQty} units of "${item.productName}". Only ${remainingUncancelled} uncancelled unit(s) remain.`,
          400
        );
      }

      const cancelQty = requestedQty > 0 ? requestedQty : remainingUncancelled;
      if (cancelQty <= 0) {
        throw new AppError(`Invalid cancellation quantity for item "${item.productName}"`, 400);
      }

      const itemTotalQty = item.quantity || 1;
      const lineTotalPaise = Math.round((item.lineTotal || 0) * 100);
      const initialLoyaltyPoints = order.initialLoyaltyPointsUsed !== undefined
        ? order.initialLoyaltyPointsUsed
        : (order.loyaltyPointsUsed || 0);
      const initialLoyaltyPaise = Math.round(initialLoyaltyPoints * 100);

      // Proportional coupon discount and loyalty points allocated to this line (in paise)
      const lineDiscountPaise = initialSubtotalPaise > 0
        ? Math.round((lineTotalPaise * initialDiscountPaise) / initialSubtotalPaise)
        : 0;
      const lineLoyaltyPaise = initialSubtotalPaise > 0
        ? Math.round((lineTotalPaise * initialLoyaltyPaise) / initialSubtotalPaise)
        : 0;

      // Net cash payable amount for this entire line (in paise)
      const netLinePayablePaise = Math.max(0, lineTotalPaise - lineDiscountPaise - lineLoyaltyPaise);

      // Base unit refund in integer paise (floored)
      const unitRefundPaise = Math.floor(netLinePayablePaise / itemTotalQty);

      // Remainder paise for this line
      const lineRemainderPaise = netLinePayablePaise - (unitRefundPaise * itemTotalQty);

      // Does this cancellation cancel all remaining units of this line?
      const isFinalUnitsForLine = (currentlyCancelled + cancelQty) >= itemTotalQty;

      // Assign the remaining paise to the final units so line totals are exact
      const thisLineRefundPaise = (unitRefundPaise * cancelQty) + (isFinalUnitsForLine ? lineRemainderPaise : 0);
      const lineRefund = thisLineRefundPaise / 100;

      const subtotalRefundPaise = Math.round((lineTotalPaise / itemTotalQty) * cancelQty);
      const discountRefundPaise = Math.max(0, subtotalRefundPaise - thisLineRefundPaise);

      cancellationPlans.push({
        itemIndex: idx,
        itemId: item._id,
        productId: item.productId,
        variantId: item.variantId,
        cancelQuantity: cancelQty,
        refundAmount: lineRefund,
        subtotalAmount: subtotalRefundPaise / 100,
        discountAmount: discountRefundPaise / 100,
      });

      // Update in-memory item snapshot
      item.cancelledQuantity = currentlyCancelled + cancelQty;
      item.cancelledAt = new Date();
      item.cancellationReason = reason;
      item.cancellationSource = source;
      item.cancelledValue = (item.cancelledValue || 0) + lineRefund;
    }

    // Check if every item in the entire order is now cancelled
    const fullyCancelled = updatedItems.every(
      (it) => (it.cancelledQuantity || 0) >= it.quantity
    );

    // Option C Free Delivery Threshold Safeguard:
    // 1. If fully cancelled, full cancellation is always permitted.
    // 2. System-initiated cancellations (automated expiry, stockouts) are exempt.
    // 3. Customer cancellations can NEVER override the threshold rule.
    // 4. Admin cancellations require explicit `allowBelowThreshold === true` with a validated `overrideReason`.
    let adminThresholdOverridden = false;
    let thresholdAuditDetails: {
      threshold: number;
      remainingSubtotal: number;
      remainingEligible: number;
      overrideReason: string;
    } | null = null;

    if (!fullyCancelled && source !== 'SYSTEM') {
      // Determine if order qualified for free shipping based on immutable checkout snapshot, falling back gracefully
      const initialShipping = typeof order.initialShipping === 'number'
        ? order.initialShipping
        : (order.shipping || 0);

      const qualifiedForFreeShipping = typeof order.qualifiedForFreeShipping === 'boolean'
        ? order.qualifiedForFreeShipping
        : (initialShipping === 0);

      // If customer paid for shipping at checkout, order is exempt from free-shipping threshold clawback
      if (qualifiedForFreeShipping) {
        // Resolve free shipping threshold from immutable snapshot first, falling back to current store settings for historical orders
        let threshold = typeof order.freeShippingThresholdSnapshot === 'number' && Number.isFinite(order.freeShippingThresholdSnapshot) && order.freeShippingThresholdSnapshot > 0
          ? order.freeShippingThresholdSnapshot
          : 0;

        if (threshold <= 0) {
          const storeSettings = await getStoreSettings();
          threshold = Number(storeSettings.freeShippingThreshold) || 0;
        }

        if (threshold > 0) {
          const thresholdPaise = Math.round(threshold * 100);
          const eligibleInitialPaise = Math.max(0, initialSubtotalPaise - initialDiscountPaise);

          // Only orders that originally met or exceeded the threshold qualify for this safeguard check
          const qualifiedViaThreshold = order.freeShippingReason
            ? order.freeShippingReason === 'THRESHOLD'
            : eligibleInitialPaise >= thresholdPaise;

          if (qualifiedViaThreshold) {
            let remainingSubtotalPaise = 0;
            const remainingProductIds: mongoose.Types.ObjectId[] = [];

            for (const it of updatedItems) {
              const activeQty = Math.max(0, it.quantity - (it.cancelledQuantity || 0));
              if (activeQty > 0) {
                const unitPaise = Math.round(((it.lineTotal || 0) / (it.quantity || 1)) * 100);
                remainingSubtotalPaise += activeQty * unitPaise;
                if (it.productId) {
                  remainingProductIds.push(it.productId);
                }
              }
            }

            // Integer paise discount allocation to projected remaining merchandise
            const remainingDiscountPaise = initialSubtotalPaise > 0
              ? Math.round((remainingSubtotalPaise * initialDiscountPaise) / initialSubtotalPaise)
              : 0;
            const remainingEligiblePaise = Math.max(0, remainingSubtotalPaise - remainingDiscountPaise);

            // Equality at threshold (remainingEligiblePaise >= thresholdPaise) ships free and is allowed!
            if (remainingEligiblePaise < thresholdPaise) {
              // Check if any of the remaining items has standalone freeDelivery: true
              const freeDeliveryProducts = remainingProductIds.length > 0
                ? await Product.find({ _id: { $in: remainingProductIds }, freeDelivery: true }).select('_id')
                : [];

              if (freeDeliveryProducts.length === 0) {
                const remainingSubtotal = remainingSubtotalPaise / 100;
                const remainingEligible = remainingEligiblePaise / 100;

                const isExplicitAdminOverride = source === 'ADMIN' && input.allowBelowThreshold === true;

                if (isExplicitAdminOverride) {
                  const overrideReason = (input.overrideReason || input.reason || '').trim();
                  if (!overrideReason) {
                    throw new AppError('An override reason is required for admin below-threshold cancellations', 400);
                  }
                  adminThresholdOverridden = true;
                  thresholdAuditDetails = {
                    threshold,
                    remainingSubtotal,
                    remainingEligible,
                    overrideReason,
                  };
                } else {
                  throw new AppError(
                    `Partial cancellation is not permitted because the remaining order value (₹${Math.round(remainingEligible).toLocaleString('en-IN')}) falls below the free delivery threshold of ₹${threshold.toLocaleString('en-IN')}. Please cancel the entire order instead.`,
                    400,
                    'PARTIAL_CANCELLATION_BELOW_THRESHOLD'
                  );
                }
              }
            }
          }
        }
      }
    }
    let calculatedRefundAmount = cancellationPlans.reduce((sum, p) => sum + p.refundAmount, 0);

    // If fully cancelled, refund whatever remains of the paid order (including shipping).
    // Only settled or in-flight (non-FAILED, non-CANCELLED) refunds reduce the remaining balance.
    const settledOrInFlightRefunds = await Refund.find({
      orderId: order._id,
      status: { $in: ['PROCESSED', 'PENDING', 'PROCESSING', 'UNKNOWN'] },
    })
      .select('amount')
      .lean();
    const pastRefundsPaise = settledOrInFlightRefunds.reduce(
      (sum, r) => sum + Math.round((r.amount || 0) * 100),
      0
    );

    if (fullyCancelled && order.paymentStatus === 'PAID') {
      const payment = await Payment.findOne({ orderId: order._id });
      const initialTotalPaise = Math.round(initialTotal * 100);
      const remainingOrderBalancePaise = Math.max(0, initialTotalPaise - pastRefundsPaise);
      const remainingOrderBalance = remainingOrderBalancePaise / 100;

      const remainingPaidRefundable = payment
        ? Math.max(0, payment.amount - (payment.refundedAmount || 0) - (payment.pendingRefundAmount || 0))
        : remainingOrderBalance;
      calculatedRefundAmount = Math.min(remainingOrderBalance, remainingPaidRefundable);

      if (cancellationPlans.length === 1) {
        cancellationPlans[0].refundAmount = calculatedRefundAmount;
      }
    }

    // Recalculate order totals in integer paise
    let newSubtotal = 0;
    let newDiscount = 0;
    let newTotal = 0;

    if (fullyCancelled) {
      newSubtotal = 0;
      newDiscount = 0;
      newTotal = 0;
    } else {
      let remainingSubtotalPaise = 0;
      for (const it of updatedItems) {
        const activeQty = Math.max(0, it.quantity - (it.cancelledQuantity || 0));
        const unitPaise = Math.round(((it.lineTotal || 0) / (it.quantity || 1)) * 100);
        remainingSubtotalPaise += activeQty * unitPaise;
      }

      const totalRefundedSoFarPaise = pastRefundsPaise + Math.round(calculatedRefundAmount * 100);
      const initialTotalPaise = Math.round(initialTotal * 100);

      // Invariant: remaining order total is exactly initial total minus all refunded amounts so far
      const remainingTotalPaise = Math.max(0, initialTotalPaise - totalRefundedSoFarPaise);

      newSubtotal = remainingSubtotalPaise / 100;
      newTotal = remainingTotalPaise / 100;
      const shippingPaise = Math.round((order.shipping || 0) * 100);
      newDiscount = Math.max(0, Math.round((remainingSubtotalPaise + shippingPaise - remainingTotalPaise) / 100));
    }

    const currentVersion = order.cancellationVersion || 0;
    const auditActorId = actorId ? new mongoose.Types.ObjectId(actorId) : order.userId;

    const newOperation: ICancellationOperation = {
      operationId: opId,
      itemIds: cancellationPlans.map((p) => p.itemId),
      items: cancellationPlans.map((p) => ({
        itemId: p.itemId,
        productId: p.productId,
        variantId: p.variantId,
        quantity: p.cancelQuantity,
        refundAmount: p.refundAmount,
      })),
      refundAmount: calculatedRefundAmount,
      fullyCancelled,
      source,
      reason,
      actorId: auditActorId,
      status: 'PENDING',
      inventoryRestored: false,
      creditNoteIssued: false,
      createdAt: new Date(),
    };

    const initialShippingVal = typeof order.initialShipping === 'number'
      ? order.initialShipping
      : (order.shipping || 0);

    const updateFields: any = {
      items: updatedItems,
      subtotal: newSubtotal,
      discount: newDiscount,
      total: newTotal,
      initialSubtotal,
      initialDiscount,
      initialShipping: initialShippingVal,
      initialTotal,
      partiallyCancelled: !fullyCancelled,
      cancellationVersion: currentVersion + 1,
    };
    if (order.freeShippingThresholdSnapshot !== undefined) {
      updateFields.freeShippingThresholdSnapshot = order.freeShippingThresholdSnapshot;
    }
    if (order.shippingFeeSnapshot !== undefined) {
      updateFields.shippingFeeSnapshot = order.shippingFeeSnapshot;
    }
    if (order.qualifiedForFreeShipping !== undefined) {
      updateFields.qualifiedForFreeShipping = order.qualifiedForFreeShipping;
    }
    if (order.freeShippingReason !== undefined) {
      updateFields.freeShippingReason = order.freeShippingReason;
    }

    if (fullyCancelled) {
      updateFields.status = 'CANCELLED';
      updateFields.cancelledAt = new Date();
      updateFields.cancellationReason = reason;
      updateFields.cancellationSource = source;
    }

    // Optimistic concurrency write + P-H2 Payment.amount sync in the same transaction when supported
    let maybeUpdatedOrder: typeof order | null = null;
    const syncUnpaidPaymentAmount = async (ord: typeof order, txSession?: mongoose.ClientSession) => {
      if (ord.paymentStatus === 'PAID') return;
      const existingPay = await Payment.findOne({ orderId: ord._id }).session(txSession || null);
      if (!existingPay) {
        await Payment.create(
          [
            {
              orderId: ord._id,
              userId: ord.userId,
              amount: newTotal,
              currency: ord.currency || 'INR',
              status: 'PENDING',
              provider: 'RAZORPAY',
            },
          ],
          txSession ? { session: txSession } : undefined
        );
      } else if (existingPay.status !== 'CAPTURED' && existingPay.status !== 'REFUNDED') {
        await Payment.updateOne(
          { _id: existingPay._id, status: { $nin: ['CAPTURED', 'REFUNDED'] } },
          { $set: { amount: newTotal } },
          txSession ? { session: txSession } : undefined
        );
      }
    };

    if (isTransactionSupported()) {
      const txSession = await mongoose.startSession();
      try {
        await txSession.withTransaction(async () => {
          maybeUpdatedOrder = await Order.findOneAndUpdate(
            {
              _id: order._id,
              cancellationVersion: currentVersion,
              status: { $nin: BLOCKED_ORDER_STATUSES },
            } as any,
            {
              $set: updateFields,
              $push: { cancellationOperations: newOperation },
            },
            { returnDocument: 'after', lean: false, session: txSession }
          );
          if (maybeUpdatedOrder) {
            await syncUnpaidPaymentAmount(maybeUpdatedOrder, txSession);
          }
        });
      } finally {
        await txSession.endSession();
      }
    } else {
      maybeUpdatedOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          cancellationVersion: currentVersion,
          status: { $nin: BLOCKED_ORDER_STATUSES },
        } as any,
        {
          $set: updateFields,
          $push: { cancellationOperations: newOperation },
        },
        { returnDocument: 'after', lean: false }
      );
      if (maybeUpdatedOrder) {
        await syncUnpaidPaymentAmount(maybeUpdatedOrder);
      }
    }

    if (!maybeUpdatedOrder) {
      // Concurrency conflict - retry fetching fresh document
      if (attempts >= maxAttempts) {
        throw new AppError('Order cancellation conflict. Please retry.', 409, 'CANCELLATION_CONFLICT');
      }
      continue;
    }
    const updatedOrder = maybeUpdatedOrder;

    if (adminThresholdOverridden && thresholdAuditDetails) {
      try {
        await AuditLog.create({
          actorId: auditActorId,
          actorRole: actorRole || source,
          action: 'ADMIN_OVERRIDE_FREE_SHIPPING_THRESHOLD',
          entityType: 'ORDER',
          entityId: updatedOrder._id,
          metadata: {
            operationId: opId,
            threshold: thresholdAuditDetails.threshold,
            remainingSubtotal: thresholdAuditDetails.remainingSubtotal,
            remainingEligible: thresholdAuditDetails.remainingEligible,
            overrideReason: thresholdAuditDetails.overrideReason,
          },
        });
      } catch (auditErr) {
        console.error(`[CANCEL-ITEMS] Failed to write admin threshold override audit log:`, auditErr);
      }
    }
    // 1. Inventory restoration for the cancelled quantities
    let inventoryError: string | null = null;
    try {
      const itemsToRestore = cancellationPlans.map((p) => ({
        orderItemId: p.itemId,
        productId: p.productId,
        variantId: p.variantId,
        quantity: p.cancelQuantity,
      }));

      // Reservation-aware restoration (O-H2): for unpaid orders, only restock up to the
      // quantity still held in StockReservation(RESERVED) so expired/released orders never
      // double-restock. For PAID orders, StockReservation is already CONSUMED upon payment.
      const qtyByVariant = new Map<string, number>();
      for (const it of itemsToRestore) {
        const k = it.variantId.toString();
        qtyByVariant.set(k, (qtyByVariant.get(k) || 0) + it.quantity);
      }
      const isPaidOrder = updatedOrder.paymentStatus === 'PAID';
      const cappedItemsToRestore: Array<{ productId: mongoose.Types.ObjectId; variantId: mongoose.Types.ObjectId; quantity: number }> = [];
      for (const [vIdStr, cancelQty] of qtyByVariant.entries()) {
        if (cancelQty <= 0) continue;
        const vId = new mongoose.Types.ObjectId(vIdStr);
        const alreadyRestoredForOp = await InventoryTransaction.findOne({
          operationId: opId,
          variantId: vId,
          type: 'RESTOCK',
        }).lean();
        if (alreadyRestoredForOp) continue;

        const activeRes = await StockReservation.findOne({
          orderId: updatedOrder._id,
          variantId: vId,
          status: StockReservationStatus.RESERVED,
        });
        const restockQty = isPaidOrder
          ? cancelQty
          : activeRes
            ? Math.min(cancelQty, Number(activeRes.quantity || 0))
            : 0;

        if (activeRes) {
          if (cancelQty >= activeRes.quantity) {
            await StockReservation.updateOne(
              { _id: activeRes._id, status: StockReservationStatus.RESERVED },
              {
                $set: {
                  status: StockReservationStatus.RELEASED,
                  releasedAt: new Date(),
                  releaseReason: `${source}_ITEMS_CANCELLED`,
                },
                $unset: { expiresAt: 1 },
              }
            );
          } else {
            await StockReservation.updateOne(
              { _id: activeRes._id, status: StockReservationStatus.RESERVED, quantity: { $gt: cancelQty } },
              { $inc: { quantity: -cancelQty } }
            );
          }
        }
        if (restockQty > 0) {
          const sampleItem = itemsToRestore.find((it) => it.variantId.toString() === vIdStr);
          if (sampleItem) {
            cappedItemsToRestore.push({
              productId: sampleItem.productId,
              variantId: vId,
              quantity: restockQty,
            });
          }
        }
      }

      if (cappedItemsToRestore.length > 0) {
        await InventoryAllocationService.restoreCancelledItemQuantities(updatedOrder._id, cappedItemsToRestore, {
          operationId: opId,
          reason: `${source === 'CUSTOMER' ? 'Customer' : 'Admin'} Item Cancellation: ${reason}`,
        });
      }
      await Order.updateOne(
        { _id: updatedOrder._id, 'cancellationOperations.operationId': opId },
        { $set: { 'cancellationOperations.$.inventoryRestored': true } }
      );
    } catch (err) {
      inventoryError = errorMessage(err);
      console.error(`[CANCEL-ITEMS] Inventory restore failed for order ${updatedOrder._id}:`, err);
    }

    // 1b. Release coupon usage on full cancel (paid or unpaid) or sync reduced proportional discount on partial cancel (H5)
    if (fullyCancelled) {
      if (updatedOrder.paymentStatus === 'PAID') {
        await releaseConfirmedCouponUsage(updatedOrder._id, `${source}_PAID_ITEMS_CANCELLED`).catch((releaseErr: unknown) => {
          console.error(`[CANCEL-ITEMS] Failed to release confirmed coupon usage for order ${updatedOrder._id}:`, releaseErr);
        });
      }
      await releaseCouponReservation(updatedOrder._id, `${source}_ITEMS_CANCELLED`).catch((releaseErr: unknown) => {
        console.error(`[CANCEL-ITEMS] Failed to release coupon reservation for order ${updatedOrder._id}:`, releaseErr);
      });
    } else if (updatedOrder.couponId) {
      if (newDiscount <= 0) {
        if (updatedOrder.paymentStatus === 'PAID') {
          await releaseConfirmedCouponUsage(updatedOrder._id, `${source}_PARTIAL_DISCOUNT_ZERO`).catch((releaseErr: unknown) => {
            console.error(`[CANCEL-ITEMS] Failed to release confirmed coupon usage for order ${updatedOrder._id}:`, releaseErr);
          });
        } else {
          await releaseCouponReservation(updatedOrder._id, `${source}_PARTIAL_DISCOUNT_ZERO`).catch((releaseErr: unknown) => {
            console.error(`[CANCEL-ITEMS] Failed to release coupon reservation for order ${updatedOrder._id}:`, releaseErr);
          });
        }
      } else {
        const targetStatus = updatedOrder.paymentStatus === 'PAID'
          ? CouponUsageStatus.CONFIRMED
          : CouponUsageStatus.RESERVED;
        await CouponUsage.updateOne(
          { orderId: updatedOrder._id, status: targetStatus },
          { $set: { discountAmount: newDiscount } }
        ).catch((syncErr: unknown) => {
          console.error(`[CANCEL-ITEMS] Failed to update coupon usage discountAmount for order ${updatedOrder._id}:`, syncErr);
        });
      }
    }

    if ((updatedOrder.loyaltyPointsUsed || 0) > 0 && (updatedOrder.paymentStatus !== 'PAID' || calculatedRefundAmount <= 0)) {
      const cancelledSubtotal = cancellationPlans.reduce((sum, p) => sum + p.subtotalAmount, 0);
      const proportionalFraction = fullyCancelled
        ? 1
        : initialSubtotal > 0
          ? Math.min(1, cancelledSubtotal / initialSubtotal)
          : 1;
      await restoreLoyaltyPointsForOrder(
        updatedOrder._id,
        `Order items cancelled (${source}): ${reason}`,
        { proportionalFraction }
      ).catch((loyaltyErr: unknown) => {
        console.error(`[CANCEL-ITEMS] Failed to restore loyalty points for order ${updatedOrder._id}:`, loyaltyErr);
      });
    }

    // 2. Refund processing for paid orders
    let refund: IRefund | null = null;
    let refundError: string | null = null;

    if (updatedOrder.paymentStatus === 'PAID' && calculatedRefundAmount > 0) {
      try {
        refund = await createInternalRefund({
          orderId: updatedOrder._id.toString(),
          operationId: opId,
          amount: calculatedRefundAmount,
          reason: `${source === 'CUSTOMER' ? 'Customer' : 'Admin'} Item Cancellation: ${reason}`,
          actorId: actorId || updatedOrder.userId.toString(),
          actorRole: actorRole || source,
          offlineRefundDetails: input.offlineRefundDetails,
        });

        if (refund) {
          // Link refund to operation
          await Order.updateOne(
            { _id: updatedOrder._id, 'cancellationOperations.operationId': opId },
            { $set: { 'cancellationOperations.$.refundId': refund._id } }
          );

          if (fullyCancelled) {
            const paymentAfterRefund = await Payment.findOne({ orderId: updatedOrder._id });
            const isFullyRefunded =
              refund.status === 'PROCESSED' &&
              Boolean(paymentAfterRefund) &&
              (paymentAfterRefund!.refundedAmount || 0) >= paymentAfterRefund!.amount;

            if (isFullyRefunded) {
              updatedOrder.paymentStatus = 'REFUNDED';
              await updatedOrder.save();
            }
          }
        }
      } catch (err) {
        refundError = errorMessage(err);
        console.error(`[CANCEL-ITEMS] Refund failed for order ${updatedOrder._id}:`, err);

        try {
          refund = await Refund.findOne({ orderId: updatedOrder._id }).sort({ createdAt: -1 });
        } catch (lookupErr) {
          console.error(`[CANCEL-ITEMS] Failed to load refund record:`, lookupErr);
        }

        try {
          await AuditLog.create({
            actorId: auditActorId,
            actorRole: actorRole || source,
            action: 'ORDER_CANCEL_REFUND_FAILED',
            entityType: 'ORDER',
            entityId: updatedOrder._id,
            metadata: {
              operationId: opId,
              reason,
              error: refundError,
              refundId: refund?._id,
              refundStatus: refund?.status,
            },
          });
        } catch (auditErr) {
          console.error(`[CANCEL-ITEMS] Failed to write refund failure audit log:`, auditErr);
        }

        await Order.updateOne(
          { _id: updatedOrder._id, 'cancellationOperations.operationId': opId },
          {
            $set: {
              'cancellationOperations.$.status': 'FAILED',
              'cancellationOperations.$.updatedAt': new Date(),
            }
          }
        );
      }
    }

    // 3. Invoicing integrity: Never mutate historical totals. Generate a formal Credit Note.
    try {
      const existingInvoice = await Invoice.findOne({ orderId: updatedOrder._id });
      if (existingInvoice) {
        for (const itemSnap of existingInvoice.itemsSnapshot) {
          const matchItem = updatedOrder.items.find(
            (it) => it.productId.toString() === itemSnap.productId.toString() &&
                    it.selectedSize === itemSnap.selectedSize &&
                    it.selectedColor === itemSnap.selectedColor
          );
          if (matchItem) {
            itemSnap.cancelledQuantity = matchItem.cancelledQuantity || 0;
          }
        }
        if (fullyCancelled) {
          existingInvoice.status = InvoiceStatus.REFUNDED;
        }
        await existingInvoice.save();

        const existingCn = await CreditNote.findOne({ operationId: opId });
        let creditNoteCreated = false;
        const canIssueCreditNote = refund?.status === 'PROCESSED' || (updatedOrder.paymentStatus !== 'PAID' && !refund);
        if (!existingCn && canIssueCreditNote) {
          const { createIdempotentCreditNoteFromInvoice } = await import('./gst/creditNoteService');
          const subtotalRefundedPaise = cancellationPlans.reduce((s, p) => Math.round(s + p.subtotalAmount * 100), 0);
          const discountAdjustedPaise = cancellationPlans.reduce((s, p) => Math.round(s + p.discountAmount * 100), 0);

          await createIdempotentCreditNoteFromInvoice({
            invoice: existingInvoice,
            orderId: updatedOrder._id,
            orderNumber: updatedOrder.orderNumber,
            userId: updatedOrder.userId,
            operationId: opId,
            refundId: refund?._id,
            items: cancellationPlans.map((p) => {
              const it = updatedOrder.items.find((i) => i._id && i._id.toString() === p.itemId.toString());
              return {
                invoiceLineId: invoiceLineIdForOrderItem(existingInvoice, p.itemId),
                productId: p.productId,
                productName: it?.productName || 'Product',
                productImage: it?.productImage,
                sku: it?.sku,
                selectedSize: it?.selectedSize || '',
                selectedColor: it?.selectedColor || '',
                quantity: p.cancelQuantity,
                unitPrice: it ? Math.round((it.lineTotal / (it.quantity || 1)) * 100) / 100 : 0,
                lineTotal: p.subtotalAmount,
                refundAmount: p.refundAmount,
              };
            }),
            subtotalRefunded: subtotalRefundedPaise / 100,
            discountAdjusted: discountAdjustedPaise / 100,
            totalRefundAmount: calculatedRefundAmount,
            reason,
          });
          creditNoteCreated = true;
        }

        const opStatus = canIssueCreditNote
          ? 'COMPLETED'
          : (refund?.status === 'FAILED' ? 'FAILED' : 'PENDING');

        await Order.updateOne(
          { _id: updatedOrder._id, 'cancellationOperations.operationId': opId },
          {
            $set: {
              'cancellationOperations.$.creditNoteIssued': Boolean(existingCn || creditNoteCreated),
              'cancellationOperations.$.status': opStatus,
              'cancellationOperations.$.updatedAt': new Date(),
            }
          }
        );
      } else {
        await Order.updateOne(
          { _id: updatedOrder._id, 'cancellationOperations.operationId': opId },
          {
            $set: {
              'cancellationOperations.$.status': 'COMPLETED',
              'cancellationOperations.$.updatedAt': new Date(),
            }
          }
        );
      }
    } catch (invErr) {
      console.error(`[CANCEL-ITEMS] Credit note generation failed for order ${updatedOrder._id}:`, invErr);
    }

    // 4. Audit Log
    try {
      await AuditLog.create({
        actorId: auditActorId,
        actorRole: actorRole || source,
        action: fullyCancelled
          ? (source === 'ADMIN' ? 'ADMIN_ORDER_CANCELLED' : 'ORDER_CANCELLED')
          : (source === 'ADMIN' ? 'ADMIN_ORDER_ITEMS_CANCELLED' : 'ORDER_ITEMS_CANCELLED'),
        entityType: 'ORDER',
        entityId: updatedOrder._id,
        metadata: {
          operationId: opId,
          reason,
          source,
          itemCount: cancellationPlans.length,
          refundAmount: calculatedRefundAmount,
          refundId: refund?._id,
          refundStatus: refund?.status,
          refundError,
          inventoryError,
          fullyCancelled,
        },
      });
    } catch (auditErr) {
      console.error(`[CANCEL-ITEMS] Audit log error for order ${updatedOrder._id}:`, auditErr);
    }

    return {
      order: updatedOrder,
      refund,
      refundAmount: calculatedRefundAmount,
      refundError,
      inventoryError,
      fullyCancelled,
      operationId: opId,
    };
  }

  throw new AppError('Unable to complete cancellation after retrying', 500);
}

/**
 * Sweeps and reconciles any PENDING cancellation operations.
 * Essential for crash recovery in standalone MongoDB or interrupted workers.
 */
export async function reconcilePendingCancellationOperations(
  orderId?: string,
  options?: {
    leaseGuard?: () => Promise<boolean> | boolean;
    withFence?: <T>(fn: (session: mongoose.ClientSession) => Promise<T>) => Promise<T>;
  }
): Promise<{
  inspectedCount: number;
  recoveredCount: number;
  errors: string[];
}> {
  const query: any = { 'cancellationOperations.status': 'PENDING' };
  if (orderId) {
    query._id = new mongoose.Types.ObjectId(orderId);
  }
  const pendingOrders = await Order.find(query);
  let inspectedCount = 0;
  let recoveredCount = 0;
  const errors: string[] = [];

  for (const order of pendingOrders) {
    if (options?.leaseGuard && !(await options.leaseGuard())) {
      console.warn('[RECOVERY] Lease lost during cancellation reconciliation; aborting remaining orders');
      break;
    }
    for (const op of order.cancellationOperations || []) {
      if (op.status !== 'PENDING') continue;
      inspectedCount++;
      try {
        // Step 1: Inventory
        if (!op.inventoryRestored) {
          if (op.fullyCancelled) {
            await InventoryAllocationService.restoreCancelledOrderInventory(order._id, {
              reason: `Crash Recovery Order Cancellation: ${op.reason || ''}`,
            });
            await Order.updateOne(
              { _id: order._id, 'cancellationOperations.operationId': op.operationId },
              { $set: { 'cancellationOperations.$.inventoryRestored': true } }
            );
          } else if (op.items && op.items.length > 0) {
            const itemsToRestore = op.items.map((opItem) => {
              const ordItem = order.items.find((it) => it._id && it._id.toString() === opItem.itemId.toString());
              return {
                orderItemId: opItem.itemId,
                productId: opItem.productId || ordItem?.productId,
                variantId: opItem.variantId || ordItem?.variantId,
                quantity: opItem.quantity,
              };
            }).filter((it) => it.productId && it.variantId);

            if (itemsToRestore.length > 0) {
              await InventoryAllocationService.restoreCancelledItemQuantities(order._id, itemsToRestore as any, {
                operationId: op.operationId,
                reason: `Crash Recovery Item Cancellation: ${op.reason || ''}`,
              });
              await Order.updateOne(
                { _id: order._id, 'cancellationOperations.operationId': op.operationId },
                { $set: { 'cancellationOperations.$.inventoryRestored': true } }
              );
            }
          }
        }

        // Step 2: Refund
        let refundDoc: IRefund | null = null;
        if (op.refundId) {
          refundDoc = await Refund.findById(op.refundId);
        }
        if (!refundDoc) {
          const opHash = crypto.createHash('sha256').update(`${order._id}_${op.operationId}`).digest('hex').slice(0, 24);
          refundDoc = await Refund.findOne({
            orderId: order._id,
            $or: [
              { gatewayIdempotencyKey: `rfnd_op_${opHash}` },
              { idempotencyKey: new RegExp(`^rfnd_op_${opHash}`) },
            ],
          });
        }
        if (refundDoc && refundDoc.status === 'UNKNOWN') {
          refundDoc = await reconcileUnknownRefund(refundDoc._id.toString());
        }
        // Automatic retry of FAILED cancel refund up to 3 attempts with audit trail
        let effectiveRefundAmount = op.refundAmount;
        let hasPendingPaymentReservation = false;
        let currentRemainingRefundable = 0;
        if (order.paymentStatus === 'PAID') {
          const paymentDoc = await Payment.findOne({ orderId: order._id });
          const totalRefundableTarget = paymentDoc ? Math.min(order.total || 0, paymentDoc.amount) : 0;
          currentRemainingRefundable = paymentDoc
            ? Math.max(0, totalRefundableTarget - (paymentDoc.refundedAmount || 0) - (paymentDoc.pendingRefundAmount || 0))
            : 0;
          hasPendingPaymentReservation = Boolean(paymentDoc && (paymentDoc.pendingRefundAmount || 0) > 0);
          if (op.fullyCancelled && effectiveRefundAmount <= 0 && !refundDoc && currentRemainingRefundable > 0) {
            effectiveRefundAmount = currentRemainingRefundable;
            await Order.updateOne(
              { _id: order._id, 'cancellationOperations.operationId': op.operationId },
              { $set: { 'cancellationOperations.$.refundAmount': effectiveRefundAmount } }
            );
          }
        }
        const canRetryFailed = refundDoc && refundDoc.status === 'FAILED' && (refundDoc.attemptNumber || 1) < 3;
        if ((!refundDoc || canRetryFailed) && order.paymentStatus === 'PAID' && effectiveRefundAmount > 0) {
          try {
            const opMissingInvoice =
              Boolean(op.reason?.includes('[INVOICE_OBLIGATION_REQUIRED]')) &&
              !(await Invoice.exists({ orderId: order._id }));
            refundDoc = await createInternalRefund({
              orderId: order._id.toString(),
              operationId: op.operationId,
              amount: effectiveRefundAmount,
              reason: `Crash Recovery Refund Retry: ${op.reason || ''}`,
              actorId: (op.actorId || order.userId).toString(),
              actorRole: op.source || 'SYSTEM',
              missingInvoiceObligation: opMissingInvoice,
            });
            await AuditLog.create({
              actorId: op.actorId || order.userId,
              actorRole: op.source || 'SYSTEM',
              action: 'ORDER_CANCEL_REFUND_RETRIED',
              entityType: 'ORDER',
              entityId: order._id,
              metadata: {
                operationId: op.operationId,
                attemptNumber: refundDoc.attemptNumber,
                refundId: refundDoc._id,
                refundStatus: refundDoc.status,
              },
            });
          } catch (retryErr: unknown) {
            console.error(`[RECOVERY] Failed to retry refund for cancellation operation ${op.operationId}:`, retryErr);
          }
        } else if (
          op.fullyCancelled &&
          refundDoc?.status === 'PROCESSED' &&
          order.paymentStatus === 'PAID' &&
          currentRemainingRefundable > 0
        ) {
          // A prior independent pending refund failed/released its reservation after the initial
          // cancellation refund settled. Issue a deterministic residual refund without reusing op.operationId.
          try {
            const payForResidual = await Payment.findOne({ orderId: order._id });
            const settledPaise = Math.round((payForResidual?.refundedAmount || 0) * 100);
            const residualPaise = Math.round(currentRemainingRefundable * 100);
            const residualOpId = `${op.operationId}_res_${settledPaise}_${residualPaise}`;
            const opMissingInvoice =
              Boolean(op.reason?.includes('[INVOICE_OBLIGATION_REQUIRED]')) &&
              !(await Invoice.exists({ orderId: order._id }));
            const residualRefund = await createInternalRefund({
              orderId: order._id.toString(),
              operationId: residualOpId,
              amount: currentRemainingRefundable,
              reason: `Residual Cancellation Refund Recovery: ${op.reason || ''}`,
              actorId: (op.actorId || order.userId).toString(),
              actorRole: op.source || 'SYSTEM',
              missingInvoiceObligation: opMissingInvoice,
            });
            if (residualRefund.status === 'PROCESSED') {
              const payAfterResidual = await Payment.findOne({ orderId: order._id });
              if (payAfterResidual && (payAfterResidual.refundedAmount || 0) >= payAfterResidual.amount) {
                await Order.updateOne(
                  { _id: order._id, paymentStatus: 'PAID' },
                  { $set: { paymentStatus: 'REFUNDED' } }
                );
                order.paymentStatus = 'REFUNDED';
              }
            }
          } catch (residualErr: unknown) {
            console.error(`[RECOVERY] Failed residual refund for cancellation operation ${op.operationId}:`, residualErr);
          }
        }
        if (refundDoc) {
          await Order.updateOne(
            { _id: order._id, 'cancellationOperations.operationId': op.operationId },
            { $set: { 'cancellationOperations.$.refundId': refundDoc._id } }
          );
        }

        // Step 3: Credit Note
        if (!op.creditNoteIssued && (refundDoc?.status === 'PROCESSED' || order.paymentStatus !== 'PAID')) {
          const existingInvoice = await Invoice.findOne({ orderId: order._id });
          if (existingInvoice) {
            const existingCn = await CreditNote.findOne({ operationId: op.operationId });
            if (!existingCn && op.items && op.items.length > 0) {
              const { createIdempotentCreditNoteFromInvoice } = await import('./gst/creditNoteService');
              await createIdempotentCreditNoteFromInvoice({
                invoice: existingInvoice,
                orderId: order._id,
                orderNumber: order.orderNumber,
                userId: order.userId,
                operationId: op.operationId,
                refundId: refundDoc?._id,
                items: op.items.map((opItem) => {
                  const it = order.items.find((i) => i._id && i._id.toString() === opItem.itemId.toString());
                  return {
                    invoiceLineId: invoiceLineIdForOrderItem(existingInvoice, opItem.itemId),
                    productId: opItem.productId || it?.productId!,
                    productName: it?.productName || 'Product',
                    productImage: it?.productImage,
                    sku: it?.sku,
                    selectedSize: it?.selectedSize || '',
                    selectedColor: it?.selectedColor || '',
                    quantity: opItem.quantity,
                    unitPrice: it ? Math.round((it.lineTotal / (it.quantity || 1)) * 100) / 100 : 0,
                    lineTotal: it ? Math.round(((it.lineTotal / (it.quantity || 1)) * opItem.quantity) * 100) / 100 : 0,
                    refundAmount: opItem.refundAmount,
                  };
                }),
                subtotalRefunded: op.refundAmount,
                discountAdjusted: 0,
                totalRefundAmount: op.refundAmount,
                reason: op.reason,
              });
            }
          }
          await Order.updateOne(
            { _id: order._id, 'cancellationOperations.operationId': op.operationId },
            {
              $set: {
                'cancellationOperations.$.creditNoteIssued': true,
              }
            }
          );
        }

        let refundSettled: boolean;
        if (op.fullyCancelled && order.paymentStatus === 'PAID') {
          const latestPayFinal = await Payment.findOne({ orderId: order._id });
          const remainingTargetFinal = latestPayFinal
            ? Math.max(0, Math.min(order.total || 0, latestPayFinal.amount) - (latestPayFinal.refundedAmount || 0))
            : (order.total || 0);
          refundSettled = remainingTargetFinal <= 0;
        } else {
          refundSettled =
            order.paymentStatus !== 'PAID' ||
            (effectiveRefundAmount <= 0 && !hasPendingPaymentReservation) ||
            Boolean(refundDoc && refundDoc.status === 'PROCESSED');
        }
        const refundExhausted = refundDoc && refundDoc.status === 'FAILED' && (refundDoc.attemptNumber || 1) >= 3;
        const opFinalStatus: 'COMPLETED' | 'FAILED' | 'PENDING' =
          refundSettled
            ? 'COMPLETED'
            : refundExhausted
            ? 'FAILED'
            : 'PENDING';

        if (opFinalStatus !== 'PENDING') {
          await Order.updateOne(
            {
              _id: order._id,
              cancellationOperations: {
                $elemMatch: { operationId: op.operationId, status: { $ne: 'COMPLETED' } },
              },
            },
            {
              $set: {
                'cancellationOperations.$.status': opFinalStatus,
                'cancellationOperations.$.updatedAt': new Date(),
              }
            }
          );
          recoveredCount++;
        }
      } catch (err: unknown) {
        errors.push(`Order ${order._id} operation ${op.operationId} recovery failed: ${errorMessage(err)}`);
      }
    }
  }

  return { inspectedCount, recoveredCount, errors };
}
