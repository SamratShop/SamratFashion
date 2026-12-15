import express from 'express';
import { requireAuth, requireRole } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import {
  getRecoveryMetrics,
  triggerRecoveryCycle,
  getUnresolvedHistoricalReturns,
  resolveHistoricalReturnReconciliation,
  getFailedCancellationOperations,
  resolveFailedCancellationOperation,
} from '../controllers/adminRecoveryController';

const router = express.Router();

router.use(requireAuth);
router.use(requireRole('ADMIN', 'SUPER_ADMIN'));

router.get('/status', requirePermission('systemHealth', 'view'), getRecoveryMetrics);
router.post('/trigger', requirePermission('systemHealth', 'manage', 'canManageSettings'), triggerRecoveryCycle);
router.get('/returns/unresolved', requirePermission('returns', 'view'), getUnresolvedHistoricalReturns);
router.post('/returns/:id/resolve', requirePermission('returns', 'manage', 'canRefund'), resolveHistoricalReturnReconciliation);
router.get('/cancellations/failed', requirePermission('orders', 'view'), getFailedCancellationOperations);
router.post('/cancellations/:orderId/:operationId/resolve', requirePermission('orders', 'manage', 'canRefund'), resolveFailedCancellationOperation);

export default router;
