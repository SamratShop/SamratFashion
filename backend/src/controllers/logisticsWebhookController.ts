import { Request, Response } from 'express';
import crypto from 'crypto';
import { Shipment } from '../models/Shipment';
import { ReverseShipment } from '../models/ReverseShipment';
import { Order } from '../models/Order';
import { User } from '../models/User';
import { LogisticsEventLog } from '../models/LogisticsEventLog';
import { notificationService } from '../services/notifications/notificationService';
import { catchAsync } from '../utils/catchAsync';
import { AppError } from '../utils/AppError';
import { settleRtoCancellation } from '../services/orderCancellationService';
import {
  DELIVERABLE_ORDER_STATUSES,
  evaluateShipmentTransition,
  TERMINAL_ORDER_STATUSES,
} from '../services/logistics/shipmentStateMachine';

/**
 * POST /api/webhooks/logistics
 * Carrier push webhook handler supporting NimbusPost and standard carrier formats.
 */
export const handleLogisticsWebhook = catchAsync(async (req: Request, res: Response) => {
  const secret = process.env.NIMBUSPOST_WEBHOOK_SECRET || process.env.DELHIVERY_WEBHOOK_SECRET || process.env.LOGISTICS_WEBHOOK_SECRET;
  if (!secret || !secret.trim()) {
    throw new AppError('Logistics webhook secret is missing in server environment', 500);
  }
  const effectiveSecret = secret.trim();
  const signature = req.headers['x-nimbus-signature'] || req.headers['x-hmac-sha256'] || req.headers['x-logistics-signature'] || req.headers['x-shipment-signature'] || req.headers['x-delhivery-signature'];

  let rawBodyString: string;
  if (Buffer.isBuffer(req.body)) {
    rawBodyString = req.body.toString('utf8');
  } else if (typeof req.body === 'string') {
    rawBodyString = req.body;
  } else {
    rawBodyString = JSON.stringify(req.body || {});
  }

  // 1. Mandatory Signature Verification
  const rawSigHeader = typeof signature === 'string' ? signature : Array.isArray(signature) ? signature[0] : '';
  if (!rawSigHeader) {
    throw new AppError('Missing logistics webhook signature header', 400);
  }

  const rawSig = (rawSigHeader.startsWith('sha256=') ? rawSigHeader.slice(7) : rawSigHeader).toLowerCase().trim();
  const expectedSignature = crypto
    .createHmac('sha256', effectiveSecret)
    .update(rawBodyString)
    .digest('hex');

  const sigBuf = Buffer.from(rawSig, 'utf8');
  const expBuf = Buffer.from(expectedSignature, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError('Invalid logistics webhook signature', 400);
  }

  // Parse fields from standard or Delhivery payload
  let body: any = req.body || {};
  if (Buffer.isBuffer(req.body) || typeof req.body === 'string') {
    try {
      body = JSON.parse(rawBodyString);
    } catch (e) {
      body = {};
    }
  }

  const awb = (body.awb || body.awbNumber || body.waybill || body.trackingNumber || body.shipment?.awb || body.Shipment?.Waybill || '').toString().trim();
  const rawStatus = (body.shipStatus || body.status || body.order_status || body.orderStatus || body.latest?.shipStatus || body.Shipment?.Status?.Status || body.ScanDetail?.ScanType || '').toString().trim();
  const location = (body.location || body.latest?.location || body.ScanDetail?.ScannedLocation || '').toString().trim();
  const description = (body.message || body.description || body.latest?.message || body.ScanDetail?.Instructions || body.StatusMessage || `Status: ${rawStatus}`).toString().trim();
  const timestamp = body.timestamp || body.eventTime || body.latest?.eventTime || body.ScanDetail?.ScanDateTime || Date.now();
  const providerEventId = (req.headers['x-nimbus-delivery'] || body.providerEventId || body.eventId || `${awb}_${rawStatus}_${timestamp}`).toString().trim();

  if (!awb || !rawStatus) {
    throw new AppError('Missing required awbNumber/waybill or status in webhook payload', 400);
  }

  // 2. Event Idempotency Check (only short-circuit if previously completed)
  const existingLog = await LogisticsEventLog.findOne({ providerEventId });
  if (existingLog?.processed) {
    return res.status(200).json({ success: true, message: 'Event already processed (idempotent duplicate)' });
  }

  // 3. Find Target Shipment
  // 3. Find Target Forward Shipment or Reverse Shipment
  const shipment = await Shipment.findOne({ $or: [{ awbNumber: awb }, { trackingNumber: awb }] });
  if (!shipment) {
    const reverseShipment = await ReverseShipment.findOne({ awbNumber: awb });
    if (reverseShipment) {
      return handleReverseShipmentWebhook(req, res, reverseShipment, {
        awb,
        rawStatus,
        location,
        description,
        timestamp,
        providerEventId
      });
    }
    return res.status(404).json({ success: false, message: 'Shipment not found for AWB' });
  }

  // 4. Map Carrier Status to Internal Status using explicit mapping (never invent transitions for unknown scans)
  const statusUpper = rawStatus.toUpperCase().replace(/\s+/g, '_');
  const CARRIER_STATUS_MAP: Record<string, string> = {
    LABEL_CREATED: 'LABEL_CREATED',
    MANIFESTED: 'LABEL_CREATED',
    PICKUP_REQUESTED: 'PICKUP_REQUESTED',
    PICKUP_SCHEDULED: 'PICKUP_REQUESTED',
    PICKED_UP: 'PICKED_UP',
    ACCEPTED: 'PICKED_UP',
    SHIPMENT_PICKED: 'PICKED_UP',
    SHIPPED: 'SHIPPED',
    DISPATCHED: 'SHIPPED',
    IN_TRANSIT: 'IN_TRANSIT',
    'IN-TRANSIT': 'IN_TRANSIT',
    OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
    DELIVERED: 'DELIVERED',
    NDR: 'NDR',
    UNDELIVERED: 'NDR',
    NOT_DELIVERED: 'NDR',
    FAILED: 'NDR',
    RTO: 'RTO',
    CANCELLED: 'CANCELLED',
  };

  const mappedStatus = CARRIER_STATUS_MAP[statusUpper] || null;

  // 5. Append Tracking History Event (dedupe by providerEventId)
  const eventTime = new Date(timestamp);
  if (!shipment.trackingHistory.some((h: any) => h.providerEventId === providerEventId)) {
    shipment.trackingHistory.push({
      status: mappedStatus || shipment.status,
      location,
      description: description || `Status: ${rawStatus}`,
      timestamp: eventTime,
      providerEventId
    });
  }

  // State machine transition evaluation: Prevent regression, terminal-state resurrection, and unpaid/cancelled DELIVERED transitions
  const order = await Order.findById(shipment.orderId);
  const transition = evaluateShipmentTransition(shipment.status, mappedStatus, order);
  const isCatchupDelivered =
    mappedStatus === 'DELIVERED' &&
    order?.status === 'DELIVERED' &&
    order.paymentStatus === 'PAID' &&
    shipment.status !== 'DELIVERED';
  const isOrderCatchup =
    (mappedStatus === 'DELIVERED' &&
      shipment.status === 'DELIVERED' &&
      Boolean(order && order.paymentStatus === 'PAID' && DELIVERABLE_ORDER_STATUSES.has(order.status))) ||
    ((mappedStatus === 'RTO' || mappedStatus === 'CANCELLED') &&
      shipment.status === mappedStatus &&
      Boolean(order && !TERMINAL_ORDER_STATUSES.has(order.status)));

  if (!transition.shouldUpdate && !isCatchupDelivered && !isOrderCatchup) {
    if (mappedStatus && mappedStatus !== shipment.status) {
      console.warn(`[LOGISTICS WEBHOOK] Ignoring transition for AWB ${awb}: ${transition.reason}`);
    }
  } else if (mappedStatus) {
    if (transition.shouldUpdate || isCatchupDelivered) {
      shipment.status = mappedStatus as any;
      if (mappedStatus === 'DELIVERED') {
        shipment.deliveredAt = shipment.deliveredAt || eventTime;
      } else if (['PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(mappedStatus)) {
        shipment.shippedAt = shipment.shippedAt || eventTime;
      }
      // Save shipment BEFORE order so a failure in shipment.save() never leaves order DELIVERED with pre-DELIVERED shipment
      await shipment.save();
    }

    // 7. Synchronize Order Status State Machine
    if (mappedStatus === 'DELIVERED') {
      if (order && order.paymentStatus === 'PAID' && DELIVERABLE_ORDER_STATUSES.has(order.status)) {
        order.status = 'DELIVERED';
        if (!order.deliveredAt) {
          order.deliveredAt = shipment.deliveredAt || eventTime;
        }
        await order.save();

        const { creditLoyaltyForOrder } = await import('../services/loyalty/loyaltyService');
        await creditLoyaltyForOrder(order._id).catch(() => {});

        try {
          const customer = await User.findById(order.userId).select('name email').lean();
          const recipientEmail = customer?.email || (order as any).shippingAddress?.email;
          if (recipientEmail) {
            notificationService.notify({
              eventType: 'ORDER_DELIVERED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail,
              idempotencyKey: `ORDER_DELIVERED:${order._id}`,
              data: {
                customerName: customer?.name || order.shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                userId: order.userId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[LogisticsWebhook] Failed to dispatch ORDER_DELIVERED notification:', notifErr);
        }
      }
    } else if (mappedStatus === 'RTO' || mappedStatus === 'CANCELLED') {
      if (order && !TERMINAL_ORDER_STATUSES.has(order.status)) {
        const rtoReason =
          mappedStatus === 'RTO'
            ? 'Courier RTO (Return to Origin)'
            : 'Shipment cancelled by courier';
        order.status = 'CANCELLED';
        if (!order.cancelledAt) order.cancelledAt = eventTime;
        if (!order.cancellationSource) order.cancellationSource = 'SYSTEM';
        if (!order.cancellationReason) order.cancellationReason = rtoReason;
        await order.save();
        await settleRtoCancellation(order, {
          source: 'SYSTEM',
          reason: order.cancellationReason || rtoReason,
        });
      }
    } else if (['PICKED_UP', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(mappedStatus)) {
      shipment.shippedAt = shipment.shippedAt || eventTime;
      if (order && ['PROCESSING', 'CONFIRMED'].includes(order.status)) {
        order.status = 'SHIPPED';
        await order.save();

        try {
          const customer = await User.findById(order.userId).select('name email').lean();
          const recipientEmail = customer?.email || (order as any).shippingAddress?.email;
          if (recipientEmail) {
            notificationService.notify({
              eventType: 'ORDER_SHIPPED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail,
              idempotencyKey: `ORDER_SHIPPED:${order._id}`,
              data: {
                customerName: customer?.name || order.shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                carrier: (shipment as any).courierName || 'NimbusPost',
                trackingNumber: shipment.awbNumber || awb,
                userId: order.userId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[LogisticsWebhook] Failed to dispatch ORDER_SHIPPED notification:', notifErr);
        }
      }
    }
  }
  await shipment.save();

  // Record idempotency log only after shipment.save() succeeds
  await LogisticsEventLog.findOneAndUpdate(
    { providerEventId },
    {
      $set: {
        provider: (shipment.provider || 'nimbuspost').toUpperCase(),
        awbNumber: awb,
        eventType: mappedStatus || shipment.status,
        payload: req.body,
        processed: true,
        processedAt: new Date()
      }
    },
    { upsert: true }
  );

  res.status(200).json({
    success: true,
    message: 'Logistics webhook processed successfully',
    data: { awbNumber: awb, status: shipment.status }
  });
});

/**
 * Handler for NimbusPost / Courier reverse shipment tracking scans
 * Maintains strict status separation: delivery to warehouse does NOT trigger automated refunds/restock.
 */
async function handleReverseShipmentWebhook(
  req: Request,
  res: Response,
  reverseShipment: any,
  data: { awb: string; rawStatus: string; location: string; description: string; timestamp: any; providerEventId: string }
) {
  const statusUpper = data.rawStatus.toUpperCase().replace(/\s+/g, '_');
  const REVERSE_STATUS_MAP: Record<string, string> = {
    LABEL_CREATED: 'REVERSE_REQUESTED',
    MANIFESTED: 'REVERSE_REQUESTED',
    PICKUP_REQUESTED: 'PICKUP_SCHEDULED',
    PICKUP_SCHEDULED: 'PICKUP_SCHEDULED',
    OUT_FOR_PICKUP: 'OUT_FOR_PICKUP',
    PICKED_UP: 'PICKED_UP',
    ACCEPTED: 'PICKED_UP',
    SHIPMENT_PICKED: 'PICKED_UP',
    SHIPPED: 'IN_TRANSIT',
    DISPATCHED: 'IN_TRANSIT',
    IN_TRANSIT: 'IN_TRANSIT',
    REACHED_DESTINATION: 'REACHED_DESTINATION',
    OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
    DELIVERED: 'DELIVERED_TO_WAREHOUSE',
    DELIVERED_TO_WAREHOUSE: 'DELIVERED_TO_WAREHOUSE',
    CANCELLED: 'CANCELLED',
    FAILED: 'FAILED'
  };

  const mappedStatus = REVERSE_STATUS_MAP[statusUpper] || reverseShipment.status;
  const eventTime = new Date(data.timestamp);

  // 1. Append Tracking History (dedupe by providerEventId)
  if (!reverseShipment.trackingHistory.some((h: any) => h.providerEventId === data.providerEventId)) {
    reverseShipment.trackingHistory.push({
      status: mappedStatus,
      location: data.location,
      description: data.description,
      timestamp: eventTime,
      providerEventId: data.providerEventId
    });
  }

  // 3. Update Reverse Shipment Status
  if (reverseShipment.status !== 'DELIVERED_TO_WAREHOUSE' && reverseShipment.status !== 'CANCELLED') {
    reverseShipment.status = mappedStatus;
    if (mappedStatus === 'DELIVERED_TO_WAREHOUSE') {
      reverseShipment.deliveredToWarehouseAt = eventTime;
    }
  }
  reverseShipment.lastTrackingSyncAt = new Date();
  await reverseShipment.save();

  // Record idempotency log only after reverseShipment.save() succeeds
  await LogisticsEventLog.findOneAndUpdate(
    { providerEventId: data.providerEventId },
    {
      $set: {
        provider: (reverseShipment.provider || 'NIMBUSPOST').toUpperCase(),
        awbNumber: data.awb,
        eventType: `REVERSE_${mappedStatus}`,
        payload: req.body,
        processed: true,
        processedAt: new Date()
      }
    },
    { upsert: true }
  );

  return res.status(200).json({
    success: true,
    message: 'Reverse shipment tracking webhook processed successfully',
    data: { awbNumber: data.awb, status: reverseShipment.status }
  });
}
