import mongoose from 'mongoose';
import crypto from 'crypto';
import { Order } from '../../models/Order';
import { Payment, IPayment, IPaymentSettledRefund } from '../../models/Payment';
import { PaymentAttempt } from '../../models/PaymentAttempt';
import { Refund, IRefund } from '../../models/Refund';
import { DuplicateCaptureRefund } from '../../models/DuplicateCaptureRefund';
import { ReturnRequest, IReturnRequest } from '../../models/ReturnRequest';
import { Invoice } from '../../models/Invoice';
import { Fulfillment } from '../../models/Fulfillment';
import { Shipment } from '../../models/Shipment';
import { AuditLog } from '../../models/AuditLog';
import { User } from '../../models/User';
import { AppError } from '../../utils/AppError';
import { isMockPaymentPermitted, razorpayProvider } from './RazorpayProvider';
import { InventoryAllocationService } from '../inventory/inventoryAllocationService';
import { isTransactionSupported } from '../coupon/couponReservationService';
export interface OfflineRefundDetails {
  alreadyPaid: boolean;
  mode?: 'UPI' | 'BANK_TRANSFER' | 'CASH';
  referenceId?: string;
  notes?: string;
}

export interface CreateRefundParams {
  orderId: string;
  returnId?: string;
  operationId?: string;
  customIdempotencyKey?: string;
  amount?: number | string; // if not provided, full remaining amount is refunded for order cancellations
  reason: string;
  actorId: string;
  actorRole: string;
  session?: mongoose.ClientSession;
  offlineRefundDetails?: OfflineRefundDetails;
  missingInvoiceObligation?: boolean;
}

const OFFLINE_REFUND_MODES = ['UPI', 'BANK_TRANSFER', 'CASH'] as const;

function validateOfflineRefundReference(mode: string, rawRef?: string): string {
  const clean = typeof rawRef === 'string' ? rawRef.trim() : '';
  if (mode === 'UPI' || mode === 'BANK_TRANSFER') {
    if (!/^[A-Za-z0-9._-]{6,120}$/.test(clean)) {
      throw new AppError(
        `${mode} refund requires a valid UTR / transaction reference (at least 6 alphanumeric characters).`,
        400
      );
    }
    return clean;
  }
  if (clean.length < 4 || clean.length > 120) {
    throw new AppError('Cash refund reference / receipt number must be 4-120 characters.', 400);
  }
  return clean;
}

async function assertDistinctOfflineRefundReference(
  payment: IPayment,
  cleanRef: string,
  excludeRefundId?: mongoose.Types.ObjectId
): Promise<void> {
  if (
    payment.manualReferenceId &&
    payment.manualReferenceId.trim().toUpperCase() === cleanRef.toUpperCase()
  ) {
    throw new AppError(
      'Refund UTR / reference cannot be the same as the original customer payment reference.',
      400
    );
  }
  const escaped = cleanRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const duplicate = await Refund.findOne({
    ...(excludeRefundId ? { _id: { $ne: excludeRefundId } } : {}),
    refundMode: 'OFFLINE_MANUAL',
    manualReferenceId: new RegExp(`^${escaped}$`, 'i'),
  })
    .select('_id orderId')
    .lean();
  if (duplicate) {
    throw new AppError(
      `Refund reference "${cleanRef}" has already been recorded on another refund.`,
      409
    );
  }
}

export interface SessionWithPostCommit extends mongoose.ClientSession {
  _postCommitHooks?: Array<() => Promise<void> | void>;
  _postCommitInstalled?: boolean;
}

export function registerPostCommitHook(session: mongoose.ClientSession, hook: () => Promise<void> | void): void {
  if (!session || !session.inTransaction()) {
    Promise.resolve().then(hook).catch((err: unknown) => {
      console.error('[POST_COMMIT] Error in standalone post-commit execution:', err);
    });
    return;
  }

  const s = session as SessionWithPostCommit;
  if (!s._postCommitHooks) {
    s._postCommitHooks = [];
  }

  if (!s._postCommitInstalled) {
    s._postCommitInstalled = true;
    const origCommit = session.commitTransaction.bind(session);
    const origAbort = session.abortTransaction.bind(session);

    session.abortTransaction = async function (...args: Parameters<typeof origAbort>) {
      s._postCommitHooks = [];
      return origAbort(...args);
    };

    session.commitTransaction = async function (options?: { timeoutMS?: number }) {
      const res = await origCommit(options);
      const hooksToRun = s._postCommitHooks || [];
      s._postCommitHooks = [];
      for (const h of hooksToRun) {
        try {
          await h();
        } catch (hookErr: unknown) {
          console.error('[POST_COMMIT] Post-commit hook execution error:', hookErr);
        }
      }
      return res;
    };
  }

  s._postCommitHooks.push(hook);
}

export type GatewayRefundOutcomeCategory =
  | 'DEFINITIVE_REJECTION'
  | 'STILL_PROCESSING'
  | 'AMBIGUOUS'
  | 'GATEWAY_ERROR';

export interface ClassifiedGatewayError {
  category: GatewayRefundOutcomeCategory;
  isDefinitiveRejection: boolean;
  isAmbiguous: boolean;
  isStillProcessing: boolean;
  errorCode?: string;
  errorMessage: string;
  statusCode?: number;
}

export interface TransitionReservationParams {
  paymentId: mongoose.Types.ObjectId | string;
  refundId: mongoose.Types.ObjectId | string;
  reservationId?: string;
  amount: number;
  targetState: 'RELEASED' | 'CONSUMED';
  session?: mongoose.ClientSession | null;
  attemptNumber?: number;
  razorpayRefundId?: string;
}

export type TransitionOutcome =
  | 'APPLIED'
  | 'ALREADY_APPLIED'
  | 'RESERVATION_NOT_FOUND'
  | 'OWNERSHIP_AMBIGUOUS'
  | 'BALANCE_CONFLICT'
  | 'PAYMENT_MISSING'
  | 'DATABASE_ERROR';

export interface TransitionReservationResult {
  success: boolean;
  outcome: TransitionOutcome;
  previousState: 'PENDING' | 'RELEASED' | 'CONSUMED' | 'NOT_FOUND';
  newState: 'RELEASED' | 'CONSUMED' | 'UNCHANGED';
  pendingAdjusted: number;
  refundedAdjusted: number;
  overCommitmentDetected: boolean;
  overCommitmentAmount: number;
  paymentDoc?: IPayment;
  error?: string;
}

/**
 * Helper to verify an exact matching prior settlement entry in payment.settledRefunds (Defect B1).
 */
export interface ExactSettlementVerificationResult {
  match?: IPaymentSettledRefund;
  conflict?: string;
}

export function findExactSettlementRecord(
  settledRefunds: IPaymentSettledRefund[] | undefined,
  targetRefundId: mongoose.Types.ObjectId,
  expectedAmount: number,
  expectedCurrency: string,
  expectedProviderRefundId?: string
): ExactSettlementVerificationResult {
  if (!settledRefunds || settledRefunds.length === 0) return {};

  const matches: IPaymentSettledRefund[] = [];
  const normExpectedCurrency = (expectedCurrency || '').trim().toUpperCase();

  for (const s of settledRefunds) {
    const isSameRefund = Boolean(s.refundId && s.refundId.toString() === targetRefundId.toString());
    const isSameProviderId = Boolean(expectedProviderRefundId && s.razorpayRefundId && s.razorpayRefundId === expectedProviderRefundId);

    if (isSameRefund || isSameProviderId) {
      const hasProvId = Boolean(s.razorpayRefundId && s.razorpayRefundId.trim());
      const hasCurrency = Boolean(s.currency && s.currency.trim());

      // Historical entry with missing required provider ID or currency (B1 safety rule)
      if (!hasProvId || !hasCurrency) {
        return {
          conflict: `Historical settlement ledger entry for refund ${targetRefundId} has missing provider refund ID or currency; manual reconciliation required to prevent double credit`
        };
      }

      const normEntryCurrency = (s.currency || '').trim().toUpperCase();
      const refMatch = isSameRefund;
      const provMatch = expectedProviderRefundId ? s.razorpayRefundId === expectedProviderRefundId : true;
      const amtMatch = typeof s.amount === 'number' && Math.abs(s.amount - expectedAmount) < 0.01;
      const curMatch = normExpectedCurrency ? normEntryCurrency === normExpectedCurrency : true;

      if (refMatch && provMatch && amtMatch && curMatch) {
        matches.push(s);
        continue;
      }

      // Conflicting entry
      if (expectedProviderRefundId && s.razorpayRefundId && s.razorpayRefundId !== expectedProviderRefundId) {
        return {
          conflict: `Settlement ledger conflict: provider refund ID ${s.razorpayRefundId} does not match expected ${expectedProviderRefundId}`
        };
      }
      if (!amtMatch) {
        return {
          conflict: `Settlement ledger conflict: amount ₹${s.amount} does not match expected ₹${expectedAmount}`
        };
      }
      if (!curMatch) {
        return {
          conflict: `Settlement ledger conflict: currency ${s.currency} does not match expected ${expectedCurrency}`
        };
      }
      if (!refMatch) {
        return {
          conflict: `Settlement ledger conflict: provider refund ID ${s.razorpayRefundId} already bound to different refund ${s.refundId}`
        };
      }
    }
  }

  if (matches.length > 1) {
    return {
      conflict: `Duplicate matching settlement entries found in ledger for refund ${targetRefundId}`
    };
  }

  if (matches.length === 1) {
    return { match: matches[0] };
  }

  return {};
}
/**
 * Resolves the reservation identity that a given refund attempt actually holds.
 *
 * Initial attempts reserve `${refundId}`; FAILED-refund retries reserve
 * `${refundId}_attN` (see the retry path in createInternalRefund). Settlement
 * call sites must target the persisted reservation instead of assuming the
 * initial id, otherwise a retried refund can never leave PENDING.
 *
 * When no matching reservation exists, the initial-attempt id is returned so
 * legacy call sites keep their previous fail-closed behaviour.
 */
export async function resolveRefundReservationId(params: {
  paymentId: mongoose.Types.ObjectId | string;
  refundId: mongoose.Types.ObjectId | string;
  amount: number;
  attemptNumber?: number;
  preferStatus?: 'PENDING' | 'RELEASED' | 'CONSUMED';
  session?: mongoose.ClientSession | null;
}): Promise<string> {
  const rId = new mongoose.Types.ObjectId(params.refundId).toString();
  const fallback = rId;
  const payment = await Payment.findById(new mongoose.Types.ObjectId(params.paymentId))
    .select('refundReservations')
    .session(params.session || null);
  if (!payment) return fallback;

  const expectedPaise = Math.round(params.amount * 100);
  const candidates = (payment.refundReservations || []).filter((r) =>
    Boolean(r.refundId && r.refundId.toString() === rId) &&
    (params.attemptNumber === undefined || r.attemptNumber === params.attemptNumber) &&
    typeof r.amount === 'number' &&
    Math.round(r.amount * 100) === expectedPaise
  );
  const preferred = params.preferStatus
    ? candidates.find((r) => r.status === params.preferStatus)
    : undefined;
  const chosen = preferred || candidates[0];
  return chosen && chosen.reservationId ? chosen.reservationId : fallback;
}

/**
 * Shared atomic state machine for Payment refund reservations.
 * Enforces exactly-once accounting across immediate responses, webhooks, and recovery:
 * - PENDING  -> RELEASED: Decrements pendingRefundAmount once.
 * - PENDING  -> CONSUMED: Decrements pendingRefundAmount once, increments refundedAmount once.
 * - RELEASED -> CONSUMED: Increments refundedAmount once; does NOT decrement pending again.
 *                         Detects over-commitment if another reservation took the released balance.
 * - CONSUMED -> CONSUMED: Safe idempotent no-op.
 * - CONSUMED -> RELEASED: Strictly forbidden.
 */
export async function transitionPaymentReservation({
  paymentId,
  refundId,
  reservationId,
  amount,
  targetState,
  session = null,
  attemptNumber,
  razorpayRefundId
}: TransitionReservationParams): Promise<TransitionReservationResult> {
  const pId = new mongoose.Types.ObjectId(paymentId);
  const rId = new mongoose.Types.ObjectId(refundId);
  const resId = reservationId || rId.toString();

  const payment = await Payment.findById(pId).session(session || null);
  if (!payment) {
    return {
      success: false,
      outcome: 'PAYMENT_MISSING',
      previousState: 'NOT_FOUND',
      newState: 'UNCHANGED',
      pendingAdjusted: 0,
      refundedAdjusted: 0,
      overCommitmentDetected: false,
      overCommitmentAmount: 0,
      error: 'Payment document not found'
    };
  }

  const expectedPaise = Math.round(amount * 100);

  // Exact reservation selection: match reservationId (if provided), refundId, attemptNumber (if provided), and amount on the SAME reservation object.
  // Never substitute an attempt number from another reservation.
  let existingRes = (payment.refundReservations || []).find((r) => {
    const resIdMatches = reservationId
      ? r.reservationId === reservationId
      : (r.reservationId === rId.toString() || !r.reservationId);
    const refundIdMatches = Boolean(r.refundId && r.refundId.toString() === rId.toString());
    const attemptMatches = attemptNumber !== undefined ? r.attemptNumber === attemptNumber : true;
    const amountMatches = typeof r.amount === 'number' && Math.round(r.amount * 100) === expectedPaise;

    return resIdMatches && refundIdMatches && attemptMatches && amountMatches;
  });

  if (!existingRes && !reservationId) {
    existingRes = (payment.refundReservations || []).find((r) => {
      const refundIdMatches = Boolean(r.refundId && r.refundId.toString() === rId.toString());
      const attemptMatches = attemptNumber !== undefined ? r.attemptNumber === attemptNumber : true;
      const amountMatches = typeof r.amount === 'number' && Math.round(r.amount * 100) === expectedPaise;

      return refundIdMatches && attemptMatches && amountMatches;
    });
  }

  const targetResId = existingRes?.reservationId || reservationId || resId;
  const targetRefundId = new mongoose.Types.ObjectId(existingRes?.refundId || rId);
  const targetAttemptNumber = existingRes ? existingRes.attemptNumber : (attemptNumber !== undefined ? attemptNumber : 1);
  const targetAmount = existingRes?.amount || amount;
  let previousState: 'PENDING' | 'RELEASED' | 'CONSUMED' | 'NOT_FOUND' = existingRes
    ? existingRes.status
    : 'NOT_FOUND';


  if (targetState === 'RELEASED') {
    if (previousState === 'CONSUMED') {
      return {
        success: false,
        outcome: 'BALANCE_CONFLICT',
        previousState: 'CONSUMED',
        newState: 'UNCHANGED',
        pendingAdjusted: 0,
        refundedAdjusted: 0,
        overCommitmentDetected: false,
        overCommitmentAmount: 0,
        error: 'CONSUMED reservation cannot be transitioned to RELEASED'
      };
    }
    if (previousState === 'RELEASED') {
      // Idempotent duplicate release: do NOT decrement pending again!
      return {
        success: true,
        outcome: 'ALREADY_APPLIED',
        previousState: 'RELEASED',
        newState: 'UNCHANGED',
        pendingAdjusted: 0,
        refundedAdjusted: 0,
        overCommitmentDetected: false,
        overCommitmentAmount: 0,
        paymentDoc: payment
      };
    }

    if (previousState === 'PENDING') {
      const updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: pId,
          pendingRefundAmount: { $gte: amount },
          refundReservations: {
            $elemMatch: {
              reservationId: targetResId,
              refundId: targetRefundId,
              attemptNumber: targetAttemptNumber,
              amount: targetAmount,
              status: 'PENDING'
            }
          }
        },
        {
          $inc: { pendingRefundAmount: -amount },
          $set: {
            'refundReservations.$.status': 'RELEASED',
            'refundReservations.$.updatedAt': new Date()
          }
        },
        { session: session || undefined, returnDocument: 'after' }
      );

      if (updatedPayment) {
        return {
          success: true,
          outcome: 'APPLIED',
          previousState: 'PENDING',
          newState: 'RELEASED',
          pendingAdjusted: -amount,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: updatedPayment
        };
      }

      // findOneAndUpdate returned null: read latest state
      const freshP = await Payment.findById(pId).session(session || null);
      const freshRes = (freshP?.refundReservations || []).find(
        r => r.reservationId === targetResId &&
             r.refundId?.toString() === targetRefundId.toString() &&
             r.attemptNumber === targetAttemptNumber &&
             Math.abs(r.amount - targetAmount) < 0.01
      );
      if (freshRes?.status === 'RELEASED') {
        return {
          success: true,
          outcome: 'ALREADY_APPLIED',
          previousState: 'PENDING',
          newState: 'RELEASED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: freshP || undefined
        };
      }

      if (freshP && freshP.pendingRefundAmount < amount) {
        await Payment.updateOne(
          { _id: pId },
          {
            $set: {
              reconciliationRequired: true,
              reconciliationReason: `Balance conflict: aggregate pending balance ₹${freshP.pendingRefundAmount} is less than release amount ₹${amount} for refund ${rId}`
            }
          },
          { session: session || undefined }
        );
        return {
          success: false,
          outcome: 'BALANCE_CONFLICT',
          previousState: 'PENDING',
          newState: 'UNCHANGED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: freshP,
          error: 'Insufficient aggregate pending balance to apply release'
        };
      }

      return {
        success: false,
        outcome: 'DATABASE_ERROR',
        previousState: 'PENDING',
        newState: 'UNCHANGED',
        pendingAdjusted: 0,
        refundedAdjusted: 0,
        overCommitmentDetected: false,
        overCommitmentAmount: 0,
        paymentDoc: freshP || undefined,
        error: 'Database update failed to transition reservation'
      };
    }
    // Reservation was not found for RELEASED target state.
    // Distinguish exact reservation, related-but-conflicting reservation, and genuinely absent reservation.
    const relatedReservations = (payment.refundReservations || []).filter(r =>
      Boolean(r.refundId && r.refundId.toString() === rId.toString()) ||
      (reservationId ? r.reservationId === reservationId : false)
    );

    const activeRefundCount = await Refund.countDocuments({
      paymentId: pId,
      status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] }
    }).session(session || null);

    let outcome: TransitionOutcome;
    if (relatedReservations.length > 0) {
      outcome = 'BALANCE_CONFLICT';
    } else if (activeRefundCount > 1) {
      outcome = 'OWNERSHIP_AMBIGUOUS';
    } else {
      outcome = 'RESERVATION_NOT_FOUND';
    }

    const notFoundUpdated = await Payment.findOneAndUpdate(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: relatedReservations.length > 0
            ? `Contradictory reservation exists for refund ${rId} (₹${amount}) with conflicting attempt or amount during release; preserved aggregate pending balance ₹${payment.pendingRefundAmount}`
            : `Missing reservation for refund ${rId} (₹${amount}) during release; preserved aggregate pending balance ₹${payment.pendingRefundAmount}`
        }
      },
      { session: session || undefined, returnDocument: 'after' }
    );

    return {
      success: false,
      outcome,
      previousState: 'NOT_FOUND',
      newState: 'UNCHANGED',
      pendingAdjusted: 0,
      refundedAdjusted: 0,
      overCommitmentDetected: false,
      overCommitmentAmount: 0,
      paymentDoc: notFoundUpdated || payment,
      error: `Reservation missing and ownership cannot be established for refund ${rId} (₹${amount})`
    };
  }

  // targetState === 'CONSUMED'
  if (previousState === 'CONSUMED') {
    // Idempotent duplicate: already consumed
    return {
      success: true,
      outcome: 'ALREADY_APPLIED',
      previousState: 'CONSUMED',
      newState: 'UNCHANGED',
      pendingAdjusted: 0,
      refundedAdjusted: 0,
      overCommitmentDetected: false,
      overCommitmentAmount: 0,
      paymentDoc: payment
    };
  }
  if (previousState === 'PENDING') {
    let expectedProvId = razorpayRefundId;
    if (!expectedProvId) {
      const rDoc = await Refund.findById(rId).session(session || null);
      expectedProvId = rDoc?.razorpayRefundId;
    }

    const settlementCheck = findExactSettlementRecord(payment.settledRefunds, targetRefundId, amount, payment.currency, expectedProvId);

    if (settlementCheck.conflict) {
      await Payment.updateOne(
        { _id: pId },
        {
          $set: {
            reconciliationRequired: true,
            reconciliationReason: settlementCheck.conflict
          }
        },
        { session: session || undefined }
      );
      payment.reconciliationRequired = true;
      return {
        success: false,
        outcome: 'BALANCE_CONFLICT',
        previousState: 'PENDING',
        newState: 'UNCHANGED',
        pendingAdjusted: 0,
        refundedAdjusted: 0,
        overCommitmentDetected: false,
        overCommitmentAmount: 0,
        paymentDoc: payment,
        error: settlementCheck.conflict
      };
    }

    const priorSettlement = settlementCheck.match;
    let creditApplied = !priorSettlement;
    let updatedPayment: IPayment | null = null;

    if (creditApplied) {
      updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: pId,
          pendingRefundAmount: { $gte: amount },
          'settledRefunds.refundId': { $ne: targetRefundId },
          refundReservations: {
            $elemMatch: {
              reservationId: targetResId,
              refundId: targetRefundId,
              attemptNumber: targetAttemptNumber,
              amount: targetAmount,
              status: 'PENDING'
            }
          }
        },
        {
          $inc: {
            pendingRefundAmount: -amount,
            refundedAmount: amount
          },
          $set: {
            'refundReservations.$.status': 'CONSUMED',
            'refundReservations.$.updatedAt': new Date()
          }
        },
        { session: session || undefined, returnDocument: 'after' }
      );
    } else {
      updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: pId,
          pendingRefundAmount: { $gte: amount },
          refundReservations: {
            $elemMatch: {
              reservationId: targetResId,
              refundId: targetRefundId,
              attemptNumber: targetAttemptNumber,
              amount: targetAmount,
              status: 'PENDING'
            }
          }
        },
        {
          $inc: {
            pendingRefundAmount: -amount
          },
          $set: {
            'refundReservations.$.status': 'CONSUMED',
            'refundReservations.$.updatedAt': new Date()
          }
        },
        { session: session || undefined, returnDocument: 'after' }
      );
    }

    if (!updatedPayment) {
      // Retry behavior: Re-read latest Payment, reservation, and settlement ledger
      const freshP = await Payment.findById(pId).session(session || null);
      if (!freshP) {
        return {
          success: false,
          outcome: 'PAYMENT_MISSING',
          previousState: 'PENDING',
          newState: 'UNCHANGED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          error: 'Payment document not found during retry'
        };
      }

      const freshRes = (freshP.refundReservations || []).find(
        r => r.reservationId === targetResId &&
             r.refundId?.toString() === targetRefundId.toString() &&
             r.attemptNumber === targetAttemptNumber &&
             Math.abs(r.amount - targetAmount) < 0.01
      );
      const freshPriorSettlement = findExactSettlementRecord(freshP.settledRefunds, targetRefundId, amount, freshP.currency, expectedProvId);
      if (freshRes?.status === 'CONSUMED') {
        return {
          success: true,
          outcome: 'ALREADY_APPLIED',
          previousState: 'PENDING',
          newState: 'CONSUMED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: freshP
        };
      }

      if (freshRes?.status === 'RELEASED') {
        previousState = 'RELEASED';
      } else if (freshPriorSettlement.match) {
        // Exact matching settlement ledger proves prior credit! Perform only required hold transition
        if (freshP.pendingRefundAmount >= amount) {
          updatedPayment = await Payment.findOneAndUpdate(
            {
              _id: pId,
              pendingRefundAmount: { $gte: amount },
              refundReservations: {
                $elemMatch: {
                  reservationId: targetResId,
                  refundId: targetRefundId,
                  attemptNumber: targetAttemptNumber,
                  amount: targetAmount,
                  status: 'PENDING'
                }
              }
            },
            {
              $inc: { pendingRefundAmount: -amount },
              $set: {
                'refundReservations.$.status': 'CONSUMED',
                'refundReservations.$.updatedAt': new Date()
              }
            },
            { session: session || undefined, returnDocument: 'after' }
          );
          if (updatedPayment) {
            creditApplied = false;
          }
        }
      } else if (freshRes?.status === 'PENDING') {
        if (freshP.pendingRefundAmount < amount) {
          await Payment.updateOne(
            { _id: pId },
            {
              $set: {
                reconciliationRequired: true,
                reconciliationReason: `Balance conflict: aggregate pending balance ₹${freshP.pendingRefundAmount} is less than consumed amount ₹${amount} for refund ${rId}`
              }
            },
            { session: session || undefined }
          );
          return {
            success: false,
            outcome: 'BALANCE_CONFLICT',
            previousState: 'PENDING',
            newState: 'UNCHANGED',
            pendingAdjusted: 0,
            refundedAdjusted: 0,
            overCommitmentDetected: false,
            overCommitmentAmount: 0,
            paymentDoc: freshP,
            error: 'Insufficient aggregate pending balance to apply consumption'
          };
        } else {
          // Retry credit-bearing compare-and-set ONCE
          updatedPayment = await Payment.findOneAndUpdate(
            {
              _id: pId,
              pendingRefundAmount: { $gte: amount },
              'settledRefunds.refundId': { $ne: targetRefundId },
              refundReservations: {
                $elemMatch: {
                  reservationId: targetResId,
                  refundId: targetRefundId,
                  attemptNumber: targetAttemptNumber,
                  amount: targetAmount,
                  status: 'PENDING'
                }
              }
            },
            {
              $inc: {
                pendingRefundAmount: -amount,
                refundedAmount: amount
              },
              $set: {
                'refundReservations.$.status': 'CONSUMED',
                'refundReservations.$.updatedAt': new Date()
              }
            },
            { session: session || undefined, returnDocument: 'after' }
          );
          if (updatedPayment) {
            creditApplied = true;
          }
        }
      }

      if (!updatedPayment && previousState !== 'RELEASED') {
        return {
          success: false,
          outcome: 'DATABASE_ERROR',
          previousState: 'PENDING',
          newState: 'UNCHANGED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: freshP,
          error: 'Database update failed to transition reservation'
        };
      }
    }
    if (updatedPayment) {
      let overCommitmentDetected = false;
      let overCommitmentAmount = 0;
      const totalCommitted = (updatedPayment.refundedAmount || 0) + (updatedPayment.pendingRefundAmount || 0);
      if (totalCommitted > updatedPayment.amount) {
        overCommitmentDetected = true;
        overCommitmentAmount = totalCommitted - updatedPayment.amount;
        await Payment.updateOne(
          { _id: pId },
          {
            $set: {
              reconciliationRequired: true,
              reconciliationReason: `Over-commitment: total committed ₹${totalCommitted.toFixed(2)} exceeds captured payment amount ₹${updatedPayment.amount.toFixed(2)}`
            }
          },
          { session: session || undefined }
        );
        updatedPayment.reconciliationRequired = true;
      }

      return {
        success: true,
        outcome: 'APPLIED',
        previousState: 'PENDING',
        newState: 'CONSUMED',
        pendingAdjusted: -amount,
        refundedAdjusted: creditApplied ? amount : 0,
        overCommitmentDetected,
        overCommitmentAmount,
        paymentDoc: updatedPayment
      };
    }
  }

  if (previousState === 'RELEASED') {
    let expectedProvId = razorpayRefundId;
    if (!expectedProvId) {
      const rDoc = await Refund.findById(rId).session(session || null);
      expectedProvId = rDoc?.razorpayRefundId;
    }

    const settlementCheck = findExactSettlementRecord(payment.settledRefunds, targetRefundId, amount, payment.currency, expectedProvId);

    if (settlementCheck.conflict) {
      await Payment.updateOne(
        { _id: pId },
        {
          $set: {
            reconciliationRequired: true,
            reconciliationReason: settlementCheck.conflict
          }
        },
        { session: session || undefined }
      );
      payment.reconciliationRequired = true;
      return {
        success: false,
        outcome: 'BALANCE_CONFLICT',
        previousState: 'RELEASED',
        newState: 'UNCHANGED',
        pendingAdjusted: 0,
        refundedAdjusted: 0,
        overCommitmentDetected: false,
        overCommitmentAmount: 0,
        paymentDoc: payment,
        error: settlementCheck.conflict
      };
    }

    const priorSettlement = settlementCheck.match;
    let creditApplied = !priorSettlement;
    let updatedPayment: IPayment | null = null;

    if (creditApplied) {
      updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: pId,
          'settledRefunds.refundId': { $ne: targetRefundId },
          refundReservations: {
            $elemMatch: {
              reservationId: targetResId,
              refundId: targetRefundId,
              attemptNumber: targetAttemptNumber,
              amount: targetAmount,
              status: 'RELEASED'
            }
          }
        },
        {
          $inc: { refundedAmount: amount },
          $set: {
            'refundReservations.$.status': 'CONSUMED',
            'refundReservations.$.updatedAt': new Date()
          }
        },
        { session: session || undefined, returnDocument: 'after' }
      );
    } else {
      updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: pId,
          refundReservations: {
            $elemMatch: {
              reservationId: targetResId,
              refundId: targetRefundId,
              attemptNumber: targetAttemptNumber,
              amount: targetAmount,
              status: 'RELEASED'
            }
          }
        },
        {
          $set: {
            'refundReservations.$.status': 'CONSUMED',
            'refundReservations.$.updatedAt': new Date()
          }
        },
        { session: session || undefined, returnDocument: 'after' }
      );
    }

    if (!updatedPayment) {
      const freshP = await Payment.findById(pId).session(session || null);
      if (!freshP) {
        return {
          success: false,
          outcome: 'PAYMENT_MISSING',
          previousState: 'RELEASED',
          newState: 'UNCHANGED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          error: 'Payment document not found during retry'
        };
      }

      const freshRes = (freshP.refundReservations || []).find(
        r => r.reservationId === targetResId &&
             r.refundId?.toString() === targetRefundId.toString() &&
             r.attemptNumber === targetAttemptNumber &&
             Math.abs(r.amount - targetAmount) < 0.01
      );
      const freshPriorSettlement = findExactSettlementRecord(freshP.settledRefunds, targetRefundId, amount, freshP.currency, expectedProvId);
      if (freshRes?.status === 'CONSUMED') {
        return {
          success: true,
          outcome: 'ALREADY_APPLIED',
          previousState: 'RELEASED',
          newState: 'CONSUMED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: freshP
        };
      }
      if (freshPriorSettlement.match) {
        updatedPayment = await Payment.findOneAndUpdate(
          {
            _id: pId,
            refundReservations: {
              $elemMatch: {
                reservationId: targetResId,
                refundId: targetRefundId,
                attemptNumber: targetAttemptNumber,
                amount: targetAmount,
                status: 'RELEASED'
              }
            }
          },
          {
            $set: {
              'refundReservations.$.status': 'CONSUMED',
              'refundReservations.$.updatedAt': new Date()
            }
          },
          { session: session || undefined, returnDocument: 'after' }
        );
        if (updatedPayment) {
          creditApplied = false;
        }
      } else if (freshRes?.status === 'RELEASED') {
        updatedPayment = await Payment.findOneAndUpdate(
          {
            _id: pId,
            'settledRefunds.refundId': { $ne: targetRefundId },
            refundReservations: {
              $elemMatch: {
                reservationId: targetResId,
                refundId: targetRefundId,
                attemptNumber: targetAttemptNumber,
                amount: targetAmount,
                status: 'RELEASED'
              }
            }
          },
          {
            $inc: { refundedAmount: amount },
            $set: {
              'refundReservations.$.status': 'CONSUMED',
              'refundReservations.$.updatedAt': new Date()
            }
          },
          { session: session || undefined, returnDocument: 'after' }
        );
        if (updatedPayment) {
          creditApplied = true;
        }
      }

      if (!updatedPayment) {
        return {
          success: false,
          outcome: 'DATABASE_ERROR',
          previousState: 'RELEASED',
          newState: 'UNCHANGED',
          pendingAdjusted: 0,
          refundedAdjusted: 0,
          overCommitmentDetected: false,
          overCommitmentAmount: 0,
          paymentDoc: freshP,
          error: 'Database update failed to transition released reservation'
        };
      }
    }

    let overCommitmentDetected = false;
    let overCommitmentAmount = 0;
    if (updatedPayment) {
      const totalCommitted = (updatedPayment.refundedAmount || 0) + (updatedPayment.pendingRefundAmount || 0);
      if (totalCommitted > updatedPayment.amount) {
        overCommitmentDetected = true;
        overCommitmentAmount = totalCommitted - updatedPayment.amount;
        await Payment.updateOne(
          { _id: pId },
          {
            $set: {
              reconciliationRequired: true,
              reconciliationReason: `Over-commitment detected: late success of refund ${rId} after release created total committed ₹${totalCommitted.toFixed(2)} > captured ₹${updatedPayment.amount.toFixed(2)}`
            }
          },
          { session: session || undefined }
        );
        updatedPayment.reconciliationRequired = true;
      }
    }

    return {
      success: true,
      outcome: 'APPLIED',
      previousState: 'RELEASED',
      newState: 'CONSUMED',
      pendingAdjusted: 0,
      refundedAdjusted: creditApplied ? amount : 0,
      overCommitmentDetected,
      overCommitmentAmount,
      paymentDoc: updatedPayment
    };
  }
  // Reservation was not found for CONSUMED target state.
  // Distinguish exact reservation, related-but-conflicting reservation, and genuinely absent reservation.
  const relatedReservations = (payment.refundReservations || []).filter(r =>
    Boolean(r.refundId && r.refundId.toString() === rId.toString()) ||
    (reservationId ? r.reservationId === reservationId : false)
  );

  const activeRefundCount = await Refund.countDocuments({
    paymentId: pId,
    status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] }
  }).session(session || null);

  let outcome: TransitionOutcome;
  if (relatedReservations.length > 0) {
    outcome = 'BALANCE_CONFLICT';
  } else if (activeRefundCount > 1) {
    outcome = 'OWNERSHIP_AMBIGUOUS';
  } else {
    outcome = 'RESERVATION_NOT_FOUND';
  }

  const notFoundUpdated = await Payment.findOneAndUpdate(
    { _id: pId },
    {
      $set: {
        reconciliationRequired: true,
        reconciliationReason: relatedReservations.length > 0
          ? `Contradictory reservation exists for refund ${rId} (₹${amount}) with conflicting attempt or amount during consumption; preserved pending hold for reconciliation`
          : `Reservation not found for refund ${rId} (₹${amount}) during consumption; pending hold preserved for reconciliation`
      }
    },
    { session: session || undefined, returnDocument: 'after' }
  );

  return {
    success: false,
    outcome,
    previousState: 'NOT_FOUND',
    newState: 'UNCHANGED',
    pendingAdjusted: 0,
    refundedAdjusted: 0,
    overCommitmentDetected: false,
    overCommitmentAmount: 0,
    paymentDoc: notFoundUpdated || payment,
    error: `Reservation missing and ownership cannot be established for refund ${rId} (₹${amount})`
  };
}

/**
 * Synchronizes ReturnRequest state with a refund outcome in an atomic, attempt-isolated manner.
 * Ensures:
 * - ReturnRequest belongs to the exact Refund and Order.
 * - Old failed attempts cannot overwrite a successfully PROCESSED return request.
 * - Terminal state ('COMPLETED' + completedAt) is reliably set on PROCESSED refund.
 */
export async function syncReturnRequestWithRefund(params: {
  returnId: mongoose.Types.ObjectId | string;
  refundId: mongoose.Types.ObjectId | string;
  orderId: mongoose.Types.ObjectId | string;
  refundStatus: 'PROCESSED' | 'FAILED' | 'UNKNOWN' | 'PENDING';
  attemptNumber?: number;
  refundError?: string;
  session?: mongoose.ClientSession | null;
}): Promise<{ success: boolean; returnDoc?: IReturnRequest | null; reason?: string }> {
  const rId = new mongoose.Types.ObjectId(params.refundId);
  const retId = new mongoose.Types.ObjectId(params.returnId);
  const oId = new mongoose.Types.ObjectId(params.orderId);

  // Accounting is deliberately reconciled after the financial transaction has
  // committed. A credit-note write conflict must never abort/refute a settled
  // refund, completed return, or inventory restoration.
  const reconcileReturnCreditNote = async (returnDoc: IReturnRequest) => {
    if (returnDoc.requestType !== 'RETURN') return;
    const markRecovery = async (
      creditNoteRecoveryStatus: 'PENDING' | 'COMPLETED' | 'CA_REVIEW_REQUIRED',
      creditNoteRecoveryError?: string
    ) => {
      await ReturnRequest.updateOne(
        {
          _id: returnDoc._id,
          // A racing transient failure must not downgrade a successfully
          // issued idempotent note back to pending review.
          ...(creditNoteRecoveryStatus === 'COMPLETED' ? {} : { creditNoteRecoveryStatus: { $ne: 'COMPLETED' } }),
        },
        {
          $set: {
            creditNoteRecoveryStatus,
            ...(creditNoteRecoveryError ? { creditNoteRecoveryError } : {}),
            ...(creditNoteRecoveryStatus === 'COMPLETED' ? { creditNoteReconciledAt: new Date() } : {}),
          },
          ...(creditNoteRecoveryStatus === 'COMPLETED'
            ? { $unset: { creditNoteRecoveryError: 1 } }
            : {}),
        }
      );
    };
    const invoice = await Invoice.findOne({ orderId: oId });
    if (!invoice) {
      await markRecovery('CA_REVIEW_REQUIRED', 'Original invoice is unavailable for credit-note reconciliation.');
      return;
    }
    const lines = returnDoc.creditNoteLines || [];
    if (!lines.length || returnDoc.creditNoteTotalRefundAmount === undefined) {
      // Legacy returns do not carry an immutable financial line allocation.
      // Preserve the customer refund, but leave a durable CA-review exception
      // rather than guessing which invoice line or tax capacity to consume.
      await Invoice.updateOne(
        { _id: invoice._id },
        { $set: { accountingException: 'CREDIT_NOTE_CA_REVIEW_REQUIRED: Processed legacy return has no immutable original-line credit-note allocation.' } }
      );
      await markRecovery('CA_REVIEW_REQUIRED');
      return;
    }
    try {
      const { createIdempotentCreditNoteFromInvoice } = await import('../gst/creditNoteService');
      const order = await Order.findById(oId).select('orderNumber userId');
      if (!order) {
        await markRecovery('CA_REVIEW_REQUIRED', 'Original order is unavailable for credit-note reconciliation.');
        return;
      }
      await createIdempotentCreditNoteFromInvoice({
        invoice,
        orderId: oId,
        orderNumber: order.orderNumber,
        userId: order.userId,
        operationId: `RETURN-${returnDoc._id}`,
        refundId: rId,
        items: lines,
        subtotalRefunded: returnDoc.creditNoteSubtotalRefunded || 0,
        discountAdjusted: returnDoc.creditNoteDiscountAdjusted || 0,
        totalRefundAmount: returnDoc.creditNoteTotalRefundAmount,
        reason: `Return refund for Return #${returnDoc._id}`,
      });
      await Refund.updateOne(
        { _id: rId, accountingSettlementStatus: { $ne: 'RECONCILIATION_REQUIRED' } },
        { $set: { accountingSettlementStatus: 'COMPLETED' }, $unset: { accountingSettlementError: 1 } }
      ).catch(() => {});
      await markRecovery('COMPLETED');
    } catch (err) {
      // Credit-note service records CA-review exceptions for legacy/ambiguous
      // lines. Never roll back a legitimate, independently settled refund.
      console.error(`[RETURN-CREDIT-NOTE] Reconciliation failed for return ${returnDoc._id}:`, err);
      const message = err instanceof Error ? err.message : String(err);
      const needsCaReview = /stable original invoice line identifier|ambiguous or legacy|legacy credit-note adjustment/i.test(message);
      await markRecovery(needsCaReview ? 'CA_REVIEW_REQUIRED' : 'PENDING', message).catch(() => undefined);
    }
  };

  const retReq = await ReturnRequest.findById(retId).session(params.session || null);
  if (!retReq) {
    if (params.session) throw new AppError(`ReturnRequest ${retId} not found`, 404, 'RETURN_SYNC_FAILED');
    return { success: false, reason: `ReturnRequest ${retId} not found` };
  }

  if (retReq.orderId.toString() !== oId.toString()) {
    if (params.session) throw new AppError(`ReturnRequest ${retId} orderId mismatch (expected ${oId}, got ${retReq.orderId})`, 400, 'RETURN_SYNC_FAILED');
    return { success: false, reason: `ReturnRequest ${retId} orderId mismatch (expected ${oId}, got ${retReq.orderId})` };
  }

  // 2. Prevent older attempts from downgrading or overwriting a successfully PROCESSED return request
  if (retReq.refundStatus === 'PROCESSED' && params.refundStatus !== 'PROCESSED') {
    return { success: false, returnDoc: retReq, reason: 'ReturnRequest already PROCESSED; ignoring downgrade' };
  }

  // 3. Conditional atomic update based on target status
  if (params.refundStatus === 'PROCESSED') {
    // 1. Check for idempotent already-completed replay first (Defect D1)
    const isSameRefund = Boolean(retReq.refundId && retReq.refundId.toString() === rId.toString());
    const isSameAttempt = typeof params.attemptNumber === 'number'
      ? retReq.refundAttempt === params.attemptNumber
      : true;
    if (retReq.status === 'COMPLETED' && retReq.refundStatus === 'PROCESSED' && isSameRefund && isSameAttempt && retReq.inventoryRestored) {
      if (!params.session) await reconcileReturnCreditNote(retReq);
      return { success: true, returnDoc: retReq, reason: 'ReturnRequest already COMPLETED' };
    }

    // 2. Eligibility verification: Must be ACCEPTED before starting completion or inventory restoration (Defect D1)
    if (retReq.status !== 'ACCEPTED') {
      if (params.session) throw new AppError(`Cannot complete ReturnRequest in ${retReq.status} state; must be ACCEPTED`, 400, 'RETURN_SYNC_FAILED');
      return {
        success: false,
        returnDoc: retReq,
        reason: `Cannot complete ReturnRequest in ${retReq.status} state; must be ACCEPTED`
      };
    }

    // 3. Verify attempt ownership eligibility
    if (retReq.refundId && retReq.refundId.toString() !== rId.toString()) {
      const isPrevFailed = retReq.refundStatus === 'FAILED';
      const isNewerAttempt = typeof params.attemptNumber === 'number' && typeof retReq.refundAttempt === 'number'
        ? params.attemptNumber > retReq.refundAttempt
        : false;
      if (!isPrevFailed || !isNewerAttempt) {
        if (params.session) throw new AppError('Ownership conflict: different refund ID cannot claim non-failed or older ReturnRequest', 400, 'RETURN_SYNC_FAILED');
        return {
          success: false,
          returnDoc: retReq,
          reason: 'Ownership conflict: different refund ID cannot claim non-failed or older ReturnRequest'
        };
      }
    } else if (typeof params.attemptNumber === 'number' && typeof retReq.refundAttempt === 'number' && params.attemptNumber < retReq.refundAttempt) {
      if (params.session) throw new AppError('Ownership conflict: older attempt cannot overwrite newer attempt', 400, 'RETURN_SYNC_FAILED');
      return {
        success: false,
        returnDoc: retReq,
        reason: 'Ownership conflict: older attempt cannot overwrite newer attempt'
      };
    }

    // 4. Complete ReturnRequest and inventory in ONE transaction (Defect D3)
    const ownsSession = !params.session;

    const runCompletion = async (sess?: mongoose.ClientSession) => {
      const lockedRet = await ReturnRequest.findById(retId).session(sess || null);
      if (!lockedRet || lockedRet.status !== 'ACCEPTED' || lockedRet.orderId.toString() !== oId.toString()) {
        if (sess && sess.inTransaction()) await sess.abortTransaction();
        if (!ownsSession) {
          throw new AppError('ReturnRequest state changed or not eligible in transaction', 400, 'RETURN_SYNC_FAILED');
        }
        return { success: false, returnDoc: lockedRet, reason: 'ReturnRequest state changed or not eligible in transaction' };
      }
      // Revalidate attempt ownership eligibility inside transaction (Requirement 9 & 10)
      if (lockedRet.refundId && lockedRet.refundId.toString() !== rId.toString()) {
        const isPrevFailed = lockedRet.refundStatus === 'FAILED';
        const isNewerAttempt = typeof params.attemptNumber === 'number' && typeof lockedRet.refundAttempt === 'number'
          ? params.attemptNumber > lockedRet.refundAttempt
          : false;
        if (!isPrevFailed || !isNewerAttempt) {
          if (sess && sess.inTransaction()) await sess.abortTransaction();
          if (!ownsSession) {
            throw new AppError('Ownership conflict: different refund ID cannot claim non-failed or older ReturnRequest in transaction', 400, 'RETURN_SYNC_FAILED');
          }
          return {
            success: false,
            returnDoc: lockedRet,
            reason: 'Ownership conflict: different refund ID cannot claim non-failed or older ReturnRequest in transaction'
          };
        }
      } else if (typeof params.attemptNumber === 'number' && typeof lockedRet.refundAttempt === 'number' && params.attemptNumber < lockedRet.refundAttempt) {
        if (sess && sess.inTransaction()) await sess.abortTransaction();
        if (!ownsSession) {
          throw new AppError('Ownership conflict: older attempt cannot overwrite newer attempt in transaction', 400, 'RETURN_SYNC_FAILED');
        }
        return {
          success: false,
          returnDoc: lockedRet,
          reason: 'Ownership conflict: older attempt cannot overwrite newer attempt in transaction'
        };
      }

      // Restore inventory using the SAME transaction session
      if (!lockedRet.inventoryRestored) {
        const invRes = await InventoryAllocationService.restoreReturnInventory(lockedRet, oId, { session: sess || undefined });
        if (invRes.requiresReconciliation) {
          if (sess && sess.inTransaction()) await sess.abortTransaction();
          if (!ownsSession) {
            throw new AppError('Inventory reconciliation required', 400, 'RETURN_SYNC_FAILED');
          }
          return { success: false, returnDoc: lockedRet, reason: 'Inventory reconciliation required' };
        }
      }

      let transferCondition: Record<string, unknown>;
      if (typeof params.attemptNumber === 'number') {
        transferCondition = {
          $or: [
            { refundId: rId, refundAttempt: params.attemptNumber },
            { refundId: rId, refundAttempt: { $exists: false } },
            { refundId: rId, refundAttempt: null },
            { refundId: { $exists: false } },
            { refundId: null },
            { refundStatus: 'FAILED', refundAttempt: { $lt: params.attemptNumber } }
          ]
        };
      } else {
        transferCondition = {
          $or: [
            { refundId: rId },
            { refundId: { $exists: false } },
            { refundId: null }
          ]
        };
      }

      const updateFilter: Record<string, unknown> = {
        _id: retId,
        orderId: oId,
        status: 'ACCEPTED',
        ...transferCondition
      };
      const updateRes = await ReturnRequest.updateOne(
        updateFilter,
        {
          $set: {
            status: 'COMPLETED',
            completedAt: new Date(),
            refundId: rId,
            refundStatus: 'PROCESSED',
            ...(typeof params.attemptNumber === 'number' ? { refundAttempt: params.attemptNumber } : {}),
            inventoryRestored: true,
            inventoryRestoredAt: lockedRet.inventoryRestoredAt || new Date(),
            creditNoteRecoveryStatus: 'PENDING',
          },
          $unset: {
            refundClaimToken: 1,
            refundClaimExpiresAt: 1
          }
        },
        { session: sess || undefined }
      );

      if (updateRes.matchedCount === 0) {
        if (sess && sess.inTransaction()) await sess.abortTransaction();
        if (!ownsSession) {
          throw new AppError('ReturnRequest completion update matched 0 documents due to status or ownership conflict', 400, 'RETURN_SYNC_FAILED');
        }
        return { success: false, reason: 'ReturnRequest completion update matched 0 documents due to status or ownership conflict' };
      }

      const persisted = await ReturnRequest.findById(retId).session(sess || null);
      if (!persisted) {
        if (sess && sess.inTransaction()) await sess.abortTransaction();
        if (!ownsSession) {
          throw new AppError('ReturnRequest missing after update', 400, 'RETURN_SYNC_FAILED');
        }
        return { success: false, reason: 'ReturnRequest missing after update' };
      }

      const correctId = persisted._id.toString() === retId.toString();
      const correctOrder = persisted.orderId.toString() === oId.toString();
      const correctRefund = persisted.refundId?.toString() === rId.toString();
      const correctAttempt = typeof params.attemptNumber === 'number'
        ? persisted.refundAttempt === params.attemptNumber
        : true;
      const isProcessed = persisted.refundStatus === 'PROCESSED';
      const isCompleted = persisted.status === 'COMPLETED';
      const isRestored = persisted.inventoryRestored === true;

      if (!correctId || !correctOrder || !correctRefund || !correctAttempt || !isProcessed || !isCompleted || !isRestored) {
        if (sess && sess.inTransaction()) await sess.abortTransaction();
        if (!ownsSession) {
          throw new AppError('Terminal verification failed on ReturnRequest', 400, 'RETURN_SYNC_FAILED');
        }
        return {
          success: false,
          returnDoc: persisted,
          reason: `Terminal verification failed on ReturnRequest (idMatch: ${correctId}, orderMatch: ${correctOrder}, refundMatch: ${correctRefund}, attemptMatch: ${correctAttempt}, isProcessed: ${isProcessed}, isCompleted: ${isCompleted}, isRestored: ${isRestored})`
        };
      }

      return { success: true, returnDoc: persisted };
    };

    if (ownsSession) {
      const session = await mongoose.startSession();
      try {
        session.startTransaction();
        const res = await runCompletion(session);
        if (session.inTransaction()) {
          await session.commitTransaction();
        }
        if (res.success && res.returnDoc) {
          await reconcileReturnCreditNote(res.returnDoc);
        }
        return res;
      } catch (txErr: unknown) {
        if (session.inTransaction()) {
          try {
            await session.abortTransaction();
          } catch {}
        }
        const errMessage = txErr instanceof Error ? txErr.message : String(txErr);
        const isNotReplicaSet =
          errMessage.includes('replica set') ||
          errMessage.includes('Transaction numbers are only allowed') ||
          errMessage.includes('retryable writes') ||
          (txErr && typeof txErr === 'object' && 'code' in txErr && (txErr as any).code === 20);

        if (isNotReplicaSet) {
          // Fall back to running without a transaction session on standalone MongoDB
          const res = await runCompletion(undefined);
          if (res.success && res.returnDoc) await reconcileReturnCreditNote(res.returnDoc);
          return res;
        }
        return { success: false, returnDoc: retReq, reason: `Transactional return completion failed: ${errMessage}` };
      } finally {
        try {
          await session.endSession();
        } catch {}
      }
    } else {
      return await runCompletion(params.session || undefined);
    }

  } else if (params.refundStatus === 'FAILED') {
    if (retReq.refundStatus === 'PROCESSED') {
      return { success: false, returnDoc: retReq, reason: 'ReturnRequest already PROCESSED; ignoring downgrade' };
    }

    const isCurrentAttempt = retReq.refundId ? retReq.refundId.toString() === rId.toString() : true;
    const isOlderAttempt = Boolean(
      retReq.refundAttempt && params.attemptNumber && params.attemptNumber < retReq.refundAttempt
    );

    if (isOlderAttempt || (retReq.refundId && !isCurrentAttempt)) {
      if (params.session) throw new AppError('Ownership conflict: older or competing attempt cannot mark ReturnRequest FAILED', 400, 'RETURN_SYNC_FAILED');
      return { success: false, returnDoc: retReq, reason: 'Ownership conflict: older or competing attempt cannot mark ReturnRequest FAILED' };
    }

    const updateRes = await ReturnRequest.updateOne(
      {
        _id: retId,
        orderId: oId,
        refundStatus: { $ne: 'PROCESSED' },
        $or: [
          { refundId: rId },
          { refundId: { $exists: false } },
          { refundId: null }
        ]
      },
      {
        $set: {
          refundStatus: 'FAILED',
          refundError: params.refundError
        },
        $unset: {
          refundClaimToken: 1,
          refundClaimExpiresAt: 1
        }
      },
      { session: params.session || undefined }
    );

    if (updateRes.matchedCount === 0) {
      const persistedCheck = await ReturnRequest.findById(retId).session(params.session || null);
      if (persistedCheck?.refundStatus === 'PROCESSED') {
        return { success: false, returnDoc: persistedCheck, reason: 'ReturnRequest already PROCESSED' };
      }
      if (params.session) throw new AppError('ReturnRequest FAILED update matched 0 documents due to ownership conflict', 400, 'RETURN_SYNC_FAILED');
      return { success: false, reason: 'ReturnRequest FAILED update matched 0 documents due to ownership conflict' };
    }

    const persisted = await ReturnRequest.findById(retId).session(params.session || null);
    if (!persisted || persisted.refundStatus !== 'FAILED') {
      if (params.session) throw new AppError('Failed to verify persisted FAILED state on ReturnRequest', 400, 'RETURN_SYNC_FAILED');
      return { success: false, returnDoc: persisted, reason: 'Failed to verify persisted FAILED state on ReturnRequest' };
    }
    return { success: true, returnDoc: persisted };

  } else {
    // UNKNOWN or PENDING
    if (retReq.refundStatus === 'PROCESSED') {
      return { success: false, returnDoc: retReq, reason: 'ReturnRequest already PROCESSED; ignoring downgrade' };
    }

    const isCurrentAttempt = retReq.refundId ? retReq.refundId.toString() === rId.toString() : true;
    const isOlderAttempt = Boolean(
      retReq.refundAttempt && params.attemptNumber && params.attemptNumber < retReq.refundAttempt
    );

    if (isOlderAttempt || (retReq.refundId && !isCurrentAttempt)) {
      if (params.session) throw new AppError('Ownership conflict: older attempt cannot update ReturnRequest state', 400, 'RETURN_SYNC_FAILED');
      return { success: false, returnDoc: retReq, reason: 'Ownership conflict: older attempt cannot update ReturnRequest state' };
    }

    const updateRes = await ReturnRequest.updateOne(
      {
        _id: retId,
        orderId: oId,
        refundStatus: { $ne: 'PROCESSED' }
      },
      {
        $set: {
          refundStatus: params.refundStatus,
          ...(params.refundError ? { refundError: params.refundError } : {})
        }
      },
      { session: params.session || undefined }
    );

    if (updateRes.matchedCount === 0) {
      if (params.session) throw new AppError('ReturnRequest update matched 0 documents', 400, 'RETURN_SYNC_FAILED');
      return { success: false, reason: 'ReturnRequest update matched 0 documents' };
    }

    const persisted = await ReturnRequest.findById(retId).session(params.session || null);
    if (!persisted || persisted.refundStatus !== params.refundStatus) {
      if (params.session) throw new AppError(`Failed to verify persisted ${params.refundStatus} state on ReturnRequest`, 400, 'RETURN_SYNC_FAILED');
      return { success: false, returnDoc: persisted, reason: `Failed to verify persisted ${params.refundStatus} state on ReturnRequest` };
    }
    return { success: true, returnDoc: persisted };
  }
}
export interface SettlementPolicyResolution {
  canProceedToSettlement: boolean;
  isUnlinkedSettlement: boolean;
  settlementReason: string;
}

export interface ResolveSettlementPolicyParams {
  paymentId: mongoose.Types.ObjectId | string;
  refundId: mongoose.Types.ObjectId | string;
  transitionOutcome: TransitionOutcome;
  expectedReservationId?: string;
  expectedAttemptNumber?: number;
  expectedAmount?: number;
  expectedProviderRefundId?: string;
  expectedCurrency?: string;
  session?: mongoose.ClientSession | null;
}
/**
 * Shared settlement policy to decouple reservation hold outcomes from provider settlement accounting.
 * Enforces strict 5-dimension identity matching for DATABASE_ERROR recovery and prevents
 * ambiguous ownership from settling.
 */
export async function resolveSettlementPolicy(
  paramsOrPaymentId: ResolveSettlementPolicyParams | mongoose.Types.ObjectId | string,
  maybeRefundId?: mongoose.Types.ObjectId | string,
  maybeOutcome?: TransitionOutcome,
  maybeOptions?: { expectedReservationId?: string; expectedAttemptNumber?: number; expectedAmount?: number; expectedProviderRefundId?: string; expectedCurrency?: string; session?: mongoose.ClientSession | null }
): Promise<SettlementPolicyResolution> {
  let paymentId: mongoose.Types.ObjectId | string;
  let refundId: mongoose.Types.ObjectId | string;
  let transitionOutcome: TransitionOutcome;
  let expectedReservationId: string | undefined;
  let expectedAttemptNumber: number | undefined;
  let expectedAmount: number | undefined;
  let expectedProviderRefundId: string | undefined;
  let expectedCurrency: string | undefined;
  let session: mongoose.ClientSession | null | undefined;

  if (typeof paramsOrPaymentId === 'object' && paramsOrPaymentId !== null && 'transitionOutcome' in paramsOrPaymentId) {
    const p = paramsOrPaymentId as ResolveSettlementPolicyParams;
    paymentId = p.paymentId;
    refundId = p.refundId;
    transitionOutcome = p.transitionOutcome;
    expectedReservationId = p.expectedReservationId;
    expectedAttemptNumber = p.expectedAttemptNumber;
    expectedAmount = p.expectedAmount;
    expectedProviderRefundId = p.expectedProviderRefundId;
    expectedCurrency = p.expectedCurrency;
    session = p.session;
  } else {
    paymentId = paramsOrPaymentId as mongoose.Types.ObjectId | string;
    refundId = maybeRefundId!;
    transitionOutcome = maybeOutcome!;
    expectedReservationId = maybeOptions?.expectedReservationId;
    expectedAttemptNumber = maybeOptions?.expectedAttemptNumber;
    expectedAmount = maybeOptions?.expectedAmount;
    expectedProviderRefundId = maybeOptions?.expectedProviderRefundId;
    expectedCurrency = maybeOptions?.expectedCurrency;
    session = maybeOptions?.session;
  }

  switch (transitionOutcome) {
    case 'APPLIED':
    case 'ALREADY_APPLIED':
      return {
        canProceedToSettlement: true,
        isUnlinkedSettlement: false,
        settlementReason: 'RESERVATION_CONSUMED'
      };

    case 'RESERVATION_NOT_FOUND': {
      // Independently verified provider settlement with a genuinely missing legacy reservation (Defect B2).
      const pId = new mongoose.Types.ObjectId(paymentId);
      const rId = new mongoose.Types.ObjectId(refundId);
      const refDoc = await Refund.findById(rId).session(session || null);
      const checkPayment = await Payment.findById(pId).session(session || null);

      const hasProviderSuccess = Boolean(
        refDoc &&
        refDoc.status === 'PROCESSED' &&
        Boolean(refDoc.processedAt) &&
        refDoc.submissionState === 'CONFIRMED' &&
        refDoc.razorpayRefundId &&
        (!expectedProviderRefundId || refDoc.razorpayRefundId === expectedProviderRefundId) &&
        refDoc.paymentId.toString() === pId.toString() &&
        (typeof expectedAmount === 'number' ? Math.abs(refDoc.amount - expectedAmount) < 0.01 : true) &&
        (expectedCurrency ? refDoc.currency.toUpperCase() === expectedCurrency.toUpperCase() : true)
      );

      if (!hasProviderSuccess) {
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'RESERVATION_NOT_FOUND_UNVERIFIED'
        };
      }

      // Check for related reservations on Payment (Defect B2)
      const relatedReservations = (checkPayment?.refundReservations || []).filter(r =>
        Boolean(r.refundId && r.refundId.toString() === rId.toString()) ||
        (expectedReservationId ? r.reservationId === expectedReservationId : false)
      );

      if (relatedReservations.length > 0) {
        // A related reservation exists but its identity or state is contradictory; cannot be classified as unlinked
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'RESERVATION_NOT_FOUND_CONFLICT'
        };
      }

      return {
        canProceedToSettlement: true,
        isUnlinkedSettlement: true,
        settlementReason: 'RESERVATION_NOT_FOUND'
      };
    }

    case 'OWNERSHIP_AMBIGUOUS':
      // Ambiguous ownership or unverified provider correlation: MUST NOT SETTLE
      return {
        canProceedToSettlement: false,
        isUnlinkedSettlement: false,
        settlementReason: 'OWNERSHIP_AMBIGUOUS'
      };

    case 'BALANCE_CONFLICT': {
      // Defect B2 & B3: Fix BALANCE_CONFLICT classification with exact same-element ownership verification
      const pId = new mongoose.Types.ObjectId(paymentId);
      const rId = new mongoose.Types.ObjectId(refundId);
      const refDoc = await Refund.findById(rId).session(session || null);
      const checkPayment = await Payment.findById(pId).session(session || null);

      const hasProviderSuccess = Boolean(
        refDoc &&
        refDoc.status === 'PROCESSED' &&
        Boolean(refDoc.processedAt) &&
        refDoc.submissionState === 'CONFIRMED' &&
        refDoc.razorpayRefundId &&
        (!expectedProviderRefundId || refDoc.razorpayRefundId === expectedProviderRefundId) &&
        refDoc.paymentId.toString() === pId.toString() &&
        (typeof expectedAmount === 'number' ? Math.abs(refDoc.amount - expectedAmount) < 0.01 : true) &&
        (expectedCurrency ? refDoc.currency.toUpperCase() === expectedCurrency.toUpperCase() : true)
      );

      if (!hasProviderSuccess) {
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'BALANCE_CONFLICT_UNVERIFIED'
        };
      }

      // Exact 4-tuple same-element verification: reservationId, refundId, attemptNumber, amount
      if (!expectedReservationId || typeof expectedAttemptNumber !== 'number' || typeof expectedAmount !== 'number') {
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'BALANCE_CONFLICT_UNVERIFIED'
        };
      }

      const expectedPaise = Math.round(expectedAmount * 100);
      let exactMatchFound = false;
      let relatedConflictFound = false;

      for (const r of checkPayment?.refundReservations || []) {
        const sameResId = Boolean(r.reservationId && r.reservationId === expectedReservationId);
        const sameRefId = Boolean(r.refundId && r.refundId.toString() === rId.toString());

        if (sameResId || sameRefId) {
          const resIdMatches = r.reservationId === expectedReservationId;
          const refIdMatches = sameRefId;
          const attMatches = typeof r.attemptNumber === 'number' && r.attemptNumber === expectedAttemptNumber;
          const amtMatches = typeof r.amount === 'number' && Math.round(r.amount * 100) === expectedPaise;
          const isPending = r.status === 'PENDING';

          if (resIdMatches && refIdMatches && attMatches && amtMatches && isPending) {
            exactMatchFound = true;
          } else {
            relatedConflictFound = true;
          }
        }
      }

      if (relatedConflictFound && !exactMatchFound) {
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'BALANCE_CONFLICT_RESERVATION_CONFLICT'
        };
      }

      if (exactMatchFound) {
        return {
          canProceedToSettlement: true,
          isUnlinkedSettlement: false,
          settlementReason: 'BALANCE_CONFLICT_LINKED'
        };
      }

      const anyRelatedReservation = (checkPayment?.refundReservations || []).some(r =>
        Boolean(r.refundId && r.refundId.toString() === rId.toString()) ||
        (expectedReservationId ? r.reservationId === expectedReservationId : false)
      );
      if (anyRelatedReservation) {
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'BALANCE_CONFLICT_RESERVATION_CONFLICT'
        };
      }

      return {
        canProceedToSettlement: true,
        isUnlinkedSettlement: true,
        settlementReason: 'BALANCE_CONFLICT'
      };
    }

    case 'PAYMENT_MISSING':
      return {
        canProceedToSettlement: false,
        isUnlinkedSettlement: false,
        settlementReason: 'PAYMENT_MISSING'
      };

    case 'DATABASE_ERROR': {
      // Strict AND-based reservation identity verification
      // All identity fields are mandatory. Missing values must fail closed.
      if (
        !expectedReservationId ||
        typeof expectedAttemptNumber !== 'number' ||
        typeof expectedAmount !== 'number' ||
        !Number.isFinite(expectedAmount) ||
        expectedAmount <= 0
      ) {
        return {
          canProceedToSettlement: false,
          isUnlinkedSettlement: false,
          settlementReason: 'DATABASE_ERROR_UNVERIFIED'
        };
      }

      const pId = new mongoose.Types.ObjectId(paymentId);
      const rId = new mongoose.Types.ObjectId(refundId);
      const checkPayment = await Payment.findById(pId);
      const expectedPaise = Math.round(expectedAmount * 100);

      // The SAME persisted reservation object must match ALL required identity fields simultaneously:
      const checkRes = (checkPayment?.refundReservations || []).find((r) => {
        const reservationIdMatches = typeof r.reservationId === 'string' && r.reservationId === expectedReservationId;
        const refundIdMatches = Boolean(r.refundId && r.refundId.toString() === rId.toString());
        const attemptNumberMatches = typeof r.attemptNumber === 'number' && r.attemptNumber === expectedAttemptNumber;
        const amountMatches = typeof r.amount === 'number' && Math.round(r.amount * 100) === expectedPaise;
        const statusMatches = r.status === 'CONSUMED';

        return reservationIdMatches && refundIdMatches && attemptNumberMatches && amountMatches && statusMatches;
      });

      if (checkRes) {
        return {
          canProceedToSettlement: true,
          isUnlinkedSettlement: false,
          settlementReason: 'RESERVATION_CONSUMED'
        };
      }

      await Payment.updateOne(
        { _id: pId },
        {
          $set: {
            reconciliationRequired: true,
            reconciliationReason: `Database error recovery could not verify exact reservation identity for refund ${rId}`
          }
        }
      );
      return {
        canProceedToSettlement: false,
        isUnlinkedSettlement: false,
        settlementReason: 'DATABASE_ERROR_UNVERIFIED'
      };
    }

    default:
      return {
        canProceedToSettlement: false,
        isUnlinkedSettlement: false,
        settlementReason: transitionOutcome
      };
  }
}

export interface ApplySettlementParams {
  paymentId: mongoose.Types.ObjectId | string;
  refundId: mongoose.Types.ObjectId | string;
  razorpayRefundId?: string;
  amount: number;
  currency?: string;
  session?: mongoose.ClientSession | null;
  unlinked?: boolean;
  settlementReason?: string;
  expectedReservationId?: string;
  expectedAttemptNumber?: number;
}

export interface ApplySettlementResult {
  success: boolean;
  outcome: 'SETTLED' | 'ALREADY_SETTLED' | 'SETTLEMENT_CONFLICT' | 'PAYMENT_NOT_FOUND' | 'DATABASE_ERROR';
  refundedAdjusted: number;
  paymentDoc?: IPayment;
  error?: string;
}

/**
 * Applies a provider-confirmed refund settlement onto Payment accounting exactly once.
 * Decoupled from the reservation hold lifecycle.
 */
async function syncFullRefundStatus(payment: IPayment, session?: mongoose.ClientSession | null): Promise<void> {
  if (payment.refundedAmount <= payment.amount - 0.01) return;

  const paymentUpdate = await Payment.updateOne(
    {
      _id: payment._id,
      refundedAmount: { $gt: payment.amount - 0.01 }
    },
    { $set: { status: 'REFUNDED' } },
    { session: session || undefined }
  );
  if (paymentUpdate.matchedCount === 0) return;

  await Order.updateOne(
    { _id: payment.orderId },
    { $set: { paymentStatus: 'REFUNDED' } },
    { session: session || undefined }
  );
  payment.status = 'REFUNDED';
}

/**
 * Settlement-time loyalty hook (D-H5): runs ONLY when a refund actually settles to PROCESSED.
 * Clawback denominator uses initialTotal - refundedBeforeThisSettlement (excluding prior cancelled/refunded value);
 * restore denominator uses initialTotal.
 */
async function settleLoyaltyOnRefundSettlement(
  orderId: mongoose.Types.ObjectId,
  refundAmount: number,
  refundedAfterThisSettlement: number,
  reason: string,
  session: mongoose.ClientSession | null,
  operationKey?: string
): Promise<void> {
  try {
    const order = await Order.findById(orderId)
      .select('total initialTotal loyaltyPointsUsed initialLoyaltyPointsUsed')
      .session(session || null);
    if (!order) return;

    const initialTotal =
      order.initialTotal !== undefined && order.initialTotal > 0
        ? order.initialTotal
        : (order.total || 0);
    const refundedBeforeThis = Math.max(0, refundedAfterThisSettlement - refundAmount);
    const clawbackDenom = Math.max(0, initialTotal - refundedBeforeThis);
    const clawbackFraction = clawbackDenom > 0 ? Math.min(1, Math.max(0, refundAmount / clawbackDenom)) : 1;
    const restoreFraction = initialTotal > 0 ? Math.min(1, Math.max(0, refundAmount / initialTotal)) : 1;

    const { restoreLoyaltyPointsForOrder, clawbackEarnedLoyaltyForOrder } = await import(
      '../loyalty/loyaltyService'
    );

    const usedPoints =
      order.initialLoyaltyPointsUsed !== undefined && order.initialLoyaltyPointsUsed > 0
        ? order.initialLoyaltyPointsUsed
        : (order.loyaltyPointsUsed || 0);
    if (usedPoints > 0) {
      await restoreLoyaltyPointsForOrder(order._id, reason, {
        proportionalFraction: restoreFraction,
        operationKey,
      }).catch((err: unknown) => {
        console.error(`[REFUND-SETTLEMENT] Failed to restore loyalty points for order ${order._id}:`, err);
      });
    }

    await clawbackEarnedLoyaltyForOrder(order._id, reason, {
      proportionalFraction: clawbackFraction,
      operationKey,
    }).catch((err: unknown) => {
      console.error(`[REFUND-SETTLEMENT] Failed to claw back earned loyalty points for order ${order._id}:`, err);
    });
  } catch (err) {
    console.error(`[REFUND-SETTLEMENT] Loyalty settlement hook failed for order ${orderId}:`, err);
  }
}

export async function tryIssueCreditNotePostCommit(
  refund: IRefund,
  reason?: string
): Promise<string | undefined> {
  if (refund.returnId || refund.status !== 'PROCESSED') {
    return undefined;
  }
  try {
    const { issueCreditNoteForProcessedRefund } = await import('../gst/creditNoteService');
    const cn = await issueCreditNoteForProcessedRefund(refund, reason || refund.reason || `Refund ${refund._id}`);
    if (!cn) {
      const order = await Order.findById(refund.orderId).select('status deliveredAt partiallyCancelled cancellationOperations').lean();
      const fulfilledStatuses = new Set(['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED']);
      if (!order) {
        throw new Error(`Order ${refund.orderId} not found when checking credit note obligation`);
      }
      const hasOpInvoiceObligation = (order.cancellationOperations || []).some(
        (op: any) => typeof op?.reason === 'string' && op.reason.includes('[INVOICE_OBLIGATION_REQUIRED]')
      );
      const [hasFulfillment, hasShipment, hasInvoiceObligationAudit] = await Promise.all([
        Fulfillment.exists({ orderId: refund.orderId }),
        Shipment.exists({ orderId: refund.orderId }),
        AuditLog.exists({
          entityType: 'ORDER',
          entityId: refund.orderId,
          action: { $in: ['INVOICE_ISSUANCE_FAILED', 'INVOICE_OBLIGATION_MISSING_AT_CANCEL'] },
        }),
      ]);
      if (
        fulfilledStatuses.has(order.status) ||
        Boolean(order.deliveredAt) ||
        Boolean(order.partiallyCancelled) ||
        hasOpInvoiceObligation ||
        Boolean(hasFulfillment) ||
        Boolean(hasShipment) ||
        Boolean(hasInvoiceObligationAudit) ||
        Boolean(refund.accountingSettlementError?.includes('INVOICE_OBLIGATION_REQUIRED'))
      ) {
        throw new Error(
          `INVOICE_OBLIGATION_REQUIRED: Invoice missing for ${order.status} order ${refund.orderId} with fulfillment/active lifecycle evidence; cannot mark accounting settlement COMPLETED without credit note`
        );
      }
    }
    try {
      await Refund.updateOne(
        { _id: refund._id, accountingSettlementStatus: { $ne: 'RECONCILIATION_REQUIRED' } },
        { $set: { accountingSettlementStatus: 'COMPLETED' }, $unset: { accountingSettlementError: 1 } }
      );
      if (refund.accountingSettlementStatus !== 'RECONCILIATION_REQUIRED') {
        refund.accountingSettlementStatus = 'COMPLETED';
      }
      refund.accountingSettlementError = undefined;
    } catch (updErr: unknown) {
      console.error(`[CN-POST-COMMIT] Failed to update COMPLETED status for refund ${refund._id}:`, updErr);
    }
    return undefined;
  } catch (cnErr: unknown) {
    const rawErrMsg = cnErr instanceof Error ? cnErr.message : String(cnErr);
    const errMsg =
      refund.accountingSettlementError?.includes('INVOICE_OBLIGATION_REQUIRED') &&
      !rawErrMsg.includes('INVOICE_OBLIGATION_REQUIRED')
        ? `INVOICE_OBLIGATION_REQUIRED: ${rawErrMsg}`
        : rawErrMsg;
    try {
      await Refund.updateOne(
        { _id: refund._id, accountingSettlementStatus: { $ne: 'RECONCILIATION_REQUIRED' } },
        { $set: { accountingSettlementStatus: 'FAILED', accountingSettlementError: errMsg } }
      );
      if (refund.accountingSettlementStatus !== 'RECONCILIATION_REQUIRED') {
        refund.accountingSettlementStatus = 'FAILED';
      }
      refund.accountingSettlementError = errMsg;
    } catch (updErr: unknown) {
      console.error(`[CN-POST-COMMIT] Failed to record FAILED status for refund ${refund._id}:`, updErr);
    }
    try {
      await AuditLog.create({
        actorId: refund.initiatedBy || refund.userId,
        actorRole: refund.initiatedByRole || 'SYSTEM',
        action: 'CREDIT_NOTE_ISSUANCE_FAILED',
        entityType: 'ORDER',
        entityId: refund.orderId,
        metadata: { refundId: refund._id, error: errMsg },
      });
    } catch (auditErr: unknown) {
      console.error(`[CN-POST-COMMIT] Failed to write CREDIT_NOTE_ISSUANCE_FAILED audit log for refund ${refund._id}:`, auditErr);
    }
    return errMsg;
  }
}

export async function applyProviderRefundSettlement({
  paymentId,
  refundId,
  razorpayRefundId,
  amount,
  currency,
  session = null,
  unlinked = false,
  settlementReason,
  expectedReservationId,
  expectedAttemptNumber
}: ApplySettlementParams): Promise<ApplySettlementResult> {
  const pId = new mongoose.Types.ObjectId(paymentId);
  const rId = new mongoose.Types.ObjectId(refundId);

  // 1. Load Payment document
  const payment = await Payment.findById(pId).session(session || null);
  if (!payment) {
    return {
      success: false,
      outcome: 'PAYMENT_NOT_FOUND',
      refundedAdjusted: 0,
      error: 'Payment document not found for settlement'
    };
  }

  // 2. Load Refund document
  const refund = await Refund.findById(rId).session(session || null);
  if (!refund) {
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: `Settlement conflict: Refund ${rId} document not found for Payment ${pId}`
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: `Refund document ${rId} not found`
    };
  }

  // 3. Verify Refund.paymentId matches Payment._id
  if (refund.paymentId.toString() !== pId.toString()) {
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: `Settlement conflict: Refund ${rId} paymentId (${refund.paymentId}) does not match Payment ${pId}`
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: `Refund paymentId mismatch: expected ${pId}, got ${refund.paymentId}`
    };
  }

  // 4. Verify Refund.amount matches requested settlement amount
  if (Math.abs(refund.amount - amount) >= 0.01) {
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: `Settlement conflict: Refund ${rId} amount (${refund.amount}) does not match settlement amount (${amount})`
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: `Refund amount mismatch: refund has ${refund.amount}, settlement requested ${amount}`
    };
  }

  // 5. Verify currency strictly (Defect B5): Require provider currency, compare with Refund and Payment
  if (!currency || typeof currency !== 'string' || !currency.trim()) {
    const reasonMsg = `Settlement conflict: Missing required provider currency for refund ${rId}`;
    await Payment.updateOne(
      { _id: pId },
      { $set: { reconciliationRequired: true, reconciliationReason: reasonMsg } },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: reasonMsg
    };
  }

  if (!refund.currency || !payment.currency) {
    const reasonMsg = `Settlement conflict: Missing persisted Refund or Payment currency for refund ${rId}`;
    await Payment.updateOne(
      { _id: pId },
      { $set: { reconciliationRequired: true, reconciliationReason: reasonMsg } },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: reasonMsg
    };
  }

  const normProvCurrency = currency.trim().toUpperCase();
  const normRefCurrency = refund.currency.trim().toUpperCase();
  const normPayCurrency = payment.currency.trim().toUpperCase();

  if (normProvCurrency !== normRefCurrency || normRefCurrency !== normPayCurrency) {
    const reasonMsg = `Settlement conflict: Currency mismatch between provider (${normProvCurrency}), Refund (${normRefCurrency}), and Payment (${normPayCurrency})`;
    await Payment.updateOne(
      { _id: pId },
      { $set: { reconciliationRequired: true, reconciliationReason: reasonMsg } },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: reasonMsg
    };
  }

  const settlementCurrency = normProvCurrency;

  // 6. Require a valid provider refund ID for a confirmed settlement
  if (!razorpayRefundId || typeof razorpayRefundId !== 'string' || !razorpayRefundId.trim()) {
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: `Settlement conflict: Missing or invalid required provider refund ID for refund ${rId}`
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: 'Missing required provider refund ID for confirmed settlement'
    };
  }

  // 6b. Verify that the Refund is independently verified as provider-confirmed (Defect A1)
  const isAuthoritativeSuccess = Boolean(
    refund.status === 'PROCESSED' &&
    Boolean(refund.processedAt) &&
    refund.submissionState === 'CONFIRMED' &&
    refund.razorpayRefundId &&
    razorpayRefundId &&
    refund.razorpayRefundId === razorpayRefundId
  );

  if (!isAuthoritativeSuccess) {
    const reasonMsg = `Settlement conflict: Refund ${rId} lacks verified provider success (status: ${refund.status}, processedAt: ${refund.processedAt}, submissionState: ${refund.submissionState})`;
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: reasonMsg
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: reasonMsg
    };
  }

  // 6c. Inspect existing settlement ledger on payment BEFORE binding provider ID or inserting
  const existingSettledByRefundId = (payment.settledRefunds || []).find(
    s => s.refundId && s.refundId.toString() === rId.toString()
  );
  const existingSettledByProviderId = (payment.settledRefunds || []).find(
    s => Boolean(s.razorpayRefundId && razorpayRefundId && s.razorpayRefundId === razorpayRefundId)
  );

  if (existingSettledByRefundId || existingSettledByProviderId) {
    const targetEntry = existingSettledByRefundId || existingSettledByProviderId;
    const sameEntry = existingSettledByRefundId === existingSettledByProviderId ||
      Boolean(existingSettledByRefundId && existingSettledByProviderId && existingSettledByRefundId.refundId?.toString() === existingSettledByProviderId.refundId?.toString());

    const refundIdMatches = Boolean(targetEntry?.refundId && targetEntry.refundId.toString() === rId.toString());
    const providerIdMatches = Boolean(targetEntry?.razorpayRefundId && targetEntry.razorpayRefundId === razorpayRefundId);
    const amountMatches = typeof targetEntry?.amount === 'number' && Math.abs(targetEntry.amount - amount) < 0.01;
    const currencyMatches = Boolean(targetEntry?.currency && targetEntry.currency.toUpperCase() === settlementCurrency.toUpperCase());

    if (sameEntry && refundIdMatches && providerIdMatches && amountMatches && currencyMatches) {
      await syncFullRefundStatus(payment, session);
      return {
        success: true,
        outcome: 'ALREADY_SETTLED',
        refundedAdjusted: 0,
        paymentDoc: payment
      };
    }

    const reasonMsg = existingSettledByProviderId && existingSettledByProviderId.refundId?.toString() !== rId.toString()
      ? `Settlement conflict: provider refund ID ${razorpayRefundId} already settled under different refund ${existingSettledByProviderId.refundId}`
      : `Settlement conflict: conflicting settlement identity for refund ${rId} (provider ID: ${razorpayRefundId}, amount: ${amount}, currency: ${settlementCurrency})`;

    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: reasonMsg
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: reasonMsg
    };
  }

  // 7. Provider refund ID binding rules:
  // - If Refund.razorpayRefundId already exists, incoming provider ID must match exactly.
  // - Never overwrite an existing provider refund ID.
  // - A provider refund ID already assigned to a different internal Refund must be treated as a settlement conflict.
  if (refund.razorpayRefundId && refund.razorpayRefundId !== razorpayRefundId) {
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: `Settlement conflict: Refund ${rId} already bound to provider ID ${refund.razorpayRefundId}, incoming provider ID is ${razorpayRefundId}`
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: `Provider refund ID mismatch: expected ${refund.razorpayRefundId}, got ${razorpayRefundId}`
    };
  }

  const otherRefundWithProviderId = await Refund.findOne({
    _id: { $ne: rId },
    razorpayRefundId
  }).session(session || null);
  if (otherRefundWithProviderId) {
    const reasonMsg = `Settlement conflict: provider refund ID ${razorpayRefundId} already assigned to another refund ${otherRefundWithProviderId._id}`;
    await Payment.updateOne(
      { _id: pId },
      {
        $set: {
          reconciliationRequired: true,
          reconciliationReason: reasonMsg
        }
      },
      { session: session || undefined }
    );
    payment.reconciliationRequired = true;
    return {
      success: false,
      outcome: 'SETTLEMENT_CONFLICT',
      refundedAdjusted: 0,
      paymentDoc: payment,
      error: reasonMsg
    };
  }

  if (!refund.razorpayRefundId) {
    const boundRefund = await Refund.findOneAndUpdate(
      {
        _id: rId,
        $or: [
          { razorpayRefundId: { $exists: false } },
          { razorpayRefundId: null },
          { razorpayRefundId: razorpayRefundId }
        ]
      },
      { $set: { razorpayRefundId } },
      { session: session || undefined, returnDocument: 'after' }
    );
    if (!boundRefund || boundRefund.razorpayRefundId !== razorpayRefundId) {
      await Payment.updateOne(
        { _id: pId },
        {
          $set: {
            reconciliationRequired: true,
            reconciliationReason: `Settlement conflict: Refund ${rId} could not atomically bind provider ID ${razorpayRefundId}`
          }
        },
        { session: session || undefined }
      );
      payment.reconciliationRequired = true;
      return {
        success: false,
        outcome: 'SETTLEMENT_CONFLICT',
        refundedAdjusted: 0,
        paymentDoc: payment,
        error: `Could not bind provider refund ID ${razorpayRefundId} to refund ${rId}`
      };
    }
  }

  // 8. Atomically apply settlement entry (and increment refundedAmount if unlinked)
  const updateOps: any = {
    $push: {
      settledRefunds: {
        refundId: rId,
        razorpayRefundId,
        amount,
        currency: settlementCurrency,
        settledAt: new Date(),
        unlinked: Boolean(unlinked),
        settlementReason: settlementReason || (unlinked ? 'UNLINKED_PROVIDER_SETTLEMENT' : 'RESERVATION_CONSUMED')
      }
    }
  };

  const isMissingCredit = unlinked || settlementReason === 'BALANCE_CONFLICT_LINKED';
  if (isMissingCredit) {
    updateOps.$inc = { refundedAmount: amount };
    updateOps.$set = {
      reconciliationRequired: true,
      reconciliationReason: unlinked
        ? `Unlinked refund ${rId} (${settlementCurrency} ${amount}) settled without matching reservation (${settlementReason || 'UNLINKED'}); pending hold preserved for reconciliation`
        : `Linked refund ${rId} (${settlementCurrency} ${amount}) settled after BALANCE_CONFLICT; missing credit applied and pending hold preserved`
    };
  }

  // The atomic database guard must prevent simultaneous duplicate entries using either identifier.
  // Defect B4: Revalidate exact reservation ownership at mutation time
  const reservationMatch: Record<string, unknown> = {
    refundId: rId,
    amount: amount,
    ...(expectedReservationId ? { reservationId: expectedReservationId } : {}),
    ...(typeof expectedAttemptNumber === 'number' ? { attemptNumber: expectedAttemptNumber } : {})
  };

  const updateFilter: Record<string, unknown> = {
    _id: pId,
    $nor: [
      { 'settledRefunds.refundId': rId },
      { 'settledRefunds.razorpayRefundId': razorpayRefundId }
    ]
  };

  if (settlementReason === 'BALANCE_CONFLICT_LINKED') {
    reservationMatch.status = 'PENDING';
    updateFilter.refundReservations = { $elemMatch: reservationMatch };
  } else if (!unlinked) {
    reservationMatch.status = 'CONSUMED';
    updateFilter.refundReservations = { $elemMatch: reservationMatch };
  } else {
    // Genuinely unlinked settlement: no related reservation exists by refundId or reservationId
    updateFilter.refundReservations = {
      $not: {
        $elemMatch: {
          $or: [
            { refundId: rId },
            ...(expectedReservationId ? [{ reservationId: expectedReservationId }] : [])
          ]
        }
      }
    };
  }
  const updatedPayment = await Payment.findOneAndUpdate(
    updateFilter,
    updateOps,
    { session: session || undefined, returnDocument: 'after' }
  );

  if (updatedPayment) {
    const totalCommitted = (updatedPayment.refundedAmount || 0) + (updatedPayment.pendingRefundAmount || 0);
    if (totalCommitted > updatedPayment.amount) {
      await Payment.updateOne(
        { _id: pId },
        {
          $set: {
            reconciliationRequired: true,
            reconciliationReason: `Over-commitment: total committed ${settlementCurrency} ${totalCommitted.toFixed(2)} exceeds captured payment amount ${settlementCurrency} ${updatedPayment.amount.toFixed(2)}`
          }
        },
        { session: session || undefined }
      );
      updatedPayment.reconciliationRequired = true;
    }

    await syncFullRefundStatus(updatedPayment, session);
    await settleLoyaltyOnRefundSettlement(
      updatedPayment.orderId,
      amount,
      updatedPayment.refundedAmount || amount,
      refund.reason || `Refund ${rId}`,
      session,
      refund.returnId ? `RETURN-${refund.returnId}` : `REFUND-${rId}`
    );
    return {
      success: true,
      outcome: 'SETTLED',
      refundedAdjusted: isMissingCredit ? amount : 0,
      paymentDoc: updatedPayment
    };
  }

  // Re-read persisted state: return ALREADY_SETTLED only if the complete identity matches
  const freshRefund = await Refund.findById(rId).session(session || null);
  const freshP = await Payment.findById(pId).session(session || null);
  const exactSettlement = findExactSettlementRecord(
    freshP?.settledRefunds,
    rId,
    amount,
    settlementCurrency,
    razorpayRefundId
  );

  const isConfirmedRefund = Boolean(
    freshRefund &&
    freshRefund.status === 'PROCESSED' &&
    freshRefund.submissionState === 'CONFIRMED' &&
    freshRefund.razorpayRefundId === razorpayRefundId &&
    Math.abs(freshRefund.amount - amount) < 0.01 &&
    freshRefund.currency?.trim().toUpperCase() === settlementCurrency.toUpperCase()
  );

  if (exactSettlement.match && isConfirmedRefund) {
    if (freshP) await syncFullRefundStatus(freshP, session);
    return {
      success: true,
      outcome: 'ALREADY_SETTLED',
      refundedAdjusted: 0,
      paymentDoc: freshP || undefined
    };
  }
  if (unlinked && freshP) {
    const reservationNowExists = (freshP.refundReservations || []).find(
      r => r.refundId && r.refundId.toString() === rId.toString()
    );
    if (reservationNowExists) {
      // Reservation appeared concurrently! Use linked transition path:
      const transRes = await transitionPaymentReservation({
        paymentId: pId,
        refundId: rId,
        reservationId: reservationNowExists.reservationId,
        amount: reservationNowExists.amount,
        attemptNumber: reservationNowExists.attemptNumber,
        targetState: 'CONSUMED',
        razorpayRefundId,
        session
      });

      if (transRes.success) {
        // Linked transition succeeded; now insert settlement ledger without another credit:
        const linkedUpdate = await Payment.findOneAndUpdate(
          {
            _id: pId,
            $nor: [
              { 'settledRefunds.refundId': rId },
              { 'settledRefunds.razorpayRefundId': razorpayRefundId }
            ],
            refundReservations: {
              $elemMatch: {
                reservationId: reservationNowExists.reservationId,
                refundId: rId,
                attemptNumber: reservationNowExists.attemptNumber,
                amount: reservationNowExists.amount,
                status: 'CONSUMED'
              }
            }
          },
          {
            $push: {
              settledRefunds: {
                refundId: rId,
                razorpayRefundId,
                amount,
                currency: settlementCurrency,
                settledAt: new Date(),
                unlinked: false,
                settlementReason: 'RESERVATION_CONSUMED'
              }
            }
          },
          { session: session || undefined, returnDocument: 'after' }
        );
        if (linkedUpdate) {
          await syncFullRefundStatus(linkedUpdate, session);
          await settleLoyaltyOnRefundSettlement(
            linkedUpdate.orderId,
            amount,
            linkedUpdate.refundedAmount || amount,
            refund.reason || `Refund ${rId}`,
            session,
            refund.returnId ? `RETURN-${refund.returnId}` : `REFUND-${rId}`
          );
          return {
            success: true,
            outcome: 'SETTLED',
            refundedAdjusted: transRes.refundedAdjusted,
            paymentDoc: linkedUpdate
          };
        }
      } else if (transRes.outcome === 'BALANCE_CONFLICT') {
        const linkedConflictUpdate = await Payment.findOneAndUpdate(
          {
            _id: pId,
            $nor: [
              { 'settledRefunds.refundId': rId },
              { 'settledRefunds.razorpayRefundId': razorpayRefundId }
            ],
            refundReservations: {
              $elemMatch: {
                reservationId: reservationNowExists.reservationId,
                refundId: rId,
                attemptNumber: reservationNowExists.attemptNumber,
                amount: reservationNowExists.amount,
                status: 'PENDING'
              }
            }
          },
          {
            $inc: { refundedAmount: amount },
            $set: {
              reconciliationRequired: true,
              reconciliationReason: `Linked refund ${rId} (${settlementCurrency} ${amount}) settled after concurrent reservation BALANCE_CONFLICT; missing credit applied and pending hold preserved`
            },
            $push: {
              settledRefunds: {
                refundId: rId,
                razorpayRefundId,
                amount,
                currency: settlementCurrency,
                settledAt: new Date(),
                unlinked: false,
                settlementReason: 'BALANCE_CONFLICT_LINKED'
              }
            }
          },
          { session: session || undefined, returnDocument: 'after' }
        );
        if (linkedConflictUpdate) {
          await syncFullRefundStatus(linkedConflictUpdate, session);
          await settleLoyaltyOnRefundSettlement(
            linkedConflictUpdate.orderId,
            amount,
            linkedConflictUpdate.refundedAmount || amount,
            refund.reason || `Refund ${rId}`,
            session,
            refund.returnId ? `RETURN-${refund.returnId}` : `REFUND-${rId}`
          );
          return {
            success: true,
            outcome: 'SETTLED',
            refundedAdjusted: amount,
            paymentDoc: linkedConflictUpdate
          };
        }
      }
    }
  }

  await Payment.updateOne(
    { _id: pId },
    {
      $set: {
        reconciliationRequired: true,
        reconciliationReason: `Settlement conflict: concurrent settlement update failed or conflicted for refund ${rId} (provider ID: ${razorpayRefundId})`
      }
    },
    { session: session || undefined }
  );
  return {
    success: false,
    outcome: 'SETTLEMENT_CONFLICT',
    refundedAdjusted: 0,
    paymentDoc: freshP || undefined,
    error: 'Conflicting settlement parameters recorded concurrently'
  };
}

/**
 * Classifies errors from Razorpay refund requests:
 * - Definitive rejection (HTTP 4xx, BAD_REQUEST_ERROR): Gateway rejected the refund; NO money moved.
 * - Ambiguous outcome (Network timeout, 5xx, socket errors): Outcome uncertain; gateway may have processed it.
 */
export function classifyRazorpayRefundError(err: unknown): ClassifiedGatewayError {
  const errObj = (err && typeof err === 'object') ? (err as Record<string, unknown>) : {};
  const nestedError = (errObj.error && typeof errObj.error === 'object') ? (errObj.error as Record<string, unknown>) : undefined;

  let statusCode: number | undefined;
  if (typeof errObj.statusCode === 'number') {
    statusCode = errObj.statusCode;
  } else if (typeof nestedError?.statusCode === 'number') {
    statusCode = nestedError.statusCode;
  }

  let code: string | undefined;
  if (typeof errObj.code === 'string') {
    code = errObj.code;
  } else if (typeof nestedError?.code === 'string') {
    code = nestedError.code;
  }

  const description = (typeof nestedError?.description === 'string' && nestedError.description) ||
                      (typeof errObj.message === 'string' && errObj.message) ||
                      'Unknown payment gateway error';
  const lowerDesc = description.toLowerCase();

  // 1. HTTP 409 Conflict: Earlier idempotent request still processing on gateway.
  // MUST NOT release reservation or allow concurrent new attempt!
  const is409Conflict = statusCode === 409 ||
                        code === 'GATEWAY_ERROR_CONFLICT' ||
                        lowerDesc.includes('already being processed') ||
                        lowerDesc.includes('in progress') ||
                        lowerDesc.includes('idempotency key conflict');

  if (is409Conflict) {
    return {
      category: 'STILL_PROCESSING',
      isDefinitiveRejection: false,
      isAmbiguous: true,
      isStillProcessing: true,
      errorCode: code || 'HTTP_409',
      errorMessage: `Gateway report: An earlier refund request with this key is still in progress: ${description}`,
      statusCode: 409
    };
  }

  // 2. Network Timeouts & Socket Errors (gateway may have completed the operation)
  const networkErrorCodes = [
    'ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'
  ];
  if (code && networkErrorCodes.includes(code)) {
    return {
      category: 'AMBIGUOUS',
      isDefinitiveRejection: false,
      isAmbiguous: true,
      isStillProcessing: false,
      errorCode: code,
      errorMessage: `Network error during refund: ${description} (${code})`,
      statusCode
    };
  }

  // 3. 5xx Server Errors from Razorpay gateway
  if (statusCode && statusCode >= 500) {
    return {
      category: 'GATEWAY_ERROR',
      isDefinitiveRejection: false,
      isAmbiguous: true,
      isStillProcessing: false,
      errorCode: code || `HTTP_${statusCode}`,
      errorMessage: `Gateway returned HTTP ${statusCode}: ${description}`,
      statusCode
    };
  }

  // 4. 4xx Client Errors from Razorpay (excluding 409) - Confirmed definitive rejection
  if (statusCode && statusCode >= 400 && statusCode < 500 && statusCode !== 409) {
    return {
      category: 'DEFINITIVE_REJECTION',
      isDefinitiveRejection: true,
      isAmbiguous: false,
      isStillProcessing: false,
      errorCode: code || `HTTP_${statusCode}`,
      errorMessage: description,
      statusCode
    };
  }

  if (code === 'BAD_REQUEST_ERROR' || (typeof description === 'string' && (
    lowerDesc.includes('already been refunded') ||
    lowerDesc.includes('greater than') ||
    lowerDesc.includes('invalid')
  ))) {
    return {
      category: 'DEFINITIVE_REJECTION',
      isDefinitiveRejection: true,
      isAmbiguous: false,
      isStillProcessing: false,
      errorCode: code || 'BAD_REQUEST',
      errorMessage: description,
      statusCode: statusCode || 400
    };
  }

  // Default fallback: ambiguous to protect merchant funds from duplicate refunds
  return {
    category: 'AMBIGUOUS',
    isDefinitiveRejection: false,
    isAmbiguous: true,
    isStillProcessing: false,
    errorCode: code || 'UNKNOWN_ERROR',
    errorMessage: description,
    statusCode
  };
}

export function formatGatewayRefundIdempotencyKey(params: {
  orderId: string | mongoose.Types.ObjectId;
  returnId?: string;
  operationId?: string;
  attemptNumber?: number;
  customIdempotencyKey?: string;
}): string {
  if (params.customIdempotencyKey) {
    if (params.customIdempotencyKey.length <= 40 && /^[A-Za-z0-9_-]+$/.test(params.customIdempotencyKey)) {
      return params.customIdempotencyKey;
    }
    const h = crypto.createHash('sha256').update(params.customIdempotencyKey).digest('hex').slice(0, 30);
    return `rfnd_k_${h}`;
  }
  if (params.operationId) {
    const h = crypto.createHash('sha256').update(`${params.orderId}_${params.operationId}`).digest('hex').slice(0, 24);
    return `rfnd_op_${h}`;
  }
  if (params.returnId) {
    return params.attemptNumber && params.attemptNumber > 1
      ? `rfnd_ret_${params.returnId}_att${params.attemptNumber}`
      : `rfnd_ret_${params.returnId}`;
  }
  return `rfnd_ord_${params.orderId}_att${params.attemptNumber || 1}`;
}

export function formatRefundIdempotencyKey(params: {
  orderId: string | mongoose.Types.ObjectId;
  returnId?: string;
  operationId?: string;
  attemptNumber?: number;
  customIdempotencyKey?: string;
}): string {
  if (params.customIdempotencyKey) {
    if (params.customIdempotencyKey.length <= 40 && /^[A-Za-z0-9_-]+$/.test(params.customIdempotencyKey)) {
      return params.customIdempotencyKey;
    }
    const h = crypto.createHash('sha256').update(params.customIdempotencyKey).digest('hex').slice(0, 30);
    return `rfnd_k_${h}`;
  }
  if (params.operationId) {
    const h = crypto.createHash('sha256').update(`${params.orderId}_${params.operationId}`).digest('hex').slice(0, 24);
    return `rfnd_op_${h}`;
  }
  if (params.returnId) {
    return params.attemptNumber && params.attemptNumber > 1
      ? `rfnd_ret_${params.returnId}_att${params.attemptNumber}`
      : `rfnd_ret_${params.returnId}`;
  }
  return `rfnd_ord_${params.orderId}_att${params.attemptNumber || 1}`;
}

export const createInternalRefund = async ({
  orderId,
  returnId,
  operationId,
  customIdempotencyKey,
  amount,
  reason,
  actorId,
  actorRole,
  session: callerSession,
  offlineRefundDetails,
  missingInvoiceObligation
}: CreateRefundParams): Promise<IRefund> => {
  const isCallerOwnedSession = Boolean(callerSession);
  const session = callerSession || (await mongoose.startSession());
  const initResult = await (async () => {
    try {
      const order = await Order.findById(orderId);
      if (!order) throw new AppError('Order not found', 404);

      const payment = await Payment.findOne({ orderId: order._id });
      if (!payment) throw new AppError('Payment record not found', 404);

      const isOfflinePaymentPreCheck = Boolean(
        payment.isOffline ||
          (payment.provider && !['RAZORPAY', 'RAZORPAY_MANUAL'].includes(payment.provider))
      );
      if (isOfflinePaymentPreCheck && operationId) {
        const existingOfflineReplay = await Refund.findOne({
          orderId: order._id,
          idempotencyKey: operationId,
        });
        if (existingOfflineReplay) {
          if (!isCallerOwnedSession) {
            await session.endSession().catch(() => {});
          }
          if (
            existingOfflineReplay.status === 'PROCESSED' &&
            existingOfflineReplay.accountingSettlementStatus !== 'COMPLETED'
          ) {
            if (existingOfflineReplay.returnId) {
              await syncReturnRequestWithRefund({
                returnId: existingOfflineReplay.returnId.toString(),
                orderId: order._id,
                refundId: existingOfflineReplay._id,
                refundStatus: 'PROCESSED',
              });
            } else {
              await tryIssueCreditNotePostCommit(existingOfflineReplay);
            }
          }
          return { offlineRefund: existingOfflineReplay };
        }
      }

      const isClosedOrderCaptured =
        (order.status === 'EXPIRED' || order.status === 'CANCELLED') &&
        payment.status === 'CAPTURED';

      if (order.paymentStatus !== 'PAID' && !isClosedOrderCaptured) {
        throw new AppError('Refunds can only be processed for PAID orders', 400);
      }

      const isSystemAutoRefund =
        Boolean(operationId && (operationId.startsWith('late_capture_') || operationId.startsWith('stock_unavailable_')));

      if (payment.reconciliationRequired && !isSystemAutoRefund) {
        throw new AppError(
          'Payment has an active financial reconciliation requirement. New refund submissions are blocked.',
          409,
          'PAYMENT_RECONCILIATION_REQUIRED'
        );
      }

      if (payment.status !== 'CAPTURED') {
        throw new AppError('Refunds can only be processed for CAPTURED payments', 400);
      }

      const isOfflinePayment = Boolean(
        payment.isOffline ||
          (payment.provider && !['RAZORPAY', 'RAZORPAY_MANUAL'].includes(payment.provider))
      );
      if (isOfflinePayment) {
        if (!isCallerOwnedSession) {
          await session.endSession().catch(() => {});
        }
        const requestedRounded =
          typeof amount === 'number' && Number.isFinite(amount) && amount > 0
            ? Math.round(amount * 100) / 100
            : undefined;
        const assertOfflineReplayMatches = (existingDoc: IRefund) => {
          if (requestedRounded !== undefined && Math.abs(existingDoc.amount - requestedRounded) >= 0.01) {
            throw new AppError(
              'Idempotency key already used with a different refund amount.',
              409,
              'IDEMPOTENCY_KEY_MISMATCH'
            );
          }
          const reqMode =
            typeof offlineRefundDetails?.mode === 'string'
              ? offlineRefundDetails.mode.trim().toUpperCase()
              : undefined;
          if (reqMode && existingDoc.manualPaymentMode && reqMode !== existingDoc.manualPaymentMode.toUpperCase()) {
            throw new AppError(
              'Idempotency key already used with a different refund payment mode.',
              409,
              'IDEMPOTENCY_KEY_MISMATCH'
            );
          }
          const reqRef =
            typeof offlineRefundDetails?.referenceId === 'string' && offlineRefundDetails.referenceId.trim()
              ? offlineRefundDetails.referenceId.trim()
              : undefined;
          if (reqRef && existingDoc.manualReferenceId && reqRef !== existingDoc.manualReferenceId) {
            throw new AppError(
              'Idempotency key already used with a different refund reference ID.',
              409,
              'IDEMPOTENCY_KEY_MISMATCH'
            );
          }
        };
        if (operationId) {
          const existingOfflineByOp = await Refund.findOne({
            orderId: order._id,
            idempotencyKey: operationId,
          });
          if (existingOfflineByOp) {
            assertOfflineReplayMatches(existingOfflineByOp);
            if (
              existingOfflineByOp.status === 'PROCESSED' &&
              existingOfflineByOp.accountingSettlementStatus !== 'COMPLETED'
            ) {
              if (existingOfflineByOp.returnId) {
                await syncReturnRequestWithRefund({
                  returnId: existingOfflineByOp.returnId.toString(),
                  orderId: order._id,
                  refundId: existingOfflineByOp._id,
                  refundStatus: 'PROCESSED',
                });
              } else {
                await tryIssueCreditNotePostCommit(existingOfflineByOp);
              }
            }
            return { offlineRefund: existingOfflineByOp };
          }
        }
        const remainingRefundable = Math.max(
          0,
          Math.round((payment.amount - (payment.refundedAmount || 0) - (payment.pendingRefundAmount || 0)) * 100) / 100
        );
        let offlineRefundAmount: number;
        if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
          const roundedPaiseAmount = Math.round(amount * 100) / 100;
          if (roundedPaiseAmount > remainingRefundable) {
            throw new AppError(
              `Requested refund amount (₹${roundedPaiseAmount}) exceeds remaining refundable balance (₹${remainingRefundable}).`,
              400,
              'REFUND_EXCEEDS_REMAINING'
            );
          }
          offlineRefundAmount = roundedPaiseAmount;
        } else {
          offlineRefundAmount = remainingRefundable;
        }

        if (offlineRefundAmount <= 0) {
          throw new AppError('No refundable balance remaining for this offline-paid order', 400);
        }

        const actorUser =
          actorId && mongoose.Types.ObjectId.isValid(actorId)
            ? await User.findById(actorId).select('name').lean()
            : null;

        const hasExplicitDetails = offlineRefundDetails !== undefined;
        const alreadyPaid = hasExplicitDetails ? Boolean(offlineRefundDetails?.alreadyPaid) : false;

        let refundModeChoice: string = payment.manualPaymentMode || payment.provider || 'UPI';
        let refundReferenceId: string | undefined = undefined;

        if (hasExplicitDetails) {
          const requestedMode = typeof offlineRefundDetails?.mode === 'string'
            ? offlineRefundDetails.mode.trim().toUpperCase()
            : '';
          if (requestedMode && OFFLINE_REFUND_MODES.includes(requestedMode as (typeof OFFLINE_REFUND_MODES)[number])) {
            refundModeChoice = requestedMode;
          } else if (alreadyPaid) {
            throw new AppError('Refund mode (UPI, BANK_TRANSFER, or CASH) is required when refund is already paid.', 400);
          }

          if (alreadyPaid) {
            refundReferenceId = validateOfflineRefundReference(refundModeChoice, offlineRefundDetails?.referenceId);
            await assertDistinctOfflineRefundReference(payment, refundReferenceId);
          }
        }

        const noteSuffix = offlineRefundDetails?.notes?.trim()
          ? ` (${offlineRefundDetails.notes.trim().slice(0, 200)})`
          : '';

        // M-05: Reserve payment balance atomically BEFORE creating the Refund document so a crash
        // cannot leave an orphan PROCESSED refund, and concurrent same-key requests resolve to one refund.
        const offlineReservationId = operationId || `offline_${new mongoose.Types.ObjectId().toString()}`;
        const atomicPaymentUpdate = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            $expr: {
              $lte: [
                {
                  $add: [
                    { $ifNull: ['$refundedAmount', 0] },
                    { $ifNull: ['$pendingRefundAmount', 0] },
                    offlineRefundAmount,
                  ],
                },
                '$amount',
              ],
            },
          } as any,
          alreadyPaid
            ? {
                $inc: { refundedAmount: offlineRefundAmount },
                $push: {
                  refundReservations: {
                    reservationId: offlineReservationId,
                    amount: offlineRefundAmount,
                    status: 'PROCESSED',
                    createdAt: new Date(),
                    updatedAt: new Date(),
                  },
                },
              }
            : {
                $inc: { pendingRefundAmount: offlineRefundAmount },
                $push: {
                  refundReservations: {
                    reservationId: offlineReservationId,
                    amount: offlineRefundAmount,
                    status: 'PENDING',
                    createdAt: new Date(),
                    updatedAt: new Date(),
                  },
                },
              },
          { returnDocument: 'after' }
        );
        if (!atomicPaymentUpdate) {
          if (operationId) {
            for (let poll = 0; poll < 8; poll++) {
              await new Promise((resolve) => setTimeout(resolve, 75));
              const winner = await Refund.findOne({
                orderId: order._id,
                idempotencyKey: operationId,
              });
              if (winner) {
                assertOfflineReplayMatches(winner);
                if (
                  winner.status === 'PROCESSED' &&
                  winner.accountingSettlementStatus !== 'COMPLETED'
                ) {
                  if (winner.returnId) {
                    await syncReturnRequestWithRefund({
                      returnId: winner.returnId.toString(),
                      orderId: order._id,
                      refundId: winner._id,
                      refundStatus: 'PROCESSED',
                    });
                  } else {
                    await tryIssueCreditNotePostCommit(winner);
                  }
                }
                return { offlineRefund: winner };
              }
            }
          }
          throw new AppError('Concurrent offline refund exceeded remaining refundable balance.', 409, 'REFUND_EXCEEDS_REMAINING');
        }

        const rollbackOfflineReservation = async () => {
          await Payment.updateOne(
            { _id: payment._id },
            {
              ...(alreadyPaid
                ? { $inc: { refundedAmount: -offlineRefundAmount } }
                : { $inc: { pendingRefundAmount: -offlineRefundAmount } }),
              $pull: { refundReservations: { reservationId: offlineReservationId } },
            }
          ).catch(() => {});
        };

        let offlineRefund: IRefund;
        try {
          offlineRefund = await new Refund({
            orderId: order._id,
            paymentId: payment._id,
            userId: order.userId,
            returnId: returnId ? new mongoose.Types.ObjectId(returnId) : undefined,
            idempotencyKey: operationId || undefined,
            amount: offlineRefundAmount,
            currency: payment.currency || 'INR',
            status: alreadyPaid ? 'PROCESSED' : 'PENDING',
            reason: `${reason || 'Offline/Manual refund recorded'}${noteSuffix}`,
            refundMode: 'OFFLINE_MANUAL',
            manualPaymentMode: refundModeChoice,
            manualReferenceId: refundReferenceId,
            recordedByName: actorUser?.name || actorRole || 'Admin',
            initiatedBy:
              actorId && mongoose.Types.ObjectId.isValid(actorId)
                ? new mongoose.Types.ObjectId(actorId)
                : order.userId,
            initiatedByRole: actorRole || 'ADMIN',
            submissionState: alreadyPaid ? 'CONFIRMED' : 'INTENT_CREATED',
            accountingSettlementStatus: 'PENDING',
            ...(missingInvoiceObligation ? { accountingSettlementError: 'INVOICE_OBLIGATION_REQUIRED_FOR_CONFIRMED_ORDER' } : {}),
            ...(alreadyPaid ? { processedAt: new Date() } : {}),
          }).save();
        } catch (saveErr: any) {
          await rollbackOfflineReservation();
          if (saveErr?.code === 11000 && operationId) {
            const concurrentByOp = await Refund.findOne({
              orderId: order._id,
              idempotencyKey: operationId,
            });
            if (concurrentByOp) {
              return { offlineRefund: concurrentByOp };
            }
          }
          if (saveErr?.code === 11000 && refundReferenceId) {
            throw new AppError(
              `Refund reference "${refundReferenceId}" has already been recorded on another refund.`,
              409
            );
          }
          throw saveErr;
        }

        if (alreadyPaid && (atomicPaymentUpdate.refundedAmount || 0) >= atomicPaymentUpdate.amount) {
          await Payment.updateOne({ _id: payment._id }, { $set: { status: 'REFUNDED' } });
          if (order.paymentStatus === 'PAID') {
            await Order.updateOne({ _id: order._id, paymentStatus: 'PAID' }, { $set: { paymentStatus: 'REFUNDED' } });
          }
        }

        if (returnId) {
          await ReturnRequest.updateOne(
            { _id: new mongoose.Types.ObjectId(returnId) },
            { $set: { refundStatus: alreadyPaid ? 'PROCESSED' : 'PENDING', refundId: offlineRefund._id } }
          );
        }

        await AuditLog.create({
          actorId:
            actorId && mongoose.Types.ObjectId.isValid(actorId)
              ? new mongoose.Types.ObjectId(actorId)
              : order.userId,
          actorRole: actorRole || 'ADMIN',
          action: alreadyPaid ? 'OFFLINE_REFUND_RECORDED' : 'OFFLINE_REFUND_PENDING',
          entityType: 'ORDER',
          entityId: order._id,
          metadata: {
            refundId: offlineRefund._id,
            amount: offlineRefundAmount,
            alreadyPaid,
            mode: offlineRefund.manualPaymentMode,
            referenceId: offlineRefund.manualReferenceId,
            reason,
          },
        });

if (alreadyPaid) {
  await settleLoyaltyOnRefundSettlement(
    order._id,
    offlineRefundAmount,
    payment.refundedAmount || offlineRefundAmount,
    offlineRefund.reason || `Offline refund ${offlineRefund._id}`,
    null,
    offlineRefund.returnId ? `RETURN-${offlineRefund.returnId}` : `REFUND-${offlineRefund._id}`
  );
  if (returnId) {
    await syncReturnRequestWithRefund({
      returnId: returnId.toString(),
      orderId: order._id,
      refundId: offlineRefund._id,
      refundStatus: 'PROCESSED',
    });
  } else {
    await tryIssueCreditNotePostCommit(offlineRefund);
  }
}

        return { offlineRefund };
      }

      const capturedAttempt = await PaymentAttempt.findOne({ paymentId: payment._id, status: 'CAPTURED' });
      const resolvedRazorpayPaymentId =
        capturedAttempt?.razorpayPaymentId ||
        (payment.provider === 'RAZORPAY_MANUAL' ? payment.razorpayPaymentId : undefined);
      if (!resolvedRazorpayPaymentId) {
        throw new AppError('Valid Razorpay Payment ID not found', 400);
      }
      const attempt = capturedAttempt || ({ razorpayPaymentId: resolvedRazorpayPaymentId } as any);

      let initialAttemptNumber = 1;
      if (returnId) {
        const returnObjectId = new mongoose.Types.ObjectId(returnId);
        const rDoc = await ReturnRequest.findById(returnObjectId);
        if (!rDoc) throw new AppError('Return request not found', 404);
        if (rDoc.refundStatus === 'PROCESSED') {
          throw new AppError('A refund for this return has already been processed', 400, 'REFUND_ALREADY_PROCESSED');
        }
        if (rDoc.refundStatus === 'UNKNOWN') {
          throw new AppError(
            'A previous refund attempt is in an UNKNOWN state and requires reconciliation before retrying.',
            409,
            'REFUND_RECONCILIATION_REQUIRED'
          );
        }
        if (rDoc.refundStatus === 'PROCESSING' || rDoc.refundStatus === 'PENDING') {
          throw new AppError('A refund attempt for this return is currently in progress.', 409, 'REFUND_IN_PROGRESS');
        }
        initialAttemptNumber = (rDoc.refundAttempt || 0) + 1;
      } else if (operationId) {
        const opHash = crypto.createHash('sha256').update(`${order._id}_${operationId}`).digest('hex').slice(0, 24);
        const existingOpRefund = await Refund.findOne({
          orderId: order._id,
          $or: [
            { gatewayIdempotencyKey: `rfnd_op_${opHash}` },
            { idempotencyKey: new RegExp(`^rfnd_op_${opHash}`) },
          ],
        }).sort({ attemptNumber: -1, createdAt: -1 });

        if (existingOpRefund) {
          if (existingOpRefund.status === 'PROCESSED') {
            return {
              order,
              payment,
              attempt,
              initialAttemptNumber: existingOpRefund.attemptNumber || 1,
              refundAmount: existingOpRefund.amount,
              reservationFilter: {},
              existingProcessedRefund: existingOpRefund,
            };
          }
          if (existingOpRefund.status === 'UNKNOWN') {
            const reconciled = await reconcileUnknownRefund(existingOpRefund._id.toString());
            if (reconciled.status === 'PROCESSED') {
              return {
                order,
                payment,
                attempt,
                initialAttemptNumber: reconciled.attemptNumber || 1,
                refundAmount: reconciled.amount,
                reservationFilter: {},
                existingProcessedRefund: reconciled,
              };
            }
            if (reconciled.status === 'UNKNOWN' || reconciled.status === 'PENDING') {
              throw new AppError(
                'A previous refund attempt is in an UNKNOWN state and requires reconciliation before retrying.',
                409,
                'REFUND_RECONCILIATION_REQUIRED'
              );
            }
          }
          if (existingOpRefund.status === 'PROCESSING' || existingOpRefund.status === 'PENDING') {
            if (existingOpRefund.submissionState === 'INTENT_CREATED' || (existingOpRefund.submissionClaimExpiresAt && existingOpRefund.submissionClaimExpiresAt < new Date())) {
              return {
                order,
                payment,
                attempt,
                initialAttemptNumber: existingOpRefund.attemptNumber || 1,
                refundAmount: existingOpRefund.amount,
                reservationFilter: {},
                existingPendingRefund: existingOpRefund,
              };
            }
            throw new AppError('A refund attempt for this operation is currently in progress.', 409, 'REFUND_IN_PROGRESS');
          }
          if (existingOpRefund.status === 'FAILED') {
            return {
              order,
              payment,
              attempt,
              initialAttemptNumber: (existingOpRefund.attemptNumber || 1) + 1,
              refundAmount: existingOpRefund.amount,
              reservationFilter: {},
              existingProcessedRefund: undefined as IRefund | undefined,
              existingPendingRefund: undefined as IRefund | undefined,
              existingFailedRefundToRetry: existingOpRefund,
            };
          }
          initialAttemptNumber = (existingOpRefund.attemptNumber || 1) + 1;
        } else {
          initialAttemptNumber = 1;
        }
      } else {
        const previousAttempts = await Refund.countDocuments({ orderId: order._id });
        initialAttemptNumber = previousAttempts + 1;
      }

      // Remaining refundable = amount - processed - in-flight (reserved) refunds.
      const remainder = payment.amount - (payment.refundedAmount || 0) - (payment.pendingRefundAmount || 0);

      let refundAmount: number;
      if (amount !== undefined && amount !== null) {
        if (typeof amount === 'string') {
          const trimmed = amount.trim();
          if (!trimmed || isNaN(Number(trimmed)) || trimmed.toLowerCase().includes('infinity') || trimmed.toLowerCase().includes('nan')) {
            throw new AppError('Refund amount must be a valid positive number', 400);
          }
        } else if (typeof amount !== 'number') {
          throw new AppError('Refund amount must be a valid positive number', 400);
        }
        const parsedAmount = Number(amount);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
          throw new AppError('Refund amount must be greater than zero', 400);
        }
        const paise = Math.round(parsedAmount * 100);
        if (Math.abs(parsedAmount - paise / 100) > 1e-6) {
          throw new AppError('Refund amount exceeds supported currency precision (maximum 2 decimal places)', 400);
        }
        refundAmount = paise / 100;
      } else {
        if (returnId) {
          throw new AppError('Refund amount is required for return requests', 400);
        }
        refundAmount = remainder;
        if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
          throw new AppError('No refundable balance remaining on payment', 400);
        }
      }

      if (refundAmount > remainder) {
        throw new AppError(`Cannot refund more than the remaining refundable amount (₹${remainder.toFixed(2)})`, 400);
      }
      if (order.currency !== payment.currency) {
        throw new AppError('Currency mismatch', 400);
      }

      // Step 1: Atomically reserve the amount on the Payment document. $expr guards against
      // concurrent refunds overshooting the remaining balance (read-then-write TOCTOU).
      const reservationFilter: Record<string, unknown> = {
        _id: payment._id,
        status: 'CAPTURED',
        $expr: {
          $gte: [
            {
              $subtract: [
                { $subtract: ['$amount', { $ifNull: ['$refundedAmount', 0] }] },
                { $ifNull: ['$pendingRefundAmount', 0] },
              ],
            },
            refundAmount,
          ],
        },
      };

      return {
        order,
        payment,
        attempt,
        initialAttemptNumber,
        refundAmount,
        reservationFilter,
        existingProcessedRefund: undefined as IRefund | undefined,
        existingPendingRefund: undefined as IRefund | undefined,
        existingFailedRefundToRetry: undefined as IRefund | undefined,
      };
    } catch (preparationError: unknown) {
      if (!isCallerOwnedSession) {
        try {
          if (session.inTransaction()) {
            await session.abortTransaction();
          }
        } finally {
          await session.endSession();
        }
      }
      throw preparationError;
    }
  })();

  if ('offlineRefund' in initResult && initResult.offlineRefund) {
    return initResult.offlineRefund;
  }

  const {
    order,
    payment,
    attempt,
    initialAttemptNumber,
    refundAmount,
    reservationFilter,
    existingProcessedRefund,
    existingPendingRefund,
    existingFailedRefundToRetry,
  } = initResult;

  if (existingProcessedRefund) {
    if (!isCallerOwnedSession && session) {
      await session.endSession();
    }
    return existingProcessedRefund;
  }
  if (existingPendingRefund) {
    if (!isCallerOwnedSession && session) {
      await session.endSession();
    }
    return await submitRefundToGateway(existingPendingRefund._id.toString());
  }

  if (existingFailedRefundToRetry) {
    const previousAttempt = existingFailedRefundToRetry.attemptNumber || 1;
    const nextAttempt = previousAttempt + 1;
    const retryReservationDoc = {
      reservationId: `${existingFailedRefundToRetry._id}_att${nextAttempt}`,
      refundId: existingFailedRefundToRetry._id,
      attemptNumber: nextAttempt,
      amount: existingFailedRefundToRetry.amount,
      status: 'PENDING' as const,
    };
    const retryReservationFilter = {
      _id: payment._id,
      status: 'CAPTURED',
      $expr: {
        $gte: [
          {
            $subtract: [
              { $subtract: ['$amount', { $ifNull: ['$refundedAmount', 0] }] },
              { $ifNull: ['$pendingRefundAmount', 0] },
            ],
          },
          existingFailedRefundToRetry.amount,
        ],
      },
    };

    // Step 1: Reserve exactly once for this attempt. The reservationId guard makes the
    // push idempotent so two concurrent replays of the same operation cannot both
    // increment pendingRefundAmount for the same attempt.
    const reserved = await Payment.findOneAndUpdate(
      {
        ...(retryReservationFilter as any),
        'refundReservations.reservationId': { $ne: retryReservationDoc.reservationId },
      },
      {
        $inc: { pendingRefundAmount: existingFailedRefundToRetry.amount },
        $push: { refundReservations: retryReservationDoc },
      },
      { returnDocument: 'after' }
    );
    if (!reserved) {
      // Either the balance is exhausted, or a concurrent/crashed attempt already
      // created this exact reservation. Adopt an existing PENDING reservation instead
      // of double-reserving for the same attempt number.
      const freshP = await Payment.findById(payment._id);
      const adoptable = (freshP?.refundReservations || []).find(
        (r) =>
          r.reservationId === retryReservationDoc.reservationId &&
          r.refundId?.toString() === retryReservationDoc.refundId.toString() &&
          r.attemptNumber === retryReservationDoc.attemptNumber &&
          Math.abs((r.amount || 0) - retryReservationDoc.amount) < 0.01 &&
          r.status === 'PENDING'
      );
      if (!adoptable) {
        const remaining = (payment.amount || 0) - (freshP?.refundedAmount || 0) - (freshP?.pendingRefundAmount || 0);
        throw new AppError(`Cannot refund more than remaining refundable amount on retry (₹${remaining.toFixed(2)})`, 400);
      }
    }

    // Step 2: Atomically claim the FAILED refund for this retry attempt. Only one
    // concurrent caller may advance FAILED(previousAttempt) -> PROCESSING(nextAttempt).
    const claimedRetry = await Refund.findOneAndUpdate(
      {
        _id: existingFailedRefundToRetry._id,
        status: 'FAILED',
        attemptNumber: previousAttempt,
      },
      {
        $set: {
          status: 'PROCESSING',
          submissionState: 'INTENT_CREATED',
          attemptNumber: nextAttempt,
        },
        $unset: {
          failureReason: 1,
          submissionClaimToken: 1,
          submissionClaimExpiresAt: 1,
        },
      },
      { returnDocument: 'after' }
    );

    if (!claimedRetry) {
      // Another replay already claimed this retry. Reflect its state instead of
      // submitting the same attempt twice.
      const currentRefund = await Refund.findById(existingFailedRefundToRetry._id);
      if (!isCallerOwnedSession && session) {
        await session.endSession();
      }
      if (!currentRefund) {
        throw new AppError('Refund record not found for retry', 404);
      }
      if (currentRefund.status === 'PROCESSED') {
        return currentRefund;
      }
      if (currentRefund.status === 'UNKNOWN') {
        throw new AppError(
          'A previous refund attempt is in an UNKNOWN state and requires reconciliation before retrying.',
          409,
          'REFUND_RECONCILIATION_REQUIRED'
        );
      }
      if (currentRefund.status === 'PROCESSING' || currentRefund.status === 'PENDING') {
        return await submitRefundToGateway(currentRefund._id.toString());
      }
      throw new AppError('A refund attempt for this operation is currently in progress.', 409, 'REFUND_IN_PROGRESS');
    }

    if (!isCallerOwnedSession && session) {
      await session.endSession();
    }
    return await submitRefundToGateway(claimedRetry._id.toString());
  }

  let attemptNumber = initialAttemptNumber;
  let claimedReturn: IReturnRequest | null = null;

  let refund: IRefund;
  try {
    if (!isCallerOwnedSession) {
      session.startTransaction();
    }
    const refundClaimToken = `claim_${crypto.randomUUID()}`;
    const refundClaimExpiresAt = new Date(Date.now() + 60_000);

    if (returnId) {
      claimedReturn = await ReturnRequest.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(returnId),
          refundStatus: { $nin: ['PENDING', 'PROCESSING', 'PROCESSED', 'UNKNOWN'] },
          $or: [
            { refundClaimExpiresAt: { $exists: false } },
            { refundClaimExpiresAt: null },
            { refundClaimExpiresAt: { $lt: new Date() } }
          ]
        },
        {
          $inc: { refundAttempt: 1 },
          $set: {
            refundStatus: 'PROCESSING',
            refundClaimToken,
            refundClaimExpiresAt,
            refundError: undefined
          }
        },
        { session, returnDocument: 'after' }
      );
      if (!claimedReturn) {
        throw new AppError('Refund attempt already in progress or completed', 409, 'REFUND_IN_PROGRESS');
      }
      attemptNumber = claimedReturn.refundAttempt || initialAttemptNumber;
    } else if (operationId) {
      const opHash = crypto.createHash('sha256').update(`${order._id}_${operationId}`).digest('hex').slice(0, 24);
      attemptNumber = (await Refund.countDocuments({
        orderId: order._id,
        $or: [
          { gatewayIdempotencyKey: `rfnd_op_${opHash}` },
          { idempotencyKey: new RegExp(`^rfnd_op_${opHash}`) },
        ],
      }).session(session)) + 1;
    } else {
      attemptNumber = (await Refund.countDocuments({ orderId: order._id }).session(session)) + 1;
    }

    const gatewayIdempotencyKey = formatGatewayRefundIdempotencyKey({
      orderId: order._id,
      returnId,
      operationId,
      attemptNumber,
      customIdempotencyKey,
    });
    const idempotencyKey = formatRefundIdempotencyKey({
      orderId: order._id,
      returnId,
      operationId,
      attemptNumber,
      customIdempotencyKey,
    });

    const [createdRefund] = await Refund.create(
      [
        {
          orderId: order._id,
          paymentId: payment._id,
          userId: order.userId,
          returnId: returnId ? new mongoose.Types.ObjectId(returnId) : undefined,
          attemptNumber,
          idempotencyKey,
          gatewayIdempotencyKey,
          amount: refundAmount,
          currency: payment.currency,
          status: 'PROCESSING',
          submissionState: 'INTENT_CREATED',
          autoSubmitOnRecovery: true,
          reason: reason || 'Admin initiated refund',
          razorpayPaymentId: attempt.razorpayPaymentId,
          initiatedBy: new mongoose.Types.ObjectId(actorId),
          initiatedByRole: actorRole,
          ...(missingInvoiceObligation ? { accountingSettlementError: 'INVOICE_OBLIGATION_REQUIRED_FOR_CONFIRMED_ORDER' } : {})
        }
      ],
      { session }
    );
    refund = createdRefund;

    const reservationDoc = {
      reservationId: refund._id.toString(),
      refundId: refund._id,
      attemptNumber,
      amount: refundAmount,
      status: 'PENDING'
    };

    const reserved = await Payment.findOneAndUpdate(
      {
        ...reservationFilter,
        'refundReservations.reservationId': { $ne: refund._id.toString() }
      },
      {
        $inc: { pendingRefundAmount: refundAmount },
        $push: { refundReservations: reservationDoc }
      },
      { session, returnDocument: 'after' }
    );

    if (!reserved) {
      if (!isCallerOwnedSession) await session.abortTransaction();
      const fresh = await Payment.findById(payment._id);
      const remaining =
        (payment.amount || 0) - (fresh?.refundedAmount || 0) - (fresh?.pendingRefundAmount || 0);
      throw new AppError(
        `Cannot refund more than the remaining refundable amount (₹${remaining.toFixed(2)})`,
        400
      );
    }

    if (returnId) {
      await ReturnRequest.updateOne(
        { _id: returnId },
        {
          $set: {
            refundId: refund._id,
            refundStatus: 'PROCESSING',
            refundAttempt: attemptNumber,
            refundError: undefined
          }
        },
        { session }
      );
    }

    if (!isCallerOwnedSession) {
      await session.commitTransaction();
    }
  } catch (localTxErr: unknown) {
    if (!isCallerOwnedSession && session.inTransaction()) {
      await session.abortTransaction();
    }
    if (isCallerOwnedSession) {
      throw localTxErr;
    }
    const errMessage = localTxErr instanceof Error ? localTxErr.message : String(localTxErr);
    const isNotReplicaSet = errMessage.includes('replica set') ||
                            errMessage.includes('Transaction numbers are only allowed') ||
                            errMessage.includes('retryable writes') ||
                            (localTxErr && typeof localTxErr === 'object' && 'code' in localTxErr && (localTxErr as any).code === 20);

    if (isNotReplicaSet) {
      const refundClaimToken = `claim_${crypto.randomUUID()}`;
      const refundClaimExpiresAt = new Date(Date.now() + 60_000);

      if (returnId) {
        claimedReturn = await ReturnRequest.findOneAndUpdate(
          {
            _id: new mongoose.Types.ObjectId(returnId),
            refundStatus: { $nin: ['PENDING', 'PROCESSING', 'PROCESSED', 'UNKNOWN'] },
            $or: [
              { refundClaimExpiresAt: { $exists: false } },
              { refundClaimExpiresAt: null },
              { refundClaimExpiresAt: { $lt: new Date() } }
            ]
          },
          {
            $inc: { refundAttempt: 1 },
            $set: {
              refundStatus: 'PROCESSING',
              refundClaimToken,
              refundClaimExpiresAt,
              refundError: undefined
            }
          },
          { returnDocument: 'after' }
        );
        if (!claimedReturn) {
          throw new AppError('Refund attempt already in progress or completed', 409, 'REFUND_IN_PROGRESS');
        }
        attemptNumber = claimedReturn.refundAttempt || initialAttemptNumber;
      } else if (operationId) {
        const opHash = crypto.createHash('sha256').update(`${order._id}_${operationId}`).digest('hex').slice(0, 24);
        attemptNumber = (await Refund.countDocuments({
          orderId: order._id,
          $or: [
            { gatewayIdempotencyKey: `rfnd_op_${opHash}` },
            { idempotencyKey: new RegExp(`^rfnd_op_${opHash}`) },
          ],
        })) + 1;
      } else {
        attemptNumber = (await Refund.countDocuments({ orderId: order._id })) + 1;
      }

      const gatewayIdempotencyKey = formatGatewayRefundIdempotencyKey({
        orderId: order._id,
        returnId,
        operationId,
        attemptNumber,
        customIdempotencyKey,
      });
      const idempotencyKey = formatRefundIdempotencyKey({
        orderId: order._id,
        returnId,
        operationId,
        attemptNumber,
        customIdempotencyKey,
      });

      // Step 2: Create Refund document first
      try {
        refund = await Refund.create({
          orderId: order._id,
          paymentId: payment._id,
          userId: order.userId,
          returnId: returnId ? new mongoose.Types.ObjectId(returnId) : undefined,
          attemptNumber,
          idempotencyKey,
          gatewayIdempotencyKey,
          amount: refundAmount,
          currency: payment.currency,
          status: 'PROCESSING',
          submissionState: 'INTENT_CREATED',
          autoSubmitOnRecovery: true,
          reason: reason || 'Admin initiated refund',
          razorpayPaymentId: attempt.razorpayPaymentId,
          initiatedBy: new mongoose.Types.ObjectId(actorId),
          initiatedByRole: actorRole,
          ...(missingInvoiceObligation ? { accountingSettlementError: 'INVOICE_OBLIGATION_REQUIRED_FOR_CONFIRMED_ORDER' } : {})
        });
      } catch (refundCreateErr) {
        if (returnId) {
          await ReturnRequest.updateOne({ _id: returnId }, { $set: { refundStatus: 'FAILED', refundError: 'Failed to record refund intent' }, $unset: { refundClaimToken: 1, refundClaimExpiresAt: 1 } });
        }
        throw refundCreateErr;
      }

      // Step 3: Reserve payment with per-attempt reservation identity
      const reservationDoc = {
        reservationId: refund._id.toString(),
        refundId: refund._id,
        attemptNumber,
        amount: refundAmount,
        status: 'PENDING'
      };

      const reserved = await Payment.findOneAndUpdate(
        {
          ...reservationFilter,
          'refundReservations.reservationId': { $ne: refund._id.toString() }
        },
        {
          $inc: { pendingRefundAmount: refundAmount },
          $push: { refundReservations: reservationDoc }
        },
        { returnDocument: 'after' }
      );

      if (!reserved) {
        await Refund.updateOne({ _id: refund._id }, { $set: { status: 'FAILED', failureReason: 'Insufficient payment balance' } });
        if (returnId) {
          await ReturnRequest.updateOne({ _id: returnId }, { $set: { refundStatus: 'FAILED', refundError: 'Balance insufficient' } });
        }
        const fresh = await Payment.findById(payment._id);
        const remaining =
          (payment.amount || 0) - (fresh?.refundedAmount || 0) - (fresh?.pendingRefundAmount || 0);
        throw new AppError(`Cannot refund more than the remaining refundable amount (₹${remaining.toFixed(2)})`, 400);
      }

      // Step 4: Link ReturnRequest
      if (returnId) {
        await ReturnRequest.updateOne(
          { _id: returnId },
          {
            $set: {
              refundId: refund._id,
              refundStatus: 'PROCESSING',
              refundAttempt: attemptNumber,
              refundError: undefined
            }
          }
        );
      }
    } else {
      if (returnId) {
        await ReturnRequest.updateOne({ _id: returnId }, { $set: { refundStatus: 'FAILED', refundError: errMessage } });
      }
      throw localTxErr;
    }
  } finally {
    if (!isCallerOwnedSession && session) {
      await session.endSession();
    }
  }

  if (isCallerOwnedSession && session.inTransaction()) {
    registerPostCommitHook(session, async () => {
      try {
        await submitRefundToGateway(refund._id.toString());
      } catch (dispatchErr: unknown) {
        console.warn(`[REFUND] Post-commit gateway dispatch error for refund ${refund._id}:`, dispatchErr);
      }
    });
    return refund;
  }

  return await submitRefundToGateway(refund._id.toString());
};

export async function submitRefundToGateway(refundId: string): Promise<IRefund> {
  const refund = await Refund.findById(refundId);
  if (!refund) throw new AppError('Refund record not found for gateway dispatch', 404);
  if (refund.status !== 'PROCESSING' || refund.submissionState !== 'INTENT_CREATED') {
    return refund;
  }

  const order = await Order.findById(refund.orderId);
  if (!order) throw new AppError('Order not found for gateway dispatch', 404);
  const payment = await Payment.findById(refund.paymentId);
  if (!payment) throw new AppError('Payment not found for gateway dispatch', 404);
  const attempt = await PaymentAttempt.findOne({ paymentId: payment._id, status: 'CAPTURED' });
  const resolvedRazorpayPaymentId =
    attempt?.razorpayPaymentId ||
    (payment.provider === 'RAZORPAY_MANUAL' ? payment.razorpayPaymentId : undefined);
  if (!resolvedRazorpayPaymentId) {
    throw new AppError('Valid Razorpay Payment ID not found', 400);
  }

  const attemptNumber = refund.attemptNumber || 1;
  const refundAmount = refund.amount;
  const amountInPaise = Math.round(refundAmount * 100);
  const returnId = refund.returnId;
  const idempotencyKey = refund.idempotencyKey;
  const actorId = refund.initiatedBy?.toString() || '';
  const actorRole = refund.initiatedByRole || 'SYSTEM';
  const reason = refund.reason;

  // Step 5: Atomically claim submission right with lease (H3)
  const submissionClaimToken = `sub_claim_${crypto.randomUUID()}`;
  const submissionClaimExpiresAt = new Date(Date.now() + 60_000);
  const claimedSub = await Refund.findOneAndUpdate(
    {
      _id: refund._id,
      status: 'PROCESSING',
      submissionState: 'INTENT_CREATED',
      $or: [
        { submissionClaimExpiresAt: { $exists: false } },
        { submissionClaimExpiresAt: null },
        { submissionClaimExpiresAt: { $lt: new Date() } }
      ]
    },
    {
      $set: {
        submissionState: 'SUBMISSION_PENDING',
        submissionClaimToken,
        submissionClaimExpiresAt
      }
    },
    { returnDocument: 'after' }
  );

  if (!claimedSub) {
    throw new AppError('Lost submission lease before gateway dispatch', 409, 'SUBMISSION_LEASE_LOST');
  }

  await Refund.updateOne(
    { _id: refund._id, submissionClaimToken },
    { $set: { submissionState: 'SUBMITTED', submittedAt: new Date() } }
  );

  try {
    const gatewayKey = refund.gatewayIdempotencyKey ||
      (refund.idempotencyKey ? refund.idempotencyKey.replace(/(_a\d+|_att\d+)$/, '') : undefined) ||
      idempotencyKey;

    const razorpayRefund = await razorpayProvider.createRefund(
      resolvedRazorpayPaymentId,
      amountInPaise,
      {
        internal_refund_id: refund._id.toString(),
        order_id: order._id.toString(),
        ...(returnId ? { return_id: returnId.toString() } : {})
      },
      gatewayKey
    );

    // Step 6: Gateway accepted request
    await Refund.updateOne(
      { _id: refund._id, submissionClaimToken },
      {
        $set: {
          submissionState: 'RESPONSE_RECEIVED',
          responseReceivedAt: new Date(),
          razorpayRefundId: razorpayRefund.id,
          accountingSettlementStatus: 'PENDING'
        }
      }
    );
    refund.razorpayRefundId = razorpayRefund.id;
    // Keep the in-memory document in step with the persisted intermediate state.
    // Without this, a successful settlement below assigns the same value the
    // document was loaded with, Mongoose treats the path as unmodified, and the
    // database keeps this intermediate PENDING settlement status.
    refund.accountingSettlementStatus = 'PENDING';

    if (razorpayRefund.status === 'processed') {
      refund.status = 'PROCESSED';
      refund.submissionState = 'CONFIRMED';
      refund.processedAt = new Date();
      refund.razorpayRefundId = razorpayRefund.id;
      await refund.save();

      // Route reservation settlement through shared transitionPaymentReservation
      const settlementReservationId = await resolveRefundReservationId({
        paymentId: payment._id,
        refundId: refund._id,
        amount: refundAmount,
        attemptNumber,
        preferStatus: 'PENDING'
      });
      const transitionRes = await transitionPaymentReservation({
        paymentId: payment._id,
        refundId: refund._id,
        reservationId: settlementReservationId,
        amount: refundAmount,
        targetState: 'CONSUMED',
        attemptNumber
      });
      const policy = await resolveSettlementPolicy({
        paymentId: payment._id,
        refundId: refund._id,
        transitionOutcome: transitionRes.outcome,
        expectedReservationId: settlementReservationId,
        expectedAttemptNumber: attemptNumber,
        expectedAmount: refundAmount
      });
      let settlementRes: ApplySettlementResult | undefined;
      if (policy.canProceedToSettlement) {
        settlementRes = await applyProviderRefundSettlement({
          paymentId: payment._id,
          refundId: refund._id,
          razorpayRefundId: razorpayRefund.id,
          amount: refundAmount,
          currency: refund.currency,
          unlinked: policy.isUnlinkedSettlement,
          settlementReason: policy.settlementReason,
          expectedReservationId: settlementReservationId,
          expectedAttemptNumber: attemptNumber
        });
      }

      let returnSyncSuccess = true;
      if (returnId) {
        const syncRes = await syncReturnRequestWithRefund({
          returnId,
          refundId: refund._id,
          orderId: order._id,
          refundStatus: 'PROCESSED',
          attemptNumber
        });
        returnSyncSuccess = syncRes.success;
      }

      const paymentDoc = settlementRes?.paymentDoc || transitionRes.paymentDoc || (await Payment.findById(payment._id));
      const isSettled = (transitionRes.outcome === 'APPLIED' || transitionRes.outcome === 'ALREADY_APPLIED') &&
        Boolean(settlementRes?.success) &&
        paymentDoc &&
        !paymentDoc.reconciliationRequired &&
        returnSyncSuccess;

      refund.status = 'PROCESSED';
      refund.submissionState = 'CONFIRMED';
      refund.accountingSettlementStatus = isSettled ? (!refund.returnId ? 'PENDING' : 'COMPLETED') : 'RECONCILIATION_REQUIRED';
      refund.processedAt = new Date();
      await refund.save();

      if (isSettled && !refund.returnId) {
        await tryIssueCreditNotePostCommit(refund);
      }

      try {
        const User = mongoose.model('User');
        const customer = await User.findById(order.userId).select('name email');
        if (customer && customer.email) {
          const { notificationService } = require('../notifications/notificationService');
          notificationService.notify({
            eventType: 'REFUND_PROCESSED',
            entityType: 'ORDER',
            entityId: order._id,
            recipientEmail: customer.email,
            idempotencyKey: `REFUND_PROCESSED:${refund._id}`,
            data: {
              customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
              orderNumber: order.orderNumber,
              amount: refund.amount,
              refundId: refund._id?.toString(),
              userId: order.userId,
            },
          });
        }
      } catch (notifErr) {
        console.warn('[REFUND] Failed to dispatch REFUND_PROCESSED notification:', notifErr);
      }
    } else {
      // Gateway queued the refund; remains PENDING until webhook
      refund.status = 'PENDING';
      refund.accountingSettlementStatus = 'PENDING';
      await refund.save();

      if (returnId) {
        await ReturnRequest.updateOne(
          { _id: returnId },
          {
            $set: { refundStatus: 'PENDING' },
            $unset: { refundClaimToken: 1, refundClaimExpiresAt: 1 }
          }
        );
      }
    }

    // Audit Log
    await AuditLog.create({
      actorId: new mongoose.Types.ObjectId(actorId),
      actorRole: actorRole,
      action: 'ADMIN_REFUND_REQUESTED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: {
        refundId: refund._id,
        amount: refundAmount,
        razorpayRefundId: razorpayRefund.id,
        reason
      }
    });

    return refund;
  } catch (razorpayError: unknown) {
    const classified = classifyRazorpayRefundError(razorpayError);

    if (classified.isDefinitiveRejection) {
      // Step 7A: Definitive Rejection (4xx) - Release reservation via shared transition & mark FAILED
      refund.status = 'FAILED';
      refund.submissionState = 'CONFIRMED';
      refund.failureReason = classified.errorMessage;
      await refund.save();

      await transitionPaymentReservation({
        paymentId: payment._id,
        refundId: refund._id,
        amount: refundAmount,
        targetState: 'RELEASED',
        attemptNumber
      });

      if (returnId) {
        await syncReturnRequestWithRefund({
          returnId,
          refundId: refund._id,
          orderId: order._id,
          refundStatus: 'FAILED',
          attemptNumber,
          refundError: classified.errorMessage
        });
      }

      await AuditLog.create({
        actorId: new mongoose.Types.ObjectId(actorId),
        actorRole: actorRole,
        action: 'ADMIN_REFUND_FAILED',
        entityType: 'ORDER',
        entityId: order._id,
        metadata: {
          refundId: refund._id,
          amount: refundAmount,
          reason: refund.failureReason
        }
      });

      throw new AppError(classified.errorMessage, 400, 'REFUND_REJECTED');
    } else {
      // Step 7B: Ambiguous Outcome (Timeout/5xx) - Retain reservation & mark UNKNOWN
      refund.status = 'UNKNOWN';
      refund.failureReason = classified.errorMessage;
      await refund.save();

      if (returnId) {
        await syncReturnRequestWithRefund({
          returnId,
          refundId: refund._id,
          orderId: order._id,
          refundStatus: 'UNKNOWN',
          attemptNumber,
          refundError: classified.errorMessage
        });
      }

      await AuditLog.create({
        actorId: new mongoose.Types.ObjectId(actorId),
        actorRole: actorRole,
        action: 'ADMIN_REFUND_OUTCOME_UNKNOWN',
        entityType: 'ORDER',
        entityId: order._id,
        metadata: {
          refundId: refund._id,
          amount: refundAmount,
          reason: refund.failureReason
        }
      });

      throw new AppError(
        `Refund gateway status is uncertain due to timeout/network error: ${classified.errorMessage}. Reserved amount held for reconciliation.`,
        classified.statusCode === 409 ? 409 : 502,
        'REFUND_OUTCOME_UNKNOWN'
      );
    }
  }
};
export function isRecognizedWorkerFenceOrAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string | number; message?: string; name?: string; errorLabels?: Set<string> | string[] };
  if (
    e.code === 'WORKER_LEASE_FENCED_OUT' ||
    e.code === 'WEBHOOK_LEASE_LOST' ||
    e.code === 'WEBHOOK_LEASE_EXPIRED' ||
    e.code === 'WORKER_FENCE_REQUIRED'
  ) {
    return true;
  }
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  if (
    msg.includes('transienttransactionerror') ||
    msg.includes('transaction has been aborted') ||
    msg.includes('write conflict') ||
    msg.includes('fenced out') ||
    msg.includes('lease expired') ||
    msg.includes('lease lost')
  ) {
    return true;
  }
  const labels = e.errorLabels;
  if (labels) {
    if (labels instanceof Set && (labels.has('TransientTransactionError') || labels.has('UnknownTransactionCommitResult'))) {
      return true;
    }
    if (Array.isArray(labels) && (labels.includes('TransientTransactionError') || labels.includes('UnknownTransactionCommitResult'))) {
      return true;
    }
  }
  return false;
}

/**
 * Reconciles an in-doubt UNKNOWN refund by verifying gateway records
 */
export async function reconcileUnknownRefund(
  refundId: string,
  options: {
    forceAdministrativeFailure?: boolean;
    adminReason?: string;
    withFence?: <T>(fn: (session: mongoose.ClientSession) => Promise<T>) => Promise<T>;
    executionMode?: 'WORKER' | 'ADMINISTRATIVE';
    allowUnfencedAdmin?: boolean;
  } = {}
): Promise<IRefund> {
  const refund = await Refund.findById(refundId);
  if (!refund) throw new AppError('Refund record not found', 404);
  if (refund.status !== 'UNKNOWN' && refund.status !== 'PROCESSING' && refund.status !== 'PENDING') {
    return refund;
  }
  if (!refund.razorpayPaymentId && refund.paymentId) {
    const pDoc = await Payment.findById(refund.paymentId);
    if (pDoc?.razorpayPaymentId) {
      refund.razorpayPaymentId = pDoc.razorpayPaymentId;
    }
  }
  if (!refund.razorpayPaymentId) {
    throw new AppError('Cannot reconcile refund: missing payment identifier', 400);
  }

  const runWithFence = async <T>(fn: (session?: mongoose.ClientSession) => Promise<T>): Promise<T> => {
    if (options.withFence) {
      return await options.withFence(fn as any);
    }
    if (options.executionMode === 'WORKER') {
      throw new AppError('Worker recovery requires an active distributed lease fencing wrapper', 409, 'WORKER_FENCE_REQUIRED');
    }
    /**
     * Non-worker administrative execution path:
     * Operates within a standalone MongoDB session transaction without distributed worker leader fencing.
     * Strictly reserved for administrative calls or non-worker maintenance.
     */
    let usedTransaction = false;
    let result: T;
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      result = await fn(session);
      if (session.inTransaction()) {
        await session.commitTransaction();
      }
      usedTransaction = true;
      return result;
    } catch (err: unknown) {
      if (session.inTransaction()) {
        try {
          await session.abortTransaction();
        } catch {}
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      const isNotReplicaSet =
        errMessage.includes('replica set') ||
        errMessage.includes('Transaction numbers are only allowed') ||
        errMessage.includes('retryable writes') ||
        (err && typeof err === 'object' && 'code' in err && (err as any).code === 20);

      if (!isNotReplicaSet) {
        throw err;
      }
    } finally {
      try {
        await session.endSession();
      } catch {}
    }

    if (!usedTransaction) {
      return await fn(undefined);
    }
    return result!;
  };

  try {
    if (isMockPaymentPermitted() && refund.razorpayPaymentId.startsWith('pay_mock_')) {
      const reconciledEarly = await runWithFence(async (session) => {
        const freshRefund = await Refund.findById(refund._id).session(session || null);
        if (!freshRefund || (freshRefund.status !== 'UNKNOWN' && freshRefund.status !== 'PROCESSING' && freshRefund.status !== 'PENDING')) {
          return freshRefund || refund;
        }
        freshRefund.status = 'PROCESSED';
        freshRefund.submissionState = 'CONFIRMED';
        freshRefund.processedAt = freshRefund.processedAt || new Date();
        freshRefund.accountingSettlementStatus = 'PENDING';
        await freshRefund.save({ session: session || undefined });

        const mockRecoveryReservationId = await resolveRefundReservationId({
          paymentId: freshRefund.paymentId,
          refundId: freshRefund._id,
          amount: freshRefund.amount,
          attemptNumber: freshRefund.attemptNumber || 1,
          preferStatus: 'PENDING',
          session: session || undefined
        });
        const transitionRes = await transitionPaymentReservation({
          paymentId: freshRefund.paymentId,
          refundId: freshRefund._id,
          reservationId: mockRecoveryReservationId,
          amount: freshRefund.amount,
          targetState: 'CONSUMED',
          attemptNumber: freshRefund.attemptNumber || 1,
          session: session || undefined
        });
        const paymentDoc = transitionRes.paymentDoc || (await Payment.findById(freshRefund.paymentId).session(session || null));
        let returnSyncSuccess = true;
        if (freshRefund.returnId) {
          const syncRes = await syncReturnRequestWithRefund({
            returnId: freshRefund.returnId,
            refundId: freshRefund._id,
            orderId: freshRefund.orderId || paymentDoc?.orderId,
            refundStatus: 'PROCESSED',
            attemptNumber: freshRefund.attemptNumber,
            session: session || undefined
          });
          returnSyncSuccess = syncRes.success;
        }
        const isSettled = transitionRes.success && paymentDoc && !paymentDoc.reconciliationRequired && returnSyncSuccess;
        freshRefund.accountingSettlementStatus = isSettled ? (!freshRefund.returnId ? 'PENDING' : 'COMPLETED') : 'RECONCILIATION_REQUIRED';
        await freshRefund.save({ session: session || undefined });
        return freshRefund;
      });
      if (
        reconciledEarly.status === 'PROCESSED' &&
        (reconciledEarly.accountingSettlementStatus === 'PENDING' ||
          reconciledEarly.accountingSettlementStatus === 'FAILED') &&
        !reconciledEarly.returnId
      ) {
        await tryIssueCreditNotePostCommit(reconciledEarly);
      }
      return reconciledEarly;
    }

    const rzpClient = razorpayProvider.getClient() as unknown as {
      payments: {
        refunds: (paymentId: string) => Promise<{ items?: Array<{ id: string; status: string; amount?: number; currency?: string; payment_id?: string; notes?: Record<string, string>; error_description?: string }> }>;
      };
      refunds: {
        fetch: (refundId: string) => Promise<{ id: string; status: string; amount?: number; currency?: string; payment_id?: string; notes?: Record<string, string>; error_description?: string }>;
      };
    };

    let matched: { id: string; status: string; amount?: number; currency?: string; payment_id?: string; notes?: Record<string, string>; error_description?: string } | undefined;

    // 1. Direct fetch if razorpayRefundId is known
    if (refund.razorpayRefundId) {
      try {
        matched = await rzpClient.refunds.fetch(refund.razorpayRefundId);
      } catch {
        // Fall back to listing
      }
    }

    // 2. Query payment refunds list if direct fetch did not locate it
    if (!matched) {
      let items: any[] = [];
      try {
        if (typeof (rzpClient.payments as any)?.fetchMultipleRefund === 'function') {
          const res = await (rzpClient.payments as any).fetchMultipleRefund(refund.razorpayPaymentId);
          items = res?.items || [];
        } else if (typeof (rzpClient.payments as any)?.refunds === 'function') {
          const res = await (rzpClient.payments as any).refunds(refund.razorpayPaymentId);
          items = res?.items || [];
        } else if (typeof (rzpClient.refunds as any)?.all === 'function') {
          const res = await (rzpClient.refunds as any).all({ payment_id: refund.razorpayPaymentId });
          items = res?.items || [];
        }
      } catch {
        items = [];
      }
      if (refund.razorpayRefundId) {
        // If razorpayRefundId is already saved, NEVER replace it with a different candidate!
        matched = items.find(r => r.id === refund.razorpayRefundId);
        if (!matched) {
          const conflictingCandidate = items.find(r => r.notes?.internal_refund_id === refund._id.toString());
          if (conflictingCandidate && conflictingCandidate.id !== refund.razorpayRefundId) {
            await runWithFence(async (session) => {
              await Refund.updateOne(
                { _id: refund._id },
                { $set: { status: 'UNKNOWN', failureReason: `Conflicting provider refund ID in gateway listing: saved ${refund.razorpayRefundId} !== candidate ${conflictingCandidate.id}` } },
                { session: session || undefined }
              );
              await Payment.updateOne(
                { _id: refund.paymentId },
                { $set: { reconciliationRequired: true, reconciliationReason: `Provider refund ID conflict on refund ${refund._id}` } },
                { session: session || undefined }
              );
            });
            refund.status = 'UNKNOWN';
            refund.failureReason = `Conflicting provider refund ID in gateway listing: saved ${refund.razorpayRefundId} !== candidate ${conflictingCandidate.id}`;
            return refund;
          }
        }
      } else {
        matched = items.find(r => r.notes?.internal_refund_id === refund._id.toString());
      }
    }

    if (matched) {
      const reconciledRefund = await runWithFence(async (session) => {
        const freshRefund = await Refund.findById(refund._id).session(session || null);
        if (!freshRefund || (freshRefund.status !== 'UNKNOWN' && freshRefund.status !== 'PROCESSING' && freshRefund.status !== 'PENDING')) {
          return freshRefund || refund;
        }
        const freshPayment = await Payment.findById(freshRefund.paymentId).session(session || null);
        if (!freshPayment) {
          freshRefund.status = 'UNKNOWN';
          freshRefund.accountingSettlementStatus = 'RECONCILIATION_REQUIRED';
          freshRefund.failureReason = 'Payment record not found during reconciliation';
          await freshRefund.save({ session: session || undefined });
          return freshRefund;
        }

        // Strict provider identity validation using freshly loaded documents inside fence
        let identityConflictReason: string | undefined;

        const provRefundId = matched!.id;
        const provPaymentId = matched!.payment_id;
        const provAmount = matched!.amount;
        const provCurrency = matched!.currency;

        if (!provRefundId || typeof provRefundId !== 'string' || !provRefundId.trim()) {
          identityConflictReason = 'Missing or invalid provider refund ID';
        } else if (!provPaymentId || typeof provPaymentId !== 'string' || !provPaymentId.trim()) {
          identityConflictReason = 'Missing or invalid provider parent payment ID';
        } else if (typeof provAmount !== 'number' || !Number.isFinite(provAmount) || !Number.isInteger(provAmount) || provAmount <= 0) {
          identityConflictReason = `Missing, non-finite, non-integer, or non-positive provider refund amount: ${provAmount}`;
        } else if (!provCurrency || typeof provCurrency !== 'string' || !provCurrency.trim()) {
          identityConflictReason = 'Missing or invalid provider refund currency';
        } else if (!freshPayment.razorpayPaymentId || typeof freshPayment.razorpayPaymentId !== 'string' || !freshPayment.razorpayPaymentId.trim()) {
          identityConflictReason = 'Internal Payment record missing razorpayPaymentId';
        } else if (freshRefund.razorpayPaymentId && freshRefund.razorpayPaymentId.trim() && freshRefund.razorpayPaymentId !== freshPayment.razorpayPaymentId) {
          identityConflictReason = `Conflicting internal Payment and Refund provider IDs: refund ${freshRefund.razorpayPaymentId} !== payment ${freshPayment.razorpayPaymentId}`;
        } else if (provPaymentId !== freshPayment.razorpayPaymentId || (freshRefund.razorpayPaymentId && freshRefund.razorpayPaymentId.trim() && provPaymentId !== freshRefund.razorpayPaymentId)) {
          identityConflictReason = `Provider payment_id ${provPaymentId} does not match internal payment ${freshPayment.razorpayPaymentId}`;
        } else {
          const expectedPaise = Math.round(freshRefund.amount * 100);
          if (provAmount !== expectedPaise) {
            identityConflictReason = `Provider amount mismatch: provider ${provAmount} paise !== expected ${expectedPaise} paise`;
          } else {
            const normProvCur = provCurrency.trim().toUpperCase();
            const normRefCur = (freshRefund.currency || 'INR').trim().toUpperCase();
            const normPayCur = (freshPayment.currency || 'INR').trim().toUpperCase();
            if (normProvCur !== normRefCur) {
              identityConflictReason = `Provider currency ${normProvCur} does not match internal Refund currency ${normRefCur}`;
            } else if (normProvCur !== normPayCur) {
              identityConflictReason = `Provider currency ${normProvCur} does not match internal Payment currency ${normPayCur}`;
            } else if (matched!.notes?.internal_refund_id && matched!.notes.internal_refund_id !== freshRefund._id.toString()) {
              identityConflictReason = `Provider notes internal_refund_id ${matched!.notes.internal_refund_id} does not match internal Refund ${freshRefund._id}`;
            } else if (freshRefund.razorpayRefundId && freshRefund.razorpayRefundId.trim() && freshRefund.razorpayRefundId !== provRefundId) {
              identityConflictReason = `Provider refund ID conflict: saved ${freshRefund.razorpayRefundId} !== provider ${provRefundId}`;
            }
          }
        }

        if (identityConflictReason) {
          freshRefund.status = 'UNKNOWN';
          freshRefund.accountingSettlementStatus = 'RECONCILIATION_REQUIRED';
          freshRefund.failureReason = identityConflictReason;
          await freshRefund.save({ session });

          freshPayment.reconciliationRequired = true;
          freshPayment.reconciliationReason = identityConflictReason;
          await freshPayment.save({ session });

          return freshRefund;
        }

        if (matched!.status === 'processed') {
          freshRefund.status = 'PROCESSED';
          freshRefund.submissionState = 'CONFIRMED';
          freshRefund.razorpayRefundId = provRefundId;
          freshRefund.processedAt = freshRefund.processedAt || new Date();
          freshRefund.accountingSettlementStatus = 'PENDING';
          await freshRefund.save({ session });

          const reconciliationReservationId = await resolveRefundReservationId({
            paymentId: freshRefund.paymentId,
            refundId: freshRefund._id,
            amount: freshRefund.amount,
            attemptNumber: freshRefund.attemptNumber || 1,
            preferStatus: 'PENDING',
            session
          });
          const transitionRes = await transitionPaymentReservation({
            paymentId: freshRefund.paymentId,
            refundId: freshRefund._id,
            reservationId: reconciliationReservationId,
            amount: freshRefund.amount,
            targetState: 'CONSUMED',
            attemptNumber: freshRefund.attemptNumber || 1,
            razorpayRefundId: provRefundId,
            session
          });

          const policy = await resolveSettlementPolicy({
            paymentId: freshRefund.paymentId,
            refundId: freshRefund._id,
            transitionOutcome: transitionRes.outcome,
            expectedReservationId: reconciliationReservationId,
            expectedAttemptNumber: freshRefund.attemptNumber || 1,
            expectedAmount: freshRefund.amount,
            expectedProviderRefundId: provRefundId,
            expectedCurrency: freshRefund.currency,
            session: session || undefined
          });

          let settlementRes: ApplySettlementResult | undefined;
          if (policy.canProceedToSettlement) {
            settlementRes = await applyProviderRefundSettlement({
              paymentId: freshRefund.paymentId,
              refundId: freshRefund._id,
              razorpayRefundId: provRefundId,
              amount: freshRefund.amount,
              currency: freshRefund.currency,
              unlinked: policy.isUnlinkedSettlement,
              settlementReason: policy.settlementReason,
              expectedReservationId: reconciliationReservationId,
              expectedAttemptNumber: freshRefund.attemptNumber || 1,
              session: session || undefined
            });
          }

          let returnSyncSuccess = !freshRefund.returnId;
          if (freshRefund.returnId) {
            const refundOrderId = freshRefund.orderId ? freshRefund.orderId.toString() : undefined;
            const paymentOrderId = freshPayment.orderId ? freshPayment.orderId.toString() : undefined;
            if (refundOrderId && paymentOrderId && refundOrderId !== paymentOrderId) {
              returnSyncSuccess = false;
            } else {
              const authoritativeOrderId = refundOrderId || paymentOrderId;
              if (!authoritativeOrderId) {
                returnSyncSuccess = false;
              } else {
                try {
                  const syncRes = await syncReturnRequestWithRefund({
                    returnId: freshRefund.returnId,
                    refundId: freshRefund._id,
                    orderId: authoritativeOrderId,
                    refundStatus: 'PROCESSED',
                    attemptNumber: freshRefund.attemptNumber,
                    session: session || undefined
                  });
                  returnSyncSuccess = Boolean(syncRes && syncRes.success);
                } catch {
                  returnSyncSuccess = false;
                }
              }
            }
          }

          const paymentDoc = settlementRes?.paymentDoc || transitionRes.paymentDoc || (await Payment.findById(freshRefund.paymentId).session(session || null));
          const isSettled = (transitionRes.outcome === 'APPLIED' || transitionRes.outcome === 'ALREADY_APPLIED') &&
            Boolean(settlementRes?.success || settlementRes?.outcome === 'ALREADY_SETTLED') &&
            paymentDoc &&
            !paymentDoc.reconciliationRequired &&
            returnSyncSuccess;

          freshRefund.accountingSettlementStatus = isSettled
            ? (!freshRefund.returnId ? 'PENDING' : 'COMPLETED')
            : 'RECONCILIATION_REQUIRED';
          await freshRefund.save({ session: session || undefined });
          return freshRefund;

        } else if (matched!.status === 'failed') {
          freshRefund.status = 'FAILED';
          freshRefund.submissionState = 'RESPONSE_RECEIVED';
          freshRefund.razorpayRefundId = provRefundId;
          freshRefund.failureReason = matched!.error_description || 'Gateway reported definitive refund failure';
          freshRefund.accountingSettlementStatus = 'PENDING';
          await freshRefund.save({ session: session || undefined });

          const failedReconciliationReservationId = await resolveRefundReservationId({
            paymentId: freshRefund.paymentId,
            refundId: freshRefund._id,
            amount: freshRefund.amount,
            attemptNumber: freshRefund.attemptNumber || 1,
            preferStatus: 'PENDING',
            session
          });
          const failTransitionRes = await transitionPaymentReservation({
            paymentId: freshRefund.paymentId,
            refundId: freshRefund._id,
            reservationId: failedReconciliationReservationId,
            amount: freshRefund.amount,
            targetState: 'RELEASED',
            attemptNumber: freshRefund.attemptNumber || 1,
            razorpayRefundId: provRefundId,
            session: session || undefined
          });

          let returnSyncSuccess = !freshRefund.returnId;
          if (freshRefund.returnId) {
            const refundOrderId = freshRefund.orderId ? freshRefund.orderId.toString() : undefined;
            const paymentOrderId = freshPayment.orderId ? freshPayment.orderId.toString() : undefined;
            if (refundOrderId && paymentOrderId && refundOrderId !== paymentOrderId) {
              returnSyncSuccess = false;
            } else {
              const authoritativeOrderId = refundOrderId || paymentOrderId;
              if (!authoritativeOrderId) {
                returnSyncSuccess = false;
              } else {
                try {
                  const syncRes = await syncReturnRequestWithRefund({
                    returnId: freshRefund.returnId,
                    refundId: freshRefund._id,
                    orderId: authoritativeOrderId,
                    refundStatus: 'FAILED',
                    attemptNumber: freshRefund.attemptNumber,
                    refundError: freshRefund.failureReason,
                    session: session || undefined
                  });
                  returnSyncSuccess = Boolean(syncRes && syncRes.success);
                } catch {
                  returnSyncSuccess = false;
                }
              }
            }
          }

          const failPaymentDoc = failTransitionRes.paymentDoc || (await Payment.findById(freshRefund.paymentId).session(session || null));
          const failIsSettled = failTransitionRes.success && failPaymentDoc && !failPaymentDoc.reconciliationRequired && returnSyncSuccess;
          freshRefund.accountingSettlementStatus = failIsSettled ? 'COMPLETED' : 'RECONCILIATION_REQUIRED';
          await freshRefund.save({ session: session || undefined });
          return freshRefund;

        } else {
          // status is 'pending' or queued on gateway
          freshRefund.status = 'PENDING';
          freshRefund.razorpayRefundId = provRefundId;
          freshRefund.accountingSettlementStatus = 'RECONCILIATION_REQUIRED';
          await freshRefund.save({ session: session || undefined });
          if (freshRefund.returnId) {
            await syncReturnRequestWithRefund({
              returnId: freshRefund.returnId,
              refundId: freshRefund._id,
              orderId: freshRefund.orderId || freshPayment.orderId,
              refundStatus: 'PENDING',
              attemptNumber: freshRefund.attemptNumber,
              session: session || undefined
            });
          }
          return freshRefund;
        }
      });
      if (
        reconciledRefund.status === 'PROCESSED' &&
        (reconciledRefund.accountingSettlementStatus === 'PENDING' ||
          reconciledRefund.accountingSettlementStatus === 'FAILED') &&
        !reconciledRefund.returnId
      ) {
        await tryIssueCreditNotePostCommit(reconciledRefund);
      }
      return reconciledRefund;
    } else if (options.forceAdministrativeFailure) {
      return await runWithFence(async (session) => {
        const freshRefund = await Refund.findById(refund._id).session(session || null);
        if (!freshRefund) throw new AppError('Refund record not found', 404);
        freshRefund.status = 'FAILED';
        freshRefund.submissionState = 'CONFIRMED';
        freshRefund.failureReason = options.adminReason || 'Administrative override: confirmed refund not created on gateway.';
        await freshRefund.save({ session: session || undefined });

        const adminFailureReservationId = await resolveRefundReservationId({
          paymentId: freshRefund.paymentId,
          refundId: freshRefund._id,
          amount: freshRefund.amount,
          attemptNumber: freshRefund.attemptNumber || 1,
          preferStatus: 'PENDING',
          session: session || undefined
        });
        const failTransitionRes = await transitionPaymentReservation({
          paymentId: freshRefund.paymentId,
          refundId: freshRefund._id,
          reservationId: adminFailureReservationId,
          amount: freshRefund.amount,
          targetState: 'RELEASED',
          attemptNumber: freshRefund.attemptNumber || 1,
          session: session || undefined
        });
        if (freshRefund.returnId) {
          await syncReturnRequestWithRefund({
            returnId: freshRefund.returnId,
            refundId: freshRefund._id,
            orderId: freshRefund.orderId,
            refundStatus: 'FAILED',
            attemptNumber: freshRefund.attemptNumber,
            refundError: freshRefund.failureReason,
            session: session || undefined
          });
        }
        const failPaymentDoc = failTransitionRes.paymentDoc || (await Payment.findById(freshRefund.paymentId).session(session || null));
        const failIsSettled = failTransitionRes.success && failPaymentDoc && !failPaymentDoc.reconciliationRequired;
        freshRefund.accountingSettlementStatus = failIsSettled ? 'COMPLETED' : 'RECONCILIATION_REQUIRED';
        await freshRefund.save({ session: session || undefined });
        return freshRefund;
      });
    } else {
      return await runWithFence(async (session) => {
        const freshRefund = await Refund.findById(refund._id).session(session || null);
        if (!freshRefund) return refund;
        freshRefund.status = 'UNKNOWN';
        freshRefund.failureReason = 'Reconciliation inconclusive: provider refund record not present in initial list. Reserved balance held.';
        freshRefund.reconciliationAttemptCount = (freshRefund.reconciliationAttemptCount || 0) + 1;
        const backoffMs = Math.min(3600_000, 10_000 * Math.pow(2, freshRefund.reconciliationAttemptCount));
        freshRefund.nextReconcileAt = new Date(Date.now() + backoffMs);
        await freshRefund.save({ session: session || undefined });
        return freshRefund;
      });
    }
  } catch (err: unknown) {
    if (isRecognizedWorkerFenceOrAbortError(err)) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(`Reconciliation failed: ${msg}`, 502);
  }
}

/**
 * Recovers incomplete refund operations interrupted across process crashes.
 */
export async function reconcileIncompleteRefundOperations(options: {
  staleThresholdMs?: number;
  fenceContext?: any;
  withFence?: <T>(fn: (session: mongoose.ClientSession) => Promise<T>) => Promise<T>;
  leaseGuard?: () => Promise<boolean> | boolean;
  executionMode?: 'WORKER' | 'ADMINISTRATIVE';
  allowUnfencedAdmin?: boolean;
  onBeforeLateCaptureClear?: (paymentId: mongoose.Types.ObjectId) => Promise<void>;
} = {}): Promise<{ recoveredCount: number }> {
  let recoveredCount = 0;
  const thresholdMs = options.staleThresholdMs !== undefined ? options.staleThresholdMs : 60_000;
  const staleThreshold = new Date(Date.now() - thresholdMs);
  const now = new Date();

  const runWithFence = async <T>(fn: (session?: mongoose.ClientSession) => Promise<T>): Promise<T> => {
    if (options.withFence) {
      return await options.withFence(async (session) => fn(session));
    }
    if (options.executionMode === 'WORKER' || options.fenceContext) {
      throw new AppError('Worker recovery requires an active distributed lease fencing wrapper', 409, 'WORKER_FENCE_REQUIRED');
    }
    return await fn();
  };

  const runSection = async (sectionName: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (sectionErr: unknown) {
      if (isRecognizedWorkerFenceOrAbortError(sectionErr)) {
        throw sectionErr;
      }
      console.error(`[RECOVERY] Section ${sectionName} failed:`, sectionErr);
    }
  };

  // 1. Recover any ReturnRequests stuck in PROCESSING without linked refund
  await runSection('orphanReturnRequests', async () => {
    // Must only treat as orphaned if claim lease has EXPIRED
    const orphanReturnRequests = await ReturnRequest.find({
      refundStatus: 'PROCESSING',
      refundId: null,
      $or: [
        { refundClaimExpiresAt: { $lt: new Date() } },
        { refundClaimExpiresAt: { $exists: false } }
      ]
    });

    for (const ret of orphanReturnRequests) {
      if (options.leaseGuard && !(await options.leaseGuard())) break;
      await runWithFence(async (session) => {
      const freshRet = await ReturnRequest.findById(ret._id).session(session || null);
      if (!freshRet || freshRet.refundStatus !== 'PROCESSING' || freshRet.refundId) return;

      const matchingRefund = await Refund.findOne({
        returnId: freshRet._id,
        attemptNumber: freshRet.refundAttempt
      }).session(session || null);

      if (matchingRefund) {
        await ReturnRequest.updateOne(
          { _id: freshRet._id, refundStatus: 'PROCESSING', refundAttempt: freshRet.refundAttempt },
          { $set: { refundId: matchingRefund._id } },
          { session: session || undefined }
        );
        recoveredCount++;
      } else {
        await ReturnRequest.updateOne(
          {
            _id: freshRet._id,
            refundStatus: 'PROCESSING',
            refundAttempt: freshRet.refundAttempt,
            refundClaimToken: freshRet.refundClaimToken
          },
          {
            $set: {
              refundStatus: 'FAILED',
              refundError: 'Interrupted before refund intent creation; safely recovered.'
            },
            $unset: { refundClaimToken: 1, refundClaimExpiresAt: 1 }
          },
          { session: session || undefined }
        );
        const orphanPayment = await Payment.findOne({ orderId: freshRet.orderId }).session(session || null);
        if (orphanPayment && orphanPayment.pendingRefundAmount > 0) {
          await Payment.updateOne(
            { _id: orphanPayment._id },
            {
              $set: {
                reconciliationRequired: true,
                reconciliationReason: `Orphan ReturnRequest ${freshRet._id} on Order ${freshRet.orderId} has no matching Refund document; preserved aggregate pending balance ₹${orphanPayment.pendingRefundAmount} on Payment ${orphanPayment._id}`
              }
            },
            { session: session || undefined }
          );
        }
        recoveredCount++;
      }
    });
    }
  });

  // 1b. Reconcile stale PROCESSING refunds (H3)
  await runSection('staleProcessingRefunds', async () => {
    const staleRefunds = await Refund.find({
    status: 'PROCESSING',
    refundMode: { $ne: 'OFFLINE_MANUAL' },
    updatedAt: { $lt: staleThreshold },
    $or: [
      { submissionClaimExpiresAt: { $exists: false } },
      { submissionClaimExpiresAt: null },
      { submissionClaimExpiresAt: { $lt: now } }
    ]
  }).limit(20);

  for (const sRef of staleRefunds) {
    if (options.leaseGuard && !(await options.leaseGuard())) break;
    if (sRef.submissionState === 'INTENT_CREATED') {
      if (sRef.autoSubmitOnRecovery || sRef.reason === 'AUTO_REFUND_STOCK_UNAVAILABLE') {
        try {
          if (options.withFence) {
            const dispatchAuthorized = await options.withFence(async (session) => {
              const currentRefund = await Refund.findOne({
                _id: sRef._id,
                status: 'PROCESSING',
                submissionState: 'INTENT_CREATED',
                $or: [
                  { submissionClaimExpiresAt: { $exists: false } },
                  { submissionClaimExpiresAt: null },
                  { submissionClaimExpiresAt: { $lt: new Date() } }
                ]
              }).session(session);
              return Boolean(currentRefund);
            });
            if (!dispatchAuthorized) continue;
          } else if (options.executionMode === 'WORKER' || options.fenceContext) {
            throw new AppError(
              'Worker recovery requires an active distributed lease fencing wrapper',
              409,
              'WORKER_FENCE_REQUIRED'
            );
          }
          await submitRefundToGateway(sRef._id.toString());
          recoveredCount++;
        } catch (submitErr: unknown) {
          if (isRecognizedWorkerFenceOrAbortError(submitErr)) {
            throw submitErr;
          }
          console.warn(`[RECOVERY] Failed to submit recovered refund intent ${sRef._id}:`, submitErr);
        }
      } else {
        const runIntentRecovery = async (session?: mongoose.ClientSession) => {
          const claimRecoveryToken = `recov_${crypto.randomUUID()}`;
          const claimedStale = await Refund.findOneAndUpdate(
          {
            _id: sRef._id,
            status: 'PROCESSING',
            submissionState: 'INTENT_CREATED',
            $or: [
              { submissionClaimExpiresAt: { $exists: false } },
              { submissionClaimExpiresAt: null },
              { submissionClaimExpiresAt: { $lt: now } }
            ]
          },
          {
            $set: {
              status: 'FAILED',
              submissionState: 'RESPONSE_RECEIVED',
              accountingSettlementStatus: 'PENDING',
              failureReason: 'Interrupted before gateway submission; reservation released.',
              submissionClaimToken: claimRecoveryToken,
              submissionClaimExpiresAt: new Date(Date.now() + 60_000)
            }
          },
          { session: session || undefined, returnDocument: 'after' }
        );

        if (claimedStale) {
          const staleIntentReservationId = await resolveRefundReservationId({
            paymentId: sRef.paymentId,
            refundId: sRef._id,
            amount: sRef.amount,
            attemptNumber: sRef.attemptNumber || 1,
            preferStatus: 'PENDING',
            session
          });
          const transitionRes = await transitionPaymentReservation({
            paymentId: sRef.paymentId,
            refundId: sRef._id,
            reservationId: staleIntentReservationId,
            amount: sRef.amount,
            targetState: 'RELEASED',
            attemptNumber: sRef.attemptNumber || 1,
            session
          });

          // Defect D5: Fix stale INTENT_CREATED recovery ReturnRequest verification
          let returnSyncSuccess = true;
          if (sRef.returnId) {
            const retUpdateRes = await ReturnRequest.updateOne(
              {
                _id: sRef.returnId,
                orderId: sRef.orderId,
                refundId: sRef._id,
                refundAttempt: sRef.attemptNumber,
                refundStatus: 'PROCESSING'
              },
              {
                $set: {
                  refundStatus: 'FAILED',
                  refundError: 'Interrupted before gateway submission; reservation released.'
                },
                $unset: { refundClaimToken: 1, refundClaimExpiresAt: 1 }
              },
              { session: session || undefined }
            );

            if (retUpdateRes.matchedCount === 0) {
              returnSyncSuccess = false;
            } else {
              const persistedRet = await ReturnRequest.findById(sRef.returnId).session(session || null);
              returnSyncSuccess = Boolean(
                persistedRet &&
                persistedRet.refundStatus === 'FAILED' &&
                persistedRet.refundId?.toString() === sRef._id.toString() &&
                persistedRet.orderId?.toString() === sRef.orderId?.toString() &&
                (sRef.attemptNumber ? persistedRet.refundAttempt === sRef.attemptNumber : true)
              );
            }
          }

          const paymentDoc = transitionRes.paymentDoc || (await Payment.findById(sRef.paymentId).session(session || null));
          const isSettled = transitionRes.success && paymentDoc && !paymentDoc.reconciliationRequired && returnSyncSuccess;

          await Refund.updateOne(
            { _id: sRef._id, submissionClaimToken: claimRecoveryToken },
            {
              $set: {
                accountingSettlementStatus: isSettled ? 'COMPLETED' : 'RECONCILIATION_REQUIRED'
              },
              $unset: { submissionClaimToken: 1, submissionClaimExpiresAt: 1 }
            },
            { session: session || undefined }
          );
          recoveredCount++;
        }
        };

        if (options.withFence) {
          await options.withFence(async (session) => runIntentRecovery(session));
        } else {
          await runIntentRecovery();
        }
      }
    } else {
      try {
        await reconcileUnknownRefund(sRef._id.toString(), {
          withFence: options.withFence,
          executionMode: options.executionMode
        });
        recoveredCount++;
      } catch (recErr: unknown) {
        if (isRecognizedWorkerFenceOrAbortError(recErr)) {
          throw recErr;
        }
        console.warn(`[RECOVERY] Failed to reconcile stale refund ${sRef._id}:`, recErr);
      }
    }
    }
  });

  // 1c. Reconcile in-doubt UNKNOWN and PENDING refunds with bounded lookups & backoff (H4)
  await runSection('inDoubtRefunds', async () => {
    const eligibleInDoubtRefunds = await Refund.find({
    status: { $in: ['UNKNOWN', 'PENDING'] },
    refundMode: { $ne: 'OFFLINE_MANUAL' },
    $or: [
      { nextReconcileAt: { $exists: false } },
      { nextReconcileAt: null },
      { nextReconcileAt: { $lte: now } }
    ]
  })
    .sort({ nextReconcileAt: 1, updatedAt: 1 })
    .limit(20);

  for (const ref of eligibleInDoubtRefunds) {
    if (options.leaseGuard && !(await options.leaseGuard())) break;
    const attempts = (ref.reconciliationAttemptCount || 0) + 1;
    const backoffMs = Math.min(3600_000, 10_000 * Math.pow(2, attempts));
    const nextReconcileAt = new Date(Date.now() + backoffMs);

    try {
      const recResult = await reconcileUnknownRefund(ref._id.toString(), {
        withFence: options.withFence,
        executionMode: options.executionMode
      });
      if (recResult.status === 'UNKNOWN' || recResult.status === 'PENDING') {
        const updateDoc = {
          $set: {
            lastReconciledAt: new Date(),
            nextReconcileAt,
            reconciliationAttemptCount: attempts,
            ...(attempts >= 10 ? { accountingSettlementStatus: 'RECONCILIATION_REQUIRED', failureReason: 'Exceeded maximum automatic reconciliation attempts (10); manual review required' } : {})
          }
        };
        if (options.withFence) {
          await options.withFence(async (session) => {
            await Refund.updateOne({ _id: ref._id }, updateDoc, { session });
          });
        } else {
          await Refund.updateOne({ _id: ref._id }, updateDoc);
        }
      }
      recoveredCount++;
    } catch (err: unknown) {
      if (isRecognizedWorkerFenceOrAbortError(err)) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const errUpdateDoc = {
        $set: {
          lastReconciledAt: new Date(),
          nextReconcileAt,
          reconciliationAttemptCount: attempts,
          lastReconciliationError: msg
        }
      };
      if (options.withFence) {
        await options.withFence(async (session) => {
          await Refund.updateOne({ _id: ref._id }, errUpdateDoc, { session });
        });
      } else {
        await Refund.updateOne({ _id: ref._id }, errUpdateDoc);
      }
    }
    }
  });

  // 1d. Recover terminal refunds with incomplete accounting settlement (B4)
  await runSection('unsettledTerminalRefunds', async () => {
    const unsettledFilter: Record<string, unknown> = {
    status: { $in: ['PROCESSED', 'FAILED'] },
    refundMode: { $ne: 'OFFLINE_MANUAL' },
    accountingSettlementStatus: { $in: ['PENDING', 'PROCESSING'] },
    $or: [
      { nextSettlementRetryAt: { $exists: false } },
      { nextSettlementRetryAt: null },
      { nextSettlementRetryAt: { $lte: now } }
    ]
  };
  const unsettledRefunds = await Refund.find(unsettledFilter)
    .sort({ nextSettlementRetryAt: 1, updatedAt: 1, createdAt: 1 })
    .limit(20);

  for (const uRef of unsettledRefunds) {
    if (options.leaseGuard && !(await options.leaseGuard())) break;
    const runUnsettledRecovery = async (session?: mongoose.ClientSession) => {
      const freshURef = await Refund.findById(uRef._id).session(session || null);
      if (!freshURef || freshURef.accountingSettlementStatus === 'COMPLETED') {
        return;
      }

      const payDoc = await Payment.findById(freshURef.paymentId).session(session || null);
      if (!payDoc) {
        await Refund.updateOne(
          { _id: freshURef._id },
          { $set: { accountingSettlementStatus: 'RECONCILIATION_REQUIRED', failureReason: 'Payment document not found during recovery' } },
          { session: session || undefined }
        );
        return;
      }
      const targetState = freshURef.status === 'PROCESSED' ? 'CONSUMED' : 'RELEASED';
      const expectedResId = await resolveRefundReservationId({
        paymentId: freshURef.paymentId,
        refundId: freshURef._id,
        amount: freshURef.amount,
        attemptNumber: freshURef.attemptNumber || 1,
        preferStatus: 'PENDING',
        session
      });

      const transitionRes = await transitionPaymentReservation({
        paymentId: freshURef.paymentId,
        refundId: freshURef._id,
        reservationId: expectedResId,
        amount: freshURef.amount,
        targetState,
        session,
        attemptNumber: freshURef.attemptNumber || 1,
        razorpayRefundId: freshURef.razorpayRefundId
      });

      let settlementRes: ApplySettlementResult | undefined;
      if (freshURef.status === 'PROCESSED') {
        const policy = await resolveSettlementPolicy({
          paymentId: freshURef.paymentId,
          refundId: freshURef._id,
          transitionOutcome: transitionRes.outcome,
          expectedReservationId: expectedResId,
          expectedAttemptNumber: freshURef.attemptNumber || 1,
          expectedAmount: freshURef.amount,
          expectedProviderRefundId: freshURef.razorpayRefundId,
          expectedCurrency: freshURef.currency,
          session
        });
        if (policy.canProceedToSettlement) {
          settlementRes = await applyProviderRefundSettlement({
            paymentId: freshURef.paymentId,
            refundId: freshURef._id,
            razorpayRefundId: freshURef.razorpayRefundId,
            amount: freshURef.amount,
            currency: freshURef.currency,
            session,
            unlinked: policy.isUnlinkedSettlement,
            settlementReason: policy.settlementReason,
            expectedReservationId: expectedResId,
            expectedAttemptNumber: freshURef.attemptNumber || 1
          });
        }
      }

      let returnSyncSuccess = true;
      if (freshURef.returnId) {
        const syncRes = await syncReturnRequestWithRefund({
          returnId: freshURef.returnId,
          refundId: freshURef._id,
          orderId: freshURef.orderId,
          refundStatus: freshURef.status === 'PROCESSED' ? 'PROCESSED' : 'FAILED',
          attemptNumber: freshURef.attemptNumber,
          session
        });

        if (syncRes.success) {
          returnSyncSuccess = true;
        } else {
          // Explicit persisted-state verification requiring exact same Refund ID, attempt, order and status: 'COMPLETED' (Defect D4)
          const persistedRet = await ReturnRequest.findById(freshURef.returnId).session(session || null);
          returnSyncSuccess = Boolean(
            persistedRet &&
            persistedRet.orderId.toString() === freshURef.orderId.toString() &&
            persistedRet.refundId?.toString() === freshURef._id.toString() &&
            (freshURef.attemptNumber ? persistedRet.refundAttempt === freshURef.attemptNumber : true) &&
            persistedRet.status === 'COMPLETED' &&
            persistedRet.refundStatus === 'PROCESSED' &&
            persistedRet.inventoryRestored === true
          );
        }
      }

      const paymentDoc = settlementRes?.paymentDoc || transitionRes.paymentDoc || (await Payment.findById(freshURef.paymentId).session(session || null));
      const isSettled = (transitionRes.outcome === 'APPLIED' || transitionRes.outcome === 'ALREADY_APPLIED') &&
        (!settlementRes || settlementRes.success) &&
        paymentDoc &&
        !paymentDoc.reconciliationRequired &&
        returnSyncSuccess;

      await Refund.updateOne(
        { _id: freshURef._id },
        {
          $set: {
            accountingSettlementStatus: isSettled
              ? (!freshURef.returnId ? 'PENDING' : 'COMPLETED')
              : 'RECONCILIATION_REQUIRED',
          },
        },
        { session: session || undefined }
      );
      recoveredCount++;
      return freshURef.status === 'PROCESSED' && isSettled && !freshURef.returnId ? freshURef : null;
    };

    let postCommitCnRefund: IRefund | null = null;
    if (options.withFence) {
      await options.withFence(async (session) => {
        postCommitCnRefund = (await runUnsettledRecovery(session)) ?? null;
      });
    } else {
      postCommitCnRefund = (await runUnsettledRecovery()) ?? null;
    }
    if (postCommitCnRefund) {
      await tryIssueCreditNotePostCommit(postCommitCnRefund);
    }
    }
    const pendingCnRefunds = await Refund.find({
      status: 'PROCESSED',
      returnId: { $exists: false },
      accountingSettlementStatus: { $in: ['PENDING', 'FAILED'] },
    }).limit(20);
    for (const pendingCnRef of pendingCnRefunds) {
      await tryIssueCreditNotePostCommit(pendingCnRef);
    }
  });

  // 1e. Sweep stale AUTHORIZED payments (P-H1) & failed late-capture auto-refunds (P-M4)
  await runSection('staleAuthorizedPayments', async () => {
    const authCutoff = new Date(Date.now() - 2 * 60_000);
  const staleAuthorizedPayments = await Payment.find({
    status: 'AUTHORIZED',
    updatedAt: { $lte: authCutoff },
  })
    .sort({ updatedAt: 1 })
    .limit(20);

  for (const authPay of staleAuthorizedPayments) {
    if (options.leaseGuard && !(await options.leaseGuard())) break;
    try {
      const capAttempt = await PaymentAttempt.findOne({
        paymentId: authPay._id,
        razorpayPaymentId: { $exists: true, $nin: [null, ''] },
      }).sort({ updatedAt: -1 });
      if (!capAttempt?.razorpayPaymentId) continue;

      const amountPaise = Math.round((authPay.amount || 0) * 100);
      await razorpayProvider.capturePayment(
        capAttempt.razorpayPaymentId,
        amountPaise,
        authPay.currency || 'INR'
      );
      const { processPaymentSuccess } = await import('./paymentProcessor');
      await processPaymentSuccess(capAttempt.razorpayOrderId, capAttempt.razorpayPaymentId);
      recoveredCount++;
    } catch (authErr: unknown) {
      console.error(`Stale AUTHORIZED sweep failed for payment ${authPay._id}:`, authErr instanceof Error ? authErr.message : String(authErr));
    }
    }
  });

  // P-M4: Retry failed/uncreated late-capture auto-refunds
  await runSection('lateCapturePayments', async () => {
    const lateCapturePayments = await Payment.find({
    status: 'CAPTURED',
    reconciliationRequired: true,
    $or: [
      { reconciliationReason: /late-capture/i },
      { reconciliationReason: /Captured payment .* for (expired|cancelled) order .*; (?:refund required|auto-refund requires attention)/i },
    ],
  }).limit(20);

  for (const lcPay of lateCapturePayments) {
    if (options.leaseGuard && !(await options.leaseGuard())) break;
    try {
      const lcOrder = await Order.findById(lcPay.orderId);
      if (!lcOrder || (lcOrder.status !== 'EXPIRED' && lcOrder.status !== 'CANCELLED')) continue;

      const lcAttempts = await PaymentAttempt.find({
        paymentId: lcPay._id,
        status: 'CAPTURED',
        razorpayPaymentId: { $exists: true, $nin: [null, ''] },
      }).sort({ updatedAt: -1 });
      if (lcAttempts.length === 0) continue;

      const distinctCapturedIds = new Set(
        lcAttempts.map((a) => a.razorpayPaymentId).filter((id): id is string => Boolean(id))
      );
      if (distinctCapturedIds.size > 1) continue;

      const lcAttempt = lcAttempts[0];
      const capturedPaymentId = lcAttempt.razorpayPaymentId!;
      if (
        lcAttempt.failureCode === 'DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED' ||
        (lcPay.razorpayPaymentId && lcPay.razorpayPaymentId !== capturedPaymentId)
      ) {
        continue;
      }

      const activeOrUnknownRefund = await Refund.findOne({
        paymentId: lcPay._id,
        razorpayPaymentId: capturedPaymentId,
        status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] },
      });
      if (activeOrUnknownRefund) {
        if (activeOrUnknownRefund.status === 'UNKNOWN') {
          await reconcileUnknownRefund(activeOrUnknownRefund._id.toString());
          recoveredCount++;
        }
        continue;
      }

      const toPaise = (val: unknown): number | null => {
        if (typeof val !== 'number' || !Number.isFinite(val)) return null;
        const paise = Math.round(val * 100);
        return Number.isSafeInteger(paise) ? paise : null;
      };

      const canSafelyClearLateCaptureReconciliation = async (
        justSettledRefundId?: mongoose.Types.ObjectId,
        session?: mongoose.ClientSession
      ): Promise<{ safe: boolean; paymentAmount?: number; version?: number }> => {
        const freshPay = await Payment.findById(lcPay._id).session(session || null);
        if (!freshPay) return { safe: false };
        const payAmtPaise = toPaise(freshPay.amount);
        const refundedPaise = toPaise(freshPay.refundedAmount || 0);
        const pendingPaise = toPaise(freshPay.pendingRefundAmount || 0);
        if (
          payAmtPaise === null ||
          refundedPaise === null ||
          pendingPaise === null ||
          payAmtPaise <= 0 ||
          pendingPaise !== 0 ||
          refundedPaise !== payAmtPaise
        ) {
          return { safe: false };
        }
        if (freshPay.refundReservations?.some((res) => res.status === 'PENDING')) {
          return { safe: false };
        }

        const [allPayRefunds, conflictingAttempt, unresolvedDupRefund] = await Promise.all([
          Refund.find({ paymentId: freshPay._id }).session(session || null),
          PaymentAttempt.exists({
            paymentId: freshPay._id,
            $or: [
              {
                failureCode: {
                  $in: [
                    'DUPLICATE_CAPTURE_RECONCILIATION_REQUIRED',
                    'PAYMENT_RECONCILIATION_REQUIRED',
                    'DUPLICATE_CAPTURE_REFUND_PENDING',
                    'DUPLICATE_CAPTURE_REFUND_UNKNOWN',
                  ],
                },
              },
              {
                status: 'CAPTURED',
                razorpayPaymentId: { $exists: true, $nin: [null, '', capturedPaymentId] },
              },
            ],
          }).session(session || null),
          DuplicateCaptureRefund.exists({
            paymentId: freshPay._id,
            status: { $ne: 'PROCESSED' },
          }).session(session || null),
        ]);

        if (conflictingAttempt || unresolvedDupRefund) return { safe: false };

        const isRefundSettledOrJustSettled = (r: IRefund) =>
          r.status === 'PROCESSED' &&
          (r.accountingSettlementStatus === 'COMPLETED' ||
            (justSettledRefundId !== undefined && r._id.toString() === justSettledRefundId.toString()));

        const hasUnsettledOrInFlight = allPayRefunds.some(
          (r: IRefund) =>
            ['PENDING', 'PROCESSING', 'UNKNOWN'].includes(r.status) ||
            (r.status === 'PROCESSED' && !isRefundSettledOrJustSettled(r))
        );
        if (hasUnsettledOrInFlight) return { safe: false };

        const matchingSettledRefunds = allPayRefunds.filter(
          (r: IRefund) => isRefundSettledOrJustSettled(r) && r.razorpayPaymentId === capturedPaymentId
        );

        let settledMatchingPaise = 0;
        for (const r of matchingSettledRefunds) {
          const rPaise = toPaise(r.amount);
          if (rPaise === null || rPaise <= 0) return { safe: false };
          settledMatchingPaise += rPaise;
          const ledgerCheck = findExactSettlementRecord(
            freshPay.settledRefunds,
            r._id,
            r.amount,
            freshPay.currency || r.currency || 'INR',
            r.razorpayRefundId
          );
          if (ledgerCheck.conflict || !ledgerCheck.match) {
            return { safe: false };
          }
        }

        let settledLedgerPaise = 0;
        for (const s of freshPay.settledRefunds || []) {
          const sPaise = toPaise(s.amount);
          if (sPaise === null || sPaise <= 0) return { safe: false };
          settledLedgerPaise += sPaise;
        }

        const safe =
          settledMatchingPaise === payAmtPaise &&
          settledMatchingPaise === refundedPaise &&
          settledLedgerPaise === payAmtPaise;
        return { safe, paymentAmount: freshPay.amount, version: freshPay.__v };
      };

      const settledForCapture = await Refund.find({
        paymentId: lcPay._id,
        razorpayPaymentId: capturedPaymentId,
        status: 'PROCESSED',
      }).select('amount');
      const settledByRefundPaise = settledForCapture.reduce(
        (sum: number, r: { amount: number }) => sum + (toPaise(r.amount) || 0),
        0
      );
      const lcPayAmountPaise = toPaise(lcPay.amount);
      const lcPayRefundedPaise = toPaise(lcPay.refundedAmount || 0) || 0;
      const lcPayPendingPaise = toPaise(lcPay.pendingRefundAmount || 0) || 0;
      if (lcPayAmountPaise === null || lcPayAmountPaise <= 0) continue;

      const alreadyAccountedPaise = Math.max(lcPayRefundedPaise, settledByRefundPaise);
      const remainingRefundablePaise = Math.max(
        0,
        lcPayAmountPaise - alreadyAccountedPaise - lcPayPendingPaise
      );
      const remainingRefundable = remainingRefundablePaise / 100;
      if (remainingRefundablePaise <= 0) {
        if (options.onBeforeLateCaptureClear) {
          await options.onBeforeLateCaptureClear(lcPay._id);
        }
        await runWithFence(async (session) => {
          const clearCheck = await canSafelyClearLateCaptureReconciliation(undefined, session);
          if (!clearCheck.safe) return;
          await Payment.findOneAndUpdate(
            {
              _id: lcPay._id,
              reconciliationRequired: true,
              reconciliationReason: lcPay.reconciliationReason,
              pendingRefundAmount: 0,
              refundedAmount: clearCheck.paymentAmount,
              ...(clearCheck.version !== undefined ? { __v: clearCheck.version } : {}),
            },
            { $set: { reconciliationRequired: false }, $unset: { reconciliationReason: 1 } },
            { session: session || undefined }
          );
        });
        continue;
      }

      const operationId =
        alreadyAccountedPaise > 0
          ? `late_capture_${lcAttempt._id}_rem_${remainingRefundablePaise}`
          : `late_capture_${lcAttempt._id}`;

      const retriedRefund = await createInternalRefund({
        orderId: lcOrder._id.toString(),
        operationId,
        amount: remainingRefundable,
        reason: `AUTO_REFUND_LATE_CAPTURE_${lcOrder.status}`,
        actorId: lcOrder.userId.toString(),
        actorRole: 'SYSTEM',
      });
      if (retriedRefund.status === 'PROCESSED') {
        if (options.onBeforeLateCaptureClear) {
          await options.onBeforeLateCaptureClear(lcPay._id);
        }
        await runWithFence(async (session) => {
          const clearCheck = await canSafelyClearLateCaptureReconciliation(retriedRefund._id, session);
          if (!clearCheck.safe) return;
          const clearedPay = await Payment.findOneAndUpdate(
            {
              _id: lcPay._id,
              reconciliationRequired: true,
              reconciliationReason: lcPay.reconciliationReason,
              status: { $in: ['CAPTURED', 'REFUNDED'] },
              pendingRefundAmount: 0,
              refundedAmount: clearCheck.paymentAmount,
              ...(clearCheck.version !== undefined ? { __v: clearCheck.version } : {}),
            },
            { $set: { reconciliationRequired: false }, $unset: { reconciliationReason: 1 } },
            { session: session || undefined, returnDocument: 'after' }
          );
          if (clearedPay && retriedRefund.accountingSettlementStatus !== 'COMPLETED') {
            await Refund.updateOne(
              { _id: retriedRefund._id, status: 'PROCESSED' },
              { $set: { accountingSettlementStatus: 'COMPLETED' } },
              { session: session || undefined }
            );
          }
        });
      }
      recoveredCount++;
    } catch (lcErr: unknown) {
      console.error(`Late-capture auto-refund retry failed for payment ${lcPay._id}:`, lcErr instanceof Error ? lcErr.message : String(lcErr));
    }
    }
  });

  // 2. Recover any payments with orphaned PENDING reservations
  await runSection('orphanedPendingReservations', async () => {
    const paymentsWithPendingReservations = await Payment.find({
    'refundReservations.status': 'PENDING'
  });

  for (const p of paymentsWithPendingReservations) {
    if (options.leaseGuard && !(await options.leaseGuard())) break;
    for (const res of p.refundReservations) {
      if (res.status !== 'PENDING') continue;

      const runPendingResRecovery = async (session?: mongoose.ClientSession) => {
        const matchingRefund = await Refund.findById(res.refundId).session(session || null);
        if (!matchingRefund) {
          await transitionPaymentReservation({
            paymentId: p._id,
            refundId: res.refundId,
            reservationId: res.reservationId,
            amount: res.amount,
            targetState: 'RELEASED',
            session
          });
          await Payment.updateOne(
            { _id: p._id },
            { $set: { reconciliationRequired: true, reconciliationReason: `Orphaned reservation ${res.reservationId} released: Refund document ${res.refundId} missing` } },
            { session: session || undefined }
          );
          recoveredCount++;
          return;
        }

        if (matchingRefund.paymentId.toString() !== p._id.toString()) {
          await Payment.updateOne(
            { _id: p._id },
            { $set: { reconciliationRequired: true, reconciliationReason: `Reservation ${res.reservationId} paymentId mismatch with refund ${matchingRefund._id}` } },
            { session: session || undefined }
          );
          return;
        }

        const freshPayment = await Payment.findById(p._id).session(session || null);
        const existingSettled = (freshPayment?.settledRefunds || []).find(
          s => s.refundId && s.refundId.toString() === matchingRefund._id.toString()
        );
        if (existingSettled && existingSettled.unlinked) {
          await Payment.updateOne(
            {
              _id: p._id,
              'refundReservations.reservationId': res.reservationId,
              'refundReservations.status': 'PENDING'
            },
            {
              $set: {
                'refundReservations.$.status': 'CONSUMED',
                'refundReservations.$.updatedAt': new Date()
              }
            },
            { session: session || undefined }
          );
          recoveredCount++;
          return;
        }

        if (matchingRefund.status === 'FAILED') {
          await transitionPaymentReservation({
            paymentId: p._id,
            refundId: res.refundId,
            reservationId: res.reservationId,
            amount: res.amount,
            targetState: 'RELEASED',
            session,
            attemptNumber: res.attemptNumber
          });
          recoveredCount++;
        } else if (matchingRefund.status === 'PROCESSED') {
          await transitionPaymentReservation({
            paymentId: p._id,
            refundId: res.refundId,
            reservationId: res.reservationId,
            amount: res.amount,
            targetState: 'CONSUMED',
            session,
            attemptNumber: res.attemptNumber
          });
          recoveredCount++;
        }
      };

      if (options.withFence) {
        await options.withFence(async (session) => runPendingResRecovery(session));
      } else {
        await runPendingResRecovery();
      }
    }
    }
  });

  // 3. Read-only reconciliation check for pending balances and reservations (H2)
  await runSection('pendingBalanceAudit', async () => {
    const allPaymentsWithPending = await Payment.find({
    $or: [
      { pendingRefundAmount: { $gt: 0 } },
      { 'refundReservations.status': 'PENDING' }
    ]
  });

  for (const p of allPaymentsWithPending) {
    const activeRefunds = await Refund.find({
      paymentId: p._id,
      status: { $in: ['PENDING', 'PROCESSING', 'UNKNOWN'] }
    });

    const onlineActiveRefunds = activeRefunds.filter(r => r.refundMode !== 'OFFLINE_MANUAL');
    const offlineActiveRefunds = activeRefunds.filter(r => r.refundMode === 'OFFLINE_MANUAL');

    const pendingReservations = (p.refundReservations || []).filter(r => r.status === 'PENDING');
    const activePendingSum = pendingReservations.reduce((sum, r) => sum + (r.amount || 0), 0);
    const offlineActiveSum = offlineActiveRefunds.reduce((sum, r) => sum + (r.amount || 0), 0);
    const expectedPendingTotal = activePendingSum + offlineActiveSum;
    const pendingBalance = p.pendingRefundAmount || 0;

    // Find active online refunds lacking reservations (OFFLINE_MANUAL refunds do not use refundReservations)
    const unreservedActive = onlineActiveRefunds.filter(actRef =>
      !pendingReservations.some(
        r => r.reservationId === actRef._id.toString() || (r.refundId && r.refundId.toString() === actRef._id.toString())
      )
    );

    const reasons: string[] = [];

    if (unreservedActive.length > 0) {
      reasons.push(
        `Active refund(s) without matching reservations: ${unreservedActive.map(r => `${r._id} (₹${r.amount})`).join(', ')}`
      );
    }

    if (pendingBalance > expectedPendingTotal + 0.01) {
      reasons.push(
        `Aggregate pending balance ₹${pendingBalance.toFixed(2)} exceeds sum of active reservations/offline refunds ₹${expectedPendingTotal.toFixed(2)}`
      );
    } else if (expectedPendingTotal > pendingBalance + 0.01) {
      reasons.push(
        `Sum of active reservations/offline refunds ₹${expectedPendingTotal.toFixed(2)} exceeds aggregate pending balance ₹${pendingBalance.toFixed(2)}`
      );
    }

    if ((p.refundedAmount || 0) > (p.amount || 0) + 0.01) {
      reasons.push(
        `Refunded amount ₹${(p.refundedAmount || 0).toFixed(2)} exceeds captured payment amount ₹${(p.amount || 0).toFixed(2)}`
      );
    }

    if (reasons.length > 0 && !p.reconciliationRequired) {
      await Payment.updateOne(
        { _id: p._id },
        {
          $set: {
            reconciliationRequired: true,
            reconciliationReason: reasons.join('; ') + '. Preserved for manual reconciliation.'
          }
        }
      );
    }
    }
  });

  // Accounting recovery is intentionally outside payment/inventory settlement
  // transactions. The immutable return payload and this durable marker let a
  // later worker issue exactly one idempotent credit note after a transient
  // accounting write failure or caller-owned transaction has committed.
  await runSection('pendingReturnCreditNotes', async () => {
    const pendingReturns = await ReturnRequest.find({
      requestType: 'RETURN',
      status: 'COMPLETED',
      refundStatus: 'PROCESSED',
      creditNoteRecoveryStatus: { $nin: ['COMPLETED', 'CA_REVIEW_REQUIRED'] },
    }).sort({ completedAt: 1, updatedAt: 1 }).limit(20);

    for (const pendingReturn of pendingReturns) {
      if (options.leaseGuard && !(await options.leaseGuard())) break;
      if (!pendingReturn.refundId) continue;
      const result = await syncReturnRequestWithRefund({
        returnId: pendingReturn._id,
        refundId: pendingReturn.refundId,
        orderId: pendingReturn.orderId,
        refundStatus: 'PROCESSED',
        attemptNumber: pendingReturn.refundAttempt,
      });
      if (result.success) recoveredCount++;
    }
  });

  try {
    const { repairedCount } = await reconcileOfflineManualRefunds();
    recoveredCount += repairedCount;
  } catch (offlineReconcileErr) {
    console.error('[RECOVERY] Failed to reconcile offline manual refunds:', offlineReconcileErr);
  }
  return { recoveredCount };
}

export async function settleOfflineRefund(params: {
  orderId: string;
  refundId: string;
  paymentMode: 'UPI' | 'BANK_TRANSFER' | 'CASH';
  referenceId: string;
  notes?: string;
  actorId: string;
  actorRole: string;
}): Promise<IRefund> {
  const { orderId, refundId, paymentMode, referenceId, notes, actorId, actorRole } = params;

  if (!mongoose.Types.ObjectId.isValid(orderId) || !mongoose.Types.ObjectId.isValid(refundId)) {
    throw new AppError('Invalid orderId or refundId', 400);
  }

  const normalizedMode = typeof paymentMode === 'string' ? paymentMode.trim().toUpperCase() : '';
  if (!OFFLINE_REFUND_MODES.includes(normalizedMode as (typeof OFFLINE_REFUND_MODES)[number])) {
    throw new AppError('Invalid refund mode. Allowed: UPI, BANK_TRANSFER, CASH', 400);
  }

  const cleanRef = validateOfflineRefundReference(normalizedMode, referenceId);

  const existing = await Refund.findOne({ _id: refundId, orderId });
  if (!existing) {
    throw new AppError('Refund record not found for this order', 404);
  }
  if (existing.refundMode !== 'OFFLINE_MANUAL') {
    throw new AppError('Only OFFLINE_MANUAL refunds can be settled manually.', 400);
  }
  if (existing.status !== 'PENDING') {
    throw new AppError(
      existing.status === 'PROCESSED'
        ? 'This offline refund is already marked as PROCESSED.'
        : `Cannot settle offline refund in status ${existing.status}.`,
      409
    );
  }

  const order = await Order.findById(orderId);
  if (!order) throw new AppError('Order not found', 404);

  const payment = await Payment.findById(existing.paymentId);
  if (!payment) throw new AppError('Payment record not found', 404);

  await assertDistinctOfflineRefundReference(payment, cleanRef, existing._id);

  const actorUser =
    actorId && mongoose.Types.ObjectId.isValid(actorId)
      ? await User.findById(actorId).select('name').lean()
      : null;

  const existingReturn = existing.returnId
    ? await ReturnRequest.findById(existing.returnId).select('refundStatus refundId').lean()
    : null;

  let claimedRefundForCompensation: IRefund | null = null;
  let paymentAmountsMoved = false;
  let paymentStatusUpdated = false;
  let orderStatusUpdated = false;
  let returnStatusUpdated = false;

  const executeSettleCore = async (txSession?: mongoose.ClientSession): Promise<IRefund> => {
    let refund: IRefund | null;
    try {
      refund = await Refund.findOneAndUpdate(
        {
          _id: existing._id,
          orderId,
          refundMode: 'OFFLINE_MANUAL',
          status: 'PENDING',
        },
        {
          $set: {
            status: 'PROCESSED',
            manualPaymentMode: normalizedMode,
            manualReferenceId: cleanRef,
            recordedByName: actorUser?.name || actorRole || 'Admin',
            submissionState: 'CONFIRMED',
            accountingSettlementStatus: !existing.returnId ? 'PENDING' : 'COMPLETED',
            processedAt: new Date(),
            ...(notes && notes.trim()
              ? { reason: `${existing.reason} (Settled: ${notes.trim().slice(0, 200)})` }
              : {}),
          },
        },
        { returnDocument: 'after', session: txSession || undefined }
      );
    } catch (saveErr: any) {
      if (saveErr?.code === 11000) {
        throw new AppError(
          `Refund reference "${cleanRef}" has already been recorded on another refund.`,
          409
        );
      }
      throw saveErr;
    }

    if (!refund) {
      if (txSession) {
        const alreadyCommitted = await Refund.findOne({
          _id: existing._id,
          orderId,
          refundMode: 'OFFLINE_MANUAL',
          status: 'PROCESSED',
          manualPaymentMode: normalizedMode,
          manualReferenceId: cleanRef,
          amount: existing.amount,
        }).session(txSession);
        if (alreadyCommitted) {
          return alreadyCommitted;
        }
      }
      throw new AppError(
        'This offline refund has already been settled or is no longer PENDING.',
        409
      );
    }

    if (!txSession) {
      claimedRefundForCompensation = refund;
    }

    const updatedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id },
      [
        {
          $set: {
            pendingRefundAmount: {
              $max: [0, { $subtract: [{ $ifNull: ['$pendingRefundAmount', 0] }, refund.amount] }],
            },
            refundedAmount: {
              $add: [{ $ifNull: ['$refundedAmount', 0] }, refund.amount],
            },
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true, session: txSession || undefined }
    );

    if (!updatedPayment) {
      throw new AppError('Payment record not found during settlement', 404);
    }
    if (!txSession) {
      paymentAmountsMoved = true;
    }

    if (updatedPayment.refundedAmount >= updatedPayment.amount) {
      if (updatedPayment.status !== 'REFUNDED') {
        await Payment.updateOne(
          { _id: updatedPayment._id },
          { $set: { status: 'REFUNDED' } },
          { session: txSession || undefined }
        );
        if (!txSession) {
          paymentStatusUpdated = true;
        }
      }
      if (order.paymentStatus === 'PAID') {
        await Order.updateOne(
          { _id: order._id, paymentStatus: 'PAID' },
          { $set: { paymentStatus: 'REFUNDED' } },
          { session: txSession || undefined }
        );
        if (!txSession) {
          orderStatusUpdated = true;
        }
      }
    }

    if (refund.returnId) {
      await ReturnRequest.updateOne(
        { _id: refund.returnId },
        { $set: { refundStatus: 'PROCESSED', refundId: refund._id } },
        { session: txSession || undefined }
      );
      if (!txSession) {
        returnStatusUpdated = true;
      }
    }

    await AuditLog.create(
      [
        {
          actorId:
            actorId && mongoose.Types.ObjectId.isValid(actorId)
              ? new mongoose.Types.ObjectId(actorId)
              : order.userId,
          actorRole: actorRole || 'ADMIN',
          action: 'OFFLINE_REFUND_SETTLED',
          entityType: 'ORDER',
          entityId: order._id,
          metadata: {
            refundId: refund._id,
            amount: refund.amount,
            mode: normalizedMode,
            referenceId: cleanRef,
            notes: notes?.trim() || undefined,
          },
        },
      ],
      { session: txSession || undefined }
    );

    await settleLoyaltyOnRefundSettlement(
      order._id,
      refund.amount,
      (payment.refundedAmount || 0) + refund.amount,
      refund.reason || `Offline refund settled ${refund._id}`,
      txSession || null,
      refund.returnId ? `RETURN-${refund.returnId}` : `REFUND-${refund._id}`
    );

    return refund;
  };

  if (isTransactionSupported()) {
    const session = await mongoose.startSession();
    let settled!: IRefund;
    try {
      await session.withTransaction(async () => {
        settled = await executeSettleCore(session);
      });
    } finally {
      await session.endSession().catch(() => {});
    }
    if (!settled.returnId) {
      await tryIssueCreditNotePostCommit(settled, settled.reason || `Offline refund ${settled._id}`);
    }
    return settled;
  }

  let settledNonTx!: IRefund;
  try {
    settledNonTx = await executeSettleCore(undefined);
  } catch (err) {
    if (returnStatusUpdated && existing.returnId) {
      const returnSet: Record<string, any> = {
        refundStatus: existingReturn?.refundStatus ?? 'PENDING',
      };
      const returnUnset: Record<string, 1> = {};
      if (existingReturn?.refundId) {
        returnSet.refundId = existingReturn.refundId;
      } else {
        returnUnset.refundId = 1;
      }
      await ReturnRequest.updateOne(
        { _id: existing.returnId },
        {
          $set: returnSet,
          ...(Object.keys(returnUnset).length > 0 ? { $unset: returnUnset } : {}),
        }
      ).catch((compErr: unknown) => {
        console.error('[SETTLE_OFFLINE_COMPENSATE_RETURN_FAILED]', compErr);
      });
    }
    if (claimedRefundForCompensation) {
      const revertSet: Record<string, any> = {
        status: 'PENDING',
        manualPaymentMode: existing.manualPaymentMode,
        submissionState: existing.submissionState || 'INTENT_CREATED',
        accountingSettlementStatus: existing.accountingSettlementStatus || 'PENDING',
        reason: existing.reason,
      };
      const revertUnset: Record<string, 1> = { processedAt: 1 };
      if (existing.manualReferenceId) {
        revertSet.manualReferenceId = existing.manualReferenceId;
      } else {
        revertUnset.manualReferenceId = 1;
      }
      if (existing.recordedByName) {
        revertSet.recordedByName = existing.recordedByName;
      } else {
        revertUnset.recordedByName = 1;
      }
      await Refund.updateOne(
        { _id: existing._id, status: 'PROCESSED' },
        { $set: revertSet, $unset: revertUnset }
      ).catch((compErr: unknown) => {
        console.error('[SETTLE_OFFLINE_COMPENSATE_FAILED]', compErr);
      });
    }
    if (paymentAmountsMoved || paymentStatusUpdated || orderStatusUpdated) {
      try {
        // Recompute Payment & Order totals from live Refund documents so any interleaved refund is preserved accurately
        const allForPayment = await Refund.find({ paymentId: payment._id }).lean();
        const liveSettled = allForPayment
          .filter((r) => r.status === 'PROCESSED')
          .reduce((sum, r) => sum + (r.amount || 0), 0);
        const livePending = allForPayment
          .filter((r) => r.status === 'PENDING' || r.status === 'PROCESSING' || r.status === 'UNKNOWN')
          .reduce((sum, r) => sum + (r.amount || 0), 0);
        const livePaymentStatus =
          liveSettled >= payment.amount && payment.amount > 0 ? 'REFUNDED' : 'CAPTURED';

        await Payment.updateOne(
          { _id: payment._id },
          {
            $set: {
              refundedAmount: liveSettled,
              pendingRefundAmount: livePending,
              status: livePaymentStatus,
            },
          }
        );
        await Order.updateOne(
          { _id: order._id, paymentStatus: { $in: ['PAID', 'REFUNDED'] } },
          { $set: { paymentStatus: livePaymentStatus === 'REFUNDED' ? 'REFUNDED' : 'PAID' } }
        );
      } catch (compErr: unknown) {
        console.error('[SETTLE_OFFLINE_COMPENSATE_LIVE_RECOMPUTE_FAILED]', compErr);
      }
    }
    throw err;
  }
  if (!settledNonTx.returnId) {
    await tryIssueCreditNotePostCommit(settledNonTx, settledNonTx.reason || `Offline refund ${settledNonTx._id}`);
  }
  return settledNonTx;
}

/**
 * Idempotent recovery helper for standalone environments where a process crash
 * occurs mid-settlement in OFFLINE_MANUAL mode. Repairs both directions:
 * - PROCESSED refund with stale Payment/Order/ReturnRequest
 * - PENDING refund where Payment amounts drifted before rollback
 */
export async function reconcileOfflineManualRefunds(): Promise<{ repairedCount: number }> {
  const offlineRefunds = await Refund.find({
    refundMode: 'OFFLINE_MANUAL',
    status: { $in: ['PENDING', 'PROCESSED'] },
  }).lean();

  const staleOfflineCutoff = new Date(Date.now() - 2 * 60 * 1000);
  const paymentsWithBalance = await Payment.find({
    isOffline: true,
    updatedAt: { $lte: staleOfflineCutoff },
    $or: [{ refundedAmount: { $gt: 0 } }, { pendingRefundAmount: { $gt: 0 } }],
  })
    .select('_id')
    .lean();

  const paymentIds = Array.from(
    new Set([
      ...offlineRefunds.map((r) => r.paymentId.toString()),
      ...paymentsWithBalance.map((p) => p._id.toString()),
    ])
  );
  let repairedCount = 0;

  for (const pid of paymentIds) {
    const payment = await Payment.findById(pid);
    if (!payment) continue;

    const allForPayment = await Refund.find({ paymentId: payment._id }).lean();
    const expectedSettled = allForPayment
      .filter((r) => r.status === 'PROCESSED')
      .reduce((sum, r) => sum + (r.amount || 0), 0);
    const expectedPending = allForPayment
      .filter((r) => r.status === 'PENDING' || r.status === 'PROCESSING' || r.status === 'UNKNOWN')
      .reduce((sum, r) => sum + (r.amount || 0), 0);

    const expectedPaymentStatus =
      expectedSettled >= payment.amount && payment.amount > 0 ? 'REFUNDED' : 'CAPTURED';

    if (
      Math.abs((payment.refundedAmount || 0) - expectedSettled) > 0.01 ||
      Math.abs((payment.pendingRefundAmount || 0) - expectedPending) > 0.01 ||
      (payment.status !== expectedPaymentStatus &&
        (payment.status === 'CAPTURED' || payment.status === 'REFUNDED'))
    ) {
      payment.refundedAmount = expectedSettled;
      payment.pendingRefundAmount = expectedPending;
      payment.status = expectedPaymentStatus;
      await payment.save();

      if (expectedPaymentStatus === 'REFUNDED') {
        await Order.updateOne(
          { _id: payment.orderId, paymentStatus: 'PAID' },
          { $set: { paymentStatus: 'REFUNDED' } }
        );
      } else {
        await Order.updateOne(
          { _id: payment.orderId, paymentStatus: 'REFUNDED' },
          { $set: { paymentStatus: 'PAID' } }
        );
      }
      repairedCount++;
    }
  }

  for (const r of offlineRefunds) {
    if (r.status === 'PROCESSED' && r.returnId) {
      const res = await ReturnRequest.updateOne(
        { _id: r.returnId, refundStatus: { $ne: 'PROCESSED' } },
        { $set: { refundStatus: 'PROCESSED', refundId: r._id } }
      );
      if (res.modifiedCount > 0) {
        repairedCount++;
      }
    } else if (r.status === 'PENDING' && r.returnId) {
      // Assumption: pre-settle ReturnRequest.refundStatus is assumed to be 'PENDING'
      // (best-effort crash recovery; the reconcile cannot observe arbitrary pre-crash states).
      // The strict `refundId: r._id` match guarantees we never touch a ReturnRequest owned by another refund.
      const res = await ReturnRequest.updateOne(
        { _id: r.returnId, refundStatus: 'PROCESSED', refundId: r._id },
        { $set: { refundStatus: 'PENDING' }, $unset: { refundId: 1 } }
      );
      if (res.modifiedCount > 0) {
        repairedCount++;
      }
    }
  }

  return { repairedCount };
}
