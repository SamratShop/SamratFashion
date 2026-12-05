import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { catchAsync } from '../utils/catchAsync';
import { RecoveryCoordinatorService } from '../services/recovery/recoveryCoordinatorService';
import { ReturnRequest } from '../models/ReturnRequest';
import { Order } from '../models/Order';
import { Refund } from '../models/Refund';
import { InventoryAllocationService } from '../services/inventory/inventoryAllocationService';
import { AuditLog } from '../models/AuditLog';
import { AppError } from '../utils/AppError';
export const getRecoveryMetrics = catchAsync(async (req: Request, res: Response) => {
  const metrics = await RecoveryCoordinatorService.getRecoverySystemMetrics();
  res.status(200).json({
    success: true,
    data: metrics,
  });
});

export const triggerRecoveryCycle = catchAsync(async (req: Request, res: Response) => {
  const report = await RecoveryCoordinatorService.executeCoordinatedRecoveryCycle();
  res.status(200).json({
    success: true,
    data: report,
  });
});

export const getUnresolvedHistoricalReturns = catchAsync(async (req: Request, res: Response) => {
  const returns = await ReturnRequest.find({ requiresInventoryReconciliation: true }).sort({ createdAt: -1 });
  res.status(200).json({
    success: true,
    data: returns,
  });
});

export const resolveHistoricalReturnReconciliation = catchAsync(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { action, adminReason } = req.body;

  if (!adminReason || typeof adminReason !== 'string' || !adminReason.trim()) {
    throw new AppError('Administrative reason is strictly required for historical return reconciliation', 400);
  }

  if (!action || !['RESTORE_INVENTORY', 'MARK_ALREADY_RESTORED'].includes(action)) {
    throw new AppError('Action must be either RESTORE_INVENTORY or MARK_ALREADY_RESTORED', 400);
  }

  const returnRequest = await ReturnRequest.findById(id);
  if (!returnRequest) throw new AppError('Return request not found', 404);
  if (!returnRequest.requiresInventoryReconciliation) {
    throw new AppError('Return request does not require inventory reconciliation', 400);
  }

  const order = await Order.findById(returnRequest.orderId);
  if (!order) throw new AppError('Associated order not found', 404);

  if (action === 'RESTORE_INVENTORY') {
    const res = await InventoryAllocationService.restoreReturnInventory(returnRequest, order._id, {
      allowHistoricalReconciliation: true,
    });
    if (res.restoredCount === 0 && !res.alreadyRestored) {
      throw new AppError('Inventory restoration could not be verified; reconciliation flag preserved', 500);
    }
    returnRequest.requiresInventoryReconciliation = false;
    returnRequest.inventoryRestored = true;
    returnRequest.inventoryRestoredAt = new Date();
    returnRequest.refundStatus = 'FAILED'; // Places return in retryable state for acceptReturn
    returnRequest.refundError = `Historical inventory verified & restored by admin: ${adminReason.trim()}`;
    returnRequest.inventoryReconciliationReason = `Administratively resolved (restored): ${adminReason.trim()}`;
    await returnRequest.save();
  } else {
    returnRequest.requiresInventoryReconciliation = false;
    returnRequest.inventoryRestored = true;
    returnRequest.inventoryRestoredAt = new Date();
    returnRequest.refundStatus = 'FAILED';
    returnRequest.refundError = `Historical return marked restored by admin: ${adminReason.trim()}`;
    returnRequest.inventoryReconciliationReason = `Administratively resolved (marked restored): ${adminReason.trim()}`;
    await returnRequest.save();
  }
  const user = (req as { user?: { id?: string; role?: string } }).user;
  await AuditLog.create({
    actorId: user?.id ? new mongoose.Types.ObjectId(user.id) : new mongoose.Types.ObjectId(),
    actorRole: user?.role || 'ADMIN',
    action: 'ADMIN_HISTORICAL_RETURN_RECONCILED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: { action, adminReason }
  });

  res.status(200).json({
    success: true,
    data: returnRequest,
  });
});

export const getFailedCancellationOperations = catchAsync(async (_req: Request, res: Response) => {
  const orders = await Order.find({ 'cancellationOperations.status': 'FAILED' })
    .select('_id orderNumber status paymentStatus cancellationOperations createdAt updatedAt')
    .sort({ updatedAt: -1 })
    .limit(50)
    .lean();

  const items = orders.map((o) => ({
    orderId: o._id,
    orderNumber: o.orderNumber,
    orderStatus: o.status,
    paymentStatus: o.paymentStatus,
    failedOperations: (o.cancellationOperations || []).filter((op) => op.status === 'FAILED'),
  }));

  res.status(200).json({
    success: true,
    data: items,
  });
});

export const resolveFailedCancellationOperation = catchAsync(async (req: Request, res: Response) => {
  const orderId = String(req.params.orderId || '').trim();
  const operationId = String(req.params.operationId || '').trim();
  const { action, adminReason } = req.body as { action?: string; adminReason?: string };

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid orderId', 400);
  }
  if (!operationId) {
    throw new AppError('operationId is required', 400);
  }
  if (!adminReason || typeof adminReason !== 'string' || !adminReason.trim()) {
    throw new AppError('Administrative reason is required', 400);
  }
  if (!action || !['RETRY', 'MARK_RESOLVED'].includes(action)) {
    throw new AppError('Action must be RETRY or MARK_RESOLVED', 400);
  }

  const order = await Order.findById(orderId);
  if (!order) throw new AppError('Order not found', 404);

  const op = (order.cancellationOperations || []).find((c) => c.operationId === operationId);
  if (!op) throw new AppError('Cancellation operation not found on order', 404);
  if (op.status !== 'FAILED') {
    throw new AppError(`Cancellation operation is ${op.status}, not FAILED`, 400);
  }

  const user = (req as { user?: { id?: string; role?: string } }).user;

  if (action === 'RETRY') {
    await Order.updateOne(
      { _id: order._id, 'cancellationOperations.operationId': operationId },
      {
        $set: {
          'cancellationOperations.$.status': 'PENDING',
          'cancellationOperations.$.lastError': `Admin retry requested: ${adminReason.trim()}`,
        },
      }
    );
    const { reconcilePendingCancellationOperations } = await import('../services/orderCancellationService');
    const reconcileResult = await reconcilePendingCancellationOperations(order._id.toString());

    await AuditLog.create({
      actorId: user?.id ? new mongoose.Types.ObjectId(user.id) : new mongoose.Types.ObjectId(),
      actorRole: user?.role || 'ADMIN',
      action: 'ADMIN_CANCELLATION_OP_RETRIED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: { operationId, adminReason: adminReason.trim(), reconcileResult },
    });

    return res.status(200).json({
      success: true,
      data: { orderId: order._id, operationId, action, reconcileResult },
    });
  }

  const failedRefund = op.refundId
    ? await Refund.findOne({ _id: op.refundId, status: 'FAILED' })
    : await Refund.findOne({ orderId: order._id, status: 'FAILED' });
  if (failedRefund) {
    throw new AppError(
      'Cannot mark cancellation operation resolved while its linked Refund is in FAILED status. Use action=RETRY to recover the refund first.',
      409
    );
  }

  await Order.updateOne(
    { _id: order._id, 'cancellationOperations.operationId': operationId },
    {
      $set: {
        'cancellationOperations.$.status': 'COMPLETED',
        'cancellationOperations.$.completedAt': new Date(),
        'cancellationOperations.$.lastError': `Marked resolved by admin: ${adminReason.trim()}`,
      },
    }
  );

  await AuditLog.create({
    actorId: user?.id ? new mongoose.Types.ObjectId(user.id) : new mongoose.Types.ObjectId(),
    actorRole: user?.role || 'ADMIN',
    action: 'ADMIN_CANCELLATION_OP_RESOLVED',
    entityType: 'ORDER',
    entityId: order._id,
    metadata: { operationId, adminReason: adminReason.trim() },
  });

  res.status(200).json({
    success: true,
    data: { orderId: order._id, operationId, action },
  });
});
