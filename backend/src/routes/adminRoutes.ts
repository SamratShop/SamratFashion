import express from 'express';
import { requireAuth, requireRole } from '../middleware/auth';
import { requirePermission } from '../middleware/rbac';
import { refundLimiter, returnLimiter } from '../middleware/rateLimiters';
import { 
  getDashboardMetrics, 
  dismissFailedPaymentsAlert,
  getDashboardTrend,
  getDashboardSalesByRange,
  getLiveOrderPoll,
  markAdminSectionSeen,
  getOrders,
  bulkUpdateOrderStatus,
  bulkArchiveOrders,
  archiveAllExpiredOrders,
  getOrderById,
  addOrderStaffNote,
  updateOrderStatus,
  adminCancelOrder,
  adminCancelOrderItems,
  syncOrderPaymentFromRazorpay,
  markOrderManuallyPaid,
  adminCreateOrderOnBehalf,
  adminPreviewOrderCoupon,
} from '../controllers/adminController';

import { 
  getCustomers,
  exportCustomersCSV,
  getCustomerById,
  updateCustomerStatus
} from '../controllers/adminCustomerController';
import { initiateRefund, getOrderRefunds, syncOrderRefunds, settleOfflineOrderRefund } from '../controllers/refundController';
import { 
  getShipment, 
  createShipment, 
  updateShipment, 
  getShippingLabel, 
  requestPickup, 
  refreshTracking, 
  cancelShipment 
} from '../controllers/shipmentController';
import {
  createOrderCourierQuote,
  getLatestOrderCourierQuote,
  getCourierQuoteById
} from '../controllers/courierQuoteController';
import { 
  getAdminReturns, 
  getAdminReturnById, 
  approveReturn, 
  rejectReturn, 
  receiveReturn, 
  inspectReturn, 
  acceptReturn, 
  rejectReturnAfterInspection,
  reopenReturn,
  getReverseCourierQuotes,
  bookReversePickup,
  manualReturnShipping,
  getReturnReverseShipment,
  adminCreateReturn
} from '../controllers/returnController';

import { getAdminDiagnostics } from '../controllers/healthController';
import * as adminCouponController from '../controllers/adminCouponController';
import { exportOrdersPDF } from '../controllers/adminOrderExportController';
import {
  getAdminStoreSettings,
  updateAdminStoreSettings,
} from '../controllers/storeSettingsController';
import { getMyPermissions } from '../controllers/adminTeamController';

const router = express.Router();

// All routes require authentication and Admin/Super Admin role
router.use(requireAuth);
router.use(requireRole('ADMIN', 'SUPER_ADMIN'));

// My Permissions (available to all authenticated admins/super-admins)
router.get('/me/permissions', getMyPermissions);

// Diagnostics
router.get('/diagnostics', requirePermission('systemHealth', 'view'), getAdminDiagnostics);

// Store settings
router.get('/settings', requirePermission('settings', 'view'), getAdminStoreSettings);
router.put('/settings', requirePermission('settings', 'manage', 'canManageSettings'), updateAdminStoreSettings);

// Dashboard & Unread Tracking
router.get('/dashboard', requirePermission('dashboard', 'view'), getDashboardMetrics);
router.post('/dashboard/dismiss-failed-payments', requirePermission('dashboard', 'view'), dismissFailedPaymentsAlert);
router.get('/dashboard/trend', requirePermission('dashboard', 'view'), getDashboardTrend);
router.get('/dashboard/sales', requirePermission('dashboard', 'view'), getDashboardSalesByRange);
router.post('/seen', markAdminSectionSeen);

import { getCreditNotesByOrder } from '../controllers/invoiceController';

// Orders
router.get('/orders/poll', requirePermission('orders', 'view'), getLiveOrderPoll);
router.get('/orders/export/pdf', requirePermission('orders', 'manage', 'canManageSettings'), exportOrdersPDF);
router.get('/orders', requirePermission('orders', 'view'), getOrders);
router.post('/orders', requirePermission('orders', 'manage', 'canPlaceAssistedOrders'), adminCreateOrderOnBehalf);
router.post('/orders/validate-coupon', requirePermission('orders', 'manage', 'canPlaceAssistedOrders'), adminPreviewOrderCoupon);
router.post('/orders/:id/returns', returnLimiter, requirePermission('returns', 'manage'), adminCreateReturn);
router.patch('/orders/bulk-status', requirePermission('orders', 'manage'), bulkUpdateOrderStatus);
router.patch('/orders/bulk-archive', requirePermission('orders', 'manage'), bulkArchiveOrders);
router.patch('/orders/archive-expired', requirePermission('orders', 'manage'), archiveAllExpiredOrders);
router.get('/orders/:id', requirePermission('orders', 'view'), getOrderById);
router.post('/orders/:id/staff-notes', requirePermission('orders', 'manage'), addOrderStaffNote);
router.patch('/orders/:id/status', requirePermission('orders', 'manage'), updateOrderStatus);
router.post('/orders/:id/sync-payment', requirePermission('orders', 'manage'), syncOrderPaymentFromRazorpay);
router.post('/orders/:id/mark-paid', requirePermission('orders', 'manage', 'canRefund'), markOrderManuallyPaid);
router.post('/orders/:id/cancel', requirePermission('orders', 'manage', 'canRefund'), adminCancelOrder);
router.post('/orders/:id/cancel-items', requirePermission('orders', 'manage', 'canRefund'), adminCancelOrderItems);
router.post('/orders/:id/refund', refundLimiter, requirePermission('orders', 'manage', 'canRefund'), initiateRefund);
router.get('/orders/:id/refunds', requirePermission('orders', 'view'), getOrderRefunds);
router.post('/orders/:id/refunds/sync', requirePermission('orders', 'manage', 'canRefund'), syncOrderRefunds);
router.post('/orders/:id/refunds/:refundId/settle-offline', refundLimiter, requirePermission('orders', 'manage', 'canRefund'), settleOfflineOrderRefund);
router.get('/orders/:id/credit-notes', requirePermission('orders', 'view'), getCreditNotesByOrder);

import { 
  getFulfillment,
  allocateOrder,
  pickFulfillment,
  packFulfillment,
  getPackingSlipPDF,
  qcCheckFulfillment,
  markReadyToShip,
  confirmFulfillmentPackage
} from '../controllers/fulfillmentController';

// Fulfillment / Warehouse Ops
router.get('/orders/:id/fulfillment', requirePermission('orders', 'view'), getFulfillment);
router.post('/orders/:id/fulfillment/allocate', requirePermission('orders', 'manage'), allocateOrder);
router.post('/orders/:id/fulfillment/pick', requirePermission('orders', 'manage'), pickFulfillment);
router.post('/orders/:id/fulfillment/pack', requirePermission('orders', 'manage'), packFulfillment);
router.get('/orders/:id/fulfillment/packing-slip', requirePermission('orders', 'view'), getPackingSlipPDF);
router.post('/orders/:id/fulfillment/qc', requirePermission('orders', 'manage'), qcCheckFulfillment);
router.post('/orders/:id/fulfillment/ready-to-ship', requirePermission('orders', 'manage'), markReadyToShip);
router.post('/orders/:id/fulfillment/package-details', requirePermission('orders', 'manage'), confirmFulfillmentPackage);

// Fulfillment / Shipments
router.get('/orders/:id/shipment', requirePermission('orders', 'view'), getShipment);
router.post('/orders/:id/shipment', requirePermission('orders', 'manage', 'canBookCouriers'), createShipment);
router.patch('/orders/:id/shipment', requirePermission('orders', 'manage', 'canBookCouriers'), updateShipment);
router.get('/orders/:id/shipment/label', requirePermission('orders', 'view'), getShippingLabel);
router.post('/orders/:id/shipment/pickup', requirePermission('orders', 'manage', 'canBookCouriers'), requestPickup);
router.post('/orders/:id/shipment/tracking/refresh', requirePermission('orders', 'manage'), refreshTracking);
router.post('/orders/:id/shipment/cancel', requirePermission('orders', 'manage', 'canBookCouriers'), cancelShipment);

// Multi-Courier Rate Comparison (NimbusPost)
router.post('/orders/:id/courier-quotes', requirePermission('orders', 'manage', 'canBookCouriers'), createOrderCourierQuote);
router.get('/orders/:id/courier-quotes/latest', requirePermission('orders', 'view'), getLatestOrderCourierQuote);
router.get('/courier-quotes/:quoteId', requirePermission('orders', 'view'), getCourierQuoteById);

// Returns
router.get('/returns', requirePermission('returns', 'view'), getAdminReturns);
router.get('/returns/:id', requirePermission('returns', 'view'), getAdminReturnById);
router.post('/returns/:id/approve', returnLimiter, requirePermission('returns', 'manage'), approveReturn);
router.post('/returns/:id/reject', returnLimiter, requirePermission('returns', 'manage'), rejectReturn);
router.post('/returns/:id/receive', returnLimiter, requirePermission('returns', 'manage'), receiveReturn);
router.post('/returns/:id/inspect', returnLimiter, requirePermission('returns', 'manage'), inspectReturn);
router.post('/returns/:id/accept', returnLimiter, requirePermission('returns', 'manage', 'canRefund'), acceptReturn);
router.post('/returns/:id/reject-after-inspection', returnLimiter, requirePermission('returns', 'manage', 'canRefund'), rejectReturnAfterInspection);
router.post('/returns/:id/reopen', returnLimiter, requirePermission('returns', 'manage', 'canRefund'), reopenReturn);
router.post('/returns/:id/reverse-quotes', requirePermission('returns', 'manage'), getReverseCourierQuotes);
router.post('/returns/:id/book-reverse-pickup', requirePermission('returns', 'manage', 'canBookCouriers'), bookReversePickup);
router.post('/returns/:id/manual-shipping', requirePermission('returns', 'manage', 'canBookCouriers'), manualReturnShipping);
router.get('/returns/:id/reverse-shipment', requirePermission('returns', 'view'), getReturnReverseShipment);

// Customers
router.get('/customers/export', requirePermission('customers', 'manage', 'canSuspendUsers'), exportCustomersCSV);
router.get('/customers', requirePermission('customers', 'view'), getCustomers);
router.get('/customers/:id', requirePermission('customers', 'view'), getCustomerById);
router.patch('/customers/:id/status', requirePermission('customers', 'manage', 'canSuspendUsers'), updateCustomerStatus);

// Coupons (Admin)
router.get('/coupons', requirePermission('coupons', 'view'), adminCouponController.getAdminCoupons);
router.get('/coupons/lookup-influencer', requirePermission('coupons', 'manage', 'canManageCoupons'), adminCouponController.lookupInfluencerCandidates);
router.post('/coupons', refundLimiter, requirePermission('coupons', 'manage', 'canManageCoupons'), adminCouponController.createCoupon);
router.get('/coupons/:id', requirePermission('coupons', 'view'), adminCouponController.getAdminCouponById);
router.put('/coupons/:id', refundLimiter, requirePermission('coupons', 'manage', 'canManageCoupons'), adminCouponController.updateCoupon);
router.patch('/coupons/:id/status', refundLimiter, requirePermission('coupons', 'manage', 'canManageCoupons'), adminCouponController.updateCouponStatus);
router.get('/influencers', requirePermission('influencers', 'view'), adminCouponController.getAdminInfluencers);

// Operations & Reporting Endpoints
import {
  getAdminInvoices,
  exportAdminInvoicesCsv,
  getAdminInventoryLedger,
  getAdminAuditLogs,
  getAdminNotifications,
  resendAdminNotification,
  getAdminPaymentAttempts,
  getAdminPaymentReconciliationQueue,
  getAdminWebhooks,
  retryAdminWebhook,
  resolveAdminWebhook,
  clearPaymentReconciliation,
  triggerLogCleanup
} from '../controllers/adminOperationsController';

router.get('/invoices/export', requirePermission('invoices', 'manage', 'canManageSettings'), exportAdminInvoicesCsv);
router.get('/invoices', requirePermission('invoices', 'view'), getAdminInvoices);
router.get('/inventory-ledger', requirePermission('inventoryLedger', 'view'), getAdminInventoryLedger);
router.get('/audit-logs', requirePermission('auditLogs', 'view'), getAdminAuditLogs);
router.get('/notifications', requirePermission('notifications', 'view'), getAdminNotifications);
router.post('/notifications/:id/resend', refundLimiter, requirePermission('notifications', 'manage', 'canManageSettings'), resendAdminNotification);
router.get('/payment-attempts', requirePermission('paymentDiagnostics', 'view'), getAdminPaymentAttempts);
router.get('/payment-reconciliation', requirePermission('paymentReconciliation', 'view'), getAdminPaymentReconciliationQueue);
router.post('/payments/:id/clear-reconciliation', refundLimiter, requirePermission('paymentReconciliation', 'manage', 'canRefund'), clearPaymentReconciliation);
router.post('/payments/:paymentId/clear-reconciliation', refundLimiter, requirePermission('paymentReconciliation', 'manage', 'canRefund'), clearPaymentReconciliation);
router.get('/webhooks', requirePermission('webhooks', 'view'), getAdminWebhooks);
router.post('/webhooks/:id/retry', refundLimiter, requirePermission('webhooks', 'manage', 'canManageWebhooks'), retryAdminWebhook);
router.post('/webhooks/:id/resolve', refundLimiter, requirePermission('webhooks', 'manage', 'canManageWebhooks'), resolveAdminWebhook);
router.post('/maintenance/cleanup-logs', requirePermission('systemHealth', 'manage', 'canManageSettings'), triggerLogCleanup);

import gstAdminRoutes from './gstAdminRoutes';
router.use('/gst', gstAdminRoutes);

export default router;
