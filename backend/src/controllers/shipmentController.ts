import { Request, Response } from 'express';
import mongoose from 'mongoose';
import axios from 'axios';
import { Order } from '../models/Order';
import { User } from '../models/User';
import { Shipment } from '../models/Shipment';
import { CourierQuote } from '../models/CourierQuote';
import { Fulfillment, FulfillmentStatus } from '../models/Fulfillment';
import { AuditLog } from '../models/AuditLog';
import { AppError } from '../utils/AppError';
import { catchAsync } from '../utils/catchAsync';
import { logisticsService } from '../services/logistics/logisticsService';
import {
  generateShippingLabelPDFBuffer,
  normalizeShippingLabelSize,
} from '../utils/pdfLabelGenerator';
import { notificationService } from '../services/notifications/notificationService';
import { settleRtoCancellation } from '../services/orderCancellationService';
import {
  assertReadyForShipment,
  DELIVERABLE_ORDER_STATUSES,
  evaluateShipmentTransition,
  TERMINAL_ORDER_STATUSES,
  TERMINAL_SHIPMENT_STATUSES,
} from '../services/logistics/shipmentStateMachine';

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Parses an optional YYYY-MM-DD pickup date (IST calendar day) and rejects
 * malformed or past dates so NimbusPost never receives an invalid schedule.
 */
function parsePickupDate(value: unknown): Date | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    throw new AppError('pickupDate must be a valid date in YYYY-MM-DD format.', 400, 'INVALID_PICKUP_DATE');
  }

  const [year, month, day] = value.trim().split('-').map(Number);
  const requestedUtc = Date.UTC(year, month - 1, day);
  const requested = new Date(requestedUtc);

  if (
    requested.getUTCFullYear() !== year ||
    requested.getUTCMonth() !== month - 1 ||
    requested.getUTCDate() !== day
  ) {
    throw new AppError('pickupDate is not a valid calendar date.', 400, 'INVALID_PICKUP_DATE');
  }

  const now = new Date();
  const shiftedNow = new Date(now.getTime() + IST_OFFSET_MS);
  const startOfTodayIst = new Date(
    Date.UTC(
      shiftedNow.getUTCFullYear(),
      shiftedNow.getUTCMonth(),
      shiftedNow.getUTCDate()
    ) - IST_OFFSET_MS
  );

  if (requestedUtc < startOfTodayIst.getTime()) {
    throw new AppError('pickupDate cannot be in the past.', 400, 'INVALID_PICKUP_DATE');
  }

  return requested;
}

export const STALE_SHIPMENT_CLAIM_MS = 15 * 60 * 1000;

/**
 * Deletes stale PENDING shipment claims older than staleThresholdMs (15m default)
 * unless marked needsReconciliation: true. Never touches LABEL_CREATED or active shipments.
 */
export async function expireStaleShipmentClaims(
  now: Date = new Date(),
  staleThresholdMs: number = STALE_SHIPMENT_CLAIM_MS
): Promise<{ deletedCount: number }> {
  const cutoff = new Date(now.getTime() - staleThresholdMs);
  const res = await Shipment.deleteMany({
    status: 'PENDING',
    needsReconciliation: { $ne: true },
    $or: [
      { claimedAt: { $lte: cutoff } },
      { claimedAt: { $exists: false }, createdAt: { $lte: cutoff } },
    ],
  });
  return { deletedCount: res.deletedCount || 0 };
}

/**
 * Returns true ONLY when the provider definitively rejected the request before
 * creating a booking (explicit 4xx client/validation/wallet error, excluding 408 timeout).
 * Timeouts, network disconnects, 5xx, and unknown errors are treated as ambiguous.
 */
function isDefinitiveNoBookingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { statusCode?: number; code?: string; response?: { status?: number } };
  const code = String(anyErr.code || '').toUpperCase();
  if (['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ERR_NETWORK', 'ABORT_ERR'].includes(code)) {
    return false;
  }
  const status = anyErr.statusCode ?? anyErr.response?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
}

/**
 * POST /api/admin/orders/:id/shipment
 * Create shipment with logistics provider & AWB generation
 */
export const createShipment = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;
  const { weightGrams, lengthCm, widthCm, heightCm, mode, carrier: manualCarrier, trackingNumber: manualTrackingNumber, trackViaNimbusPost } = req.body;

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const order = await Order.findById(orderId);
  if (!order) throw new AppError('Order not found', 404);

  const rawIdempotencyKey =
    typeof req.headers?.['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim().slice(0, 128)
      : undefined;

  // Idempotency check: if shipment already exists, return existing shipment (or 409 if PENDING claim in-flight).
  // Stale PENDING claims (> 15m without needsReconciliation) are reaped so they never block retries permanently.
  const existingShipment = await Shipment.findOne({ orderId: order._id });
  if (existingShipment) {
    if (existingShipment.status === 'PENDING') {
      if (existingShipment.needsReconciliation) {
        throw new AppError(
          'Previous shipment booking failed with an ambiguous courier response and requires manual reconciliation before retrying.',
          409
        );
      }
      const claimAgeSource = existingShipment.claimedAt || existingShipment.createdAt;
      const staleCutoff = new Date(Date.now() - STALE_SHIPMENT_CLAIM_MS);
      if (claimAgeSource && claimAgeSource <= staleCutoff) {
        await Shipment.deleteOne({
          _id: existingShipment._id,
          status: 'PENDING',
          needsReconciliation: { $ne: true },
        });
      } else {
        throw new AppError('Shipment creation is already in progress for this order. Please retry shortly.', 409);
      }
    } else if (existingShipment.status === 'CANCELLED') {
      await Shipment.deleteOne({ _id: existingShipment._id, status: 'CANCELLED' });
    } else {
      return res.status(200).json({ success: true, data: existingShipment, message: 'Shipment already created' });
    }
  }

  // Validate allowed order status
  if (!['PROCESSING', 'CONFIRMED'].includes(order.status)) {
    throw new AppError('Shipment can only be created for CONFIRMED or PROCESSING orders', 400);
  }

  // Enforce PAID + READY_TO_SHIP (with QC PASSED) before creating any shipment
  const fulfillment = await Fulfillment.findOne({ orderId: order._id });
  assertReadyForShipment(order, fulfillment);

  const now = new Date();
  const pkgDetails = {
    weightGrams: Math.max(1, Number(weightGrams) || 500),
    lengthCm: Math.max(1, Number(lengthCm) || 30),
    widthCm: Math.max(1, Number(widthCm) || 25),
    heightCm: Math.max(1, Number(heightCm) || 5)
  };

  let shipment;

  if (mode === 'MANUAL') {
    if (!manualCarrier || typeof manualCarrier !== 'string' || !manualCarrier.trim()) {
      throw new AppError('Carrier name is required in manual dispatch mode', 400);
    }
    if (!manualTrackingNumber || typeof manualTrackingNumber !== 'string' || !manualTrackingNumber.trim()) {
      throw new AppError('Tracking / AWB Number is required in manual dispatch mode', 400);
    }

    const trimmedCarrier = manualCarrier.trim();
    const trimmedAwb = manualTrackingNumber.trim();
    const resolvedProvider = trackViaNimbusPost ? 'nimbuspost' : 'manual';

    try {
      shipment = await Shipment.create({
        orderId: order._id,
        userId: order.userId,
        carrier: trimmedCarrier,
        trackingNumber: trimmedAwb,
        awbNumber: trimmedAwb,
        provider: resolvedProvider,
        isManualDispatch: true,
        status: 'LABEL_CREATED',
        idempotencyKey: rawIdempotencyKey,
        trackingHistory: [
          {
            status: 'LABEL_CREATED',
            location: 'Fulfillment Warehouse',
            description: `Manual shipment dispatched via ${trimmedCarrier}`,
            timestamp: now,
            providerEventId: `manual_${Date.now()}`
          }
        ],
        packageDetails: pkgDetails,
        createdBy: req.user!.id,
        updatedBy: req.user!.id
      });
    } catch (manualErr: unknown) {
      if ((manualErr as { code?: number })?.code === 11000) {
        const concurrent = await Shipment.findOne({ orderId: order._id });
        if (concurrent && concurrent.status !== 'PENDING') {
          return res.status(200).json({ success: true, data: concurrent, message: 'Shipment already created' });
        }
        throw new AppError('Shipment creation is already in progress for this order. Please retry shortly.', 409);
      }
      throw manualErr;
    }

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ADMIN_SHIPMENT_CREATED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: { mode: 'MANUAL', shipmentId: shipment._id, awbNumber: trimmedAwb, carrier: trimmedCarrier, packageDetails: pkgDetails }
    });
  } else {
    // Provider-driven shipment creation: claim-before-book using Shipment.orderId unique index
    const { courierId, provider: requestedProvider, quoteId } = req.body;
    const provider = logisticsService.getProvider(requestedProvider || process.env.LOGISTICS_PROVIDER);
    if (provider.name === 'nimbuspost') {
      if (!quoteId || !mongoose.Types.ObjectId.isValid(String(quoteId))) {
        throw new AppError(
          'A valid courier quoteId is required to book via NimbusPost. Please fetch courier quotes first.',
          400,
          'COURIER_QUOTE_REQUIRED'
        );
      }
      const quote = await CourierQuote.findById(quoteId).lean();
      if (!quote || quote.orderId.toString() !== order._id.toString()) {
        throw new AppError('Courier quote not found for this order. Please fetch fresh quotes.', 404, 'COURIER_QUOTE_NOT_FOUND');
      }
      if (quote.expiresAt && new Date(quote.expiresAt) <= now) {
        throw new AppError('Courier quote has expired. Please fetch fresh quotes before booking.', 400, 'COURIER_QUOTE_EXPIRED');
      }
      if (
        quote.packageDetails &&
        (Math.round(quote.packageDetails.weightGrams) !== Math.round(pkgDetails.weightGrams) ||
          Math.round(quote.packageDetails.lengthCm * 10) !== Math.round(pkgDetails.lengthCm * 10) ||
          Math.round(quote.packageDetails.widthCm * 10) !== Math.round(pkgDetails.widthCm * 10) ||
          Math.round(quote.packageDetails.heightCm * 10) !== Math.round(pkgDetails.heightCm * 10))
      ) {
        throw new AppError(
          'Package dimensions/weight do not match the selected courier quote. Please re-quote.',
          400,
          'COURIER_QUOTE_MISMATCH'
        );
      }
      if (!courierId) {
        throw new AppError('courierId is required when booking a quoted NimbusPost shipment.', 400, 'COURIER_REQUIRED');
      }
      const matchedCourier = (quote.availableCouriers || []).find(
        (c) => String(c.courierId) === String(courierId)
      );
      if (!matchedCourier) {
        throw new AppError(
          'Selected courier is not in the referenced quote. Please re-quote.',
          400,
          'COURIER_NOT_IN_QUOTE'
        );
      }
      const incomingRatePaise = Number(req.body.quotedRatePaise);
      if (
        !Number.isFinite(incomingRatePaise) ||
        incomingRatePaise <= 0 ||
        incomingRatePaise !== matchedCourier.totalRatePaise
      ) {
        throw new AppError(
          'Quoted courier rate is missing, changed, or does not match the selected quote. Please re-quote.',
          400,
          'COURIER_RATE_MISMATCH'
        );
      }
      // Use exact server-side quote packageDetails for booking
      if (quote.packageDetails) {
        pkgDetails.weightGrams = quote.packageDetails.weightGrams;
        pkgDetails.lengthCm = quote.packageDetails.lengthCm;
        pkgDetails.widthCm = quote.packageDetails.widthCm;
        pkgDetails.heightCm = quote.packageDetails.heightCm;
      }
    }

    let claimedShipment;
    try {
      claimedShipment = await Shipment.create({
        orderId: order._id,
        userId: order.userId,
        carrier: 'PENDING',
        trackingNumber: `PENDING_${order._id}`,
        awbNumber: `PENDING_${order._id}`,
        provider: provider.name,
        status: 'PENDING',
        claimedAt: now,
        packageDetails: pkgDetails,
        idempotencyKey: rawIdempotencyKey,
        createdBy: req.user!.id,
        updatedBy: req.user!.id,
      });
    } catch (claimErr: unknown) {
      if ((claimErr as { code?: number })?.code === 11000) {
        const concurrent = await Shipment.findOne({ orderId: order._id });
        if (concurrent && concurrent.status !== 'PENDING') {
          return res.status(200).json({ success: true, data: concurrent, message: 'Shipment already created' });
        }
        throw new AppError('Shipment creation is already in progress for this order. Please retry shortly.', 409);
      }
      throw claimErr;
    }

    let providerRes;
    try {
      providerRes = await provider.createShipment({
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        courierId: courierId || undefined,
        recipient: {
          fullName: order.shippingAddress.fullName,
          phone: order.shippingAddress.phone,
          alternatePhone: order.shippingAddress.alternatePhone,
          addressLine1: order.shippingAddress.addressLine1,
          addressLine2: order.shippingAddress.addressLine2,
          city: order.shippingAddress.city,
          state: order.shippingAddress.state,
          postalCode: order.shippingAddress.postalCode,
          country: order.shippingAddress.country || 'India'
        },
        items: order.items
          .map(item => ({
            item,
            effectiveQty: Math.max(0, item.quantity - (item.cancelledQuantity || 0))
          }))
          .filter(({ effectiveQty }) => effectiveQty > 0)
          .map(({ item, effectiveQty }) => ({
            productName: item.productName,
            quantity: effectiveQty,
            unitPrice: item.unitPrice,
            sku: item.sku,
            selectedColor: item.selectedColor,
            selectedSize: item.selectedSize
          })),
        packageDetails: pkgDetails,
        codAmount: 0
      });
    } catch (providerErr) {
      if (isDefinitiveNoBookingError(providerErr)) {
        try {
          await Shipment.deleteOne({ _id: claimedShipment._id, status: 'PENDING' });
        } catch (delErr) {
          console.error(`[SHIPMENT] Failed to delete PENDING claim ${claimedShipment._id} after definitive error:`, delErr);
          await Shipment.updateOne(
            { _id: claimedShipment._id, status: 'PENDING' },
            { $set: { needsReconciliation: true, reconciliationReason: 'Failed to clean up PENDING claim after definitive provider rejection' } }
          ).catch(() => {});
        }
      } else {
        const msg = providerErr instanceof Error ? providerErr.message : String(providerErr);
        await Shipment.updateOne(
          { _id: claimedShipment._id, status: 'PENDING' },
          {
            $set: {
              needsReconciliation: true,
              reconciliationReason: `Ambiguous provider failure (booking state unknown): ${msg.slice(0, 300)}`,
            },
          }
        ).catch(() => {});
      }
      throw providerErr;
    }

    claimedShipment.carrier = providerRes.carrier;
    claimedShipment.trackingNumber = providerRes.awbNumber;
    claimedShipment.awbNumber = providerRes.awbNumber;
    claimedShipment.providerShipmentId = providerRes.providerShipmentId;
    claimedShipment.trackingUrl = providerRes.trackingUrl;
    claimedShipment.labelUrl = providerRes.labelUrl;
    claimedShipment.status = 'LABEL_CREATED';
    claimedShipment.trackingHistory = [
      {
        status: 'LABEL_CREATED',
        location: 'Fulfillment Warehouse',
        description: 'Shipment created and AWB assigned',
        timestamp: now,
        providerEventId: `init_${providerRes.awbNumber}`
      }
    ];
    shipment = await claimedShipment.save();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ADMIN_SHIPMENT_CREATED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: { mode: 'PROVIDER', provider: provider.name, shipmentId: shipment._id, awbNumber: shipment.awbNumber, carrier: shipment.carrier, packageDetails: pkgDetails }
    });
  }

  // Advance order atomically ONLY from still-shippable + PAID state (prevents cancel-vs-book race)
  const transitionedOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: { $in: ['CONFIRMED', 'PROCESSING'] },
      paymentStatus: 'PAID',
    },
    { $set: { status: 'SHIPPED' } },
    { returnDocument: 'after' }
  );

  if (!transitionedOrder) {
    let voided = false;
    if (shipment.provider !== 'manual') {
      try {
        const prov = logisticsService.getProvider(shipment.provider);
        await prov.cancelShipment(shipment.providerShipmentId || '', shipment.awbNumber);
        voided = true;
      } catch (voidErr) {
        console.error(
          `[SHIPMENT] Failed to void AWB ${shipment.awbNumber} after concurrent order cancellation:`,
          voidErr
        );
      }
    }
    await Shipment.updateOne(
      { _id: shipment._id },
      {
        $set: {
          status: voided || shipment.provider === 'manual' ? 'CANCELLED' : shipment.status,
          needsReconciliation: !voided && shipment.provider !== 'manual',
          reconciliationReason:
            'Order was cancelled or refunded concurrently while shipment was being booked.',
        },
      }
    );
    throw new AppError(
      'Order was cancelled or refunded while booking this shipment. The shipment has been aborted/voided.',
      409,
      'ORDER_CANCELLED_DURING_BOOKING'
    );
  }
  order.status = 'SHIPPED';

  try {
    const customer = await User.findById(order.userId).select('name email');
    if (customer && customer.email) {
      notificationService.notify({
        eventType: 'ORDER_SHIPPED',
        entityType: 'ORDER',
        entityId: order._id,
        recipientEmail: customer.email,
        idempotencyKey: `ORDER_SHIPPED:${order._id}`,
        data: {
          customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
          orderNumber: order.orderNumber,
          carrier: shipment.carrier || 'Standard Courier',
          trackingNumber: shipment.awbNumber || 'N/A',
          total: order.total,
          userId: order.userId,
        },
      });
    }
  } catch (notifErr) {
    console.warn('[Shipment] Failed to dispatch ORDER_SHIPPED notification:', notifErr);
  }

  if (fulfillment) {
    fulfillment.status = FulfillmentStatus.HANDED_OVER;
    fulfillment.handedOverAt = now;
    await fulfillment.save();
  }

  res.status(201).json({ success: true, data: shipment });
});

/**
 * GET /api/admin/orders/:id/shipment/label or /api/shipping/shipments/:awb/label
 * Stream PDF shipping label
 */
export const getShippingLabel = catchAsync(async (req: Request, res: Response) => {
  const idOrAwb = String(req.params.id || req.params.awb || '');

  let shipment = null;
  if (mongoose.Types.ObjectId.isValid(idOrAwb)) {
    shipment = await Shipment.findOne({ orderId: idOrAwb });
    if (!shipment) {
      shipment = await Shipment.findById(idOrAwb);
    }
  }

  if (!shipment) {
    shipment = await Shipment.findOne({ awbNumber: idOrAwb });
  }

  if (!shipment) {
    throw new AppError('Shipment not found', 404);
  }

  // If provider is NimbusPost and has an official carrier PDF URL, fetch and stream the PDF server-side instead of redirecting
  if (shipment.provider === 'nimbuspost') {
    try {
      const provider = logisticsService.getProvider('nimbuspost');
      const labelRes = await provider.generateLabel(shipment.awbNumber);
      if (labelRes?.labelUrl && labelRes.labelUrl.startsWith('http') && !labelRes.labelUrl.includes('/api/admin/orders/')) {
        const remoteRes = await axios.get<ArrayBuffer>(labelRes.labelUrl, {
          responseType: 'arraybuffer',
          timeout: 10000,
          validateStatus: (status) => status === 200,
        });

        const contentType = (remoteRes.headers['content-type'] as string) || '';
        const buffer = Buffer.from(remoteRes.data);
        const isPdf = contentType.toLowerCase().includes('application/pdf') || buffer.subarray(0, 4).toString() === '%PDF';

        if (!isPdf || buffer.length === 0) {
          throw new Error(`Remote response was not a valid PDF (status: ${remoteRes.status}, contentType: ${contentType}, size: ${buffer.length})`);
        }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="Label-${shipment.awbNumber}.pdf"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
      }
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      console.warn(
        `[Label] NimbusPost official label fetch failed for orderId=${shipment.orderId}, awb=${shipment.awbNumber}, provider=${shipment.provider}: ${errMsg}. Falling back to local PDF generator.`
      );
    }
  }

  const order = await Order.findById(shipment.orderId);
  if (!order) {
    console.error(
      `[Label] Associated order not found for shipping label: orderId=${shipment.orderId}, awb=${shipment.awbNumber}, provider=${shipment.provider}`
    );
    return res.status(404).json({
      success: false,
      message: 'Associated order not found',
      code: 'ORDER_NOT_FOUND',
    });
  }

  try {
    const labelSize = normalizeShippingLabelSize(req.query.size);
    const pdfBuffer = await generateShippingLabelPDFBuffer(shipment, order, labelSize);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="Label-${shipment.awbNumber}${labelSize === 'A4' ? '-A4' : ''}.pdf"`
    );
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.end(pdfBuffer);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(
      `[Label] Failed to generate local PDF label: orderId=${shipment.orderId}, awb=${shipment.awbNumber}, provider=${shipment.provider}, hasCarrier=${Boolean(shipment.carrier)}, error=${errMsg}`
    );
    return res.status(500).json({
      success: false,
      message: 'Failed to generate shipping label',
      code: 'LABEL_GENERATION_FAILED',
    });
  }
});

/**
 * POST /api/admin/orders/:id/shipment/pickup
 * Request courier pickup for shipment
 */
export const requestPickup = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const shipment = await Shipment.findOne({ orderId });
  if (!shipment) {
    throw new AppError('Shipment not found for this order', 404);
  }

  if (shipment.provider === 'manual') {
    throw new AppError(
      'Pickup scheduling is only available for integrated courier shipments.',
      400,
      'PICKUP_UNSUPPORTED'
    );
  }

  if (['PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'NDR', 'RTO', 'CANCELLED'].includes(shipment.status)) {
    throw new AppError(
      `Pickup cannot be scheduled for a shipment in ${shipment.status} status.`,
      400,
      'PICKUP_NOT_ALLOWED'
    );
  }

  const pickupDate = parsePickupDate(req.body?.pickupDate);
  const provider = logisticsService.getProvider(shipment.provider);
  const pickupRes = await provider.requestPickup(shipment.awbNumber, pickupDate);

  shipment.pickupId = pickupRes.pickupId;
  shipment.pickupRequestedAt = new Date();
  shipment.status = 'PICKUP_REQUESTED';
  shipment.trackingHistory.push({
    status: 'PICKUP_REQUESTED',
    location: 'Warehouse Dispatch',
    description: `Courier pickup requested for ${pickupDate ? pickupDate.toISOString().slice(0, 10) : 'the next available date'} (Pickup ID: ${pickupRes.pickupId})`,
    timestamp: new Date()
  });
  shipment.updatedBy = req.user!.id as any;
  await shipment.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_SHIPMENT_PICKUP_REQUESTED',
    entityType: 'ORDER',
    entityId: shipment.orderId,
    metadata: { shipmentId: shipment._id, pickupId: pickupRes.pickupId }
  });

  res.status(200).json({ success: true, data: shipment });
});

/**
 * POST /api/admin/orders/:id/shipment/tracking/refresh
 * Manually query provider for tracking updates
 */
export const refreshTracking = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const shipment = await Shipment.findOne({ orderId });
  if (!shipment) {
    throw new AppError('Shipment not found for this order', 404);
  }

  if (shipment.provider === 'manual') {
    throw new AppError(
      'Live tracking is only available for integrated courier shipments.',
      400,
      'TRACKING_UNSUPPORTED'
    );
  }

  const provider = logisticsService.getProvider(shipment.provider);
  const trackingData = await provider.getTracking(shipment.awbNumber);

  const order = await Order.findById(shipment.orderId);
  const transition = evaluateShipmentTransition(shipment.status, trackingData.status, order);

  const isSameStatusRefresh = Boolean(
    trackingData.status &&
    shipment.status === trackingData.status &&
    !TERMINAL_SHIPMENT_STATUSES.has(shipment.status) &&
    (!order || !TERMINAL_ORDER_STATUSES.has(order.status))
  );

  let historyAdded = false;
  if ((transition.shouldUpdate || isSameStatusRefresh) && trackingData.history && trackingData.history.length > 0) {
    for (const evt of trackingData.history) {
      const evtTs = evt.timestamp ? new Date(evt.timestamp).getTime() : 0;
      const evtLoc = (evt.location || '').trim().toLowerCase();
      const exists = shipment.trackingHistory.some(existing => {
        if (evt.providerEventId && existing.providerEventId === evt.providerEventId) return true;
        const existingTs = existing.timestamp ? new Date(existing.timestamp).getTime() : 0;
        const existingLoc = (existing.location || '').trim().toLowerCase();
        return (
          existing.status === evt.status &&
          existing.description === evt.description &&
          existingLoc === evtLoc &&
          Math.abs(existingTs - evtTs) < 60_000
        );
      });
      if (!exists) {
        shipment.trackingHistory.push({
          status: evt.status,
          location: evt.location,
          description: evt.description,
          timestamp: new Date(evt.timestamp),
          providerEventId: evt.providerEventId
        });
        historyAdded = true;
      }
    }
  }

  if (!transition.shouldUpdate) {
    if (trackingData.status && shipment.status !== trackingData.status) {
      console.warn(`[SHIPMENT] Ignoring tracking transition for shipment ${shipment._id}: ${transition.reason}`);
    }
    if (historyAdded) {
      shipment.updatedBy = req.user!.id as any;
      await shipment.save();
    }
  } else if (trackingData.status) {
    shipment.status = trackingData.status as any;
    if (trackingData.status === 'DELIVERED') {
      shipment.deliveredAt = shipment.deliveredAt || new Date();
      if (order) {
        order.status = 'DELIVERED';
        if (!order.deliveredAt) order.deliveredAt = new Date();
        await order.save();

        const { creditLoyaltyForOrder } = await import('../services/loyalty/loyaltyService');
        await creditLoyaltyForOrder(order._id).catch(() => {});

        try {
          const customer = await User.findById(order.userId).select('name email');
          if (customer && customer.email) {
            notificationService.notify({
              eventType: 'ORDER_DELIVERED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail: customer.email,
              idempotencyKey: `ORDER_DELIVERED:${order._id}`,
              data: {
                customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                userId: order.userId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[Shipment] Failed to dispatch ORDER_DELIVERED notification:', notifErr);
        }
      }
    } else if (trackingData.status === 'RTO' || trackingData.status === 'CANCELLED') {
      if (order && !TERMINAL_ORDER_STATUSES.has(order.status)) {
        const rtoReason =
          trackingData.status === 'RTO'
            ? 'Courier RTO (Return to Origin)'
            : 'Shipment cancelled by courier';
        order.status = 'CANCELLED';
        if (!order.cancelledAt) order.cancelledAt = new Date();
        if (!order.cancellationSource) order.cancellationSource = 'SYSTEM';
        if (!order.cancellationReason) order.cancellationReason = rtoReason;
        await order.save();
        await settleRtoCancellation(order, {
          source: 'SYSTEM',
          reason: order.cancellationReason || rtoReason,
          actorId: req.user?.id,
          actorRole: req.user?.role,
        });
      }
    } else if (['PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(trackingData.status)) {
      shipment.shippedAt = shipment.shippedAt || new Date();
      if (order && ['CONFIRMED', 'PROCESSING'].includes(order.status)) {
        order.status = 'SHIPPED';
        await order.save();

        try {
          const customer = await User.findById(order.userId).select('name email');
          if (customer && customer.email) {
            notificationService.notify({
              eventType: 'ORDER_SHIPPED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail: customer.email,
              idempotencyKey: `ORDER_SHIPPED:${order._id}`,
              data: {
                customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                carrier: shipment.carrier || 'Standard Courier',
                trackingNumber: shipment.awbNumber || 'N/A',
                userId: order.userId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[Shipment] Failed to dispatch ORDER_SHIPPED notification:', notifErr);
        }
      }
    }
  }

  shipment.updatedBy = req.user!.id as any;
  await shipment.save();

  res.status(200).json({ success: true, data: shipment });
});

/**
 * POST /api/admin/orders/:id/shipment/cancel
 * Cancel shipment with logistics carrier
 */
export const cancelShipment = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;
  const rawIdempotencyKey =
    typeof req.headers?.['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim().slice(0, 128)
      : undefined;

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const existing = await Shipment.findOne({ orderId });
  if (!existing) {
    throw new AppError('Shipment not found for this order', 404);
  }

  const revertOrderAndFulfillment = async (targetOrderId: mongoose.Types.ObjectId) => {
    await Order.updateOne(
      { _id: targetOrderId, status: 'SHIPPED' },
      { $set: { status: 'PROCESSING' } }
    );
    await Fulfillment.updateOne(
      { orderId: targetOrderId, status: FulfillmentStatus.HANDED_OVER },
      { $set: { status: FulfillmentStatus.READY_TO_SHIP }, $unset: { handedOverAt: '' } }
    );
  };

  if (existing.status === 'CANCELLED') {
    await revertOrderAndFulfillment(existing.orderId);
    return res.status(200).json({ success: true, data: existing });
  }

  const CANCELLABLE_SHIPMENT_STATUSES = ['PENDING', 'LABEL_CREATED', 'PICKUP_REQUESTED'];
  if (!CANCELLABLE_SHIPMENT_STATUSES.includes(existing.status)) {
    throw new AppError(`Cannot cancel shipment in status ${existing.status}. Only pre-pickup shipments can be cancelled.`, 400);
  }

  // Atomic claim so concurrent cancel calls cannot both invoke provider.cancelShipment.
  // Allow reclaiming stale cancelInFlight locks older than 5 minutes.
  const staleCancelCutoff = new Date(Date.now() - 5 * 60 * 1000);
  const shipment = await Shipment.findOneAndUpdate(
    {
      _id: existing._id,
      status: { $in: CANCELLABLE_SHIPMENT_STATUSES },
      $or: [
        { cancelInFlight: { $ne: true } },
        { updatedAt: { $lte: staleCancelCutoff } }
      ],
    } as any,
    { $set: { cancelInFlight: true } },
    { returnDocument: 'after' }
  );

  if (!shipment) {
    const latest = await Shipment.findById(existing._id);
    if (latest?.status === 'CANCELLED') {
      await revertOrderAndFulfillment(latest.orderId);
      return res.status(200).json({ success: true, data: latest });
    }
    throw new AppError('Shipment cancellation is already in progress or completed', 409);
  }

  try {
    if (shipment.provider !== 'manual') {
      const provider = logisticsService.getProvider(shipment.provider);
      await provider.cancelShipment(shipment.providerShipmentId || '', shipment.awbNumber);
    }

    shipment.status = 'CANCELLED';
    shipment.cancelInFlight = false;
    if (rawIdempotencyKey) {
      shipment.cancelIdempotencyKey = rawIdempotencyKey;
    }
    shipment.trackingHistory.push({
      status: 'CANCELLED',
      description: 'Shipment cancelled by admin',
      timestamp: new Date()
    });
    shipment.updatedBy = req.user!.id as any;
    await shipment.save();

    // Revert SHIPPED order back to PROCESSING and fulfillment back to READY_TO_SHIP so a fresh shipment can be created
    await revertOrderAndFulfillment(shipment.orderId);
  } catch (err) {
    await Shipment.updateOne({ _id: shipment._id }, { $set: { cancelInFlight: false } }).catch(() => {});
    throw err;
  }

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_SHIPMENT_CANCELLED',
    entityType: 'ORDER',
    entityId: shipment.orderId,
    metadata: { shipmentId: shipment._id, awbNumber: shipment.awbNumber }
  });

  res.status(200).json({ success: true, data: shipment });
});

/**
 * GET /api/admin/orders/:id/shipment
 */
export const getShipment = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const shipment = await Shipment.findOne({ orderId });
  res.status(200).json({ success: true, data: shipment });
});

/**
 * PATCH /api/admin/orders/:id/shipment
 * Fallback manual update of carrier / status
 */
export const updateShipment = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;
  const { status, carrier, trackingNumber, trackingUrl } = req.body;

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const order = await Order.findById(orderId);
  if (!order) throw new AppError('Order not found', 404);

  const shipment = await Shipment.findOne({ orderId: order._id });
  if (!shipment) throw new AppError('Shipment not found for this order', 404);

  const hasTrackingMutation =
    carrier !== undefined || trackingNumber !== undefined || trackingUrl !== undefined;
  const hasStatusMutation = status !== undefined && status !== shipment.status;

  if (hasTrackingMutation && shipment.provider !== 'manual') {
    throw new AppError(
      'Cannot overwrite carrier or tracking details on a provider-managed shipment.',
      400,
      'PROVIDER_SHIPMENT_TRACKING_IMMUTABLE'
    );
  }

  if (TERMINAL_SHIPMENT_STATUSES.has(shipment.status) && (hasStatusMutation || hasTrackingMutation)) {
    throw new AppError(
      `Shipment is in terminal state ${shipment.status} and cannot be modified`,
      400,
      'INVALID_SHIPMENT_TRANSITION'
    );
  }

  if (status) {
    // Only accept known carrier states matching Shipment.ts enum (RTO/CANCELLED must go through cancel/webhook flows)
    const SHIPMENT_STATUS_WHITELIST = ['PENDING', 'LABEL_CREATED', 'PICKUP_REQUESTED', 'PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'NDR'];
    if (!SHIPMENT_STATUS_WHITELIST.includes(status)) {
      throw new AppError(`Invalid or restricted manual shipment status: ${status}`, 400);
    }
    if ((shipment.provider === 'manual' || shipment.isManualDispatch) && hasStatusMutation) {
      const MANUAL_NEXT_STATUS: Record<string, string[]> = {
        PENDING: ['LABEL_CREATED'],
        LABEL_CREATED: ['PICKUP_REQUESTED', 'PICKED_UP', 'SHIPPED', 'DELIVERED'],
        PICKUP_REQUESTED: ['PICKED_UP', 'SHIPPED', 'DELIVERED'],
        PICKED_UP: ['SHIPPED', 'IN_TRANSIT', 'DELIVERED'],
        SHIPPED: ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'],
        IN_TRANSIT: ['OUT_FOR_DELIVERY', 'NDR', 'DELIVERED'],
        OUT_FOR_DELIVERY: ['DELIVERED', 'NDR'],
        NDR: ['OUT_FOR_DELIVERY', 'DELIVERED'],
      };
      const allowedNext = MANUAL_NEXT_STATUS[shipment.status] || [];
      if (!allowedNext.includes(status)) {
        throw new AppError(
          `Manual shipment transition from ${shipment.status} to ${status} is not allowed. Advance sequentially.`,
          400,
          'INVALID_SHIPMENT_TRANSITION'
        );
      }
    }
    if (status === 'DELIVERED') {
      if (order.paymentStatus !== 'PAID') {
        throw new AppError('Cannot mark shipment DELIVERED while order payment is not PAID', 400, 'ORDER_NOT_PAID');
      }
      if (!DELIVERABLE_ORDER_STATUSES.has(order.status)) {
        console.warn(`[SHIPMENT] Refusing manual DELIVERED transition for order ${order.orderNumber} in state ${order.status}`);
        throw new AppError(
          `Cannot mark shipment DELIVERED when order status is ${order.status}`,
          400,
          'INVALID_ORDER_STATE'
        );
      }
    }
    const transition = evaluateShipmentTransition(shipment.status, status, order);
    if (!transition.shouldUpdate && status !== shipment.status) {
      throw new AppError(
        transition.reason || `Invalid shipment status transition from ${shipment.status} to ${status}`,
        400,
        'INVALID_SHIPMENT_TRANSITION'
      );
    }
  }

  if (carrier) shipment.carrier = carrier.trim();
  if (trackingNumber) {
    shipment.trackingNumber = trackingNumber.trim();
    shipment.awbNumber = trackingNumber.trim();
  }
  if (trackingUrl !== undefined) shipment.trackingUrl = trackingUrl.trim();

  if (status) {
    shipment.status = status;
    shipment.trackingHistory.push({
      status,
      description: `Shipment status updated to ${status} by admin`,
      timestamp: new Date()
    });

    if (status === 'DELIVERED') {
      shipment.deliveredAt = shipment.deliveredAt || new Date();
      if (order.status !== 'DELIVERED') {
        if (order.paymentStatus !== 'PAID') {
          console.warn(`[SHIPMENT] Skipping DELIVERED transition for unpaid order ${order.orderNumber} (${order.paymentStatus})`);
        } else {
          order.status = 'DELIVERED';
          if (!order.deliveredAt) order.deliveredAt = new Date();
          await order.save();

          const { creditLoyaltyForOrder } = await import('../services/loyalty/loyaltyService');
          await creditLoyaltyForOrder(order._id).catch((err: unknown) => {
            console.error('[Shipment] creditLoyaltyForOrder failed after manual DELIVERED:', err);
          });

          if (shipment.provider === 'manual' || shipment.isManualDispatch) {
            await AuditLog.create({
              actorId: req.user!.id,
              actorRole: req.user!.role,
              action: 'ADMIN_MANUAL_SHIPMENT_DELIVERED',
              entityType: 'ORDER',
              entityId: order._id,
              metadata: { shipmentId: shipment._id, awbNumber: shipment.awbNumber },
            }).catch((err: unknown) => {
              console.error('[AUDIT] ADMIN_MANUAL_SHIPMENT_DELIVERED write failed:', err);
            });
          }

          try {
            const customer = await User.findById(order.userId).select('name email');
            if (customer && customer.email) {
              notificationService.notify({
                eventType: 'ORDER_DELIVERED',
                entityType: 'ORDER',
                entityId: order._id,
                recipientEmail: customer.email,
                idempotencyKey: `ORDER_DELIVERED:${order._id}`,
                data: {
                  customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                  orderNumber: order.orderNumber,
                  userId: order.userId,
                },
              });
            }
          } catch (notifErr) {
            console.warn('[Shipment] Failed to dispatch ORDER_DELIVERED notification:', notifErr);
          }
        }
      }
    } else if (['SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(status)) {
      if (order.status === 'PROCESSING') {
        order.status = 'SHIPPED';
        await order.save();

        try {
          const customer = await User.findById(order.userId).select('name email');
          if (customer && customer.email) {
            notificationService.notify({
              eventType: 'ORDER_SHIPPED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail: customer.email,
              idempotencyKey: `ORDER_SHIPPED:${order._id}`,
              data: {
                customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                carrier: shipment.carrier || 'Standard Courier',
                trackingNumber: shipment.awbNumber || 'N/A',
                userId: order.userId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[Shipment] Failed to dispatch ORDER_SHIPPED notification:', notifErr);
        }
      }
    }
  }

  shipment.updatedBy = req.user!.id as any;
  await shipment.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_SHIPMENT_UPDATED',
    entityType: 'ORDER',
    entityId: order._id,
    metadata: { shipmentId: shipment._id, status: shipment.status }
  });

  res.status(200).json({ success: true, data: shipment });
});
