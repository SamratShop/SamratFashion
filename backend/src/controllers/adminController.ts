import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { User, UserRole } from '../models/User';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Refund } from '../models/Refund';
import { AuditLog } from '../models/AuditLog';
import { WebhookEvent } from '../models/WebhookEvent';
import { NotificationLog } from '../models/NotificationLog';
import { RecoveryStatus } from '../models/RecoveryStatus';
import { ReturnRequest } from '../models/ReturnRequest';
import { SupportTicket } from '../models/SupportTicket';
import { Invoice } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { resolveEffectivePermissions } from '../middleware/rbac';
import { cancelOrderWithRefund, cancelOrderItemsWithRefund } from '../services/orderCancellationService';
import { razorpayProvider } from '../services/payment/RazorpayProvider';
import { processPaymentSuccess } from '../services/payment/paymentProcessor';
import { InventoryAllocationService } from '../services/inventory/inventoryAllocationService';
import { calculateShipping, getStoreSettings } from '../services/storeSettingsService';
import { generateTrackingToken } from './orderController';
import { Coupon } from '../models/Coupon';
import {
  reserveCouponForOrder,
  releaseCouponReservation,
  confirmCouponReservation,
} from '../services/coupon/couponReservationService';
import { PricingService } from '../services/pricingService';
import crypto from 'crypto';
import { AppError } from '../utils/AppError';
import { isOrderArchivable } from '../utils/orderArchive';

const OPEN_RETURN_STATUSES = ['REQUESTED', 'APPROVED', 'RECEIVED', 'INSPECTING'] as const;
const IN_PROGRESS_RETURN_STATUSES = ['APPROVED', 'RECEIVED', 'INSPECTING'] as const;
const ARCHIVABLE_FAILED_EXPIRED_FILTER: Record<string, unknown> = {
  isArchived: { $ne: true },
  paymentStatus: { $nin: ['PAID', 'REFUNDED'] },
  status: { $nin: ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'] },
  $or: [{ status: 'EXPIRED' }, { paymentStatus: 'FAILED' }],
};

interface AdminSeenTimestamps {
  orders?: Date;
  returns?: Date;
  cancellations?: Date;
  failedPayments?: Date;
}

interface AdminFeedAccess {
  canDashboard: boolean;
  canOrders: boolean;
  canReturns: boolean;
  seenAt: AdminSeenTimestamps;
}

async function getAdminFeedAccess(user?: { id?: string; role?: string }): Promise<AdminFeedAccess> {
  if (!user) {
    return { canDashboard: false, canOrders: false, canReturns: false, seenAt: {} };
  }
  if (user.role !== UserRole.SUPER_ADMIN && user.role !== UserRole.ADMIN) {
    return { canDashboard: false, canOrders: false, canReturns: false, seenAt: {} };
  }

  const userDoc =
    user.id && mongoose.isValidObjectId(user.id)
      ? await User.findById(user.id).select('role customRoleId adminSeenAt').lean()
      : null;

  const seenAt: AdminSeenTimestamps = (userDoc?.adminSeenAt as AdminSeenTimestamps) || {};

  if (user.role === UserRole.SUPER_ADMIN || !userDoc || !userDoc.customRoleId) {
    return { canDashboard: true, canOrders: true, canReturns: true, seenAt };
  }

  const effective = await resolveEffectivePermissions(user.id!, user.role);
  const hasAccess = (level?: string) => level === 'view' || level === 'manage';
  return {
    canDashboard: hasAccess(effective.permissions?.dashboard),
    canOrders: hasAccess(effective.permissions?.orders),
    canReturns: hasAccess(effective.permissions?.returns),
    seenAt,
  };
}

async function computeAdminUnreadState(access: AdminFeedAccess, includeItems = false) {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const ordersQuery: Record<string, any> = access.seenAt.orders
    ? {
        isArchived: { $ne: true },
        createdAt: { $gt: access.seenAt.orders },
        status: { $nin: ['EXPIRED', 'CANCELLED'] },
        paymentStatus: { $ne: 'FAILED' },
      }
    : {
        isArchived: { $ne: true },
        createdAt: { $gte: sevenDaysAgo },
        status: { $in: ['PENDING', 'CONFIRMED', 'PROCESSING'] },
        paymentStatus: { $ne: 'FAILED' },
      };

  const returnsQuery: Record<string, any> = access.seenAt.returns
    ? {
        status: { $ne: 'CANCELLED' },
        $or: [
          { requestedAt: { $gt: access.seenAt.returns } },
          { createdAt: { $gt: access.seenAt.returns } },
        ],
      }
    : {
        status: 'REQUESTED',
      };

  const cancelSince = access.seenAt.cancellations || sevenDaysAgo;
  const cancellationsQuery: Record<string, any> = {
    isArchived: { $ne: true },
    $or: [
      { cancelledAt: { $gt: cancelSince }, cancellationSource: 'CUSTOMER' },
      { items: { $elemMatch: { cancelledAt: { $gt: cancelSince }, cancellationSource: 'CUSTOMER' } } },
    ],
  };

  const [unreadOrders, unreadReturns, unreadCancellations, recentOrders, recentReturns, recentCancellations] =
    await Promise.all([
      access.canOrders ? Order.countDocuments(ordersQuery) : Promise.resolve(0),
      access.canReturns ? ReturnRequest.countDocuments(returnsQuery) : Promise.resolve(0),
      access.canOrders ? Order.countDocuments(cancellationsQuery) : Promise.resolve(0),
      includeItems && access.canOrders
        ? Order.find(ordersQuery)
            .sort({ createdAt: -1 })
            .limit(5)
            .select('_id orderNumber total shippingAddress.fullName userId createdAt')
            .populate('userId', 'name')
            .lean()
        : Promise.resolve([]),
      includeItems && access.canReturns
        ? ReturnRequest.find(returnsQuery)
            .sort({ requestedAt: -1, createdAt: -1 })
            .limit(5)
            .select('_id requestType status orderId userId requestedAt createdAt')
            .populate('orderId', 'orderNumber')
            .populate('userId', 'name')
            .lean()
        : Promise.resolve([]),
      includeItems && access.canOrders
        ? Order.find(cancellationsQuery)
            .sort({ updatedAt: -1 })
            .limit(5)
            .select('_id orderNumber cancelledAt cancellationSource items userId updatedAt')
            .populate('userId', 'name')
            .lean()
        : Promise.resolve([]),
    ]);

  return {
    unreadOrders,
    unreadReturns,
    unreadCancellations,
    unreadItems: includeItems
      ? {
          orders: (recentOrders as any[]).map((o) => ({
            _id: o._id?.toString() || '',
            orderNumber: o.orderNumber || '',
            total: Number(o.total) || 0,
            customerName: o.userId?.name || o.shippingAddress?.fullName || 'Customer',
            createdAt: o.createdAt,
          })),
          returns: (recentReturns as any[]).map((r) => ({
            _id: r._id?.toString() || '',
            orderId:
              (typeof r.orderId === 'object' ? r.orderId?._id?.toString() : r.orderId?.toString()) || '',
            orderNumber: (typeof r.orderId === 'object' ? r.orderId?.orderNumber : null) || null,
            requestType: r.requestType === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN',
            status: r.status || 'REQUESTED',
            customerName: r.userId?.name || 'Customer',
            createdAt: r.requestedAt || r.createdAt,
          })),
          cancellations: (recentCancellations as any[]).map((c) => ({
            _id: c._id?.toString() || '',
            orderNumber: c.orderNumber || '',
            customerName: c.userId?.name || 'Customer',
            cancelledAt: getCustomerCancelTimestamp(c) || c.updatedAt,
          })),
        }
      : undefined,
    seenAt: {
      orders: access.seenAt.orders ? new Date(access.seenAt.orders).toISOString() : null,
      returns: access.seenAt.returns ? new Date(access.seenAt.returns).toISOString() : null,
      cancellations: access.seenAt.cancellations
        ? new Date(access.seenAt.cancellations).toISOString()
        : null,
      failedPayments: access.seenAt.failedPayments
        ? new Date(access.seenAt.failedPayments).toISOString()
        : null,
    },
  };
}

function getCustomerCancelTimestamp(order: any): string | null {
  const timestamps: number[] = [];
  if (order?.cancellationSource === 'CUSTOMER' && order?.cancelledAt) {
    timestamps.push(new Date(order.cancelledAt).getTime());
  }
  if (Array.isArray(order?.items)) {
    for (const item of order.items) {
      if (item?.cancellationSource === 'CUSTOMER' && item?.cancelledAt) {
        timestamps.push(new Date(item.cancelledAt).getTime());
      }
    }
  }
  const valid = timestamps.filter((t) => Number.isFinite(t));
  if (valid.length === 0) return null;
  return new Date(Math.max(...valid)).toISOString();
}

function serializeDashboardReturnItem(doc: any) {
  const firstItem = Array.isArray(doc.items) && doc.items.length > 0 ? doc.items[0] : null;
  const exchangeParts = [firstItem?.exchangeColor, firstItem?.exchangeSize].filter(Boolean);
  const totalQuantity = Array.isArray(doc.items)
    ? doc.items.reduce((sum: number, item: any) => sum + (Number(item?.quantity) || 1), 0)
    : 0;
  const orderObj = doc.orderId && typeof doc.orderId === 'object' ? doc.orderId : null;
  const userObj = doc.userId && typeof doc.userId === 'object' ? doc.userId : null;

  return {
    _id: doc._id?.toString() || '',
    orderId:
      orderObj?._id?.toString() ||
      (typeof doc.orderId === 'string' ? doc.orderId : doc.orderId?.toString?.()) ||
      null,
    orderNumber: orderObj?.orderNumber || null,
    customerName: userObj?.name || doc.pickupAddress?.fullName || 'Customer',
    customerEmail: userObj?.email || '',
    requestType: doc.requestType === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN',
    status: doc.status || 'REQUESTED',
    reason: firstItem?.reason || null,
    exchangeSummary:
      doc.requestType === 'EXCHANGE' && exchangeParts.length > 0
        ? exchangeParts.join(' · ')
        : null,
    itemCount: totalQuantity,
    requestedAt: doc.requestedAt || doc.createdAt,
  };
}

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}
function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function handleControllerError(res: Response, error: unknown): void {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, message: error.message });
    return;
  }
  console.error('[ADMIN CONTROLLER ERROR]', error);
  res.status(500).json({ success: false, message: 'Internal Server Error' });
}

/**
 * GET /api/admin/orders/poll
 *
 * Lightweight, un-rate-limited poll endpoint for the admin dashboard live alert.
 * Returns only the order count + latest order details (id, number, total, createdAt).
 * Does not query Redis/Upstash or perform heavy aggregations.
 */
export const getLiveOrderPoll = async (req: AuthRequest, res: Response) => {
  try {
    const access = await getAdminFeedAccess(req.user);

    const [
      count,
      latest,
      pendingReturnCount,
      activeReturnCount,
      latestReturn,
      latestCancellation,
      unreadState,
    ] = await Promise.all([
      access.canOrders ? Order.estimatedDocumentCount() : Promise.resolve(0),
      access.canOrders
        ? Order.findOne().sort({ createdAt: -1 }).select('_id orderNumber total createdAt').lean()
        : Promise.resolve(null),
      access.canReturns ? ReturnRequest.countDocuments({ status: 'REQUESTED' }) : Promise.resolve(0),
      access.canReturns
        ? ReturnRequest.countDocuments({ status: { $in: [...OPEN_RETURN_STATUSES] } })
        : Promise.resolve(0),
      access.canReturns
        ? ReturnRequest.findOne()
            .sort({ requestedAt: -1, createdAt: -1 })
            .select('_id requestType status orderId userId requestedAt createdAt')
            .populate('orderId', 'orderNumber')
            .populate('userId', 'name')
            .lean()
        : Promise.resolve(null),
      access.canOrders
        ? Order.findOne({
            $or: [
              { cancellationSource: 'CUSTOMER', cancelledAt: { $exists: true } },
              { items: { $elemMatch: { cancellationSource: 'CUSTOMER', cancelledAt: { $exists: true } } } },
            ],
          })
            .sort({ updatedAt: -1 })
            .select('_id orderNumber cancelledAt cancellationSource partiallyCancelled items userId updatedAt')
            .populate('userId', 'name')
            .lean()
        : Promise.resolve(null),
      computeAdminUnreadState(access, true),
    ]);

    const latestReturnOrder =
      latestReturn?.orderId && typeof latestReturn.orderId === 'object'
        ? (latestReturn.orderId as { orderNumber?: string })
        : null;
    const latestReturnUser =
      latestReturn?.userId && typeof latestReturn.userId === 'object'
        ? (latestReturn.userId as { name?: string })
        : null;
    const latestCancelUser =
      latestCancellation?.userId && typeof latestCancellation.userId === 'object'
        ? (latestCancellation.userId as { name?: string })
        : null;
    const latestCancelAt = latestCancellation ? getCustomerCancelTimestamp(latestCancellation) : null;

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.status(200).json({
      success: true,
      data: {
        orderCount: count,
        latestOrderId: latest?._id?.toString() || null,
        latestOrderNumber: latest?.orderNumber || null,
        latestOrderTotal: latest?.total || 0,
        createdAt: latest?.createdAt || null,
        pendingReturnCount,
        activeReturnCount,
        latestReturnId: latestReturn?._id?.toString() || null,
        latestReturnType: latestReturn?.requestType || null,
        latestReturnStatus: latestReturn?.status || null,
        latestReturnOrderNumber: latestReturnOrder?.orderNumber || null,
        latestReturnCustomerName: latestReturnUser?.name || null,
        latestReturnCreatedAt: latestReturn?.requestedAt || latestReturn?.createdAt || null,
        latestCancelledOrderId: latestCancellation?._id?.toString() || null,
        latestCancelledOrderNumber: latestCancellation?.orderNumber || null,
        latestCancelledCustomerName: latestCancelUser?.name || null,
        latestCancelledAt: latestCancelAt,
        unreadOrders: unreadState.unreadOrders,
        unreadReturns: unreadState.unreadReturns,
        unreadCancellations: unreadState.unreadCancellations,
        unreadItems: unreadState.unreadItems,
        seenAt: unreadState.seenAt,
      },
    });
  } catch (err: unknown) {
    return res.status(500).json({
      success: false,
      message: 'Failed to poll live orders',
    });
  }
};

/**
 * POST /api/admin/seen
 * Persists per-admin seen timestamps for orders, returns, or cancellations.
 */
export const markAdminSectionSeen = async (req: AuthRequest, res: Response) => {
  try {
    const rawSection = typeof req.body?.section === 'string' ? req.body.section.trim().toLowerCase() : '';
    const allowed = ['orders', 'returns', 'cancellations', 'all'] as const;
    if (!allowed.includes(rawSection as any)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid section. Expected orders, returns, cancellations, or all.',
      });
    }

    const section = rawSection as (typeof allowed)[number];
    const access = await getAdminFeedAccess(req.user);

    if ((section === 'orders' || section === 'cancellations') && !access.canOrders) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view orders',
      });
    }
    if (section === 'returns' && !access.canReturns) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view returns',
      });
    }

    const now = new Date();
    const updateSet: Record<string, Date> = {};
    const nextSeenAt: AdminSeenTimestamps = { ...access.seenAt };

    const previousSeenAtMap = {
      orders: access.seenAt.orders ? new Date(access.seenAt.orders).toISOString() : null,
      returns: access.seenAt.returns ? new Date(access.seenAt.returns).toISOString() : null,
      cancellations: access.seenAt.cancellations
        ? new Date(access.seenAt.cancellations).toISOString()
        : null,
    };

    if ((section === 'orders' || section === 'all') && access.canOrders) {
      updateSet['adminSeenAt.orders'] = now;
      nextSeenAt.orders = now;
    }
    if ((section === 'returns' || section === 'all') && access.canReturns) {
      updateSet['adminSeenAt.returns'] = now;
      nextSeenAt.returns = now;
    }
    if ((section === 'cancellations' || section === 'all') && access.canOrders) {
      updateSet['adminSeenAt.cancellations'] = now;
      nextSeenAt.cancellations = now;
    }

    if (req.user?.id && mongoose.isValidObjectId(req.user.id) && Object.keys(updateSet).length > 0) {
      await User.updateOne({ _id: req.user.id }, { $set: updateSet });
    }

    const unreadState = await computeAdminUnreadState({
      ...access,
      seenAt: nextSeenAt,
    });

    const previousSeenAt =
      section === 'all' ? previousSeenAtMap : previousSeenAtMap[section];

    return res.status(200).json({
      success: true,
      data: {
        section,
        seenAt: now.toISOString(),
        previousSeenAt,
        previousSeenAtMap,
        unreadOrders: unreadState.unreadOrders,
        unreadReturns: unreadState.unreadReturns,
        unreadCancellations: unreadState.unreadCancellations,
        seenAtMap: unreadState.seenAt,
      },
    });
  } catch (err: unknown) {
    return handleControllerError(res, err);
  }
};



/**
 * POST /api/admin/dashboard/dismiss-failed-payments
 * Persists per-admin dismissal timestamp for the Action Needed failed-payments chip.
 */
export const dismissFailedPaymentsAlert = async (req: AuthRequest, res: Response) => {
  try {
    const access = await getAdminFeedAccess(req.user);
    if (!access.canDashboard) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to dismiss dashboard alerts',
      });
    }

    const now = new Date();
    if (req.user?.id && mongoose.isValidObjectId(req.user.id)) {
      await User.updateOne(
        { _id: req.user.id },
        { $set: { 'adminSeenAt.failedPayments': now } }
      );
    }

    return res.status(200).json({
      success: true,
      data: {
        dismissedAt: now.toISOString(),
        failedPaymentsLast7Days: 0,
      },
    });
  } catch (err: unknown) {
    return handleControllerError(res, err);
  }
};

export const getDashboardMetrics = async (req: AuthRequest, res: Response) => {
  try {
    const isDbConnected = mongoose.connection.readyState === 1;

    // Calculate start of current day in Asia/Kolkata (IST = UTC+5:30)
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    const istNow = new Date(Date.now() + IST_OFFSET_MS);
    const istMidnightUtc = new Date(
      Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 0, 0, 0, 0) - IST_OFFSET_MS
    );
    const yesterdayStartUtc = new Date(istMidnightUtc.getTime() - ONE_DAY_MS);
    const dayBeforeStartUtc = new Date(istMidnightUtc.getTime() - 2 * ONE_DAY_MS);
    const last7DaysStartUtc = new Date(istMidnightUtc.getTime() - 6 * ONE_DAY_MS);
    const last30DaysStartUtc = new Date(istMidnightUtc.getTime() - 29 * ONE_DAY_MS);
    const last365DaysStartUtc = new Date(istMidnightUtc.getTime() - 364 * ONE_DAY_MS);

    const access = await getAdminFeedAccess(req.user);
    const includeReturns = access.canReturns;

    // 7-day rolling window for Action Needed failed-payments chip (inclusive of 7-day edge),
    // scoped after server-persisted dismissal timestamp if more recent than 7 days ago.
    const failedPaymentsWindowStart = new Date(Date.now() - 7 * ONE_DAY_MS);
    const failedPaymentsDismissedAt = access.seenAt.failedPayments
      ? new Date(access.seenAt.failedPayments)
      : null;
    const recentFailedPaymentsDateFilter =
      failedPaymentsDismissedAt && failedPaymentsDismissedAt >= failedPaymentsWindowStart
        ? { $gt: failedPaymentsDismissedAt }
        : { $gte: failedPaymentsWindowStart };

    const [
      orderMetrics,
      todayMetrics,
      periodMetricsRaw,
      totalProductsCount,
      totalCustomersCount,
      lowStockCountData,
      lowStockList,
      lastWebhook,
      lastSentEmail,
      recentEmails,
      recoveryDoc,
      webhookCountsRaw,
      attemptCountsRaw,
      returnStatsRaw,
      requestedReturnsRaw,
      inProgressReturnsRaw,
      unreadState,
      todayOrdersListRaw,
      openSupportTicketsCount,
      unresolvedRefundsRaw,
      processedRefundKeysRaw,
      unverifiedInvoicesCount,
      ineligibleCreditNotesCount,
      reconRequiredRefundsCount,
      failedPaymentsLast7DaysCount,
    ] = await Promise.all([
      Order.aggregate([
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pendingOrders: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ["$status", "PENDING"] }, { $ne: ["$paymentStatus", "FAILED"] }] },
                  1,
                  0,
                ],
              },
            },
            confirmedOrders: { $sum: { $cond: [{ $eq: ["$status", "CONFIRMED"] }, 1, 0] } },
            processingOrders: { $sum: { $cond: [{ $eq: ["$status", "PROCESSING"] }, 1, 0] } },
            shippedOrders: { $sum: { $cond: [{ $eq: ["$status", "SHIPPED"] }, 1, 0] } },
            deliveredOrders: { $sum: { $cond: [{ $eq: ["$status", "DELIVERED"] }, 1, 0] } },
            cancelledOrders: { $sum: { $cond: [{ $eq: ["$status", "CANCELLED"] }, 1, 0] } },
            paidOrders: { $sum: { $cond: [{ $eq: ["$paymentStatus", "PAID"] }, 1, 0] } },
            failedPayments: {
              $sum: {
                $cond: [
                  {
                    $or: [
                      { $eq: ["$status", "EXPIRED"] },
                      { $and: [{ $eq: ["$status", "PENDING"] }, { $eq: ["$paymentStatus", "FAILED"] }] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "PAID"] }, "$total", 0] } },
          },
        },
      ]),
      Order.aggregate([
        {
          $match: {
            createdAt: { $gte: istMidnightUtc },
            isArchived: { $ne: true },
          },
        },
        {
          $group: {
            _id: null,
            todayOrders: { $sum: 1 },
            todayRevenue: {
              $sum: { $cond: [{ $eq: ["$paymentStatus", "PAID"] }, "$total", 0] },
            },
          },
        },
      ]),
      Order.aggregate([
        {
          $match: {
            paymentStatus: "PAID",
            createdAt: { $gte: last365DaysStartUtc },
          },
        },
        {
          $group: {
            _id: null,
            todayOrders: { $sum: { $cond: [{ $gte: ["$createdAt", istMidnightUtc] }, 1, 0] } },
            todayRevenue: { $sum: { $cond: [{ $gte: ["$createdAt", istMidnightUtc] }, "$total", 0] } },
            yesterdayOrders: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ["$createdAt", yesterdayStartUtc] }, { $lt: ["$createdAt", istMidnightUtc] }] },
                  1,
                  0,
                ],
              },
            },
            yesterdayRevenue: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ["$createdAt", yesterdayStartUtc] }, { $lt: ["$createdAt", istMidnightUtc] }] },
                  "$total",
                  0,
                ],
              },
            },
            dayBeforeOrders: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ["$createdAt", dayBeforeStartUtc] }, { $lt: ["$createdAt", yesterdayStartUtc] }] },
                  1,
                  0,
                ],
              },
            },
            dayBeforeRevenue: {
              $sum: {
                $cond: [
                  { $and: [{ $gte: ["$createdAt", dayBeforeStartUtc] }, { $lt: ["$createdAt", yesterdayStartUtc] }] },
                  "$total",
                  0,
                ],
              },
            },
            last7DaysOrders: { $sum: { $cond: [{ $gte: ["$createdAt", last7DaysStartUtc] }, 1, 0] } },
            last7DaysRevenue: { $sum: { $cond: [{ $gte: ["$createdAt", last7DaysStartUtc] }, "$total", 0] } },
            last30DaysOrders: { $sum: { $cond: [{ $gte: ["$createdAt", last30DaysStartUtc] }, 1, 0] } },
            last30DaysRevenue: { $sum: { $cond: [{ $gte: ["$createdAt", last30DaysStartUtc] }, "$total", 0] } },
            last365DaysOrders: { $sum: 1 },
            last365DaysRevenue: { $sum: "$total" },
          },
        },
      ]),
      Product.countDocuments({ status: ProductStatus.ACTIVE }),
      User.countDocuments({ role: UserRole.CUSTOMER }),
      Product.aggregate([
        { $unwind: "$variants" },
        {
          $match: {
            $expr: {
              $lte: [
                { $ifNull: ["$variants.stock", 0] },
                { $ifNull: ["$variants.reorderThreshold", 5] },
              ],
            },
          },
        },
        { $count: "lowStockCount" },
      ]),
      Product.aggregate([
        { $unwind: "$variants" },
        {
          $match: {
            $expr: {
              $lte: [
                { $ifNull: ["$variants.stock", 0] },
                { $ifNull: ["$variants.reorderThreshold", 5] },
              ],
            },
          },
        },
        { $sort: { "variants.stock": 1, name: 1 } },
        { $limit: 5 },
        {
          $project: {
            _id: 0,
            id: { $toString: "$_id" },
            name: 1,
            variant: {
              $trim: {
                input: {
                  $concat: [
                    { $ifNull: ["$variants.color", ""] },
                    {
                      $cond: [
                        {
                          $and: [
                            { $ne: [{ $ifNull: ["$variants.color", ""] }, ""] },
                            { $ne: [{ $ifNull: ["$variants.size", ""] }, ""] }
                          ]
                        },
                        " / ",
                        ""
                      ]
                    },
                    { $ifNull: ["$variants.size", ""] }
                  ]
                }
              }
            },
            size: "$variants.size",
            color: "$variants.color",
            sku: "$variants.sku",
            stock: { $ifNull: ["$variants.stock", 0] },
            reorderThreshold: { $ifNull: ["$variants.reorderThreshold", 5] },
          }
        }
      ]),
      WebhookEvent.findOne({
        provider: { $in: ["RAZORPAY", "razorpay"] },
        status: "PROCESSED"
      }).sort({ processedAt: -1, createdAt: -1 }).select("processedAt createdAt").lean(),
      NotificationLog.findOne({
        channel: "EMAIL",
        status: "SENT"
      }).sort({ sentAt: -1, createdAt: -1 }).select("sentAt createdAt").lean(),
      NotificationLog.find({
        channel: "EMAIL"
      }).sort({ createdAt: -1 }).limit(5).select("status").lean(),
      RecoveryStatus.findOne({ identifier: "SINGLETON" }).lean(),
      WebhookEvent.aggregate([
        { $match: { provider: { $in: ["RAZORPAY", "razorpay"] } } },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),
      PaymentAttempt.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),
      includeReturns
        ? ReturnRequest.aggregate([
            {
              $group: {
                _id: null,
                pendingReturns: { $sum: { $cond: [{ $eq: ["$status", "REQUESTED"] }, 1, 0] } },
                inProgressReturns: {
                  $sum: {
                    $cond: [{ $in: ["$status", [...IN_PROGRESS_RETURN_STATUSES]] }, 1, 0],
                  },
                },
                pendingExchanges: {
                  $sum: {
                    $cond: [
                      { $and: [{ $eq: ["$status", "REQUESTED"] }, { $eq: ["$requestType", "EXCHANGE"] }] },
                      1,
                      0,
                    ],
                  },
                },
                activeExchanges: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $in: ["$status", [...OPEN_RETURN_STATUSES]] },
                          { $eq: ["$requestType", "EXCHANGE"] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                totalReturns: { $sum: 1 },
              },
            },
          ])
        : Promise.resolve([]),
      includeReturns
        ? ReturnRequest.find({ status: "REQUESTED" })
            .sort({ requestedAt: -1, createdAt: -1 })
            .limit(5)
            .populate("orderId", "orderNumber")
            .populate("userId", "name email")
            .lean()
        : Promise.resolve([]),
      includeReturns
        ? ReturnRequest.find({ status: { $in: [...IN_PROGRESS_RETURN_STATUSES] } })
            .sort({ requestedAt: -1, createdAt: -1 })
            .limit(5)
            .populate("orderId", "orderNumber")
            .populate("userId", "name email")
            .lean()
        : Promise.resolve([]),
      computeAdminUnreadState(access),
      Order.find({
        createdAt: { $gte: istMidnightUtc },
        isArchived: { $ne: true },
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .populate("userId", "name")
        .select("orderNumber userId total status paymentStatus createdAt")
        .lean(),
      SupportTicket.countDocuments({ status: 'OPEN' } as any),
      Refund.find({ status: { $in: ['FAILED', 'PENDING', 'PROCESSING', 'UNKNOWN'] } })
        .select('orderId amount idempotencyKey status')
        .lean(),
      Refund.find({ status: 'PROCESSED', idempotencyKey: { $exists: true, $ne: null } })
        .select('orderId idempotencyKey')
        .lean(),
      Invoice.countDocuments({ status: { $ne: 'VOID' }, taxDataStatus: 'HISTORICAL_UNVERIFIED' } as any),
      CreditNote.countDocuments({ status: { $ne: 'VOID' }, ineligibilityReason: { $exists: true, $ne: null } } as any),
      Refund.countDocuments({ accountingSettlementStatus: 'RECONCILIATION_REQUIRED' }),
      Order.countDocuments({
        createdAt: recentFailedPaymentsDateFilter,
        $or: [
          { status: 'EXPIRED' },
          { status: 'PENDING', paymentStatus: 'FAILED' },
        ],
      }),
    ]);

    const processedRefundOps = new Set<string>();
    for (const r of processedRefundKeysRaw as any[]) {
      if (r.orderId && r.idempotencyKey) {
        processedRefundOps.add(`${r.orderId.toString()}:${r.idempotencyKey}`);
      }
    }
    const pendingRefundByOrder = new Map<string, number>();
    for (const r of unresolvedRefundsRaw as any[]) {
      const oid = r.orderId ? r.orderId.toString() : String(r._id);
      const opKey = r.orderId && r.idempotencyKey ? `${oid}:${r.idempotencyKey}` : '';
      if (r.status === 'FAILED' && opKey && processedRefundOps.has(opKey)) continue;
      const amt = Number(r.amount || 0);
      pendingRefundByOrder.set(oid, Math.max(pendingRefundByOrder.get(oid) || 0, amt));
    }
    const pendingRefundsCount = pendingRefundByOrder.size;
    const pendingRefundsAmount = Math.round(
      Array.from(pendingRefundByOrder.values()).reduce((s, v) => s + v, 0) * 100
    ) / 100;
    const gstExceptionsCount =
      (unverifiedInvoicesCount || 0) + (ineligibleCreditNotesCount || 0) + (reconRequiredRefundsCount || 0);

    const m = orderMetrics[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      confirmedOrders: 0,
      processingOrders: 0,
      shippedOrders: 0,
      deliveredOrders: 0,
      cancelledOrders: 0,
      paidOrders: 0,
      failedPayments: 0,
      revenue: 0,
    };

    const lowStockProductsCount = lowStockCountData[0]?.lowStockCount || 0;

    const hasRazorpayConfig = Boolean(
      process.env.RAZORPAY_KEY_ID &&
      process.env.RAZORPAY_KEY_SECRET &&
      process.env.RAZORPAY_KEY_ID !== 'dummy_key'
    );

    const emailProviderType = (process.env.EMAIL_PROVIDER || 'console').toLowerCase();
    const brevoKey = process.env.BREVO_API_KEY || process.env.EMAIL_API_KEY || '';
    const isBrevoSmtpKey = emailProviderType === 'brevo' && brevoKey.startsWith('xsmtpsib-');
    const emailProviderDisplay = isBrevoSmtpKey
      ? 'BREVO SMTP'
      : emailProviderType === 'brevo'
        ? 'BREVO API'
        : emailProviderType.toUpperCase();
    const hasEmailConfig = emailProviderType === 'brevo'
      ? (isBrevoSmtpKey ? Boolean(brevoKey && process.env.SMTP_USER?.trim()) : Boolean(brevoKey))
      : emailProviderType === 'smtp'
        ? Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
        : emailProviderType === 'resend'
          ? Boolean(process.env.RESEND_API_KEY || process.env.EMAIL_API_KEY)
          : emailProviderType === 'console'
            ? true
            : false;

    const hasRecentEmailFailures = recentEmails.length > 0 && recentEmails.every((l: any) => l.status === 'FAILED');

    const recoveryCompletedAt = recoveryDoc?.lastRunCompletedAt
      ? new Date(recoveryDoc.lastRunCompletedAt).toISOString()
      : null;
    const lastRunTime = recoveryDoc?.lastRunCompletedAt
      ? new Date(recoveryDoc.lastRunCompletedAt).getTime()
      : null;
    // Scheduler is considered running if actively RUNNING or completed within the last 15 minutes
    const isRecoveryFresh = Boolean(
      lastRunTime && (Date.now() - lastRunTime) <= 15 * 60 * 1000
    );
    const isRecoveryRunning = Boolean(
      recoveryDoc?.status === 'RUNNING' || isRecoveryFresh
    );

    const webhookMap: Record<string, number> = {};
    for (const w of webhookCountsRaw) {
      if (w._id) webhookMap[w._id] = w.count;
    }
    const attemptMap: Record<string, number> = {};
    for (const a of attemptCountsRaw) {
      if (a._id) attemptMap[a._id] = a.count;
    }

    const isTestGateway = !process.env.RAZORPAY_KEY_ID ||
      process.env.RAZORPAY_KEY_ID === 'dummy_key' ||
      process.env.RAZORPAY_KEY_ID.includes('dummy') ||
      process.env.RAZORPAY_KEY_ID.startsWith('rzp_test_') ||
      process.env.ALLOW_PAYMENT_MOCK === 'true';

    const isTestData = Boolean(isTestGateway);

    const periodAgg = periodMetricsRaw[0] || {
      todayOrders: 0,
      todayRevenue: 0,
      yesterdayOrders: 0,
      yesterdayRevenue: 0,
      dayBeforeOrders: 0,
      dayBeforeRevenue: 0,
      last7DaysOrders: 0,
      last7DaysRevenue: 0,
      last30DaysOrders: 0,
      last30DaysRevenue: 0,
      last365DaysOrders: 0,
      last365DaysRevenue: 0,
    };

    const returnAgg = returnStatsRaw[0] || {
      pendingReturns: 0,
      inProgressReturns: 0,
      pendingExchanges: 0,
      activeExchanges: 0,
      totalReturns: 0,
    };
    const pendingReturnsList = includeReturns
      ? [...requestedReturnsRaw, ...inProgressReturnsRaw]
          .slice(0, 5)
          .map(serializeDashboardReturnItem)
      : [];

    res.status(200).json({
      success: true,
      data: {
        todayOrders: todayMetrics[0]?.todayOrders || 0,
        todayRevenue: todayMetrics[0]?.todayRevenue || 0,
        todayOrdersList: todayOrdersListRaw || [],
        periods: {
          today: {
            orders: periodAgg.todayOrders,
            revenue: periodAgg.todayRevenue,
          },
          yesterday: {
            orders: periodAgg.yesterdayOrders,
            revenue: periodAgg.yesterdayRevenue,
          },
          dayBefore: {
            orders: periodAgg.dayBeforeOrders,
            revenue: periodAgg.dayBeforeRevenue,
          },
          last7Days: {
            orders: periodAgg.last7DaysOrders,
            revenue: periodAgg.last7DaysRevenue,
          },
          last30Days: {
            orders: periodAgg.last30DaysOrders,
            revenue: periodAgg.last30DaysRevenue,
          },
          last365Days: {
            orders: periodAgg.last365DaysOrders,
            revenue: periodAgg.last365DaysRevenue,
          },
        },
        totalProducts: totalProductsCount || 0,
        totalCustomers: totalCustomersCount || 0,
        totalOrders: m.totalOrders,
        pendingOrders: m.pendingOrders,
        confirmedOrders: m.confirmedOrders,
        processingOrders: m.processingOrders,
        shippedOrders: m.shippedOrders,
        deliveredOrders: m.deliveredOrders,
        cancelledOrders: m.cancelledOrders,
        paidOrders: m.paidOrders,
        failedPayments: m.failedPayments,
        failedPaymentsLast7Days: failedPaymentsLast7DaysCount || 0,
        revenue: m.revenue,
        lowStockProducts: lowStockProductsCount,
        lowStockList: lowStockList || [],
        pendingReturns: returnAgg.pendingReturns,
        inProgressReturns: returnAgg.inProgressReturns,
        activeReturns: returnAgg.pendingReturns + returnAgg.inProgressReturns,
        pendingExchanges: returnAgg.pendingExchanges,
        activeExchanges: returnAgg.activeExchanges,
        totalReturns: returnAgg.totalReturns,
        pendingReturnsList,
        openSupportTickets: openSupportTicketsCount || 0,
        pendingRefundsCount,
        pendingRefundsAmount,
        gstExceptionsCount,
        unreadOrders: unreadState.unreadOrders,
        unreadReturns: unreadState.unreadReturns,
        unreadCancellations: unreadState.unreadCancellations,
        unreadItems: unreadState.unreadItems,
        seenAt: unreadState.seenAt,
        isTestData,
        services: {
          database: {
            connected: isDbConnected,
          },
          razorpay: {
            configured: hasRazorpayConfig,
            lastWebhookAt: lastWebhook?.processedAt
              ? new Date(lastWebhook.processedAt).toISOString()
              : (lastWebhook?.createdAt ? new Date(lastWebhook.createdAt).toISOString() : null),
          },
          email: {
            configured: hasEmailConfig,
            provider: emailProviderDisplay,
            lastEmailSentAt: lastSentEmail?.sentAt
              ? new Date(lastSentEmail.sentAt).toISOString()
              : (lastSentEmail?.createdAt ? new Date(lastSentEmail.createdAt).toISOString() : null),
            recentFailures: hasRecentEmailFailures,
          },
          recoveryScheduler: {
            running: isRecoveryRunning,
            lastRunCompletedAt: recoveryCompletedAt,
            status: recoveryDoc?.status || 'IDLE',
          },
        },
        paymentHealth: {
          webhooks: {
            processed: webhookMap['PROCESSED'] || 0,
            failed: webhookMap['FAILED'] || 0,
          },
          attempts: {
            captured: attemptMap['CAPTURED'] || 0,
            pending: attemptMap['PENDING'] || 0,
            failed: attemptMap['FAILED'] || 0,
          },
        },
      },
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

export const getDashboardTrend = async (req: AuthRequest, res: Response) => {
  try {
    const rawDays = parseInt(req.query.days as string, 10);
    const days = rawDays === 30 ? 30 : 7;

    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    const istNow = new Date(Date.now() + IST_OFFSET_MS);
    const istTodayMidnightUtc = new Date(
      Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 0, 0, 0, 0) - IST_OFFSET_MS
    );

    const dateList: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(istNow.getTime() - i * ONE_DAY_MS);
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      dateList.push(`${yyyy}-${mm}-${dd}`);
    }

    const startDate = new Date(istTodayMidnightUtc.getTime() - (days - 1) * ONE_DAY_MS);

    const aggregates = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate },
          paymentStatus: 'PAID',
        },
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: '+05:30' },
          },
          revenue: { $sum: '$total' },
          orders: { $sum: 1 },
        },
      },
    ]);

    const aggregateMap = new Map<string, { revenue: number; orders: number }>();
    for (const agg of aggregates) {
      if (agg._id) {
        aggregateMap.set(agg._id, {
          revenue: agg.revenue || 0,
          orders: agg.orders || 0,
        });
      }
    }

    const items = dateList.map((dateStr) => {
      const entry = aggregateMap.get(dateStr) || { revenue: 0, orders: 0 };
      const [year, month, day] = dateStr.split('-').map(Number);
      const d = new Date(year, month - 1, day);
      const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const weekday = d.toLocaleDateString('en-US', { weekday: 'short' });
      return {
        date: dateStr,
        label,
        weekday,
        revenue: entry.revenue,
        orders: entry.orders,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        days,
        items,
      },
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

function parseIstDateStartUtc(dateStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  return new Date(dt.getTime() - IST_OFFSET_MS);
}

function formatIstDateStr(utcDate: Date): string {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  return new Date(utcDate.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export const getDashboardSalesByRange = async (req: AuthRequest, res: Response) => {
  try {
    const preset = String(req.query.preset || 'today').toLowerCase();
    const rawStart = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
    const rawEnd = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';

    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    const istNow = new Date(Date.now() + IST_OFFSET_MS);
    const istTodayMidnightUtc = new Date(
      Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 0, 0, 0, 0) - IST_OFFSET_MS
    );

    let startUtc: Date;
    let endUtc: Date;

    if (preset === 'custom' || (rawStart && rawEnd)) {
      const parsedStart = parseIstDateStartUtc(rawStart);
      const parsedEndStart = parseIstDateStartUtc(rawEnd);
      if (!parsedStart || !parsedEndStart) {
        res.status(400).json({
          success: false,
          message: 'Please provide valid startDate and endDate in YYYY-MM-DD format.',
        });
        return;
      }
      if (parsedStart.getTime() > parsedEndStart.getTime()) {
        res.status(400).json({
          success: false,
          message: 'Start date cannot be after end date.',
        });
        return;
      }
      startUtc = parsedStart;
      endUtc = new Date(parsedEndStart.getTime() + ONE_DAY_MS - 1);
    } else if (preset === 'yesterday') {
      startUtc = new Date(istTodayMidnightUtc.getTime() - ONE_DAY_MS);
      endUtc = new Date(istTodayMidnightUtc.getTime() - 1);
    } else if (preset === 'day_before') {
      startUtc = new Date(istTodayMidnightUtc.getTime() - 2 * ONE_DAY_MS);
      endUtc = new Date(istTodayMidnightUtc.getTime() - ONE_DAY_MS - 1);
    } else if (preset === 'last_7_days') {
      startUtc = new Date(istTodayMidnightUtc.getTime() - 6 * ONE_DAY_MS);
      endUtc = new Date(istTodayMidnightUtc.getTime() + ONE_DAY_MS - 1);
    } else if (preset === 'last_30_days') {
      startUtc = new Date(istTodayMidnightUtc.getTime() - 29 * ONE_DAY_MS);
      endUtc = new Date(istTodayMidnightUtc.getTime() + ONE_DAY_MS - 1);
    } else if (preset === 'last_365_days') {
      startUtc = new Date(istTodayMidnightUtc.getTime() - 364 * ONE_DAY_MS);
      endUtc = new Date(istTodayMidnightUtc.getTime() + ONE_DAY_MS - 1);
    } else {
      // default: today
      startUtc = istTodayMidnightUtc;
      endUtc = new Date(istTodayMidnightUtc.getTime() + ONE_DAY_MS - 1);
    }

    const startDateStr = formatIstDateStr(startUtc);
    const endDateStr = formatIstDateStr(endUtc);
    const spanDays = Math.max(1, Math.round((endUtc.getTime() - startUtc.getTime() + 1) / ONE_DAY_MS));
    const granularity: 'hourly' | 'daily' | 'monthly' =
      spanDays <= 1 ? 'hourly' : spanDays <= 45 ? 'daily' : 'monthly';

    const dateFormat =
      granularity === 'hourly' ? '%H' : granularity === 'daily' ? '%Y-%m-%d' : '%Y-%m';

    const [statusAggRaw, trendAggRaw] = await Promise.all([
      Order.aggregate([
        {
          $match: {
            createdAt: { $gte: startUtc, $lte: endUtc },
          },
        },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pendingOrders: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ['$status', 'PENDING'] }, { $ne: ['$paymentStatus', 'FAILED'] }] },
                  1,
                  0,
                ],
              },
            },
            confirmedOrders: { $sum: { $cond: [{ $eq: ['$status', 'CONFIRMED'] }, 1, 0] } },
            processingOrders: { $sum: { $cond: [{ $eq: ['$status', 'PROCESSING'] }, 1, 0] } },
            shippedOrders: { $sum: { $cond: [{ $eq: ['$status', 'SHIPPED'] }, 1, 0] } },
            deliveredOrders: { $sum: { $cond: [{ $eq: ['$status', 'DELIVERED'] }, 1, 0] } },
            cancelledOrders: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
            paidOrders: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'PAID'] }, 1, 0] } },
            paidRevenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'PAID'] }, '$total', 0] } },
            failedPayments: {
              $sum: {
                $cond: [
                  {
                    $or: [
                      { $eq: ['$status', 'EXPIRED'] },
                      { $and: [{ $eq: ['$status', 'PENDING'] }, { $eq: ['$paymentStatus', 'FAILED'] }] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      Order.aggregate([
        {
          $match: {
            createdAt: { $gte: startUtc, $lte: endUtc },
            paymentStatus: 'PAID',
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: dateFormat, date: '$createdAt', timezone: '+05:30' },
            },
            revenue: { $sum: '$total' },
            orders: { $sum: 1 },
          },
        },
      ]),
    ]);

    const agg = statusAggRaw[0];
    const paidRevenue = agg?.paidRevenue || 0;
    const paidOrders = agg?.paidOrders || 0;
    const totalOrders = agg?.totalOrders || 0;
    const failedPayments = agg?.failedPayments || 0;
    const averageOrderValue = paidOrders > 0 ? Math.round(paidRevenue / paidOrders) : 0;

    const trendMap = new Map<string, { revenue: number; orders: number }>();
    for (const row of trendAggRaw) {
      if (row._id) {
        trendMap.set(String(row._id), {
          revenue: row.revenue || 0,
          orders: row.orders || 0,
        });
      }
    }

    const trend: Array<{ date: string; label: string; weekday: string; revenue: number; orders: number }> = [];
    if (granularity === 'hourly') {
      for (let h = 0; h < 24; h++) {
        const key = String(h).padStart(2, '0');
        const entry = trendMap.get(key) || { revenue: 0, orders: 0 };
        const hour12 = h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
        trend.push({
          date: `${startDateStr} ${key}:00`,
          label: hour12,
          weekday: h % 4 === 0 ? hour12 : '',
          revenue: entry.revenue,
          orders: entry.orders,
        });
      }
    } else if (granularity === 'daily') {
      const startDayUtc = parseIstDateStartUtc(startDateStr)!;
      for (let i = 0; i < spanDays; i++) {
        const dUtc = new Date(startDayUtc.getTime() + i * ONE_DAY_MS);
        const dateKey = formatIstDateStr(dUtc);
        const [y, m, d] = dateKey.split('-').map(Number);
        const cal = new Date(y, m - 1, d);
        const entry = trendMap.get(dateKey) || { revenue: 0, orders: 0 };
        trend.push({
          date: dateKey,
          label: cal.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          weekday: cal.toLocaleDateString('en-US', { weekday: 'short' }),
          revenue: entry.revenue,
          orders: entry.orders,
        });
      }
    } else {
      const [sy, sm] = startDateStr.split('-').map(Number);
      const [ey, em] = endDateStr.split('-').map(Number);
      let curY = sy;
      let curM = sm;
      while (curY < ey || (curY === ey && curM <= em)) {
        const monthKey = `${curY}-${String(curM).padStart(2, '0')}`;
        const cal = new Date(curY, curM - 1, 1);
        const label = cal.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
        const entry = trendMap.get(monthKey) || { revenue: 0, orders: 0 };
        trend.push({
          date: monthKey,
          label,
          weekday: cal.toLocaleDateString('en-US', { month: 'short' }),
          revenue: entry.revenue,
          orders: entry.orders,
        });
        curM += 1;
        if (curM > 12) {
          curM = 1;
          curY += 1;
        }
      }
    }

    res.status(200).json({
      success: true,
      data: {
        preset,
        granularity,
        startDate: startDateStr,
        endDate: endDateStr,
        paidRevenue,
        paidOrders,
        totalOrders,
        pendingOrders: agg?.pendingOrders || 0,
        confirmedOrders: agg?.confirmedOrders || 0,
        processingOrders: agg?.processingOrders || 0,
        shippedOrders: agg?.shippedOrders || 0,
        deliveredOrders: agg?.deliveredOrders || 0,
        cancelledOrders: agg?.cancelledOrders || 0,
        failedPayments,
        averageOrderValue,
        trend,
      },
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

export const getOrders = async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 10));
    const skip = (page - 1) * limit;

    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 64) : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const paymentStatus = typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus.trim() : '';
    const archivedParam = typeof req.query.archived === 'string' ? req.query.archived.trim().toLowerCase() : '';

    const query: Record<string, unknown> = {};
    if (archivedParam === 'true') {
      query.isArchived = true;
    } else if (archivedParam !== 'all') {
      query.isArchived = { $ne: true };
    }
    if (rawSearch) {
      const safeSearchRegex = escapeRegex(rawSearch);
      const digitsOnly = rawSearch.replace(/\D/g, '');

      const userOrClauses: Record<string, unknown>[] = [
        { name: { $regex: safeSearchRegex, $options: 'i' } },
        { email: { $regex: safeSearchRegex, $options: 'i' } },
      ];

      if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
        const local10 = digitsOnly.slice(2);
        userOrClauses.push({ phone: { $regex: escapeRegex(local10), $options: 'i' } });
        userOrClauses.push({ phone: { $regex: escapeRegex(`+91${local10}`), $options: 'i' } });
        userOrClauses.push({ phone: { $regex: escapeRegex(`0${local10}`), $options: 'i' } });
      } else if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
        const local10 = digitsOnly.slice(1);
        userOrClauses.push({ phone: { $regex: escapeRegex(local10), $options: 'i' } });
        userOrClauses.push({ phone: { $regex: escapeRegex(`+91${local10}`), $options: 'i' } });
      } else if (digitsOnly.length === 10) {
        userOrClauses.push({ phone: { $regex: escapeRegex(digitsOnly), $options: 'i' } });
        userOrClauses.push({ phone: { $regex: escapeRegex(`+91${digitsOnly}`), $options: 'i' } });
        userOrClauses.push({ phone: { $regex: escapeRegex(`91${digitsOnly}`), $options: 'i' } });
        userOrClauses.push({ phone: { $regex: escapeRegex(`0${digitsOnly}`), $options: 'i' } });
      } else if (digitsOnly.length >= 5) {
        userOrClauses.push({ phone: { $regex: escapeRegex(digitsOnly), $options: 'i' } });
      }

      const matchingUsers = await User.find({ $or: userOrClauses }).select('_id');
      const userIds = matchingUsers.map((u) => u._id);

      const orderOrClauses: Record<string, unknown>[] = [
        { orderNumber: { $regex: safeSearchRegex, $options: 'i' } },
        { 'shippingAddress.fullName': { $regex: safeSearchRegex, $options: 'i' } },
        { 'shippingAddress.city': { $regex: safeSearchRegex, $options: 'i' } },
      ];

      if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
        const local10 = digitsOnly.slice(2);
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(local10), $options: 'i' } });
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(`+91${local10}`), $options: 'i' } });
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(`0${local10}`), $options: 'i' } });
      } else if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
        const local10 = digitsOnly.slice(1);
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(local10), $options: 'i' } });
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(`+91${local10}`), $options: 'i' } });
      } else if (digitsOnly.length === 10) {
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(digitsOnly), $options: 'i' } });
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(`+91${digitsOnly}`), $options: 'i' } });
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(`91${digitsOnly}`), $options: 'i' } });
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(`0${digitsOnly}`), $options: 'i' } });
      } else if (digitsOnly.length >= 5) {
        orderOrClauses.push({ 'shippingAddress.phone': { $regex: escapeRegex(digitsOnly), $options: 'i' } });
      }

      if (userIds.length > 0) {
        orderOrClauses.push({ userId: { $in: userIds } });
      }

      query.$or = orderOrClauses;
    }

    if (status === 'CANCELLED') {
      const cancelCondition = { $or: [{ status: 'CANCELLED' }, { partiallyCancelled: true }] };
      if (query.$or) {
        query.$and = [{ $or: query.$or }, cancelCondition];
        delete query.$or;
      } else {
        query.$or = cancelCondition.$or;
      }
    } else if (status) {
      query.status = status;
    }
    if (paymentStatus) query.paymentStatus = paymentStatus;

    const sortField = (req.query.sortField as string) || 'createdAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
    const allowedSortFields = ['createdAt', 'total', 'orderNumber'];
    const finalSortField = allowedSortFields.includes(sortField) ? sortField : 'createdAt';

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [orders, total, summaryAgg, archivedOrdersCount, archivableOrdersCount] = await Promise.all([
      Order.find(query)
        .sort({ [finalSortField]: sortOrder })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'name email phone')
        .populate({ path: 'items.productId', select: 'name slug images' }),
      Order.countDocuments(query),
      Order.aggregate([
        { $match: { isArchived: { $ne: true } } },
        {
          $facet: {
            totalOrders: [{ $count: "count" }],
            todayOrders: [
              { $match: { createdAt: { $gte: startOfToday } } },
              { $count: "count" }
            ],
            processingOrders: [
              { $match: { status: "PROCESSING" } },
              { $count: "count" }
            ],
            awaitingPaymentOrders: [
              { $match: { paymentStatus: "PENDING" } },
              { $count: "count" }
            ],
            shippedOrders: [
              { $match: { status: "SHIPPED" } },
              { $count: "count" }
            ],
            paidOrders: [
              { $match: { paymentStatus: "PAID" } },
              { $count: "count" }
            ],
            cancelledOrders: [
              { $match: { status: "CANCELLED" } },
              { $count: "count" }
            ],
            expiredOrders: [
              { $match: { status: "EXPIRED" } },
              { $count: "count" }
            ]
          }
        }
      ]),
      Order.countDocuments({ isArchived: true }),
      Order.countDocuments(ARCHIVABLE_FAILED_EXPIRED_FILTER)
    ]);

    const firstFacet = summaryAgg?.[0];
    const summary = {
      totalOrders: firstFacet?.totalOrders?.[0]?.count || 0,
      todayOrders: firstFacet?.todayOrders?.[0]?.count || 0,
      processingOrders: firstFacet?.processingOrders?.[0]?.count || 0,
      awaitingPaymentOrders: firstFacet?.awaitingPaymentOrders?.[0]?.count || 0,
      shippedOrders: firstFacet?.shippedOrders?.[0]?.count || 0,
      paidOrders: firstFacet?.paidOrders?.[0]?.count || 0,
      cancelledOrders: firstFacet?.cancelledOrders?.[0]?.count || 0,
      expiredOrders: firstFacet?.expiredOrders?.[0]?.count || 0,
      archivedOrders: archivedOrdersCount || 0,
      archivableOrders: archivableOrdersCount || 0,
    };

    // Enrich the 10 fetched orders with authoritative financial payment and refund records
    const orderIds = orders.map((o) => o._id);
    const [payments, refunds] = await Promise.all([
      Payment.find({ orderId: { $in: orderIds } })
        .select('orderId amount refundedAmount pendingRefundAmount status provider')
        .lean(),
      Refund.find({ orderId: { $in: orderIds } })
        .select('orderId amount status createdAt failureReason')
        .lean(),
    ]);

    const paymentMap = new Map(payments.map((p) => [p.orderId.toString(), p]));
    const refundMap = new Map<string, typeof refunds>();
    for (const r of refunds) {
      const k = r.orderId.toString();
      const arr = refundMap.get(k) || [];
      arr.push(r);
      refundMap.set(k, arr);
    }

    const enrichedOrders = orders.map((order) => {
      const ordObj = order.toObject();
      const ordIdStr = order._id.toString();
      const pay = paymentMap.get(ordIdStr);
      const ordRefunds = refundMap.get(ordIdStr) || [];

      let settledPaise = 0;
      let pendingPaise = 0;
      let failedPaise = 0;

      for (const ref of ordRefunds) {
        const amtPaise = Math.round((ref.amount || 0) * 100);
        if (ref.status === 'PROCESSED') {
          settledPaise += amtPaise;
        } else if (['PENDING', 'PROCESSING', 'UNKNOWN'].includes(ref.status)) {
          pendingPaise += amtPaise;
        } else if (ref.status === 'FAILED') {
          failedPaise += amtPaise;
        }
      }

      const originalPaid = pay?.amount ?? (order.initialTotal ?? order.total);
      const settledRefundAmount =
        (pay?.refundedAmount != null && pay.refundedAmount > 0)
          ? pay.refundedAmount
          : settledPaise / 100;

      return {
        ...ordObj,
        refundedAmount: Math.round(settledRefundAmount * 100) / 100,
        financialSummary: {
          originalPaid: Math.round(originalPaid * 100) / 100,
          refundedAmount: Math.round(settledRefundAmount * 100) / 100,
          activeOrderTotal: order.total,
          refundInitiated: (settledPaise + pendingPaise + failedPaise) / 100,
          refundSettled: settledPaise / 100,
          refundPending: pendingPaise / 100,
          refundFailed: failedPaise / 100,
          hasPendingRefund: pendingPaise > 0,
          hasFailedRefund: failedPaise > 0,
        }
      };
    });

    res.status(200).json({
      success: true,
      data: {
        items: enrichedOrders,
        summary,
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
};

export const bulkUpdateOrderStatus = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) throw new AppError('Unauthorized', 401);

    const { orderIds, status } = req.body || {};
    if (!Array.isArray(orderIds) || orderIds.length === 0) {
      throw new AppError('orderIds must be a non-empty array of valid order IDs', 400);
    }

    const MAX_BULK_LIMIT = 50;
    if (orderIds.length > MAX_BULK_LIMIT) {
      throw new AppError(`Bulk status update is limited to a maximum of ${MAX_BULK_LIMIT} orders per request`, 400);
    }

    if (status === 'SHIPPED') {
      throw new AppError('Bulk status update to SHIPPED is not allowed. Orders must be dispatched through the courier shipment workflow.', 400);
    }
    if (status === 'DELIVERED') {
      throw new AppError('Bulk status update to DELIVERED is not allowed. Delivery confirmation requires carrier tracking scans or delivery verification.', 400);
    }
    if (status === 'CANCELLED') {
      throw new AppError('Bulk cancellation is not allowed. Orders must be cancelled individually to ensure stock and refund integrity.', 400);
    }

    const ALLOWED_BULK_STATUSES = ['CONFIRMED', 'PROCESSING'];
    if (!status || !ALLOWED_BULK_STATUSES.includes(status)) {
      throw new AppError(`Invalid status: "${status}". Bulk update allows: ${ALLOWED_BULK_STATUSES.join(', ')}`, 400);
    }

    // Deduplicate order IDs
    const uniqueOrderIds = Array.from(new Set(orderIds.map((id) => String(id).trim())));

    const successes: Array<{
      orderId: string;
      orderNumber?: string;
      previousStatus: string;
      newStatus: string;
    }> = [];

    const failures: Array<{
      orderId: string;
      orderNumber?: string;
      reason: string;
    }> = [];

    const batchId = new mongoose.Types.ObjectId().toString();

    // Process each order with order-specific validation, business rules, and atomic concurrency protection
    for (const idStr of uniqueOrderIds) {
      if (!mongoose.Types.ObjectId.isValid(idStr)) {
        failures.push({
          orderId: idStr,
          reason: 'Invalid order ID format',
        });
        continue;
      }

      const order = await Order.findById(idStr);
      if (!order) {
        failures.push({
          orderId: idStr,
          reason: 'Order not found',
        });
        continue;
      }

      if (order.status === 'CANCELLED') {
        failures.push({
          orderId: idStr,
          orderNumber: order.orderNumber,
          reason: 'Cannot update cancelled order',
        });
        continue;
      }

      if (order.paymentStatus === 'REFUNDED') {
        failures.push({
          orderId: idStr,
          orderNumber: order.orderNumber,
          reason: 'Cannot update refunded order',
        });
        continue;
      }

      if (['CONFIRMED', 'PROCESSING'].includes(status) && order.paymentStatus !== 'PAID') {
        failures.push({
          orderId: idStr,
          orderNumber: order.orderNumber,
          reason: `Cannot move unpaid order to ${status}. Payment must be PAID first.`,
        });
        continue;
      }

      if (status === 'CONFIRMED') {
        if (order.status !== 'PENDING') {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: `Cannot confirm order from ${order.status} status (must be PENDING)`,
          });
          continue;
        }
      } else if (status === 'PROCESSING') {
        if (order.status !== 'CONFIRMED') {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: `Cannot move to processing from ${order.status} status (must be CONFIRMED)`,
          });
          continue;
        }

        // Custom print check: Ensure all customized items have customer mockup approval
        const hasUnapprovedCustom = (order.items || []).some(
          (item) => (item.isCustomized || item.customDesignId) &&
            item.approvalStatus &&
            !['approved', 'in_production'].includes(item.approvalStatus)
        );

        if (hasUnapprovedCustom) {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: 'Order contains custom items awaiting customer design approval',
          });
          continue;
        }
      }

      const previousStatus = order.status;
      const updated = await Order.findOneAndUpdate(
        { _id: order._id, status: previousStatus },
        { $set: { status, updatedAt: new Date() } },
        { returnDocument: 'after' }
      );

      if (!updated) {
        failures.push({
          orderId: idStr,
          orderNumber: order.orderNumber,
          reason: 'Order status changed concurrently. Please retry.',
        });
        continue;
      }

      try {
        await AuditLog.create({
          actorId: req.user.id,
          actorRole: req.user.role || 'ADMIN',
          action: 'ADMIN_ORDER_STATUS_CHANGED',
          entityType: 'ORDER',
          entityId: order._id,
          metadata: {
            previousStatus,
            newStatus: status,
            source: 'BULK_STATUS_UPDATE',
            batchId,
          },
        });
      } catch (auditErr) {
        console.error(`[BULK-STATUS] Failed to write audit log for order ${order._id}:`, auditErr);
      }

      successes.push({
        orderId: idStr,
        orderNumber: order.orderNumber,
        previousStatus,
        newStatus: status,
      });
    }

    res.status(200).json({
      success: true,
      message: `Updated ${successes.length} order(s). ${failures.length} order(s) could not be updated.`,
      data: {
        totalRequested: uniqueOrderIds.length,
        updatedCount: successes.length,
        rejectedCount: failures.length,
        updated: successes,
        failures,
      },
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
};

export const bulkArchiveOrders = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) throw new AppError('Unauthorized', 401);

    const { orderIds, archived = true } = req.body || {};
    if (!Array.isArray(orderIds) || orderIds.length === 0) {
      throw new AppError('orderIds must be a non-empty array of valid order IDs', 400);
    }

    const MAX_BULK_LIMIT = 50;
    if (orderIds.length > MAX_BULK_LIMIT) {
      throw new AppError(`Bulk archive is limited to a maximum of ${MAX_BULK_LIMIT} orders per request`, 400);
    }

    const shouldArchive = Boolean(archived);
    const uniqueOrderIds = Array.from(new Set(orderIds.map((id) => String(id).trim())));

    const successes: Array<{
      orderId: string;
      orderNumber?: string;
      isArchived: boolean;
    }> = [];

    const failures: Array<{
      orderId: string;
      orderNumber?: string;
      reason: string;
    }> = [];

    const batchId = new mongoose.Types.ObjectId().toString();
    const actorObjectId = mongoose.Types.ObjectId.isValid(req.user.id)
      ? new mongoose.Types.ObjectId(req.user.id)
      : undefined;

    for (const idStr of uniqueOrderIds) {
      if (!mongoose.Types.ObjectId.isValid(idStr)) {
        failures.push({
          orderId: idStr,
          reason: 'Invalid order ID format',
        });
        continue;
      }

      const order = await Order.findById(idStr);
      if (!order) {
        failures.push({
          orderId: idStr,
          reason: 'Order not found',
        });
        continue;
      }

      if (shouldArchive) {
        if (order.isArchived) {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: 'Order is already archived',
          });
          continue;
        }
        if (!isOrderArchivable(order)) {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: 'Only failed, expired, or unpaid cancelled orders can be archived',
          });
          continue;
        }

        const updated = await Order.findOneAndUpdate(
          { _id: order._id, isArchived: { $ne: true } },
          {
            $set: {
              isArchived: true,
              archivedAt: new Date(),
              ...(actorObjectId ? { archivedBy: actorObjectId } : {}),
            },
          },
          { returnDocument: 'after' }
        );

        if (!updated) {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: 'Order archive state changed concurrently. Please retry.',
          });
          continue;
        }
      } else {
        if (!order.isArchived) {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: 'Order is not archived',
          });
          continue;
        }

        const updated = await Order.findOneAndUpdate(
          { _id: order._id, isArchived: true },
          {
            $set: { isArchived: false },
            $unset: { archivedAt: 1, archivedBy: 1 },
          },
          { returnDocument: 'after' }
        );

        if (!updated) {
          failures.push({
            orderId: idStr,
            orderNumber: order.orderNumber,
            reason: 'Order archive state changed concurrently. Please retry.',
          });
          continue;
        }
      }

      try {
        await AuditLog.create({
          actorId: req.user.id,
          actorRole: req.user.role || 'ADMIN',
          action: shouldArchive ? 'ADMIN_ORDER_ARCHIVED' : 'ADMIN_ORDER_UNARCHIVED',
          entityType: 'ORDER',
          entityId: order._id,
          metadata: {
            orderNumber: order.orderNumber,
            status: order.status,
            paymentStatus: order.paymentStatus,
            batchId,
          },
        });
      } catch (auditErr) {
        console.error(`[BULK-ARCHIVE] Failed to write audit log for order ${order._id}:`, auditErr);
      }

      successes.push({
        orderId: idStr,
        orderNumber: order.orderNumber,
        isArchived: shouldArchive,
      });
    }

    res.status(200).json({
      success: true,
      message: `${shouldArchive ? 'Archived' : 'Restored'} ${successes.length} order(s).${failures.length > 0 ? ` ${failures.length} order(s) skipped.` : ''}`,
      data: {
        totalRequested: uniqueOrderIds.length,
        updatedCount: successes.length,
        rejectedCount: failures.length,
        updated: successes,
        failures,
      },
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
};

export const archiveAllExpiredOrders = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) throw new AppError('Unauthorized', 401);

    const actorObjectId = mongoose.Types.ObjectId.isValid(req.user.id)
      ? new mongoose.Types.ObjectId(req.user.id)
      : undefined;

    const ARCHIVE_BATCH_LIMIT = 500;
    const batchOrders = await Order.find(ARCHIVABLE_FAILED_EXPIRED_FILTER)
      .select('_id orderNumber')
      .limit(ARCHIVE_BATCH_LIMIT)
      .lean();

    if (batchOrders.length === 0) {
      res.status(200).json({
        success: true,
        message: 'No failed or expired orders to archive.',
        data: { archivedCount: 0, hasMore: false },
      });
      return;
    }

    const batchIds = batchOrders.map((o) => o._id);
    const updateResult = await Order.updateMany(
      {
        _id: { $in: batchIds },
        isArchived: { $ne: true },
      },
      {
        $set: {
          isArchived: true,
          archivedAt: new Date(),
          ...(actorObjectId ? { archivedBy: actorObjectId } : {}),
        },
      }
    );

    const archivedCount = updateResult.modifiedCount || 0;
    const hasMore = batchOrders.length === ARCHIVE_BATCH_LIMIT
      ? Boolean(await Order.exists({ ...ARCHIVABLE_FAILED_EXPIRED_FILTER, isArchived: { $ne: true } }))
      : false;

    try {
      await AuditLog.create({
        actorId: req.user.id,
        actorRole: req.user.role || 'ADMIN',
        action: 'ADMIN_ORDERS_ARCHIVE_EXPIRED_BATCH',
        entityType: 'ORDER',
        entityId: batchOrders[0]._id,
        metadata: {
          archivedCount,
          hasMore,
          orderNumbers: batchOrders.slice(0, 100).map((o) => o.orderNumber),
        },
      });
    } catch (auditErr) {
      console.error('[ARCHIVE-ALL-EXPIRED] Failed to write audit log:', auditErr);
    }

    res.status(200).json({
      success: true,
      message: `Moved ${archivedCount} failed/expired order(s) to Archived.`,
      data: { archivedCount, hasMore },
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
};

export const getOrderById = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new AppError('Invalid order ID format', 400);
    }

    const order = await Order.findById(id)
      .populate('userId', 'name email')
      .populate({
        path: 'items.productId',
        select: 'name slug basePrice mrp images variants status fabric gsm fit categoryId'
      });
    if (!order) {
      throw new AppError('Order not found', 404);
    }

    const { Invoice } = await import('../models/Invoice');
    const { CreditNote } = await import('../models/CreditNote');
    const { resolveCanonicalPaymentDisplay } = await import('../services/payment/paymentDisplayHelper');

    const [payment, paymentAttempts, refunds, invoiceDoc, creditNotes, returnsList] = await Promise.all([
      Payment.findOne({ orderId: id }),
      PaymentAttempt.find({ orderId: id }),
      Refund.find({ orderId: id }).sort({ createdAt: -1 }),
      Invoice.findOne({ orderId: id }).select('invoiceNumber documentType status issuedAt total paymentSnapshot').lean(),
      CreditNote.find({ orderId: id, status: { $ne: 'VOID' } })
        .select('creditNoteNumber documentType issuedAt totalRefundAmount taxRefunded gstAdjustmentEligible refundId')
        .sort({ issuedAt: -1 })
        .lean(),
      ReturnRequest.find({ orderId: id })
        .select('_id status requestType refundStatus items')
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    let settledPaise = 0;
    let pendingPaise = 0;
    let failedPaise = 0;

    for (const ref of refunds) {
      const amtPaise = Math.round((ref.amount || 0) * 100);
      if (ref.status === 'PROCESSED') {
        settledPaise += amtPaise;
      } else if (['PENDING', 'PROCESSING', 'UNKNOWN'].includes(ref.status)) {
        pendingPaise += amtPaise;
      } else if (ref.status === 'FAILED') {
        failedPaise += amtPaise;
      }
    }

    const originalPaid = payment?.amount ?? (order.initialTotal ?? order.total);
    const settledRefundAmount =
      (payment?.refundedAmount != null && payment.refundedAmount > 0)
        ? payment.refundedAmount
        : settledPaise / 100;

    const orderObj = order.toObject();
    const sortedStaffNotes = [...(orderObj.staffNotes || [])].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    const resolvedPaymentDisplay = resolveCanonicalPaymentDisplay({
      payment,
      invoiceSnapshot: (invoiceDoc as any)?.paymentSnapshot,
      order: orderObj,
      refundedAmount: settledRefundAmount,
    });

    res.status(200).json({
      success: true,
      data: {
        order: {
          ...orderObj,
          staffNotes: sortedStaffNotes,
          refundedAmount: Math.round(settledRefundAmount * 100) / 100,
          resolvedPaymentDisplay,
          financialSummary: {
            originalPaid: Math.round(originalPaid * 100) / 100,
            refundedAmount: Math.round(settledRefundAmount * 100) / 100,
            activeOrderTotal: order.total,
            refundInitiated: (settledPaise + pendingPaise + failedPaise) / 100,
            refundSettled: settledPaise / 100,
            refundPending: pendingPaise / 100,
            refundFailed: failedPaise / 100,
            hasPendingRefund: pendingPaise > 0,
            hasFailedRefund: failedPaise > 0,
          }
        },
        payment,
        paymentAttempts,
        refunds,
        invoice: invoiceDoc || null,
        creditNotes: creditNotes || [],
        returns: returnsList || [],
      }
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

export const addOrderStaffNote = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) throw new AppError('Unauthorized', 401);

    const id = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new AppError('Invalid order ID format', 400);
    }

    const rawText = req.body?.text;
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
      throw new AppError('Staff note text is required', 400);
    }
    if (text.length > 2000) {
      throw new AppError('Staff note cannot exceed 2000 characters', 400);
    }

    const actorDoc = mongoose.isValidObjectId(req.user.id)
      ? await User.findById(req.user.id).select('name email').lean()
      : null;
    const actorName = actorDoc?.name?.trim() || actorDoc?.email || req.user.role || 'Admin';

    const noteEntry = {
      text,
      createdBy: {
        id: mongoose.isValidObjectId(req.user.id)
          ? new mongoose.Types.ObjectId(req.user.id)
          : undefined,
        name: actorName,
      },
      createdAt: new Date(),
    };

    const updatedOrder = await Order.findByIdAndUpdate(
      id,
      { $push: { staffNotes: noteEntry } },
      { returnDocument: 'after' }
    );

    if (!updatedOrder) {
      throw new AppError('Order not found', 404);
    }

    try {
      await AuditLog.create({
        actorId: req.user.id,
        actorRole: req.user.role || 'ADMIN',
        action: 'ADMIN_ORDER_STAFF_NOTE_ADDED',
        entityType: 'ORDER',
        entityId: updatedOrder._id,
        metadata: { actorName, noteLength: text.length },
      });
    } catch (auditErr) {
      console.error(`[STAFF-NOTES] Failed to write audit log for order ${id}:`, auditErr);
    }

    const sortedNotes = [...(updatedOrder.staffNotes || [])].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    res.status(201).json({
      success: true,
      data: {
        note: sortedNotes[0] || noteEntry,
        staffNotes: sortedNotes,
      },
      message: 'Staff note added.',
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
};

export const updateOrderStatus = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    const { status } = req.body || {};
    
    if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError('Invalid order ID', 400);
    if (!status) throw new AppError('Status is required', 400);
    if (!req.user) throw new AppError('Unauthorized', 401);

    const order = await Order.findById(id);
    if (!order) throw new AppError('Order not found', 404);

    const validTransitions: Record<string, string[]> = {
      'PENDING': ['CONFIRMED', 'CANCELLED'],
      'CONFIRMED': ['PROCESSING', 'CANCELLED'],
      'PROCESSING': ['CANCELLED'],
      'SHIPPED': [],
      'DELIVERED': [],
      'CANCELLED': []
    };

    const allowedNextStatuses = validTransitions[order.status] || [];
    
    if (!allowedNextStatuses.includes(status)) {
      throw new AppError(`Invalid status transition from ${order.status} to ${status}`, 400);
    }

    // N-M14: Require paymentStatus === 'PAID' for CONFIRMED and beyond (no unconfirmed COD in product)
    const forwardStatuses = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'];
    if (forwardStatuses.includes(status) && order.paymentStatus !== 'PAID') {
      throw new AppError(`Cannot advance unpaid order to ${status}. Payment must be confirmed first.`, 400, 'ORDER_UNPAID');
    }

    // Route every cancellation through the same refund-aware path. Previously a
    // status update to CANCELLED skipped the automatic refund entirely.
    if (status === 'CANCELLED') {
      if (req.user) {
        const effective = await resolveEffectivePermissions(req.user.id, req.user.role);
        if (!effective.sensitiveActions.canRefund) {
          throw new AppError('You do not have permission to cancel and refund orders (canRefund required).', 403, 'FORBIDDEN');
        }
      }
      const result = await cancelOrderWithRefund({
        orderId: order._id.toString(),
        actorId: req.user.id,
        actorRole: req.user.role,
        reason: req.body?.reason || 'Cancelled by admin',
        source: 'ADMIN',
      });

      const message = result.refund
        ? result.refund.status === 'PROCESSED'
          ? 'Order cancelled and refund processed successfully'
          : 'Order cancelled. Refund is being processed automatically.'
        : result.refundError
          ? 'Order cancelled. Automatic refund needs manual attention.'
          : 'Order cancelled successfully';

      return res.status(200).json({
        success: true,
        data: result.order,
        refund: result.refund,
        refundError: result.refundError,
        message,
      });
    }

    const previousStatus = order.status;
    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: previousStatus },
      { $set: { status } },
      { returnDocument: 'after' }
    );
    if (!updatedOrder) {
      throw new AppError('Order status changed concurrently. Please retry.', 409, 'CONCURRENT_ORDER_UPDATE');
    }

    // Create Audit Log
    await AuditLog.create({
      actorId: req.user.id,
      actorRole: req.user.role,
      action: 'ADMIN_ORDER_STATUS_CHANGED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: {
        previousStatus,
        newStatus: status
      }
    });

    // Dispatch customer notification for lifecycle transitions (SHIPPED / DELIVERED)
    if (status === 'SHIPPED' || status === 'DELIVERED') {
      try {
        const User = mongoose.model('User');
        const customer = await User.findById(order.userId).select('name email');
        if (customer && customer.email) {
          const { notificationService } = require('../services/notifications/notificationService');
          if (status === 'SHIPPED') {
            notificationService.notify({
              eventType: 'ORDER_SHIPPED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail: customer.email,
              idempotencyKey: `ORDER_SHIPPED:${order._id}`,
              data: {
                customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                carrier: (order as any).tracking?.carrier || 'Standard Courier',
                trackingNumber: (order as any).tracking?.trackingNumber || (order as any).tracking?.awb || 'N/A',
                total: order.total,
                userId: order.userId,
              },
            });
          } else if (status === 'DELIVERED') {
            notificationService.notify({
              eventType: 'ORDER_DELIVERED',
              entityType: 'ORDER',
              entityId: order._id,
              recipientEmail: customer.email,
              idempotencyKey: `ORDER_DELIVERED:${order._id}`,
              data: {
                customerName: customer.name || (order as any).shippingAddress?.fullName || 'Customer',
                orderNumber: order.orderNumber,
                total: order.total,
                userId: order.userId,
              },
            });
          }
        }
      } catch (notifErr) {
        console.warn('[ADMIN] Failed to dispatch order status transition notification:', notifErr);
      }
    }

    res.status(200).json({
      success: true,
      data: updatedOrder,
      message: `Order status updated to ${status}`
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};
export const adminCancelOrder = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError('Invalid order ID', 400);
    if (!req.user) throw new AppError('Unauthorized', 401);

    const body = req.body || {};
    const result = await cancelOrderWithRefund({
      orderId: id,
      actorId: req.user.id,
      actorRole: req.user.role,
      reason: body.reason || 'Admin cancelled',
      source: 'ADMIN',
      offlineRefundDetails: body.offlineRefundDetails,
    });

    const message = result.refund
      ? result.refund.status === 'PROCESSED'
        ? 'Order cancelled and refund processed successfully'
        : 'Order cancelled. Refund is being processed automatically.'
      : result.refundError
        ? 'Order cancelled. Automatic refund needs manual attention.'
        : 'Order cancelled successfully';

    res.status(200).json({
      success: true,
      data: result.order,
      refund: result.refund,
      refundError: result.refundError,
      inventoryError: result.inventoryError,
      message
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

export const adminCancelOrderItems = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError('Invalid order ID', 400);
    if (!req.user) throw new AppError('Unauthorized', 401);

    const body = req.body || {};
    const items = Array.isArray(body.items) && body.items.length > 0
      ? body.items
      : body.itemId
      ? [{ itemId: body.itemId, quantity: body.quantity }]
      : [];

    if (items.length === 0) {
      throw new AppError('At least one item must be specified for cancellation', 400);
    }
    let allowBelowThreshold = false;
    let overrideReason: string | undefined = undefined;

    if (body.allowBelowThreshold !== undefined) {
      if (typeof body.allowBelowThreshold !== 'boolean') {
        throw new AppError('allowBelowThreshold must be a strictly validated boolean (true or false)', 400);
      }
      allowBelowThreshold = body.allowBelowThreshold;
    }

    if (allowBelowThreshold) {
      const reasonCandidate = typeof body.overrideReason === 'string'
        ? body.overrideReason.trim()
        : typeof body.reason === 'string'
        ? body.reason.trim()
        : '';

      if (!reasonCandidate) {
        throw new AppError('An override reason is required when allowBelowThreshold is true', 400);
      }
      overrideReason = reasonCandidate;
    }

    const headerIdemKey = typeof req.headers?.['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim().slice(0, 128)
      : undefined;

    const result = await cancelOrderItemsWithRefund({
      orderId: id,
      items,
      operationId: headerIdemKey || body.operationId,
      actorId: req.user.id,
      actorRole: req.user.role,
      reason: body.reason || 'Admin cancelled items',
      source: 'ADMIN',
      enforceCustomPrintLock: false,
      allowBelowThreshold,
      overrideReason,
      offlineRefundDetails: body.offlineRefundDetails,
    });

    const message = result.refund
      ? result.refund.status === 'PROCESSED'
        ? 'Items cancelled and refund processed successfully'
        : 'Items cancelled. Refund is being processed automatically.'
      : result.refundError
        ? 'Items cancelled. Automatic refund needs manual attention.'
        : 'Items cancelled successfully';

    res.status(200).json({
      success: true,
      data: result.order,
      refund: result.refund,
      refundAmount: result.refundAmount,
      refundError: result.refundError,
      inventoryError: result.inventoryError,
      fullyCancelled: result.fullyCancelled,
      operationId: result.operationId,
      message
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

export const cancelOrder = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    
    if (!mongoose.Types.ObjectId.isValid(id)) throw new AppError('Invalid order ID', 400);
    if (!req.user) throw new AppError('Unauthorized', 401);

    const order = await Order.findById(id);
    if (!order) throw new AppError('Order not found', 404);

    if (order.status !== 'PENDING') {
      throw new AppError('Only PENDING orders can be cancelled', 400);
    }
    if (order.paymentStatus !== 'PENDING' && order.paymentStatus !== 'FAILED') {
      throw new AppError('Cannot cancel an order that is already PAID', 400);
    }

    const previousStatus = order.status;
    order.status = 'CANCELLED';
    await order.save();

    // Create Audit Log
    await AuditLog.create({
      actorId: req.user.id,
      actorRole: req.user.role,
      action: 'ADMIN_ORDER_CANCELLED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: {
        previousStatus,
        newStatus: 'CANCELLED',
        note: 'Admin initiated cancellation for unpaid order'
      }
    });

    res.status(200).json({
      success: true,
      data: order,
      message: 'Order cancelled successfully'
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

/**
 * Verify and sync payment status directly from Razorpay for an unpaid order.
 * Useful when a customer paid on Razorpay but the webhook or callback was missed.
 */
export const syncOrderPaymentFromRazorpay = async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new AppError('Invalid order ID format', 400);
    }

    const order = await Order.findById(id);
    if (!order) {
      throw new AppError('Order not found', 404);
    }

    if (order.paymentStatus === 'PAID') {
      return res.status(200).json({
        success: true,
        alreadyPaid: true,
        data: order,
        message: 'Order is already marked as PAID.',
      });
    }

    const attempts = await PaymentAttempt.find({ orderId: order._id }).sort({ createdAt: -1 }).lean();
    const rzpOrderIds = Array.from(
      new Set(attempts.map((a) => a.razorpayOrderId).filter((val): val is string => Boolean(val)))
    );

    if (rzpOrderIds.length === 0) {
      throw new AppError('No Razorpay order attempt found for this order. Use Manual Payment if paid offline.', 400, 'NO_RAZORPAY_ATTEMPT');
    }

    let capturedPaymentId: string | undefined;
    let matchedRzpOrderId: string | undefined;
    const observedStatuses: string[] = [];

    const expectedPaise = Math.round(order.total * 100);
    const expectedCurrency = (order.currency || 'INR').toUpperCase();
    for (const rzpOrderId of rzpOrderIds) {
      const list = await razorpayProvider.fetchOrderPayments(rzpOrderId);
      const items = Array.isArray(list?.items) ? list.items : [];
      for (const item of items) {
        if (item.status) observedStatuses.push(item.status);
        const itemCurrency = (item.currency || 'INR').toUpperCase();
        if (
          item.status === 'captured' &&
          item.id &&
          itemCurrency === expectedCurrency &&
          Number(item.amount) === expectedPaise
        ) {
          capturedPaymentId = item.id;
          matchedRzpOrderId = rzpOrderId;
          break;
        }
      }
      if (capturedPaymentId) break;
    }

    if (!capturedPaymentId || !matchedRzpOrderId) {
      const statusSummary = observedStatuses.length > 0 ? observedStatuses.join(', ') : 'none';
      throw new AppError(
        `No captured payment found on Razorpay for this order (statuses seen: ${statusSummary}).`,
        400,
        'PAYMENT_NOT_CAPTURED'
      );
    }

    const result = await processPaymentSuccess(matchedRzpOrderId, capturedPaymentId);
    if (!result?.success) {
      throw new AppError(
        `Razorpay payment (${capturedPaymentId}) found, but settlement requires reconciliation (${result?.reason || 'UNKNOWN'}).`,
        409,
        result?.reason || 'RECONCILIATION_REQUIRED'
      );
    }

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ADMIN_PAYMENT_SYNCED_RAZORPAY',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: {
        razorpayOrderId: matchedRzpOrderId,
        razorpayPaymentId: capturedPaymentId,
        orderNumber: order.orderNumber,
      },
    });

    res.status(200).json({
      success: true,
      data: result.order,
      message: `Payment ${capturedPaymentId} verified with Razorpay and order marked as PAID.`,
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

/**
 * Validates offline payment reference format per mode and enforces uniqueness across orders.
 */
async function validateOfflinePaymentReference(
  mode: string,
  referenceId: string,
  excludeOrderId?: mongoose.Types.ObjectId
): Promise<string> {
  const ref = referenceId.trim();
  const normalizedMode = mode.replace(/^PAID_/, '').toUpperCase();

  if (normalizedMode === 'UPI' && !/^[A-Za-z0-9._-]{8,64}$/.test(ref)) {
    throw new AppError('UPI payment requires a valid 8–64 character UTR / transaction reference.', 400, 'INVALID_PAYMENT_REFERENCE');
  } else if (normalizedMode === 'BANK_TRANSFER' && !/^[A-Za-z0-9._-]{6,64}$/.test(ref)) {
    throw new AppError('Bank transfer requires a valid 6–64 character NEFT/IMPS/RTGS UTR reference.', 400, 'INVALID_PAYMENT_REFERENCE');
  } else if (normalizedMode === 'CASH' && !/^[A-Za-z0-9._\-\/ ]{4,64}$/.test(ref)) {
    throw new AppError('Cash payment requires a valid 4–64 character receipt reference.', 400, 'INVALID_PAYMENT_REFERENCE');
  } else if (normalizedMode === 'RAZORPAY_MANUAL' && !/^[A-Za-z0-9_-]{8,64}$/.test(ref)) {
    throw new AppError('Razorpay manual reference must be 8–64 alphanumeric/underscore characters.', 400, 'INVALID_PAYMENT_REFERENCE');
  }

  const duplicate = await Payment.findOne({
    ...(excludeOrderId ? { orderId: { $ne: excludeOrderId } } : {}),
    $or: [{ manualReferenceId: ref }, { razorpayPaymentId: ref }],
  })
    .select('orderId')
    .lean();

  if (duplicate) {
    throw new AppError(
      'This payment reference / UTR ID has already been recorded for another order.',
      409,
      'DUPLICATE_PAYMENT_REFERENCE'
    );
  }

  return ref;
}

/**
 * Super-Admin-only manual payment override (e.g., offline UPI, Bank Transfer, or Cash).
 */
export const markOrderManuallyPaid = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== UserRole.SUPER_ADMIN) {
      throw new AppError('Only Super Admin can manually mark an order as PAID.', 403, 'FORBIDDEN');
    }

    const id = req.params.id as string;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new AppError('Invalid order ID format', 400);
    }

    const ALLOWED_MODES = ['UPI', 'BANK_TRANSFER', 'CASH', 'RAZORPAY_MANUAL'] as const;
    const rawMode = typeof req.body?.paymentMode === 'string' ? req.body.paymentMode.trim().toUpperCase() : '';
    const rawReferenceId = typeof req.body?.referenceId === 'string' ? req.body.referenceId.trim() : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 500) : '';

    if (!ALLOWED_MODES.includes(rawMode as (typeof ALLOWED_MODES)[number])) {
      throw new AppError('Invalid paymentMode. Allowed: UPI, BANK_TRANSFER, CASH, RAZORPAY_MANUAL', 400);
    }

    const order = await Order.findById(id);
    if (!order) {
      throw new AppError('Order not found', 404);
    }
    if (order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED') {
      throw new AppError(`Order payment status is already ${order.paymentStatus}.`, 400);
    }
    if (order.status === 'EXPIRED' || order.status === 'CANCELLED') {
      throw new AppError(`Cannot mark an ${order.status} order as PAID.`, 400, 'INVALID_ORDER_STATE');
    }

    const referenceId = await validateOfflinePaymentReference(rawMode, rawReferenceId, order._id);

    if (rawMode === 'RAZORPAY_MANUAL') {
      let gatewayPayment: any;
      try {
        gatewayPayment = await razorpayProvider.fetchPayment(referenceId);
      } catch (fetchErr: unknown) {
        const fetchMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        throw new AppError(
          `Razorpay payment reference "${referenceId}" could not be verified: ${fetchMsg}`,
          400,
          'INVALID_PAYMENT_REFERENCE'
        );
      }
      const expectedPaise = Math.round(order.total * 100);
      if (
        !gatewayPayment ||
        gatewayPayment.status !== 'captured' ||
        (gatewayPayment.currency && gatewayPayment.currency.toUpperCase() !== (order.currency || 'INR').toUpperCase()) ||
        Number(gatewayPayment.amount) !== expectedPaise
      ) {
        throw new AppError(
          'Razorpay payment could not be verified as captured for the exact order amount.',
          400,
          'RAZORPAY_PAYMENT_MISMATCH'
        );
      }
    }

    // Deduct inventory BEFORE marking order as PAID so insufficient stock never produces a silent PAID order
    if (Array.isArray(order.items) && order.items.length > 0) {
      let deductFailedReason: string | null = null;
      try {
        const allocations = await InventoryAllocationService.resolveOrderAllocations(order.items);
        const deductResult = await InventoryAllocationService.deductInventory(order._id, allocations);
        if (!deductResult.success) {
          deductFailedReason = 'Insufficient variant stock for one or more items.';
        }
      } catch (deductErr: unknown) {
        deductFailedReason = deductErr instanceof Error ? deductErr.message : String(deductErr);
      }
      if (deductFailedReason) {
        await AuditLog.create({
          actorId: req.user!.id,
          actorRole: req.user!.role,
          action: 'ADMIN_MARK_PAID_INVENTORY_FAILED',
          entityType: 'ORDER',
          entityId: order._id,
          metadata: { paymentMode: rawMode, referenceId, reason: deductFailedReason },
        }).catch(() => {});
        throw new AppError(
          `Inventory deduction failed (${deductFailedReason}). Order was NOT marked PAID.`,
          409,
          'INVENTORY_DEDUCTION_FAILED'
        );
      }
    }

    const existingPayment = await Payment.findOne({ orderId: order._id });
    if (existingPayment) {
      existingPayment.amount = order.total;
      existingPayment.status = 'CAPTURED';
      existingPayment.provider = rawMode;
      existingPayment.isOffline = rawMode !== 'RAZORPAY_MANUAL';
      existingPayment.manualPaymentMode = rawMode;
      existingPayment.manualReferenceId = referenceId;
      if (rawMode === 'RAZORPAY_MANUAL') {
        existingPayment.razorpayPaymentId = referenceId;
      }
      await existingPayment.save();
    } else {
      await Payment.create({
        orderId: order._id,
        userId: order.userId,
        amount: order.total,
        currency: order.currency || 'INR',
        status: 'CAPTURED',
        provider: rawMode,
        isOffline: rawMode !== 'RAZORPAY_MANUAL',
        manualPaymentMode: rawMode,
        manualReferenceId: referenceId,
        ...(rawMode === 'RAZORPAY_MANUAL' ? { razorpayPaymentId: referenceId } : {}),
      });
    }

    const previousPaymentStatus = order.paymentStatus;
    const previousStatus = order.status;
    order.paymentStatus = 'PAID';
    order.paymentMethod = rawMode;
    if (order.status === 'PENDING') {
      order.status = 'CONFIRMED';
    }
    await order.save();

    if (order.couponId) {
      const { confirmCouponReservation } = await import('../services/coupon/couponReservationService');
      await confirmCouponReservation(order._id).catch(() => {});
    }

    await AuditLog.create({
      actorId: req.user.id,
      actorRole: req.user.role,
      action: 'ADMIN_ORDER_MANUALLY_MARKED_PAID',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: {
        orderNumber: order.orderNumber,
        previousPaymentStatus,
        newPaymentStatus: 'PAID',
        previousStatus,
        newStatus: order.status,
        paymentMode: rawMode,
        referenceId,
        notes: notes || undefined,
      },
    });

    res.status(200).json({
      success: true,
      data: order,
      message: `Order manually marked as PAID (${rawMode} • Ref: ${referenceId}).`,
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

/**
 * Shared helper for assisted order creation & coupon preview.
 * Mirrors customer checkout (orderController.ts): PricingService, productImage, lineTotal, pricingSnapshot,
 * and enriched productId ({ _id, categoryId, themeIds }) for coupon eligibility.
 */
export async function buildAssistedOrderItems(items: Array<{ productId: string; variantId: string; quantity: number }>) {
  const orderItems: any[] = [];
  const couponEligibleItems: any[] = [];
  const allocations: Array<{ productId: mongoose.Types.ObjectId; variantId: mongoose.Types.ObjectId; totalQuantity: number }> = [];
  let subtotal = 0;
  let allItemsFreeDelivery = true;

  for (const reqItem of items) {
    const { productId, variantId, quantity } = reqItem || {};
    const qty = Number(quantity);
    if (!productId || !variantId || !Number.isInteger(qty) || qty <= 0) {
      throw new AppError('Each item must have valid productId, variantId, and positive integer quantity.', 400);
    }

    const product = await Product.findById(productId);
    if (!product || product.status !== ProductStatus.ACTIVE) {
      throw new AppError('Selected product is not active or does not exist.', 400);
    }

    const variant = product.variants.find((v: any) => v._id?.toString() === String(variantId));
    if (!variant || !variant._id || variant.isAvailable === false || (variant.stock ?? 0) < qty) {
      throw new AppError(`Insufficient stock for ${product.name} (${variant?.size || 'variant'}).`, 400);
    }

    if (!product.freeDelivery) allItemsFreeDelivery = false;

    const snapshot = await PricingService.calculateItemPricing({
      productId: product._id.toString(),
      variantId: variant._id.toString(),
      quantity: qty,
    });

    subtotal += snapshot.total;
    const variantImage = Array.isArray(variant.images) && variant.images.length > 0 ? variant.images[0] : undefined;
    const resolvedImage = variantImage || (Array.isArray(product.images) ? product.images[0] : '') || '';

    const orderItem = {
      productId: product._id,
      variantId: variant._id,
      productName: product.name,
      productImage: resolvedImage,
      sku: variant.sku,
      selectedSize: variant.size,
      selectedColor: variant.color,
      quantity: qty,
      unitPrice: snapshot.subtotal / qty,
      lineTotal: snapshot.total,
      pricingSnapshot: snapshot,
    };

    orderItems.push(orderItem);
    couponEligibleItems.push({
      ...orderItem,
      productId: {
        _id: product._id,
        categoryId: product.categoryId,
        themeIds: product.themeIds,
      },
    });
    allocations.push({
      productId: product._id,
      variantId: variant._id,
      totalQuantity: qty,
    });
  }

  return { orderItems, couponEligibleItems, allocations, subtotal, allItemsFreeDelivery };
}

/**
 * POST /api/admin/orders
 * Create an order on behalf of a customer (phone / WhatsApp / walk-in assisted order).
 */
export const adminCreateOrderOnBehalf = async (req: AuthRequest, res: Response) => {
  try {
    const { customer, shippingAddress, items, paymentMode, paymentReference, couponCode, manualDiscount, freeShipping, notes } = req.body || {};

    const rawPhone = typeof customer?.phone === 'string' ? customer.phone.replace(/\D/g, '') : '';
    const cleanPhone = rawPhone.length === 12 && rawPhone.startsWith('91') ? rawPhone.slice(2) : rawPhone;
    const customerName = typeof customer?.name === 'string' ? customer.name.trim() : '';
    const customerEmail = typeof customer?.email === 'string' ? customer.email.trim().toLowerCase() : '';

    if (!customerName || !/^[6-9]\d{9}$/.test(cleanPhone)) {
      throw new AppError('Customer name and valid 10-digit Indian phone number are required.', 400);
    }

    if (
      !shippingAddress?.fullName?.trim() ||
      !shippingAddress?.addressLine1?.trim() ||
      !shippingAddress?.city?.trim() ||
      !shippingAddress?.state?.trim() ||
      !/^[1-9][0-9]{5}$/.test(String(shippingAddress?.postalCode || '').trim())
    ) {
      throw new AppError('Complete shipping address (fullName, addressLine1, city, state, 6-digit postalCode) is required.', 400);
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('At least one product item is required.', 400);
    }

    const ALLOWED_MODES = ['PENDING', 'PAID_UPI', 'PAID_BANK_TRANSFER', 'PAID_CASH'] as const;
    const mode = typeof paymentMode === 'string' ? paymentMode.trim().toUpperCase() : 'PENDING';
    if (!ALLOWED_MODES.includes(mode as (typeof ALLOWED_MODES)[number])) {
      throw new AppError('Invalid paymentMode.', 400);
    }

    const isPrepaidOffline = mode !== 'PENDING';
    if (isPrepaidOffline && req.user) {
      const effective = await resolveEffectivePermissions(req.user.id, req.user.role);
      if (req.user.role !== UserRole.SUPER_ADMIN && !effective.sensitiveActions.canRefund) {
        throw new AppError('Prepaid offline assisted orders require canRefund or Super Admin permission.', 403, 'FORBIDDEN');
      }
    }
    const rawRefId = typeof paymentReference === 'string' ? paymentReference.trim() : '';
    const refId = isPrepaidOffline ? await validateOfflinePaymentReference(mode, rawRefId) : '';

    // 1. Find or create customer user
    let targetUser = await User.findOne({
      $or: [
        { phone: cleanPhone },
        { phone: `+91${cleanPhone}` },
        ...(customerEmail ? [{ email: customerEmail }] : []),
      ],
    });

    if (!targetUser) {
      const fallbackEmail = customerEmail || `customer-${cleanPhone}@virasatclub.local`;
      targetUser = await User.create({
        name: customerName,
        email: fallbackEmail,
        phone: cleanPhone,
        role: UserRole.CUSTOMER,
        authProvider: 'local',
      });
    }

    // 2. Validate products & variants and build order items using customer-checkout shape & PricingService
    const {
      orderItems,
      couponEligibleItems,
      allocations,
      subtotal,
      allItemsFreeDelivery,
    } = await buildAssistedOrderItems(items);

    // 3. Validate coupon or manual discount
    let discount = 0;
    let couponDetails: { id: string; code: string } | null = null;
    let orderCouponFields: Record<string, unknown> = {};

    const cleanCouponCode = typeof couponCode === 'string' ? couponCode.trim().toUpperCase() : '';
    if (cleanCouponCode) {
      const { validateAndCalculateCouponDiscount } = await import('../utils/couponEngine');
      try {
        const couponResult = await validateAndCalculateCouponDiscount(
          cleanCouponCode,
          targetUser._id.toString(),
          couponEligibleItems
        );
        discount = couponResult.discountAmount;
        couponDetails = couponResult.coupon;
      } catch (err: any) {
        throw new AppError(`Coupon error: ${err.message}`, 400);
      }

      if (couponDetails && discount > 0) {
        const couponDoc = await Coupon.findById(couponDetails.id)
          .select('influencerUserId influencerRewardType influencerRewardValue')
          .lean();
        orderCouponFields = {
          couponCode: cleanCouponCode,
          couponId: couponDetails.id,
          influencerUserId: couponDoc?.influencerUserId ?? null,
          influencerRewardType: couponDoc?.influencerRewardType ?? null,
          influencerRewardValue: couponDoc?.influencerRewardValue ?? null,
        };
      }
    } else if (manualDiscount !== undefined && manualDiscount !== null && manualDiscount !== '') {
      const parsedDisc = Math.round(Number(manualDiscount));
      if (!Number.isFinite(parsedDisc) || parsedDisc < 0 || parsedDisc >= subtotal) {
        throw new AppError('Manual discount must be >= 0 and less than subtotal.', 400);
      }
      if (parsedDisc > 0 && req.user) {
        const effective = await resolveEffectivePermissions(req.user.id, req.user.role);
        if (!effective.sensitiveActions.canChangePrices) {
          throw new AppError('Applying a manual discount requires canChangePrices permission.', 403, 'FORBIDDEN');
        }
      }
      discount = parsedDisc;
    }

    const storeSettings = await getStoreSettings();
    const shipping = freeShipping || allItemsFreeDelivery ? 0 : calculateShipping(subtotal, discount, storeSettings, { allItemsFreeDelivery });
    const total = Math.max(1, subtotal - discount + shipping);

    // Authoritative GST-inclusive calculation & Composition interstate restriction
    const { calculateOrderGst } = await import('../services/gst/gstCalculationEngine');
    const gstProducts = await Product.find({
      _id: { $in: orderItems.map((it: any) => it.productId) },
    });
    const productById = new Map(gstProducts.map((p) => [p._id.toString(), p]));
    const gstLineInputs = orderItems.map((it: any) => {
      const prod = productById.get(it.productId.toString())!;
      const rawUnit = (it.pricingSnapshot?.basePrice || 0) + (it.pricingSnapshot?.variantPrice || 0);
      const prodDisc = Math.max(0, (rawUnit - it.unitPrice) * it.quantity);
      return {
        product: prod,
        variantIdOrSku: it.variantId || it.sku,
        productId: it.productId.toString(),
        productName: it.productName,
        sku: it.sku,
        selectedSize: it.selectedSize,
        selectedColor: it.selectedColor,
        quantity: it.quantity,
        effectiveUnitPrice: it.unitPrice,
        productDiscountAmount: prodDisc,
      };
    });
    const customerGstinInput =
      typeof req.body?.customerGstin === 'string' ? req.body.customerGstin.trim() : undefined;
    const rawBillingAddress =
      req.body?.billingAddress && typeof req.body.billingAddress === 'object'
        ? req.body.billingAddress
        : req.body?.billingSameAsShipping === true
          ? shippingAddress
          : undefined;
    const resolvedBillingAddress = rawBillingAddress
      ? {
          fullName: String(rawBillingAddress.fullName || shippingAddress.fullName || '').trim(),
          phone:
            String(rawBillingAddress.phone || shippingAddress.phone || cleanPhone)
              .replace(/\D/g, '')
              .slice(-10) || cleanPhone,
          addressLine1: String(rawBillingAddress.addressLine1 || shippingAddress.addressLine1 || '').trim(),
          addressLine2: rawBillingAddress.addressLine2?.trim() || undefined,
          city: String(rawBillingAddress.city || shippingAddress.city || '').trim(),
          state: String(rawBillingAddress.state || '').trim(),
          postalCode: String(rawBillingAddress.postalCode || shippingAddress.postalCode || '').trim(),
          country: 'India',
          addressType: (rawBillingAddress.addressType as 'HOME' | 'WORK' | 'OTHER') || 'HOME',
        }
      : undefined;

    const gstResult = await calculateOrderGst(
      {
        items: gstLineInputs,
        orderDiscount: discount,
        shipping,
        shippingAddress: {
          fullName: shippingAddress.fullName.trim(),
          addressLine1: shippingAddress.addressLine1.trim(),
          addressLine2: shippingAddress.addressLine2?.trim() || undefined,
          city: shippingAddress.city.trim(),
          state: shippingAddress.state.trim(),
          postalCode: String(shippingAddress.postalCode).trim(),
          country: 'India',
        },
        ...(resolvedBillingAddress ? { billingAddress: resolvedBillingAddress } : {}),
        customerGstin: customerGstinInput,
      },
      storeSettings.gstConfig
    );
    for (let i = 0; i < orderItems.length; i++) {
      const g = gstResult.items[i];
      if (g) {
        (orderItems[i] as any).gstSnapshot = {
          hsnCode: g.hsnCode,
          uqc: g.uqc,
          productDiscount: g.productDiscount,
          allocatedOrderDiscount: g.allocatedOrderDiscount,
          supplyValue: g.supplyValue,
          taxableValue: g.taxableValue,
          gstRate: g.gstRate,
          cgstRate: g.cgstRate,
          cgstAmount: g.cgstAmount,
          sgstRate: g.sgstRate,
          sgstAmount: g.sgstAmount,
          utgstRate: g.utgstRate,
          utgstAmount: g.utgstAmount,
          igstRate: g.igstRate,
          igstAmount: g.igstAmount,
          cessAmount: g.cessAmount,
          totalGst: g.totalGst,
          taxConfigSource: g.taxConfigSource,
          taxConfigVersion: g.taxConfigVersion,
        };
      }
    }

    const orderId = new mongoose.Types.ObjectId();
    const { tokenHash, expiresAt: trackingExpiresAt } = generateTrackingToken();
    const year = new Date().getFullYear();
    const orderNumber = `SF-${year}-${Math.floor(100000 + Math.random() * 900000)}`;
    const addrPhone = String(shippingAddress.phone || cleanPhone).replace(/\D/g, '').slice(-10) || cleanPhone;
    const offlineMethod = mode.replace(/^PAID_/, '');

    await InventoryAllocationService.reserveInventoryForOrder(orderId, allocations);

    let couponReserved = false;
    if (couponDetails && discount > 0) {
      try {
        await reserveCouponForOrder({
          couponId: couponDetails.id,
          userId: targetUser._id,
          orderId,
          discountAmount: discount,
        });
        couponReserved = true;
      } catch (couponErr) {
        await InventoryAllocationService.releaseInventoryReservation(orderId, 'ASSISTED_ORDER_COUPON_FAILED').catch(() => {});
        throw couponErr;
      }
    }

    const actorDoc = await User.findById(req.user!.id).select('name email').lean();
    const actorName = actorDoc?.name || 'Admin Staff';
    const actorEmail = actorDoc?.email || undefined;

    const autoStaffNote = {
      text: notes
        ? `Assisted order placed by ${actorName}: ${String(notes).trim().slice(0, 450)}`
        : `Assisted order placed on behalf of customer by ${actorName}`,
      createdBy: { id: req.user!.id, name: actorName },
      createdAt: new Date(),
    };

    let createdOrder: any = null;
    try {
      createdOrder = await new Order({
        _id: orderId,
        trackingTokenHash: tokenHash,
        trackingTokenCreatedAt: new Date(),
        trackingTokenExpiresAt: trackingExpiresAt,
        orderNumber,
        userId: targetUser._id,
        items: orderItems,
        shippingAddress: {
          fullName: shippingAddress.fullName.trim(),
          phone: addrPhone,
          addressLine1: shippingAddress.addressLine1.trim(),
          addressLine2: shippingAddress.addressLine2?.trim() || undefined,
          city: shippingAddress.city.trim(),
          state: shippingAddress.state.trim(),
          postalCode: String(shippingAddress.postalCode).trim(),
          country: 'India',
        },
        ...(resolvedBillingAddress ? { billingAddress: resolvedBillingAddress } : {}),
        subtotal,
        discount,
        shipping,
        tax: gstResult.totals.customerTaxShown,
        total,
        customerGstin: gstResult.customerGstin,
        gstSummarySnapshot: {
          registrationMode: gstResult.registrationMode,
          documentType: gstResult.documentType,
          financialYear: gstResult.financialYear,
          isB2B: gstResult.isB2B,
          customerGstin: gstResult.customerGstin,
          supplierState: gstResult.supplierState,
          supplierStateCode: gstResult.supplierStateCode,
          placeOfSupply: gstResult.placeOfSupply,
          placeOfSupplyStateCode: gstResult.placeOfSupplyStateCode,
          isInterState: gstResult.isInterState,
          isUtgst: gstResult.isUtgst,
          mandatoryDeclaration: gstResult.mandatoryDeclaration,
          taxableValue: gstResult.totals.taxableValue,
          cgst: gstResult.totals.cgst,
          sgst: gstResult.totals.sgst,
          utgst: gstResult.totals.utgst,
          igst: gstResult.totals.igst,
          cess: gstResult.totals.cess,
          totalGst: gstResult.totals.totalGst,
          shippingTaxable: gstResult.totals.shippingTaxable,
          shippingGst: gstResult.totals.shippingGst,
          compositionLiabilityWorking: gstResult.totals.compositionLiabilityWorking,
          configVersion: gstResult.supplierSnapshot.configVersion,
          supplierSnapshot: gstResult.supplierSnapshot,
          taxDeterminationAt: new Date(),
          exceptions: gstResult.exceptions,
        },
        initialSubtotal: subtotal,
        initialDiscount: discount,
        initialShipping: shipping,
        initialTotal: total,
        freeShippingThresholdSnapshot: storeSettings.freeShippingThreshold,
        shippingFeeSnapshot: storeSettings.standardShippingFee,
        qualifiedForFreeShipping: shipping === 0,
        freeShippingReason: shipping === 0 ? (allItemsFreeDelivery ? 'ALL_ITEMS_FREE' : 'THRESHOLD') : 'NONE',
        currency: 'INR',
        status: isPrepaidOffline ? 'CONFIRMED' : 'PENDING',
        paymentStatus: isPrepaidOffline ? 'PAID' : 'PENDING',
        paymentMethod: isPrepaidOffline ? offlineMethod : 'RAZORPAY',
        placedByStaff: {
          id: new mongoose.Types.ObjectId(req.user!.id),
          name: actorName,
          ...(actorEmail ? { email: actorEmail } : {}),
        },
        idempotencyKey: `admin_${crypto.randomUUID()}`,
        ...orderCouponFields,
        staffNotes: [autoStaffNote],
      }).save();

      if (isPrepaidOffline) {
        await Payment.create({
          orderId: createdOrder._id,
          userId: targetUser._id,
          amount: total,
          currency: 'INR',
          status: 'CAPTURED',
          provider: offlineMethod,
          isOffline: true,
          manualPaymentMode: offlineMethod,
          manualReferenceId: refId,
        });
      }
    } catch (persistErr) {
      if (createdOrder?._id) {
        await Payment.deleteMany({ orderId: createdOrder._id }).catch(() => {});
        await Order.deleteOne({ _id: createdOrder._id }).catch(() => {});
      }
      if (couponReserved) {
        await releaseCouponReservation(orderId, 'ASSISTED_ORDER_SAVE_FAILED').catch(() => {});
      }
      await InventoryAllocationService.releaseInventoryReservation(orderId, 'ASSISTED_ORDER_SAVE_FAILED').catch(() => {});
      throw persistErr;
    }

    if (couponReserved && isPrepaidOffline) {
      await confirmCouponReservation(createdOrder._id).catch(() => {});
    }

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ADMIN_ORDER_CREATED_ON_BEHALF',
      entityType: 'ORDER',
      entityId: createdOrder._id,
      metadata: {
        orderNumber: createdOrder.orderNumber,
        customerId: targetUser._id,
        customerPhone: cleanPhone,
        paymentMode: mode,
        discount,
        discountPercent: subtotal > 0 ? Number(((discount / subtotal) * 100).toFixed(2)) : 0,
        total,
      },
    });

    res.status(201).json({
      success: true,
      data: createdOrder,
      message: `Order ${createdOrder.orderNumber} created successfully on behalf of ${customerName}.`,
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};

/**
 * POST /api/admin/orders/validate-coupon
 * Preview coupon discount for assisted order creation.
 */
export const adminPreviewOrderCoupon = async (req: AuthRequest, res: Response) => {
  try {
    const { couponCode, items, customerPhone } = req.body || {};
    const code = typeof couponCode === 'string' ? couponCode.trim().toUpperCase() : '';
    if (!code) throw new AppError('Coupon code is required.', 400);
    if (!Array.isArray(items) || items.length === 0) {
      throw new AppError('Add at least one item before applying a coupon.', 400);
    }

    const cleanPhone = typeof customerPhone === 'string' ? customerPhone.replace(/\D/g, '').slice(-10) : '';
    const existingUser = cleanPhone
      ? await User.findOne({ $or: [{ phone: cleanPhone }, { phone: `+91${cleanPhone}` }] }).select('_id').lean()
      : null;

    const { couponEligibleItems } = await buildAssistedOrderItems(items);

    const { validateAndCalculateCouponDiscount } = await import('../utils/couponEngine');
    const result = await validateAndCalculateCouponDiscount(
      code,
      existingUser?._id?.toString() || req.user!.id,
      couponEligibleItems
    );

    res.status(200).json({
      success: true,
      data: {
        couponCode: code,
        discountAmount: result.discountAmount,
      },
    });
  } catch (error: any) {
    handleControllerError(res, error);
  }
};
