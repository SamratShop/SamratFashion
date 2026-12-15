import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Refund } from '../models/Refund';
import { AppError } from '../utils/AppError';
import { createInternalRefund, reconcileUnknownRefund, settleOfflineRefund, tryIssueCreditNotePostCommit } from '../services/payment/refundService';

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

export const initiateRefund = async (req: AuthRequest, res: Response) => {
  try {
    const orderId = req.params.id as string;
    const { amount, reason } = req.body; // amount is in standard currency units (e.g. INR rupees)

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      throw new AppError('Invalid order ID', 400);
    }
    if (!req.user) throw new AppError('Unauthorized', 401);

    // Controller-boundary input validation for amount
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
    }

    const headerKey =
      typeof req.header === 'function'
        ? req.header('Idempotency-Key')
        : (req.headers?.['idempotency-key'] as string | undefined);
    const rawIdempotencyKey = headerKey || req.body?.idempotencyKey;
    const operationId =
      typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
        ? rawIdempotencyKey.trim().slice(0, 128)
        : undefined;

    const refund = await createInternalRefund({
      orderId,
      operationId,
      amount: amount !== undefined && amount !== null ? Number(amount) : undefined,
      reason,
      actorId: req.user.id,
      actorRole: req.user.role,
      offlineRefundDetails: req.body?.offlineRefundDetails,
    });

    // M-09: Issue idempotent credit note when manual admin refund settles immediately
    let creditNoteError: string | undefined;
    if (refund.status === 'PROCESSED' && !refund.returnId) {
      if (refund.accountingSettlementStatus === 'FAILED') {
        creditNoteError = refund.accountingSettlementError;
      } else {
        creditNoteError = await tryIssueCreditNotePostCommit(refund, reason || `Admin refund #${refund._id}`);
      }
    }

    const msg =
      refund.refundMode === 'OFFLINE_MANUAL'
        ? refund.status === 'PROCESSED'
          ? creditNoteError
            ? `Offline refund recorded as paid, but credit note issuance failed: ${creditNoteError}`
            : 'Offline refund recorded as paid.'
          : 'Offline refund marked as pending manual payout.'
        : 'Refund initiated successfully. Awaiting webhook confirmation.';

    res.status(200).json({
      success: true,
      message: msg,
      data: refund,
      ...(creditNoteError ? { creditNoteError } : {}),
    });

  } catch (error: any) {
    const status = error.statusCode || 500;
    res.status(status).json({ success: false, message: status >= 500 ? 'Internal server error' : error.message });
  }
};

export const getOrderRefunds = async (req: AuthRequest, res: Response) => {
  try {
    const orderId = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      throw new AppError('Invalid order ID', 400);
    }

    const refunds = await Refund.find({ orderId }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: refunds
    });
  } catch (error: any) {
    const status = error.statusCode || 500;
    res.status(status).json({ success: false, message: status >= 500 ? 'Internal server error' : error.message });
  }
};

export const syncOrderRefunds = async (req: AuthRequest, res: Response) => {
  try {
    const orderId = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      throw new AppError('Invalid order ID', 400);
    }
    if (!req.user) throw new AppError('Unauthorized', 401);

    const pendingRefunds = await Refund.find({
      orderId,
      status: { $in: ['PROCESSING', 'PENDING', 'UNKNOWN'] },
      refundMode: { $ne: 'OFFLINE_MANUAL' },
    });

    if (pendingRefunds.length === 0) {
      const allRefunds = await Refund.find({ orderId }).sort({ createdAt: -1 });
      return res.status(200).json({
        success: true,
        message: 'No pending or processing refunds found to sync.',
        data: { refunds: allRefunds },
      });
    }

    const results = [];
    for (const ref of pendingRefunds) {
      try {
        const reconciled = await reconcileUnknownRefund(ref._id.toString(), {
          executionMode: 'ADMINISTRATIVE',
          allowUnfencedAdmin: true,
        });
        results.push({
          refundId: ref._id.toString(),
          status: reconciled.status,
          success: true,
        });
      } catch (syncErr: any) {
        console.error(`[SYNC_REFUND] Failed to reconcile refund ${ref._id}:`, syncErr);
        results.push({
          refundId: ref._id.toString(),
          status: ref.status,
          success: false,
          error: syncErr?.message || 'Gateway check failed',
        });
      }
    }

    const updatedRefunds = await Refund.find({ orderId }).sort({ createdAt: -1 });
    for (const ref of updatedRefunds) {
      if (
        ref.status === 'PROCESSED' &&
        !ref.returnId &&
        (ref.accountingSettlementStatus === 'PENDING' || ref.accountingSettlementStatus === 'FAILED')
      ) {
        await tryIssueCreditNotePostCommit(ref);
      }
    }
    const anyProcessed = results.some((r) => r.status === 'PROCESSED');
    const allProcessed = updatedRefunds.every((r) => r.status === 'PROCESSED');
    const stillProcessing = updatedRefunds.some((r) => ['PROCESSING', 'PENDING'].includes(r.status));

    const message = allProcessed
      ? 'All refunds verified and confirmed processed by gateway.'
      : anyProcessed
      ? 'Some refunds confirmed processed. Remaining refunds are still being processed by bank.'
      : stillProcessing
      ? 'Refund is currently being processed by Razorpay and customer bank. Awaiting bank confirmation.'
      : 'Refund sync completed.';

    return res.status(200).json({
      success: true,
      message,
      data: {
        refunds: updatedRefunds,
        results,
      },
    });
  } catch (error: any) {
    const status = error.statusCode || 500;
    res.status(status).json({ success: false, message: status >= 500 ? 'Internal server error' : error.message });
  }
};

export const settleOfflineOrderRefund = async (req: AuthRequest, res: Response) => {
  try {
    const orderId = req.params.id as string;
    const refundId = req.params.refundId as string;
    if (!req.user) throw new AppError('Unauthorized', 401);

    const { paymentMode, referenceId, notes } = req.body || {};
    const updated = await settleOfflineRefund({
      orderId,
      refundId,
      paymentMode,
      referenceId,
      notes,
      actorId: req.user.id,
      actorRole: req.user.role,
    });

    const creditNoteError = updated.accountingSettlementError;
    res.status(200).json({
      success: true,
      message: creditNoteError
        ? `Offline refund marked as paid, but credit note issuance failed: ${creditNoteError}`
        : 'Offline refund marked as paid.',
      data: updated,
      ...(creditNoteError ? { creditNoteError } : {}),
    });
  } catch (error: any) {
    const status = error.statusCode || 500;
    res.status(status).json({ success: false, message: status >= 500 ? 'Internal server error' : error.message });
  }
};
