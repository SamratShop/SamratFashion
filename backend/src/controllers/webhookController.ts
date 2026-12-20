import { Request, Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { WebhookEvent, startEventLeaseHeartbeat, LeaseHeartbeat } from '../models/WebhookEvent';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Payment } from '../models/Payment';
import { Order } from '../models/Order';
import { Refund, IRefund } from '../models/Refund';
import { DuplicateCaptureRefund, IDuplicateCaptureRefund } from '../models/DuplicateCaptureRefund';
import { razorpayProvider } from '../services/payment/RazorpayProvider';
import { processPaymentSuccess, clearPaymentReconciliationIfSettled } from '../services/payment/paymentProcessor';
import { InventoryAllocationService } from '../services/inventory/inventoryAllocationService';
import { transitionPaymentReservation, applyProviderRefundSettlement, resolveSettlementPolicy, resolveRefundReservationId, syncReturnRequestWithRefund, tryIssueCreditNotePostCommit } from '../services/payment/refundService';
import { AppError } from '../utils/AppError';
export interface RefundEntity {
  id: string;
  payment_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  notes?: Record<string, string>;
  error_description?: string;
}

export type WebhookProcessingOutcome =
  | 'PROCESSED'
  | 'IGNORED'
  | 'RETRYABLE'
  | 'RECONCILIATION_REQUIRED';

export interface WebhookProcessingResult {
  outcome: WebhookProcessingOutcome;
  reason?: string;
  postCommitRefund?: IRefund;
}

async function handleDuplicateCaptureRefundWebhook(
  refundEntity: RefundEntity,
  targetStatus: 'PROCESSED' | 'FAILED',
  session?: mongoose.ClientSession
): Promise<WebhookProcessingResult | null> {
  const internalId = refundEntity.notes?.duplicate_capture_refund_id;
  let duplicateRefund = internalId && mongoose.Types.ObjectId.isValid(internalId)
    ? await DuplicateCaptureRefund.findById(internalId).session(session || null)
    : null;

  if (!duplicateRefund && refundEntity.id) {
    duplicateRefund = await DuplicateCaptureRefund.findOne({ razorpayRefundId: refundEntity.id }).session(session || null);
  }
  if (!duplicateRefund && refundEntity.payment_id) {
    const candidates = await DuplicateCaptureRefund.find({
      capturePaymentId: refundEntity.payment_id,
      status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] },
    }).session(session || null);
    if (candidates.length === 1) {
      duplicateRefund = candidates[0];
    } else if (candidates.length > 1) {
      const expectedPaise = Math.round(refundEntity.amount || 0);
      const amountMatches = candidates.filter(item => Math.round(item.amount * 100) === expectedPaise);
      if (amountMatches.length === 1) duplicateRefund = amountMatches[0];
      else return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Ambiguous duplicate-capture refund correlation' };
    }
  }

  if (!duplicateRefund) return null;
  if (duplicateRefund.capturePaymentId !== refundEntity.payment_id) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Duplicate-capture refund payment ID mismatch' };
  }
  if (Math.round(duplicateRefund.amount * 100) !== refundEntity.amount) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Duplicate-capture refund amount mismatch' };
  }
  if (duplicateRefund.currency.trim().toUpperCase() !== (refundEntity.currency || '').trim().toUpperCase()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Duplicate-capture refund currency mismatch' };
  }
  if (duplicateRefund.razorpayRefundId && duplicateRefund.razorpayRefundId !== refundEntity.id) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Duplicate-capture provider refund ID conflict' };
  }

  if (duplicateRefund.status === 'PROCESSED') {
    return targetStatus === 'PROCESSED'
      ? { outcome: 'PROCESSED', reason: 'DUPLICATE_CAPTURE_REFUND_ALREADY_SETTLED' }
      : { outcome: 'RECONCILIATION_REQUIRED', reason: 'Processed duplicate-capture refund received a contradictory failed event' };
  }
  if (duplicateRefund.status === 'FAILED' && targetStatus === 'FAILED') {
    return { outcome: 'PROCESSED', reason: 'DUPLICATE_CAPTURE_REFUND_ALREADY_FAILED' };
  }

  const allowedStatuses: IDuplicateCaptureRefund['status'][] = targetStatus === 'PROCESSED'
    ? ['PENDING', 'PROCESSING', 'UNKNOWN', 'FAILED']
    : ['PENDING', 'PROCESSING', 'UNKNOWN'];
  const updateFilter: Record<string, unknown> = {
    _id: duplicateRefund._id,
    status: { $in: allowedStatuses },
    $or: [
      { razorpayRefundId: { $exists: false } },
      { razorpayRefundId: null },
      { razorpayRefundId: refundEntity.id },
    ],
  };
  const updatedRefund = await DuplicateCaptureRefund.findOneAndUpdate(
    updateFilter,
    {
      $set: {
        status: targetStatus,
        razorpayRefundId: refundEntity.id,
        ...(targetStatus === 'FAILED'
          ? { failureReason: refundEntity.error_description || 'Razorpay reported duplicate-capture refund failure' }
          : { processedAt: new Date() }),
      },
      $unset: {
        claimToken: 1,
        claimExpiresAt: 1,
        ...(targetStatus === 'PROCESSED' ? { failureReason: 1 } : { processedAt: 1 }),
      },
    },
    { session: session || undefined, returnDocument: 'after' }
  );
  if (!updatedRefund) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Duplicate-capture refund state changed during webhook processing' };
  }

  await PaymentAttempt.updateOne(
    { _id: duplicateRefund.paymentAttemptId },
    {
      $set: {
        status: targetStatus === 'PROCESSED' ? 'FAILED' : 'PROCESSING',
        failureCode: targetStatus === 'PROCESSED'
          ? 'DUPLICATE_CAPTURE_REFUNDED'
          : 'DUPLICATE_CAPTURE_REFUND_FAILED',
        failureReason: targetStatus === 'PROCESSED'
          ? `Duplicate capture refunded as ${refundEntity.id}`
          : refundEntity.error_description || 'Razorpay reported duplicate-capture refund failure',
      },
    },
    { session: session || undefined }
  );
  if (targetStatus === 'PROCESSED') {
    await clearPaymentReconciliationIfSettled(duplicateRefund.paymentId, session);
  }
  return { outcome: 'PROCESSED' };
}

export const razorpayWebhook = async (req: Request, res: Response): Promise<void> => {
  const signatureHeader = req.headers['x-razorpay-signature'];
  const signature = typeof signatureHeader === 'string' ? signatureHeader : undefined;
  if (!signature) {
    res.status(400).send('Missing signature');
    return;
  }

  // req.body should be a Buffer because of express.raw
  const rawBody = req.body.toString('utf8');
  const isValid = razorpayProvider.verifyWebhookSignature(rawBody, signature);

  if (!isValid) {
    res.status(400).send('Invalid signature');
    return;
  }
  interface WebhookPayload {
    [key: string]: unknown;
    event?: string;
    event_id?: string;
    payload?: {
      payment?: {
        entity?: {
          id: string;
          order_id: string;
          error_code?: string;
          error_description?: string;
        };
      };
      refund?: {
        entity?: RefundEntity;
      };
    };
  }

  let payload: WebhookPayload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    res.status(400).send('Invalid JSON payload');
    return;
  }
  const eventIdHeader = req.headers['x-razorpay-event-id'];
  const eventId = (typeof eventIdHeader === 'string' ? eventIdHeader : undefined) || payload?.event_id;
  const eventType = payload?.event;

  // M1: Supported events MUST have a stable provider event ID. If absent, reject without processing!
  if (!eventId) {
    res.status(400).send('Missing stable provider event ID');
    return;
  }
  // Idempotency & Inbox Recovery: Lease-based claim ensures crash recovery and prevents concurrency
  const leaseDurationMs = Number(process.env.WEBHOOK_LEASE_DURATION_MS) || 60_000;
  const now = new Date();
  const leaseExpiry = new Date(Date.now() + leaseDurationMs);
  const leaseToken = `lease_${crypto.randomUUID()}`;
  let claimedDocId: mongoose.Types.ObjectId | null = null;
  let heartbeat: LeaseHeartbeat | null = null;

  if (eventId) {
    try {
      const created = await WebhookEvent.create({
        eventId,
        provider: 'RAZORPAY',
        eventType,
        status: 'PROCESSING',
        leaseToken,
        processingLockExpiresAt: leaseExpiry,
        processingAttempts: 1,
        payload
      });
      claimedDocId = created._id as mongoose.Types.ObjectId;
    } catch (evtErr: unknown) {
      let isDup = false;
      if (evtErr && typeof evtErr === 'object' && 'code' in evtErr) {
        const codeVal = (evtErr as { code: unknown }).code;
        if (codeVal === 11000) isDup = true;
      }
      if (!isDup) {
        res.status(500).send('Internal Server Error');
        return;
      }

      // Duplicate arrival: Check existing event status
      const existing = await WebhookEvent.findOne({ provider: 'RAZORPAY', eventId });
      if (existing?.status === 'PROCESSED') {
        res.status(200).send('Event already processed');
        return;
      }

      // Reclaim lease if previous worker crashed (lease expired) or failed
      const reclaimed = await WebhookEvent.findOneAndUpdate(
        {
          provider: 'RAZORPAY',
          eventId,
          $or: [
            { status: 'FAILED' },
            { status: 'PROCESSING', processingLockExpiresAt: { $lt: now } }
          ]
        },
        {
          $set: {
            status: 'PROCESSING',
            leaseToken,
            processingLockExpiresAt: leaseExpiry
          },
          $inc: { processingAttempts: 1 }
        },
        { returnDocument: 'after' }
      );

      if (!reclaimed) {
        // An active worker is currently executing within a valid lease window
        res.status(200).send('Event currently being processed');
        return;
      }
      claimedDocId = reclaimed._id as mongoose.Types.ObjectId;
    }
  }

  if (claimedDocId) {
    heartbeat = startEventLeaseHeartbeat(claimedDocId, leaseToken, leaseDurationMs);
  }

  try {
    const result = await processSupportedWebhookEvent(eventType || '', payload);
    if (result.outcome === 'PROCESSED' && result.postCommitRefund) {
      await tryIssueCreditNotePostCommit(result.postCommitRefund);
    }
    if (claimedDocId) {
      if (heartbeat?.hasLostLease()) {
        console.warn(`[WEBHOOK] Worker lost lease ownership for event ${eventId}; aborting terminal update.`);
        res.status(500).send('Lease ownership lost during processing');
        return;
      }

      if (result.outcome === 'PROCESSED') {
        const updateRes = await WebhookEvent.updateOne(
          {
            _id: claimedDocId,
            status: 'PROCESSING',
            leaseToken,
            processingLockExpiresAt: { $gt: new Date() }
          },
          {
            $set: {
              status: 'PROCESSED',
              processedAt: new Date(),
              expiresAt: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000)
            },
            $unset: {
              lastError: 1,
              nextRetryAt: 1
            }
          }
        );
        if (updateRes.matchedCount === 0) {
          console.warn(`[WEBHOOK] Stale worker lost lease ownership for event ${eventId}; update to PROCESSED fenced out.`);
        }
      } else if (result.outcome === 'IGNORED') {
        const updateRes = await WebhookEvent.updateOne(
          {
            _id: claimedDocId,
            status: 'PROCESSING',
            leaseToken,
            processingLockExpiresAt: { $gt: new Date() }
          },
          {
            $set: {
              status: 'IGNORED',
              processedAt: new Date(),
              expiresAt: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000)
            },
            $unset: {
              lastError: 1,
              nextRetryAt: 1
            }
          }
        );
        if (updateRes.matchedCount === 0) {
          console.warn(`[WEBHOOK] Stale worker lost lease ownership for event ${eventId}; update to IGNORED fenced out.`);
        }
      } else {
        const updateRes = await WebhookEvent.updateOne(
          {
            _id: claimedDocId,
            status: 'PROCESSING',
            leaseToken,
            processingLockExpiresAt: { $gt: new Date() }
          },
          {
            $set: {
              status: 'FAILED',
              lastError: result.reason || 'Webhook processing requires reconciliation'
            },
            $unset: { expiresAt: 1 }
          }
        );
        if (updateRes.matchedCount === 0) {
          console.warn(`[WEBHOOK] Stale worker lost lease ownership for event ${eventId}; update to FAILED fenced out.`);
        }
      }
    }
    if (result.outcome === 'PROCESSED' || result.outcome === 'IGNORED') {
      res.status(200).send('OK');
    } else {
      res.status(500).send(result.reason || 'Webhook processing requires reconciliation');
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('Webhook error:', msg);
    if (claimedDocId) {
      const updateRes = await WebhookEvent.updateOne(
        {
          _id: claimedDocId,
          status: 'PROCESSING',
          leaseToken,
          processingLockExpiresAt: { $gt: new Date() }
        },
        {
          $set: {
            status: 'FAILED',
            lastError: msg
          },
          $unset: { expiresAt: 1 }
        }
      );
      if (updateRes.matchedCount === 0) {
        console.warn(`[WEBHOOK] Stale worker lost lease ownership for event ${eventId}; error update to FAILED fenced out.`);
      }
    }
    res.status(500).send('Internal Server Error');
  } finally {
    if (heartbeat) {
      heartbeat.stop();
    }
  }
};

/**
 * DB-side handling of a Razorpay `refund.processed` event. Exported separately
 * from the HTTP endpoint so the transition logic can be unit-tested directly
 * with a stubbed entity (no signature/HTTP harness needed).
 */
/**
 * Shared webhook event processor used by both normal HTTP delivery and recovery inbox replay.
 */
export async function processSupportedWebhookEvent(
  eventType: string,
  payload: Record<string, unknown>,
  options: { session?: mongoose.ClientSession } = {}
): Promise<WebhookProcessingResult> {
  const pObj = payload.payload as Record<string, unknown> | undefined;

  if (eventType === 'payment.authorized') {
    const paymentEntity = (pObj?.payment as Record<string, unknown> | undefined)?.entity as {
      order_id?: unknown;
      id?: unknown;
      amount?: unknown;
      currency?: unknown;
    } | undefined;
    if (
      typeof paymentEntity?.order_id !== 'string' ||
      !paymentEntity.order_id ||
      typeof paymentEntity.id !== 'string' ||
      !paymentEntity.id
    ) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: 'Authorized payment event is missing its gateway order or payment identity',
      };
    }

    const gatewayOrderId = paymentEntity.order_id;
    const gatewayPaymentId = paymentEntity.id;
    const gatewayCurrency =
      typeof paymentEntity.currency === 'string' && paymentEntity.currency.trim()
        ? paymentEntity.currency.trim().toUpperCase()
        : 'INR';

    const attempt = await PaymentAttempt.findOne({ razorpayOrderId: gatewayOrderId }).lean();
    if (!attempt) {
      console.error(
        `[WEBHOOK] CRITICAL: payment.authorized for unknown gateway order ${gatewayOrderId} (payment ${gatewayPaymentId}); manual reconciliation required.`
      );
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `No local PaymentAttempt found for authorized order ${gatewayOrderId}`,
      };
    }

    const expectedPaise = Math.round((attempt.amount || 0) * 100);
    const entityPaise =
      typeof paymentEntity.amount === 'number' && Number.isFinite(paymentEntity.amount) && paymentEntity.amount > 0
        ? Math.round(paymentEntity.amount)
        : expectedPaise;

    if (gatewayCurrency !== 'INR' || expectedPaise <= 0 || entityPaise !== expectedPaise) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `Authorized payment amount/currency mismatch (${gatewayCurrency} ${entityPaise} vs expected INR ${expectedPaise})`,
      };
    }

    const orderForAuth = await Order.findById(attempt.orderId)
      .select('status paymentStatus total')
      .lean();
    if (!orderForAuth || orderForAuth.status === 'CANCELLED' || orderForAuth.status === 'EXPIRED') {
      return {
        outcome: 'IGNORED',
        reason: `Skipped auto-capture for closed order ${attempt.orderId} (${orderForAuth?.status || 'NOT_FOUND'})`,
      };
    }
    if (orderForAuth.paymentStatus === 'PAID' || orderForAuth.paymentStatus === 'REFUNDED') {
      return {
        outcome: 'IGNORED',
        reason: `Skipped auto-capture for already ${orderForAuth.paymentStatus} order ${attempt.orderId}`,
      };
    }
    const orderTotalPaise = Math.round((Number(orderForAuth.total) || 0) * 100);
    if (orderTotalPaise <= 0 || expectedPaise !== orderTotalPaise) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `Authorized payment amount (${expectedPaise} paise) does not match current order total (${orderTotalPaise} paise)`,
      };
    }

    const paymentDoc = await Payment.findById(attempt.paymentId);
    if (paymentDoc && paymentDoc.status === 'PENDING') {
      paymentDoc.status = 'AUTHORIZED';
      await paymentDoc.save();
    }

    try {
      await razorpayProvider.capturePayment(gatewayPaymentId, expectedPaise, gatewayCurrency);
    } catch (capErr: unknown) {
      const msg = capErr instanceof Error ? capErr.message : String(capErr);
      return {
        outcome: 'RETRYABLE',
        reason: `Failed to capture authorized payment ${gatewayPaymentId}: ${msg}`,
      };
    }

    const result = await processPaymentSuccess(gatewayOrderId, gatewayPaymentId);
    if (!result || !result.success) {
      return {
        outcome: 'RETRYABLE',
        reason: result?.reason || `Settlement did not succeed for authorized order ${gatewayOrderId}`,
      };
    }
    return { outcome: 'PROCESSED' };
  }

  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    const paymentEntity = (pObj?.payment as Record<string, unknown> | undefined)?.entity as {
      order_id?: unknown;
      id?: unknown;
      amount?: unknown;
      currency?: unknown;
      status?: unknown;
      captured?: unknown;
    } | undefined;
    if (
      typeof paymentEntity?.order_id !== 'string' ||
      !paymentEntity.order_id ||
      typeof paymentEntity.id !== 'string' ||
      !paymentEntity.id
    ) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: 'Captured payment event is missing its gateway order or payment identity',
      };
    }

    if (
      (typeof paymentEntity.status === 'string' &&
        paymentEntity.status.trim() !== '' &&
        paymentEntity.status.trim().toLowerCase() !== 'captured') ||
      paymentEntity.captured === false
    ) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `Webhook payment entity status (${String(paymentEntity.status ?? 'unknown')}) is not captured`,
      };
    }

    const gatewayOrderId = paymentEntity.order_id;
    const gatewayCurrency = typeof paymentEntity.currency === 'string'
      ? paymentEntity.currency.trim().toUpperCase()
      : '';
    const gatewayAmountPaise = paymentEntity.amount;
    const toPaise = (amount: unknown): number | null => {
      if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
      const paise = Math.round(amount * 100);
      return Number.isSafeInteger(paise) && Math.abs(amount * 100 - paise) < 1e-6 ? paise : null;
    };

    const attempt = await PaymentAttempt.findOne({ razorpayOrderId: gatewayOrderId })
      .session(options.session || null);
    if (!attempt || attempt.razorpayOrderId !== gatewayOrderId) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: `No exact PaymentAttempt found for gateway order ${gatewayOrderId}` };
    }
    const [order, payment, captureAttempt, capturePayment] = await Promise.all([
      Order.findById(attempt.orderId).session(options.session || null),
      Payment.findById(attempt.paymentId).session(options.session || null),
      PaymentAttempt.findOne({ razorpayPaymentId: paymentEntity.id }).session(options.session || null),
      Payment.findOne({ razorpayPaymentId: paymentEntity.id }).session(options.session || null),
    ]);
    if (
      !order ||
      order._id.toString() !== attempt.orderId.toString() ||
      !payment ||
      payment._id.toString() !== attempt.paymentId.toString() ||
      payment.orderId.toString() !== order._id.toString() ||
      payment.userId.toString() !== order.userId.toString() ||
      payment.provider !== 'RAZORPAY' ||
      (captureAttempt && captureAttempt._id.toString() !== attempt._id.toString()) ||
      (capturePayment && capturePayment._id.toString() !== payment._id.toString())
    ) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `Payment capture ${paymentEntity.id} does not have an exact attempt/order/payment association`,
      };
    }

    const gatewayAmountIsValid =
      typeof gatewayAmountPaise === 'number' &&
      Number.isSafeInteger(gatewayAmountPaise) &&
      gatewayAmountPaise > 0;
    const orderAmountPaise = toPaise(order.total);
    const attemptAmountPaise = toPaise(attempt.amount);
    const paymentAmountPaise = toPaise(payment.amount);
    const expectedCurrencies = [order.currency, attempt.currency, payment.currency]
      .map((currency) => typeof currency === 'string' ? currency.trim().toUpperCase() : '');
    if (
      !gatewayAmountIsValid ||
      orderAmountPaise === null ||
      attemptAmountPaise === null ||
      paymentAmountPaise === null ||
      gatewayAmountPaise !== orderAmountPaise ||
      orderAmountPaise !== attemptAmountPaise ||
      attemptAmountPaise !== paymentAmountPaise ||
      !/^[A-Z]{3}$/.test(gatewayCurrency) ||
      expectedCurrencies.some((currency) => !/^[A-Z]{3}$/.test(currency) || currency !== gatewayCurrency)
    ) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `Payment capture ${paymentEntity.id} amount/currency does not match its linked order, attempt, and payment`,
      };
    }

    const closedOrderCaptureAlreadyRecorded =
      (order.status === 'EXPIRED' || order.status === 'CANCELLED') &&
      attempt.status === 'CAPTURED' &&
      attempt.razorpayPaymentId === paymentEntity.id &&
      !attempt.failureCode &&
      payment.status === 'CAPTURED' &&
      payment.razorpayPaymentId === paymentEntity.id &&
      payment.reconciliationRequired === true &&
      typeof payment.reconciliationReason === 'string' &&
      payment.reconciliationReason.trim().length > 0;

    const callerOwnedTx = Boolean(options.session?.inTransaction());
    let result: any = null;
    try {
      result = await processPaymentSuccess(gatewayOrderId, paymentEntity.id, { session: options.session });
    } catch (procErr: any) {
      if (options.session?.inTransaction()) {
        await options.session.abortTransaction().catch(() => {});
      }
      if (callerOwnedTx) {
        throw procErr;
      }
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: procErr.message || 'Payment capture processing encountered an error'
      };
    }
    if (
      closedOrderCaptureAlreadyRecorded &&
      result &&
      result.success === false &&
      result.reason === 'ORDER_CANCELLED' &&
      result.reconciliationRequired === true &&
      (result.order?.status === 'EXPIRED' || result.order?.status === 'CANCELLED') &&
      result.attempt?.status === 'CAPTURED' &&
      result.attempt?.razorpayPaymentId === paymentEntity.id &&
      !result.attempt?.failureCode
    ) {
      return {
        outcome: 'PROCESSED',
        reason: 'CLOSED_ORDER_CAPTURE_ALREADY_RECORDED',
      };
    }
    if (!result || result.success !== true) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: result?.reason || 'Payment capture processing could not be verified'
      };
    }
    return { outcome: 'PROCESSED' };
  }

  if (eventType === 'payment.failed') {
    const paymentEntity = (pObj?.payment as Record<string, unknown> | undefined)?.entity as { order_id?: string; id?: string; error_code?: string; error_description?: string } | undefined;
    if (!paymentEntity?.order_id) {
      throw new AppError('Malformed payment.failed entity: missing order_id', 400);
    }
    const razorpayOrderId = paymentEntity.order_id;
    const razorpayPaymentId = paymentEntity.id;

    let attempt: any = null;
    if (razorpayPaymentId) {
      attempt = await PaymentAttempt.findOne({ razorpayPaymentId }).session(options.session || null);
    }
    const attemptMatchedByPaymentId = Boolean(attempt);

    if (attempt && attemptMatchedByPaymentId && attempt.razorpayOrderId !== razorpayOrderId) {
      return {
        outcome: 'RECONCILIATION_REQUIRED',
        reason: `Payment failure ${razorpayPaymentId} gateway order ${razorpayOrderId} does not match its linked attempt`,
      };
    }

    if (!attempt) {
      const candidateAttempts = await PaymentAttempt.find({ razorpayOrderId })
        .sort({ createdAt: 1 })
        .session(options.session || null);

      if (candidateAttempts.length === 0) {
        return { outcome: 'RECONCILIATION_REQUIRED', reason: `No PaymentAttempt found for order ${razorpayOrderId}` };
      }

      // Check if one of the candidates is an unassigned PENDING attempt
      const unassignedPending = candidateAttempts.find(
        (a) => a.status === 'PENDING' && (!a.razorpayPaymentId || a.razorpayPaymentId === razorpayPaymentId)
      );

      if (unassignedPending) {
        attempt = unassignedPending;
      } else {
        // If all attempts have distinct payment IDs or terminal states, pick one that matches razorpayPaymentId or the oldest
        attempt = candidateAttempts.find((a) => a.razorpayPaymentId === razorpayPaymentId) || candidateAttempts[0];
      }
    }

    if (attempt) {
      const [order, payment, capturedAttemptExists] = await Promise.all([
        Order.findById(attempt.orderId).session(options.session || null),
        Payment.findById(attempt.paymentId).session(options.session || null),
        PaymentAttempt.exists({
          orderId: attempt.orderId,
          status: { $in: ['CAPTURED', 'PROCESSING'] },
        }).session(options.session || null),
      ]);

      // A capture always wins over a failure notification. Razorpay can deliver a
      // `payment.failed` for an earlier attempt on the same Razorpay order after a
      // later attempt was captured (or while the capture is being applied).
      // Downgrading here would overwrite a real capture / paid order and orphan
      // captured money.
      const captureAlreadyRecorded =
        attempt.status === 'CAPTURED' ||
        attempt.status === 'PROCESSING' ||
        Boolean(attempt.razorpayPaymentId && attempt.razorpayPaymentId !== razorpayPaymentId) ||
        Boolean(capturedAttemptExists) ||
        payment?.status === 'CAPTURED' ||
        Boolean(payment?.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) ||
        (order != null && order.paymentStatus === 'PAID');

      if (captureAlreadyRecorded) {
        // If this specific attempt was PENDING with no payment ID, record the failure without touching the order
        if (attempt.status === 'PENDING' && !attempt.razorpayPaymentId) {
          attempt.status = 'FAILED';
          attempt.failureCode = paymentEntity.error_code;
          attempt.failureReason = paymentEntity.error_description;
          await attempt.save({ session: options.session || undefined });
        }
        return { outcome: 'PROCESSED' };
      }

      attempt.status = 'FAILED';
      attempt.failureCode = paymentEntity.error_code;
      attempt.failureReason = paymentEntity.error_description;
      await attempt.save({ session: options.session || undefined });

      if (payment && payment.status === 'PENDING') {
        payment.status = 'FAILED';
        await payment.save({ session: options.session || undefined });
      }

      if (order && order.paymentStatus === 'PENDING') {
        order.paymentStatus = 'FAILED';
        await order.save({ session: options.session || undefined });

        try {
          const User = mongoose.model('User');
          const customer = await User.findById(order.userId).select('name email');
          if (customer && customer.email) {
            const { notificationService } = require('../services/notifications/notificationService');
            notificationService.notify({
              eventType: 'PAYMENT_FAILED',
              entityType: 'PAYMENT',
              entityId: order._id,
              recipientEmail: customer.email,
              idempotencyKey: `PAYMENT_FAILED:${order._id}`,
              data: {
                customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                amount: order.total,
                reason: paymentEntity.error_description || 'Payment failed at gateway',
                userId: order.userId,
              },
            });
          }
        } catch (notifErr) {
          console.warn('[WEBHOOK] Failed to dispatch PAYMENT_FAILED notification:', notifErr);
        }
      }
      return { outcome: 'PROCESSED' };
    }
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `No PaymentAttempt found for order ${razorpayOrderId}` };
  }

  if (eventType === 'refund.processed') {
    const refundEntity = (pObj?.refund as Record<string, unknown> | undefined)?.entity as RefundEntity | undefined;
    if (!refundEntity || !refundEntity.id) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Malformed refund.processed payload: missing refund entity or id' };
    }
    return await handleRefundProcessedEntity(refundEntity, options);
  }

  if (eventType === 'refund.failed') {
    const refundEntity = (pObj?.refund as Record<string, unknown> | undefined)?.entity as RefundEntity | undefined;
    if (!refundEntity || !refundEntity.id) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Malformed refund.failed payload: missing refund entity or id' };
    }
    return await handleRefundFailedEntity(refundEntity, options);
  }

  return { outcome: 'IGNORED' };
}

async function handleRefundProcessedEntity(
  refundEntity: RefundEntity,
  options: { session?: mongoose.ClientSession } = {}
): Promise<WebhookProcessingResult> {
  const session = options.session;
  const razorpayRefundId = refundEntity.id;
  const razorpayPaymentId = refundEntity.payment_id;
  const notes = refundEntity.notes || {};
  const internalRefundId = notes.internal_refund_id;

  // Strict provider contract validation (B3)
  if (!razorpayRefundId || typeof razorpayRefundId !== 'string') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing required provider refund ID' };
  }
  if (!razorpayPaymentId || typeof razorpayPaymentId !== 'string') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing required parent payment ID' };
  }
  if (typeof refundEntity.amount !== 'number' || !Number.isFinite(refundEntity.amount) || !Number.isInteger(refundEntity.amount) || refundEntity.amount <= 0) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing or invalid required refund amount' };
  }
  if (!refundEntity.currency || typeof refundEntity.currency !== 'string' || !refundEntity.currency.trim()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing required refund currency' };
  }
  if (refundEntity.status && typeof refundEntity.status === 'string' && refundEntity.status.toLowerCase() !== 'processed') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Provider entity status contradicts processed: ${refundEntity.status}` };
  }
  const duplicateCaptureResult = await handleDuplicateCaptureRefundWebhook(refundEntity, 'PROCESSED', session);
  if (duplicateCaptureResult) return duplicateCaptureResult;

  let existingRefund: IRefund | null = null;
  if (internalRefundId) {
    if (mongoose.Types.ObjectId.isValid(internalRefundId)) {
      existingRefund = await Refund.findById(internalRefundId).session(session || null);
    }
    if (!existingRefund) {
      console.warn(`[WEBHOOK] Unknown internal refund reference in notes: ${internalRefundId}`);
      return { outcome: 'RECONCILIATION_REQUIRED', reason: `Unknown internal refund ID in notes: ${internalRefundId}` };
    }
  }
  if (!existingRefund && razorpayRefundId) {
    existingRefund = await Refund.findOne({ razorpayRefundId }).session(session || null);
  }
  if (!existingRefund && !internalRefundId && razorpayPaymentId) {
    const payment = await Payment.findOne({ razorpayPaymentId }).session(session || null);
    if (payment) {
      const candidates = await Refund.find({ paymentId: payment._id, status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] } }).session(session || null);
      if (candidates.length === 1) {
        existingRefund = candidates[0];
      } else if (candidates.length > 1) {
        if (typeof refundEntity.amount === 'number' && Number.isFinite(refundEntity.amount)) {
          const expectedPaise = Math.round(refundEntity.amount);
          const amountMatched = candidates.filter(c => Math.round(c.amount * 100) === expectedPaise);
          if (amountMatched.length === 1) {
            existingRefund = amountMatched[0];
          } else {
            console.error(`[WEBHOOK SECURITY] Ambiguous refund correlation: multiple active refunds found for payment ${razorpayPaymentId}`);
            throw new AppError('Ambiguous refund correlation: multiple refunds for payment', 409);
          }
        } else {
          console.error(`[WEBHOOK SECURITY] Ambiguous refund correlation: multiple active refunds found for payment ${razorpayPaymentId}`);
          throw new AppError('Ambiguous refund correlation: multiple refunds for payment', 409);
        }
      }
    }
  }

  if (!existingRefund) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing Refund document: could not correlate refund to any internal record' };
  }
  // Amount and currency validation against internal record (B3)
  const expectedPaise = Math.round(existingRefund.amount * 100);
  if (refundEntity.amount !== expectedPaise) {
    console.error(`[WEBHOOK SECURITY] Refund amount mismatch: expected ${expectedPaise} paise, got ${refundEntity.amount} paise`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Amount mismatch: expected ${expectedPaise} paise, got ${refundEntity.amount}` };
  }

  const normEntityCurrency = refundEntity.currency.trim().toUpperCase();
  const normRefundCurrency = (existingRefund.currency || 'INR').trim().toUpperCase();
  if (normEntityCurrency !== normRefundCurrency) {
    console.error(`[WEBHOOK SECURITY] Refund currency mismatch: expected ${existingRefund.currency}, got ${refundEntity.currency}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Refund currency mismatch' };
  }

  // Verify associated Payment relationship using session
  const pDoc = await Payment.findById(existingRefund.paymentId).session(session || null);
  if (!pDoc) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Associated Payment not found for refund' };
  }
  if (pDoc._id.toString() !== existingRefund.paymentId.toString()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Payment relationship mismatch' };
  }
  if (!pDoc.razorpayPaymentId || typeof pDoc.razorpayPaymentId !== 'string' || !pDoc.razorpayPaymentId.trim()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Associated Payment missing razorpayPaymentId' };
  }

  // 1. freshRefund.razorpayPaymentId, when present, agrees with freshPayment.razorpayPaymentId
  if (existingRefund.razorpayPaymentId && existingRefund.razorpayPaymentId.trim() && existingRefund.razorpayPaymentId !== pDoc.razorpayPaymentId) {
    console.error(`[WEBHOOK SECURITY] Conflicting internal Payment and Refund provider IDs in refund.processed: refund ${existingRefund.razorpayPaymentId} !== payment ${pDoc.razorpayPaymentId}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Conflicting internal Payment and Refund provider IDs' };
  }

  // 2. The provider response's payment_id agrees with both internal values
  if (razorpayPaymentId !== pDoc.razorpayPaymentId || (existingRefund.razorpayPaymentId && existingRefund.razorpayPaymentId.trim() && razorpayPaymentId !== existingRefund.razorpayPaymentId)) {
    console.error(`[WEBHOOK SECURITY] Mismatched paymentId: expected ${pDoc.razorpayPaymentId}, got ${razorpayPaymentId}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Payment ID mismatch' };
  }

  const normPaymentCurrency = (pDoc.currency || 'INR').trim().toUpperCase();
  if (normEntityCurrency !== normPaymentCurrency) {
    console.error(`[WEBHOOK SECURITY] Payment currency mismatch: expected ${normPaymentCurrency}, got ${normEntityCurrency}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Payment currency mismatch' };
  }

  // Never overwrite an existing non-empty provider refund ID
  if (existingRefund.razorpayRefundId && existingRefund.razorpayRefundId.trim() && existingRefund.razorpayRefundId !== razorpayRefundId) {
    console.error(`[WEBHOOK SECURITY] Provider refund ID conflict: expected ${existingRefund.razorpayRefundId}, got ${razorpayRefundId}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Provider refund ID conflict: ${existingRefund.razorpayRefundId} !== ${razorpayRefundId}` };
  }

  if (existingRefund.status === 'CANCELLED') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Terminal conflict: refund is CANCELLED in database, requires manual reconciliation' };
  }

  if (existingRefund.status === 'PROCESSED') {
    // Strict check of embedded settlement ledger in Payment
    const ledgerEntries = pDoc.settledRefunds || [];
    let conflictingReason: string | undefined;

    for (const s of ledgerEntries) {
      const isSameRefund = Boolean(s.refundId && s.refundId.toString() === existingRefund._id.toString());
      const isSameProviderId = Boolean(s.razorpayRefundId && s.razorpayRefundId === razorpayRefundId);

      if (isSameRefund || isSameProviderId) {
        const hasProvId = Boolean(s.razorpayRefundId && s.razorpayRefundId.trim());
        const hasCurrency = Boolean(s.currency && s.currency.trim());
        if (!hasProvId || !hasCurrency) {
          conflictingReason = 'Incomplete historical settlement ledger entry missing provider refund ID or currency';
          break;
        }
        if (isSameRefund && s.razorpayRefundId && s.razorpayRefundId !== razorpayRefundId) {
          conflictingReason = `Settlement ledger conflict: provider refund ID ${s.razorpayRefundId} does not match expected ${razorpayRefundId}`;
          break;
        }
        if (isSameProviderId && s.refundId && s.refundId.toString() !== existingRefund._id.toString()) {
          conflictingReason = `Settlement ledger conflict: provider refund ID ${s.razorpayRefundId} already settled under different refund ${s.refundId}`;
          break;
        }
        if (typeof s.amount !== 'number' || Math.abs(s.amount - existingRefund.amount) >= 0.01) {
          conflictingReason = `Settlement ledger conflict: amount ${s.amount} does not match refund amount ${existingRefund.amount}`;
          break;
        }
        if (!s.currency || s.currency.trim().toUpperCase() !== normEntityCurrency) {
          conflictingReason = `Settlement ledger conflict: currency ${s.currency} does not match expected ${normEntityCurrency}`;
          break;
        }
      }
    }

    if (conflictingReason) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: conflictingReason };
    }

    const matchingLedgerEntries = ledgerEntries.filter(s => {
      const isSameRefund = Boolean(s.refundId && s.refundId.toString() === existingRefund._id.toString());
      const isSameProviderId = Boolean(s.razorpayRefundId && s.razorpayRefundId === razorpayRefundId);
      const isSameAmount = typeof s.amount === 'number' && Math.abs(s.amount - existingRefund.amount) < 0.01;
      const isSameCurrency = Boolean(s.currency && s.currency.trim().toUpperCase() === normEntityCurrency);
      return isSameRefund && isSameProviderId && isSameAmount && isSameCurrency;
    });

    if (matchingLedgerEntries.length > 1) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Duplicate matching entries found in payment settlement ledger' };
    }

    const hasValidProcessedAt = Boolean(existingRefund.processedAt);
    const hasConfirmedSubmission = existingRefund.submissionState === 'CONFIRMED';
    const isAccountingComplete = existingRefund.accountingSettlementStatus === 'COMPLETED';
    const hasMatchingProviderId = existingRefund.razorpayRefundId === razorpayRefundId;

    if (
      matchingLedgerEntries.length === 1 &&
      hasValidProcessedAt &&
      hasConfirmedSubmission &&
      isAccountingComplete &&
      hasMatchingProviderId
    ) {
      return { outcome: 'PROCESSED', reason: 'ALREADY_SETTLED' };
    }
    // Accounting settlement is pending, incomplete, or ledger missing. Fall through to complete settlement safely!
  } else {
    const claimedRefund = await Refund.findOneAndUpdate(
      {
        _id: existingRefund._id,
        status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN', 'FAILED'] },
        $or: [
          { razorpayRefundId: { $exists: false } },
          { razorpayRefundId: null },
          { razorpayRefundId: '' },
          { razorpayRefundId: razorpayRefundId }
        ]
      },
      {
        $set: {
          status: 'PROCESSED',
          submissionState: 'CONFIRMED',
          razorpayRefundId,
          processedAt: existingRefund.processedAt || new Date(),
          accountingSettlementStatus: 'PENDING'
        }
      },
      { session: session || undefined, returnDocument: 'after' }
    );

    if (!claimedRefund) {
      const currentRef = await Refund.findById(existingRefund._id).session(session || null);
      if (!currentRef) {
        return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Refund document disappeared during claim' };
      }
      if (currentRef.razorpayRefundId && currentRef.razorpayRefundId.trim() && currentRef.razorpayRefundId !== razorpayRefundId) {
        return { outcome: 'RECONCILIATION_REQUIRED', reason: `Conflicting provider refund ID: already bound to ${currentRef.razorpayRefundId}, received ${razorpayRefundId}` };
      }
      if (currentRef.status === 'CANCELLED') {
        return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Conflicting terminal refund: status is CANCELLED' };
      }
      if (currentRef.status !== 'PROCESSED') {
        return { outcome: 'RECONCILIATION_REQUIRED', reason: `Concurrent state change prevented marking PROCESSED (status: ${currentRef.status})` };
      }
      if (
        Math.abs(currentRef.amount - existingRefund.amount) >= 0.01 ||
        (currentRef.currency || 'INR').trim().toUpperCase() !== normEntityCurrency ||
        currentRef.paymentId.toString() !== pDoc._id.toString()
      ) {
        return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Persisted refund identity mismatch after concurrent update' };
      }
    }
    existingRefund.status = 'PROCESSED';
    existingRefund.submissionState = 'CONFIRMED';
    existingRefund.razorpayRefundId = razorpayRefundId;
  }

  const settlementReservationId = await resolveRefundReservationId({
    paymentId: existingRefund.paymentId,
    refundId: existingRefund._id,
    amount: existingRefund.amount,
    attemptNumber: existingRefund.attemptNumber || 1,
    preferStatus: 'PENDING',
    session
  });

  const transitionRes = await transitionPaymentReservation({
    paymentId: existingRefund.paymentId,
    refundId: existingRefund._id,
    reservationId: settlementReservationId,
    amount: existingRefund.amount,
    targetState: 'CONSUMED',
    session,
    attemptNumber: existingRefund.attemptNumber || 1,
    razorpayRefundId
  });
  const policy = await resolveSettlementPolicy({
    paymentId: existingRefund.paymentId,
    refundId: existingRefund._id,
    transitionOutcome: transitionRes.outcome,
    expectedReservationId: settlementReservationId,
    expectedAttemptNumber: existingRefund.attemptNumber || 1,
    expectedAmount: existingRefund.amount,
    expectedProviderRefundId: razorpayRefundId,
    expectedCurrency: existingRefund.currency || normEntityCurrency,
    session
  });
  if (!policy.canProceedToSettlement) {
    await Refund.updateOne(
      { _id: existingRefund._id },
      { $set: { accountingSettlementStatus: 'RECONCILIATION_REQUIRED' } },
      { session: session || undefined }
    );
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Reservation transition returned ${transitionRes.outcome}` };
  }

  const settlementRes = await applyProviderRefundSettlement({
    paymentId: existingRefund.paymentId,
    refundId: existingRefund._id,
    razorpayRefundId,
    amount: existingRefund.amount,
    currency: existingRefund.currency || normEntityCurrency,
    session,
    unlinked: policy.isUnlinkedSettlement,
    settlementReason: policy.settlementReason,
    expectedReservationId: settlementReservationId,
    expectedAttemptNumber: existingRefund.attemptNumber || 1
  });
  const payment = settlementRes.paymentDoc || transitionRes.paymentDoc || (await Payment.findById(existingRefund.paymentId).session(session || null));
  let returnSyncSuccess = !existingRefund.returnId;
  const refundOrderId = existingRefund.orderId ? existingRefund.orderId.toString() : undefined;
  const paymentOrderId = payment?.orderId ? payment.orderId.toString() : (pDoc.orderId ? pDoc.orderId.toString() : undefined);

  let authoritativeOrderId: string | undefined;
  if (refundOrderId && paymentOrderId && refundOrderId !== paymentOrderId) {
    console.error(`[WEBHOOK] Contradictory orderId between Refund (${refundOrderId}) and Payment (${paymentOrderId})`);
    returnSyncSuccess = false;
  } else {
    authoritativeOrderId = refundOrderId || paymentOrderId;
  }

  if (payment) {
    const nowFullyRefunded = payment.refundedAmount >= payment.amount;
    if (nowFullyRefunded) {
      await Payment.updateOne({ _id: payment._id }, { status: 'REFUNDED' }, { session: session || undefined });
    }
  }

  let orderDoc: any = null;
  if (authoritativeOrderId) {
    orderDoc = await Order.findById(authoritativeOrderId).session(session || null);
  }

  if (orderDoc) {
    const nowFullyRefunded = payment && payment.refundedAmount >= payment.amount;
    if (nowFullyRefunded) {
      orderDoc.paymentStatus = 'REFUNDED';
    }
    await orderDoc.save({ session: session || undefined });

    // Inventory Restoration Logic for CANCELLED orders using session
    if (orderDoc.status === 'CANCELLED') {
      await InventoryAllocationService.restoreCancelledOrderInventory(orderDoc._id, {
        refundId: existingRefund._id,
        reason: 'Webhook refund.processed cancellation stock restoration',
        session
      });
    }
  }

  // Return Request completion gate:
  if (existingRefund.returnId) {
    if (!authoritativeOrderId || !orderDoc) {
      console.error(`[WEBHOOK] Missing or contradictory Order for ReturnRequest synchronization on Refund ${existingRefund._id}`);
      returnSyncSuccess = false;
    } else {
      try {
        const syncRes = await syncReturnRequestWithRefund({
          returnId: existingRefund.returnId,
          refundId: existingRefund._id,
          orderId: orderDoc._id,
          refundStatus: 'PROCESSED',
          attemptNumber: existingRefund.attemptNumber,
          session
        });
        returnSyncSuccess = Boolean(syncRes && syncRes.success);
      } catch (syncErr) {
        console.error(`[WEBHOOK] Error syncing ReturnRequest ${existingRefund.returnId}:`, syncErr);
        returnSyncSuccess = false;
      }
    }
  }

  const paymentDoc = settlementRes.paymentDoc || transitionRes.paymentDoc || (await Payment.findById(existingRefund.paymentId).session(session || null));
  const isSettled = (transitionRes.outcome === 'APPLIED' || transitionRes.outcome === 'ALREADY_APPLIED') &&
    (settlementRes.success || settlementRes.outcome === 'ALREADY_SETTLED') &&
    paymentDoc &&
    !paymentDoc.reconciliationRequired &&
    returnSyncSuccess;

  await Refund.updateOne(
    { _id: existingRefund._id },
    { $set: { accountingSettlementStatus: isSettled ? (!existingRefund.returnId ? 'PENDING' : 'COMPLETED') : 'RECONCILIATION_REQUIRED' } },
    { session: session || undefined }
  );

  if (isSettled && !existingRefund.returnId && !session) {
    await tryIssueCreditNotePostCommit(existingRefund);
  }

  if (orderDoc) {
    try {
      const User = mongoose.model('User');
      const customer = await User.findById(orderDoc.userId).select('name email');
      if (customer && customer.email) {
        const { notificationService } = require('../services/notifications/notificationService');
        notificationService.notify({
          eventType: 'REFUND_PROCESSED',
          entityType: 'ORDER',
          entityId: orderDoc._id,
          recipientEmail: customer.email,
          idempotencyKey: `REFUND_PROCESSED:${existingRefund._id}`,
          data: {
            customerName: customer.name || (orderDoc as any).shippingAddress?.fullName || 'Customer',
            orderNumber: orderDoc.orderNumber,
            amount: existingRefund.amount,
            refundId: existingRefund._id?.toString(),
            userId: orderDoc.userId,
          },
        });
      }
    } catch (notifErr) {
      console.warn('[WEBHOOK] Failed to dispatch REFUND_PROCESSED notification:', notifErr);
    }
  }

  return {
    outcome: 'PROCESSED',
    ...(isSettled && !existingRefund.returnId && session ? { postCommitRefund: existingRefund } : {}),
  };
}

async function handleRefundFailedEntity(
  refundEntity: RefundEntity,
  options: { session?: mongoose.ClientSession } = {}
): Promise<WebhookProcessingResult> {
  const session = options.session;
  const razorpayRefundId = refundEntity.id;
  const razorpayPaymentId = refundEntity.payment_id;
  const internalRefundId = refundEntity.notes?.internal_refund_id;

  // Strict provider contract validation (B3)
  if (!razorpayRefundId || typeof razorpayRefundId !== 'string') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing required provider refund ID' };
  }
  if (!razorpayPaymentId || typeof razorpayPaymentId !== 'string') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing required parent payment ID' };
  }
  if (typeof refundEntity.amount !== 'number' || !Number.isFinite(refundEntity.amount) || !Number.isInteger(refundEntity.amount) || refundEntity.amount <= 0) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing or invalid required refund amount' };
  }
  if (!refundEntity.currency || typeof refundEntity.currency !== 'string' || !refundEntity.currency.trim()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing required refund currency' };
  }
  const duplicateCaptureResult = await handleDuplicateCaptureRefundWebhook(refundEntity, 'FAILED', session);
  if (duplicateCaptureResult) return duplicateCaptureResult;

  let existingRefund: IRefund | null = null;
  if (internalRefundId) {
    if (mongoose.Types.ObjectId.isValid(internalRefundId)) {
      existingRefund = await Refund.findById(internalRefundId).session(session || null);
    }
    if (!existingRefund) {
      console.warn(`[WEBHOOK] Unknown internal refund reference in notes: ${internalRefundId}`);
      return { outcome: 'RECONCILIATION_REQUIRED', reason: `Unknown internal refund ID in notes: ${internalRefundId}` };
    }
  }
  if (!existingRefund && razorpayRefundId) {
    existingRefund = await Refund.findOne({ razorpayRefundId }).session(session || null);
  }
  if (!existingRefund && !internalRefundId && razorpayPaymentId) {
    const payment = await Payment.findOne({ razorpayPaymentId }).session(session || null);
    if (payment) {
      const candidates = await Refund.find({ paymentId: payment._id, status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] } }).session(session || null);
      if (candidates.length === 1) {
        existingRefund = candidates[0];
      } else if (candidates.length > 1) {
        if (typeof refundEntity.amount === 'number' && Number.isFinite(refundEntity.amount)) {
          const expectedPaise = Math.round(refundEntity.amount);
          const amountMatched = candidates.filter(c => Math.round(c.amount * 100) === expectedPaise);
          if (amountMatched.length === 1) {
            existingRefund = amountMatched[0];
          } else {
            console.error(`[WEBHOOK SECURITY] Ambiguous refund correlation: multiple active refunds found for payment ${razorpayPaymentId}`);
            throw new AppError('Ambiguous refund correlation: multiple refunds for payment', 409);
          }
        } else {
          console.error(`[WEBHOOK SECURITY] Ambiguous refund correlation: multiple active refunds found for payment ${razorpayPaymentId}`);
          throw new AppError('Ambiguous refund correlation: multiple refunds for payment', 409);
        }
      }
    }
  }

  if (!existingRefund) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Missing Refund document: could not correlate refund to any internal record' };
  }

  const pDoc = await Payment.findById(existingRefund.paymentId).session(session || null);
  if (!pDoc) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Associated Payment not found for refund' };
  }
  if (pDoc._id.toString() !== existingRefund.paymentId.toString()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Payment relationship mismatch in refund.failed' };
  }

  if (!pDoc.razorpayPaymentId || typeof pDoc.razorpayPaymentId !== 'string' || !pDoc.razorpayPaymentId.trim()) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Associated Payment missing razorpayPaymentId' };
  }

  // 1. freshRefund.razorpayPaymentId, when present, agrees with freshPayment.razorpayPaymentId
  if (existingRefund.razorpayPaymentId && existingRefund.razorpayPaymentId.trim() && existingRefund.razorpayPaymentId !== pDoc.razorpayPaymentId) {
    console.error(`[WEBHOOK SECURITY] Conflicting internal Payment and Refund provider IDs in refund.failed: refund ${existingRefund.razorpayPaymentId} !== payment ${pDoc.razorpayPaymentId}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Conflicting internal Payment and Refund provider IDs' };
  }

  // 2. The provider response's payment_id agrees with both internal values
  if (razorpayPaymentId !== pDoc.razorpayPaymentId || (existingRefund.razorpayPaymentId && existingRefund.razorpayPaymentId.trim() && razorpayPaymentId !== existingRefund.razorpayPaymentId)) {
    console.error(`[WEBHOOK SECURITY] Mismatched paymentId in refund.failed: expected ${pDoc.razorpayPaymentId}, got ${razorpayPaymentId}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Payment ID mismatch' };
  }

  // Amount and currency validation against internal record (B3)
  const expectedPaise = Math.round(existingRefund.amount * 100);
  if (refundEntity.amount !== expectedPaise) {
    console.error(`[WEBHOOK SECURITY] Refund amount mismatch in refund.failed: expected ${expectedPaise} paise, got ${refundEntity.amount} paise`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Amount mismatch: expected ${expectedPaise} paise, got ${refundEntity.amount}` };
  }

  const normEntityCurrency = refundEntity.currency.trim().toUpperCase();
  const normRefundCurrency = (existingRefund.currency || 'INR').trim().toUpperCase();
  const normPaymentCurrency = (pDoc.currency || 'INR').trim().toUpperCase();
  if (normEntityCurrency !== normRefundCurrency) {
    console.error(`[WEBHOOK SECURITY] Refund currency mismatch in refund.failed: expected ${normRefundCurrency}, got ${normEntityCurrency}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Refund currency mismatch' };
  }

  if (normEntityCurrency !== normPaymentCurrency) {
    console.error(`[WEBHOOK SECURITY] Payment currency mismatch in refund.failed: expected ${normPaymentCurrency}, got ${normEntityCurrency}`);
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Payment currency mismatch' };
  }

  // Never overwrite an existing non-empty provider refund ID
  if (existingRefund.razorpayRefundId && existingRefund.razorpayRefundId.trim() && existingRefund.razorpayRefundId !== razorpayRefundId) {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Provider refund ID conflict: ${existingRefund.razorpayRefundId} !== ${razorpayRefundId}` };
  }

  if (existingRefund.status === 'CANCELLED') {
    return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Terminal conflict: refund is CANCELLED in database, requires manual reconciliation' };
  }

  if (existingRefund.status === 'PROCESSED') {
    return { outcome: 'PROCESSED', reason: 'ALREADY_PROCESSED' };
  }

  if (existingRefund.status === 'FAILED') {
    const replayReservationId = await resolveRefundReservationId({
      paymentId: existingRefund.paymentId,
      refundId: existingRefund._id,
      amount: existingRefund.amount,
      attemptNumber: existingRefund.attemptNumber || 1,
      preferStatus: 'PENDING',
      session,
    });
    if (replayReservationId) {
      await transitionPaymentReservation({
        paymentId: existingRefund.paymentId,
        refundId: existingRefund._id,
        reservationId: replayReservationId,
        amount: existingRefund.amount,
        targetState: 'RELEASED',
        attemptNumber: existingRefund.attemptNumber || 1,
        razorpayRefundId,
        session,
      });
    }
    return { outcome: 'PROCESSED', reason: 'ALREADY_FAILED' };
  }

  const claimedFailed = await Refund.findOneAndUpdate(
    {
      _id: existingRefund._id,
      status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] },
      $or: [
        { razorpayRefundId: { $exists: false } },
        { razorpayRefundId: null },
        { razorpayRefundId: '' },
        { razorpayRefundId: razorpayRefundId }
      ]
    },
    {
      $set: {
        status: 'FAILED',
        submissionState: 'RESPONSE_RECEIVED',
        razorpayRefundId,
        failureReason: refundEntity.error_description || 'Razorpay refund.failed event received',
        accountingSettlementStatus: 'PENDING'
      }
    },
    { session: session || undefined, returnDocument: 'after' }
  );

  if (!claimedFailed) {
    const currentRef = await Refund.findById(existingRefund._id).session(session || null);
    if (!currentRef) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Refund document disappeared during failure claim' };
    }
    if (currentRef.razorpayRefundId && currentRef.razorpayRefundId.trim() && currentRef.razorpayRefundId !== razorpayRefundId) {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: `Conflicting provider refund ID on failure: ${currentRef.razorpayRefundId} !== ${razorpayRefundId}` };
    }
    if (currentRef.status === 'CANCELLED') {
      return { outcome: 'RECONCILIATION_REQUIRED', reason: 'Conflicting terminal refund: status is CANCELLED' };
    }
    if (currentRef.status === 'PROCESSED') {
      return { outcome: 'PROCESSED', reason: 'ALREADY_PROCESSED' };
    }
    if (currentRef.status === 'FAILED') {
      return { outcome: 'PROCESSED', reason: 'ALREADY_FAILED' };
    }
    return { outcome: 'RECONCILIATION_REQUIRED', reason: `Concurrent state change prevented marking FAILED (status: ${currentRef.status})` };
  }
  const failedReservationId = await resolveRefundReservationId({
    paymentId: existingRefund.paymentId,
    refundId: existingRefund._id,
    amount: existingRefund.amount,
    attemptNumber: existingRefund.attemptNumber || 1,
    preferStatus: 'PENDING',
    session
  });
  const transitionRes = await transitionPaymentReservation({
    paymentId: existingRefund.paymentId,
    refundId: existingRefund._id,
    reservationId: failedReservationId,
    amount: existingRefund.amount,
    targetState: 'RELEASED',
    attemptNumber: existingRefund.attemptNumber || 1,
    razorpayRefundId,
    session
  });

  let returnSyncSuccess = !existingRefund.returnId;
  const refundOrderId = existingRefund.orderId ? existingRefund.orderId.toString() : undefined;
  const paymentOrderId = pDoc.orderId ? pDoc.orderId.toString() : undefined;

  let authoritativeOrderId: string | undefined;
  if (refundOrderId && paymentOrderId && refundOrderId !== paymentOrderId) {
    console.error(`[WEBHOOK] Contradictory orderId between Refund (${refundOrderId}) and Payment (${paymentOrderId}) in refund.failed`);
    returnSyncSuccess = false;
  } else {
    authoritativeOrderId = refundOrderId || paymentOrderId;
  }

  let orderDoc: any = null;
  if (authoritativeOrderId) {
    orderDoc = await Order.findById(authoritativeOrderId).session(session || null);
  }

  if (existingRefund.returnId) {
    if (!authoritativeOrderId || !orderDoc) {
      console.error(`[WEBHOOK] Missing or contradictory Order for ReturnRequest synchronization on failed Refund ${existingRefund._id}`);
      returnSyncSuccess = false;
    } else {
      try {
        const syncRes = await syncReturnRequestWithRefund({
          returnId: existingRefund.returnId,
          refundId: existingRefund._id,
          orderId: orderDoc._id,
          refundStatus: 'FAILED',
          attemptNumber: existingRefund.attemptNumber,
          refundError: refundEntity.error_description || 'Razorpay refund.failed event received',
          session
        });
        returnSyncSuccess = Boolean(syncRes && syncRes.success);
      } catch (syncErr: unknown) {
        console.error(`[WEBHOOK] Error syncing ReturnRequest on refund.failed for return ${existingRefund.returnId}:`, syncErr);
        returnSyncSuccess = false;
      }
    }
  }

  const paymentDoc = transitionRes.paymentDoc || (await Payment.findById(existingRefund.paymentId).session(session || null));
  const isSettled = transitionRes.success && paymentDoc && !paymentDoc.reconciliationRequired && returnSyncSuccess;
  await Refund.updateOne(
    { _id: existingRefund._id },
    { $set: { accountingSettlementStatus: isSettled ? 'COMPLETED' : 'RECONCILIATION_REQUIRED' } },
    { session: session || undefined }
  );

  // Never dispatch REFUND_PROCESSED on refund.failed (prevents misleading customer
  // emails and preserves the REFUND_PROCESSED idempotency key for a later retry).
  return { outcome: 'PROCESSED' };
}

/**
 * Recovers any webhook events left in PROCESSING state after a server crash.
 */
export async function recoverStaleWebhookEvents(
  maxAgeMs = 60_000,
  options: { session?: mongoose.ClientSession } = {}
): Promise<{ recoveredCount: number }> {
  const threshold = new Date(Date.now() - maxAgeMs);
  const res = await WebhookEvent.updateMany(
    {
      status: 'PROCESSING',
      $or: [
        { processingLockExpiresAt: { $lt: new Date() } },
        { updatedAt: { $lt: threshold } }
      ]
    },
    {
      $set: {
        status: 'FAILED',
        lastError: 'Processing lease expired after process crash or timeout'
      },
      $unset: { expiresAt: 1 }
    },
    { session: options.session || undefined }
  );
  return { recoveredCount: res.modifiedCount };
}

export { handleRefundProcessedEntity, handleRefundFailedEntity };