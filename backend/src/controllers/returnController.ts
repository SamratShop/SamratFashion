import { Request, Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Order } from '../models/Order';
import { Product } from '../models/Product';
import { Invoice } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { Refund } from '../models/Refund';
import { ReturnRequest, IReturnRequest } from '../models/ReturnRequest';
import { ReverseShipment } from '../models/ReverseShipment';
import { Shipment } from '../models/Shipment';
import { AuditLog } from '../models/AuditLog';
import { AppError } from '../utils/AppError';
import { catchAsync } from '../utils/catchAsync';
import { createInternalRefund } from '../services/payment/refundService';
import { InventoryAllocationService } from '../services/inventory/inventoryAllocationService';
import { isTransactionSupported } from '../services/coupon/couponReservationService';
import { nimbusPostLogisticsProvider } from '../services/logistics/NimbusPostLogisticsProvider';
import { serializeCustomerReturn, serializeCustomerReturns } from '../utils/returnSerializer';
import { getReturnWindowDays as getRETURN_WINDOW_DAYS } from '../utils/returnWindow';

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

export const getExchangeOptions = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const order = await Order.findOne({ _id: orderId, userId: req.user!.id }).lean();
  if (!order) throw new AppError('Order not found', 404);

  if (order.status !== 'DELIVERED') {
    throw new AppError('Only DELIVERED orders are eligible for exchange', 400);
  }

  const productIds = Array.from(new Set(order.items.map((it) => it.productId.toString())));
  const products = await Product.find({ _id: { $in: productIds } })
    .select('name variants')
    .lean();

  const productMap = new Map<string, any>();
  for (const p of products) {
    productMap.set(p._id.toString(), p);
  }

  const optionsByProduct: Record<
    string,
    Array<{
      _id: string;
      size: string;
      color: string;
      sku: string;
      stock: number;
      additionalPrice: number;
      isAvailable: boolean;
    }>
  > = {};

  for (const pid of productIds) {
    const prod = productMap.get(pid);
    optionsByProduct[pid] = (prod?.variants || []).map((v: any) => ({
      _id: v._id.toString(),
      size: v.size || '',
      color: v.color || '',
      sku: v.sku || '',
      stock: Number(v.stock || 0),
      additionalPrice: Number(v.additionalPrice || 0),
      isAvailable: v.isAvailable !== false,
    }));
  }

  res.status(200).json({ success: true, data: optionsByProduct });
});

export const createReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;
  const { items, customerNote, requestType: rawRequestType } = req.body;
  const requestType: 'RETURN' | 'EXCHANGE' = rawRequestType === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN';
  if (rawRequestType !== undefined && rawRequestType !== 'RETURN' && rawRequestType !== 'EXCHANGE') {
    throw new AppError('Invalid requestType. Must be RETURN or EXCHANGE.', 400);
  }

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const order = await Order.findOne({ _id: orderId, userId: req.user!.id });
  if (!order) throw new AppError('Order not found', 404);

  if (order.status !== 'DELIVERED') {
    throw new AppError('Only DELIVERED orders can be returned', 400);
  }

  // Check return window (N-L20: fail-closed if no delivery timestamp exists)
  const shipment = await mongoose.model('Shipment').findOne({ orderId: order._id });
  const deliveredAt = shipment?.deliveredAt || order.deliveredAt;
  if (!deliveredAt) {
    throw new AppError('Order delivery timestamp is missing; cannot verify return eligibility.', 400);
  }
  const daysSinceDelivery = (Date.now() - deliveredAt.getTime()) / (1000 * 60 * 60 * 24);
  if (daysSinceDelivery > getRETURN_WINDOW_DAYS()) {
    throw new AppError(`Return window of ${getRETURN_WINDOW_DAYS()} days has expired`, 400);
  }

  const returnLockToken = new mongoose.Types.ObjectId().toString();
  const returnLockExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
  const lockedOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      userId: req.user!.id,
      status: 'DELIVERED',
      $or: [
        { returnRequestLockExpiresAt: { $exists: false } },
        { returnRequestLockExpiresAt: { $lte: new Date() } },
      ],
    },
    {
      $set: {
        returnRequestLockToken: returnLockToken,
        returnRequestLockExpiresAt: returnLockExpiresAt,
      },
    },
    { returnDocument: 'after' }
  );
  if (!lockedOrder) {
    throw new AppError('A return request for this order is already being submitted. Please retry shortly.', 409);
  }

  try {
    const existingReturns = await ReturnRequest.find({
      orderId: order._id,
      status: { $nin: ['CANCELLED', 'REJECTED', 'REJECTED_AFTER_INSPECTION'] }
    });

    const returnedQuantities: Record<string, number> = {};
    for (const r of existingReturns) {
      for (const item of r.items) {
        const key = item.variantId.toString();
        returnedQuantities[key] = (returnedQuantities[key] || 0) + item.quantity;
      }
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new AppError('Return items must be provided', 400);
    }

    const processedItems = [];
    const productCache = new Map<string, any>();
    for (const item of items) {
      const { variantId, quantity, reason, exchangeVariantId } = item;
      if (!variantId || !Number.isInteger(quantity) || quantity <= 0 || !reason) {
        throw new AppError('Each return item must include variantId, quantity, and reason', 400);
      }
      const orderItems = order.items.filter(oi => oi.variantId.toString() === variantId.toString());
      if (orderItems.length === 0) {
        throw new AppError(`Variant ${variantId} was not part of this order`, 400);
      }
      const orderItem = orderItems[0];
      const purchasedQuantity = orderItems.reduce((total, oi) => total + oi.quantity, 0);
      const cancelledQuantity = orderItems.reduce((total, oi) => total + (oi.cancelledQuantity || 0), 0);
      const netPurchasedQuantity = Math.max(0, purchasedQuantity - cancelledQuantity);

      const isCustomItem = orderItems.some(item =>
        !!item.customDesignId || !!item.customizationSnapshot?.previewImage
      );
      if (isCustomItem) {
        const validCustomReasons = ['DAMAGED', 'WRONG_PRODUCT'];
        if (!validCustomReasons.includes(reason)) {
          throw new AppError('Custom-printed items are non-returnable except for damaged or incorrect products.', 400);
        }
      }

      const previouslyReturned = returnedQuantities[variantId.toString()] || 0;
      const returnableQuantity = Math.max(0, netPurchasedQuantity - previouslyReturned);

      if (quantity > returnableQuantity) {
        throw new AppError(`Cannot return ${quantity} of variant ${variantId}. Only ${returnableQuantity} remaining available.`, 400);
      }

      let exchangeFields: Record<string, unknown> = {};
      if (requestType === 'EXCHANGE') {
        if (!exchangeVariantId || !mongoose.Types.ObjectId.isValid(String(exchangeVariantId))) {
          throw new AppError('Please select a replacement size/color variant for each exchange item.', 400);
        }
        const pidStr = orderItem.productId.toString();
        let product = productCache.get(pidStr);
        if (!product) {
          product = await Product.findById(orderItem.productId).lean();
          productCache.set(pidStr, product);
        }
        if (!product) {
          throw new AppError('Product is no longer available for exchange.', 400);
        }
        const targetVariant = (product.variants || []).find(
          (v: any) => v._id?.toString() === String(exchangeVariantId)
        );
        if (!targetVariant) {
          throw new AppError('Selected replacement variant does not belong to this product.', 400);
        }
        if (targetVariant.isAvailable === false || Number(targetVariant.stock || 0) < quantity) {
          throw new AppError(
            `Replacement variant (${targetVariant.color || ''} / ${targetVariant.size || ''}) does not have enough stock (${targetVariant.stock || 0} available).`,
            409
          );
        }
        const origVariant = (product.variants || []).find(
          (v: any) => v._id?.toString() === variantId.toString()
        );
        const origAdditional = Number(origVariant?.additionalPrice || 0);
        const targetAdditional = Number(targetVariant.additionalPrice || 0);
        if (origAdditional !== targetAdditional) {
          throw new AppError(
            'Selected replacement variant has a different price. Please submit a Return & Refund and place a new order.',
            400
          );
        }
        exchangeFields = {
          exchangeVariantId: targetVariant._id,
          exchangeSize: targetVariant.size || orderItem.selectedSize,
          exchangeColor: targetVariant.color || orderItem.selectedColor,
          exchangeSku: targetVariant.sku || orderItem.sku,
        };
      }

      returnedQuantities[variantId.toString()] = previouslyReturned + quantity;
      processedItems.push({
        orderItemId: orderItem._id,
        productId: orderItem.productId,
        variantId,
        quantity,
        reason,
        ...exchangeFields,
      });
    }

    const returnRequest = await ReturnRequest.create({
      orderId: order._id,
      userId: order.userId,
      requestType,
      items: processedItems,
      customerNote,
      pickupAddress: order.shippingAddress ? {
        fullName: order.shippingAddress.fullName || '',
        phone: order.shippingAddress.phone || '',
        alternatePhone: order.shippingAddress.alternatePhone || '',
        addressLine1: order.shippingAddress.addressLine1 || '',
        addressLine2: order.shippingAddress.addressLine2 || '',
        city: order.shippingAddress.city || '',
        state: order.shippingAddress.state || '',
        postalCode: order.shippingAddress.postalCode || '',
        country: order.shippingAddress.country || 'India',
      } : undefined,
      status: 'REQUESTED'
    });

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: requestType === 'EXCHANGE' ? 'EXCHANGE_REQUESTED' : 'RETURN_REQUESTED',
      entityType: 'ORDER',
      entityId: order._id,
      metadata: { returnId: returnRequest._id, requestType, items: processedItems }
    });

    res.status(201).json({ success: true, data: serializeCustomerReturn(returnRequest) });
  } finally {
    await Order.updateOne(
      { _id: order._id, returnRequestLockToken: returnLockToken },
      { $unset: { returnRequestLockToken: 1, returnRequestLockExpiresAt: 1 } }
    );
  }
});

export const getCustomerReturns = catchAsync(async (req: AuthRequest, res: Response) => {
  const returns = await ReturnRequest.find({ userId: req.user!.id }).sort({ createdAt: -1 });
  res.status(200).json({ success: true, data: serializeCustomerReturns(returns) });
});

export const getOrderReturns = catchAsync(async (req: AuthRequest, res: Response) => {
  const returns = await ReturnRequest.find({ orderId: req.params.id, userId: req.user!.id }).sort({ createdAt: -1 });
  res.status(200).json({ success: true, data: serializeCustomerReturns(returns) });
});

export const getReturnById = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findOne({ _id: req.params.returnId, userId: req.user!.id });
  if (!returnRequest) throw new AppError('Return request not found', 404);
  res.status(200).json({ success: true, data: serializeCustomerReturn(returnRequest) });
});

export const cancelReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findOne({ _id: req.params.returnId, userId: req.user!.id });
  if (!returnRequest) throw new AppError('Return request not found', 404);

  if (returnRequest.status !== 'REQUESTED') {
    throw new AppError('Only REQUESTED returns can be cancelled by the customer', 400);
  }

  returnRequest.status = 'CANCELLED';
  returnRequest.cancelledAt = new Date();
  await returnRequest.save();

  res.status(200).json({ success: true, data: serializeCustomerReturn(returnRequest) });
});

// ADMIN APIs

async function enrichAdminReturns(returns: any[]) {
  if (returns.length === 0) return [];
  const returnIds = returns.map((r) => r._id).filter(Boolean);
  const refundIds = returns.map((r) => r.refundId).filter(Boolean);
  const returnOrderIds = Array.from(
    new Set(
      returns
        .map((r) => {
          const o: any = r.orderId;
          return o && typeof o === 'object' ? String(o._id) : String(o || '');
        })
        .filter(Boolean)
    )
  );

  const refundOrClauses: any[] = [];
  if (returnIds.length > 0) refundOrClauses.push({ returnId: { $in: returnIds } });
  if (refundIds.length > 0) refundOrClauses.push({ _id: { $in: refundIds } });
  if (returnOrderIds.length > 0) refundOrClauses.push({ orderId: { $in: returnOrderIds } });

  const [returnCreditNotes, relatedRefunds, relatedOrders] = await Promise.all([
    returnOrderIds.length > 0
      ? CreditNote.find({ orderId: { $in: returnOrderIds }, status: { $ne: 'VOID' } })
          .select('creditNoteNumber orderId refundId operationId totalRefundAmount gstAdjustmentEligible')
          .lean()
      : Promise.resolve([]),
    refundOrClauses.length > 0
      ? Refund.find({ $or: refundOrClauses })
          .select('orderId returnId amount status refundMode manualPaymentMode manualReferenceId razorpayRefundId createdAt')
          .sort({ createdAt: -1 })
          .lean()
      : Promise.resolve([]),
    returnOrderIds.length > 0
      ? Order.find({ _id: { $in: returnOrderIds } })
          .select('orderNumber items')
          .lean()
      : Promise.resolve([]),
  ]);

  const orderById = new Map<string, any>();
  const productIds = new Set<string>();
  for (const ord of relatedOrders as any[]) {
    orderById.set(String(ord._id), ord);
    for (const it of ord.items || []) {
      if (it.productId) productIds.add(String(it.productId));
    }
  }
  for (const ret of returns) {
    for (const it of (ret as any).items || []) {
      if (it.productId) productIds.add(String(it.productId));
    }
  }
  const relatedProducts =
    productIds.size > 0
      ? await Product.find({ _id: { $in: Array.from(productIds) } })
          .select('name variants._id variants.sku variants.size variants.color')
          .lean()
      : [];
  const productById = new Map<string, any>();
  for (const prod of relatedProducts as any[]) {
    productById.set(String(prod._id), prod);
  }

  const STATUS_RANK: Record<string, number> = { PROCESSED: 4, PROCESSING: 3, PENDING: 2, UNKNOWN: 1, FAILED: 0 };

  return returns.map((ret) => {
    const obj = typeof ret.toObject === 'function' ? (ret.toObject() as any) : { ...ret };
    const retIdStr = String(obj._id);
    const popOrder = obj.orderId && typeof obj.orderId === 'object' ? obj.orderId : null;
    const oidStr = popOrder ? String(popOrder._id) : String(obj.orderId || '');
    const expectedOpId = `RETURN-${retIdStr}`;

    const matchedCn =
      (returnCreditNotes as any[]).find((cn) => cn.operationId === expectedOpId) ||
      (obj.refundId &&
        (returnCreditNotes as any[]).find((cn) => cn.refundId && String(cn.refundId) === String(obj.refundId))) ||
      (obj.refundStatus === 'PROCESSED'
        ? (returnCreditNotes as any[]).find(
            (cn) =>
              String(cn.orderId) === oidStr &&
              (!cn.operationId || !String(cn.operationId).startsWith('RETURN-'))
          )
        : undefined);

    const claimedRefundIds = new Set(
      returns.map((r) => (r.refundId ? String(r.refundId) : '')).filter(Boolean)
    );
    const directRefunds = (relatedRefunds as any[]).filter(
      (r) =>
        (r.returnId && String(r.returnId) === retIdStr) ||
        (obj.refundId && String(r._id) === String(obj.refundId))
    );
    const allowOrderFallback =
      obj.refundStatus === 'PROCESSED' || obj.status === 'COMPLETED';
    const fallbackOrderRefunds =
      directRefunds.length === 0 && allowOrderFallback && oidStr
        ? (relatedRefunds as any[]).filter(
            (r) =>
              String(r.orderId) === oidStr &&
              !r.returnId &&
              !claimedRefundIds.has(String(r._id)) &&
              r.status === 'PROCESSED'
          )
        : [];
    const candidateRefunds = directRefunds.length > 0 ? directRefunds : fallbackOrderRefunds;
    const matchedRefund = candidateRefunds.sort(
      (a, b) => (STATUS_RANK[b.status] ?? -1) - (STATUS_RANK[a.status] ?? -1)
    )[0];

    const effectiveRefundStatus = matchedRefund?.status || obj.refundStatus || 'PENDING';
    const rawCalcAmt = Number(obj.calculatedRefundAmount ?? 0);
    const rawCnAmt = Number(matchedCn?.totalRefundAmount ?? 0);
    const effectiveRefundAmount =
      matchedRefund && typeof matchedRefund.amount === 'number' && matchedRefund.amount > 0
        ? matchedRefund.amount
        : rawCalcAmt > 0
          ? rawCalcAmt
          : rawCnAmt > 0
            ? rawCnAmt
            : null;

    const effectiveStatus =
      effectiveRefundStatus === 'PROCESSED' &&
      !['REJECTED', 'REJECTED_AFTER_INSPECTION', 'CANCELLED'].includes(obj.status)
        ? 'COMPLETED'
        : obj.status;

    const linkedOrder = oidStr ? orderById.get(oidStr) : undefined;
    const enrichedItems = Array.isArray(obj.items)
      ? obj.items.map((item: any) => {
          const vidStr = item.variantId ? String(item.variantId) : '';
          const pidStr = item.productId ? String(item.productId) : '';
          const orderItem = (linkedOrder?.items || []).find(
            (oi: any) =>
              (vidStr && String(oi.variantId) === vidStr) ||
              (pidStr && String(oi.productId) === pidStr)
          );
          const prod =
            (pidStr ? productById.get(pidStr) : undefined) ||
            (orderItem?.productId ? productById.get(String(orderItem.productId)) : undefined);
          const prodVariant = (prod?.variants || []).find(
            (v: any) => vidStr && String(v._id) === vidStr
          );
          return {
            ...item,
            productName: item.productName || orderItem?.productName || prod?.name || undefined,
            selectedColor: item.selectedColor || orderItem?.selectedColor || prodVariant?.color || undefined,
            selectedSize: item.selectedSize || orderItem?.selectedSize || prodVariant?.size || undefined,
            sku: item.sku || orderItem?.sku || prodVariant?.sku || undefined,
            productImage: item.productImage || orderItem?.productImage || undefined,
          };
        })
      : obj.items;

    return {
      ...obj,
      items: enrichedItems,
      effectiveStatus,
      orderId: oidStr,
      orderNumber: popOrder?.orderNumber || linkedOrder?.orderNumber || obj.orderNumber || undefined,
      refundStatus: effectiveRefundStatus,
      refundAmount: effectiveRefundAmount,
      refundProvider: matchedRefund?.manualPaymentMode || matchedRefund?.refundMode || undefined,
      creditNoteNumber: matchedCn?.creditNoteNumber || undefined,
      creditNoteId: matchedCn?._id ? String(matchedCn._id) : undefined,
      createdAt: obj.createdAt || obj.requestedAt || undefined,
    };
  });
}

async function computeAdminReturnCounts(): Promise<{
  total: number;
  pending: number;
  approved: number;
  completed: number;
  rejected: number;
  refundedAmount: number;
}> {
  const agg = await ReturnRequest.aggregate([
    {
      $lookup: {
        from: Refund.collection.name,
        let: { retId: '$_id', refId: '$refundId', oid: '$orderId' },
        pipeline: [
          {
            $match: {
              $expr: {
                $or: [
                  { $eq: ['$returnId', '$$retId'] },
                  { $and: [{ $ne: ['$$refId', null] }, { $eq: ['$_id', '$$refId'] }] },
                  {
                    $and: [
                      { $eq: ['$orderId', '$$oid'] },
                      { $eq: [{ $ifNull: ['$returnId', null] }, null] },
                      { $eq: ['$status', 'PROCESSED'] },
                    ],
                  },
                ],
              },
            },
          },
          {
            $addFields: {
              isDirect: {
                $or: [
                  { $eq: ['$returnId', '$$retId'] },
                  { $and: [{ $ne: ['$$refId', null] }, { $eq: ['$_id', '$$refId'] }] },
                ],
              },
              statusRank: {
                $switch: {
                  branches: [
                    { case: { $eq: ['$status', 'PROCESSED'] }, then: 4 },
                    { case: { $eq: ['$status', 'PROCESSING'] }, then: 3 },
                    { case: { $eq: ['$status', 'PENDING'] }, then: 2 },
                    { case: { $eq: ['$status', 'UNKNOWN'] }, then: 1 },
                    { case: { $eq: ['$status', 'FAILED'] }, then: 0 },
                  ],
                  default: -1,
                },
              },
            },
          },
          { $sort: { statusRank: -1, createdAt: -1 } },
          { $project: { amount: 1, status: 1, isDirect: 1 } },
        ],
        as: '_allRefunds',
      },
    },
    {
      $lookup: {
        from: ReturnRequest.collection.name,
        let: { oid: '$orderId' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$orderId', '$$oid'] },
                  { $ne: [{ $ifNull: ['$refundId', null] }, null] },
                ],
              },
            },
          },
          { $project: { refundId: 1 } },
        ],
        as: '_siblingReturns',
      },
    },
    {
      $addFields: {
        _claimedRefundIds: {
          $map: { input: '$_siblingReturns', as: 's', in: '$$s.refundId' },
        },
        _directRefunds: {
          $filter: { input: '$_allRefunds', as: 'r', cond: '$$r.isDirect' },
        },
        _allowFallback: {
          $or: [
            { $eq: ['$refundStatus', 'PROCESSED'] },
            { $eq: ['$status', 'COMPLETED'] },
          ],
        },
      },
    },
    {
      $addFields: {
        _fallbackRefunds: {
          $cond: [
            { $and: [{ $eq: [{ $size: '$_directRefunds' }, 0] }, '$_allowFallback'] },
            {
              $filter: {
                input: '$_allRefunds',
                as: 'r',
                cond: {
                  $and: [
                    { $not: '$$r.isDirect' },
                    { $not: { $in: ['$$r._id', '$_claimedRefundIds'] } },
                  ],
                },
              },
            },
            [],
          ],
        },
      },
    },
    {
      $addFields: {
        _matchedRefund: {
          $ifNull: [
            { $arrayElemAt: ['$_directRefunds', 0] },
            { $arrayElemAt: ['$_fallbackRefunds', 0] },
          ],
        },
      },
    },
    {
      $lookup: {
        from: CreditNote.collection.name,
        let: {
          oid: '$orderId',
          expectedOpId: { $concat: ['RETURN-', { $toString: '$_id' }] },
          refId: '$refundId',
          retRefStatus: '$refundStatus',
        },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ['$orderId', '$$oid'] },
              status: { $ne: 'VOID' },
            },
          },
          {
            $addFields: {
              cnPriority: {
                $cond: [
                  { $eq: ['$operationId', '$$expectedOpId'] },
                  3,
                  {
                    $cond: [
                      { $and: [{ $ne: ['$$refId', null] }, { $eq: ['$refundId', '$$refId'] }] },
                      2,
                      {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$$retRefStatus', 'PROCESSED'] },
                              {
                                $not: {
                                  $regexMatch: {
                                    input: { $ifNull: ['$operationId', ''] },
                                    regex: '^RETURN-',
                                  },
                                },
                              },
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          },
          { $match: { cnPriority: { $gt: 0 } } },
          { $sort: { cnPriority: -1 } },
          { $limit: 1 },
          { $project: { totalRefundAmount: 1 } },
        ],
        as: '_matchedCn',
      },
    },
    {
      $addFields: {
        _effectiveRefundStatus: {
          $ifNull: ['$_matchedRefund.status', { $ifNull: ['$refundStatus', 'PENDING'] }],
        },
        _effectiveRefundAmount: {
          $let: {
            vars: {
              refAmt: { $ifNull: ['$_matchedRefund.amount', 0] },
              calcAmt: { $ifNull: ['$calculatedRefundAmount', 0] },
              cnAmt: { $ifNull: [{ $arrayElemAt: ['$_matchedCn.totalRefundAmount', 0] }, 0] },
            },
            in: {
              $cond: [
                { $gt: ['$$refAmt', 0] },
                '$$refAmt',
                {
                  $cond: [
                    { $gt: ['$$calcAmt', 0] },
                    '$$calcAmt',
                    { $cond: [{ $gt: ['$$cnAmt', 0] }, '$$cnAmt', 0] },
                  ],
                },
              ],
            },
          },
        },
      },
    },
    {
      $addFields: {
        _isRefundProcessed: { $eq: ['$_effectiveRefundStatus', 'PROCESSED'] },
        _isCompleted: {
          $or: [
            { $eq: ['$status', 'COMPLETED'] },
            {
              $and: [
                { $eq: ['$_effectiveRefundStatus', 'PROCESSED'] },
                { $not: { $in: ['$status', ['REJECTED', 'REJECTED_AFTER_INSPECTION', 'CANCELLED']] } },
              ],
            },
          ],
        },
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        completed: { $sum: { $cond: ['$_isCompleted', 1, 0] } },
        pending: {
          $sum: {
            $cond: [
              { $and: [{ $not: '$_isCompleted' }, { $in: ['$status', ['REQUESTED', 'INSPECTING']] }] },
              1,
              0,
            ],
          },
        },
        approved: {
          $sum: {
            $cond: [
              { $and: [{ $not: '$_isCompleted' }, { $in: ['$status', ['APPROVED', 'RECEIVED', 'ACCEPTED']] }] },
              1,
              0,
            ],
          },
        },
        rejected: {
          $sum: {
            $cond: [
              { $and: [{ $not: '$_isCompleted' }, { $in: ['$status', ['REJECTED', 'REJECTED_AFTER_INSPECTION']] }] },
              1,
              0,
            ],
          },
        },
        refundedAmount: {
          $sum: {
            $cond: [
              { $and: ['$_isRefundProcessed', { $gt: ['$_effectiveRefundAmount', 0] }] },
              '$_effectiveRefundAmount',
              0,
            ],
          },
        },
      },
    },
  ]);

  const row = agg[0];
  return {
    total: row?.total || 0,
    pending: row?.pending || 0,
    approved: row?.approved || 0,
    completed: row?.completed || 0,
    rejected: row?.rejected || 0,
    refundedAmount: Math.round((row?.refundedAmount || 0) * 100) / 100,
  };
}

export const getAdminReturns = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
  const skip = (page - 1) * limit;

  const filter: Record<string, unknown> = {};
  const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
  if (rawStatus) {
    filter.status = rawStatus;
  }
  const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  if (rawSearch) {
    const safeRegex = new RegExp(rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const matchingUsers = await mongoose.model('User').find({ $or: [{ name: safeRegex }, { email: safeRegex }] })
      .select('_id')
      .limit(100)
      .lean();
    const userIds = matchingUsers.map((u: any) => u._id);
    const matchingOrders = await Order.find({ orderNumber: safeRegex })
      .select('_id')
      .limit(100)
      .lean();
    const orderIds = matchingOrders.map((o) => o._id);
    const orClauses: any[] = [];
    if (mongoose.Types.ObjectId.isValid(rawSearch)) {
      orClauses.push({ _id: new mongoose.Types.ObjectId(rawSearch) });
      orClauses.push({ orderId: new mongoose.Types.ObjectId(rawSearch) });
    }
    if (userIds.length > 0) orClauses.push({ userId: { $in: userIds } });
    if (orderIds.length > 0) orClauses.push({ orderId: { $in: orderIds } });
    if (orClauses.length > 0) {
      filter.$or = orClauses;
    } else {
      filter._id = new mongoose.Types.ObjectId('000000000000000000000000');
    }
  }

  const [returns, total, counts] = await Promise.all([
    ReturnRequest.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'name email')
      .populate('orderId', 'orderNumber'),
    ReturnRequest.countDocuments(filter),
    computeAdminReturnCounts(),
  ]);

  const serializedReturns = await enrichAdminReturns(returns);

  res.status(200).json({
    success: true,
    data: serializedReturns,
    pagination: {
      page,
      limit,
      total,
      pages: Math.max(1, Math.ceil(total / limit)),
    },
    counts,
  });
});

export const getAdminReturnById = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id)
    .populate('userId', 'name email')
    .populate('orderId', 'orderNumber');
  if (!returnRequest) throw new AppError('Return request not found', 404);
  const [enriched] = await enrichAdminReturns([returnRequest]);
  res.status(200).json({ success: true, data: enriched });
});

export const approveReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);
  
  if (returnRequest.status !== 'REQUESTED') {
    throw new AppError(`Cannot approve return in ${returnRequest.status} state`, 400);
  }

  returnRequest.status = 'APPROVED';
  returnRequest.approvedAt = new Date();
  returnRequest.reviewedBy = req.user!.id as any;
  if (req.body.adminNote) returnRequest.adminNote = req.body.adminNote;
  if (req.body.pickupAddress) returnRequest.pickupAddress = req.body.pickupAddress;
  if (req.body.packageDetails) returnRequest.packageDetails = req.body.packageDetails;
  
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_APPROVED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: { status: 'APPROVED' }
  });

  res.status(200).json({ success: true, data: returnRequest });
});

export const rejectReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);
  
  if (returnRequest.status !== 'REQUESTED') {
    throw new AppError(`Cannot reject return in ${returnRequest.status} state`, 400);
  }

  returnRequest.status = 'REJECTED';
  returnRequest.rejectedAt = new Date();
  returnRequest.reviewedBy = req.user!.id as any;
  if (req.body.adminNote) returnRequest.adminNote = req.body.adminNote;
  
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_REJECTED',
    entityType: 'RETURN',
    entityId: returnRequest._id
  });

  res.status(200).json({ success: true, data: returnRequest });
});

export const receiveReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);
  
  if (!['APPROVED'].includes(returnRequest.status)) {
    throw new AppError(`Cannot mark as received in ${returnRequest.status} state. Approve the return first.`, 400);
  }

  returnRequest.status = 'RECEIVED';
  returnRequest.receivedAt = new Date();
  
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_RECEIVED',
    entityType: 'RETURN',
    entityId: returnRequest._id
  });

  res.status(200).json({ success: true, data: returnRequest });
});

export const inspectReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);
  
  if (!['RECEIVED'].includes(returnRequest.status)) {
    throw new AppError(`Cannot inspect return in ${returnRequest.status} state`, 400);
  }

  returnRequest.status = 'INSPECTING';
  
  await returnRequest.save();

  res.status(200).json({ success: true, data: returnRequest });
});

export const acceptReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);
  
  const isInspecting = returnRequest.status === 'INSPECTING';
  const isRetryableFailedRefund = returnRequest.status === 'ACCEPTED' && (returnRequest.refundStatus === 'FAILED' || !returnRequest.refundStatus);
  if (!isInspecting && !isRetryableFailedRefund) {
    if (returnRequest.status === 'ACCEPTED') {
      if (returnRequest.refundStatus === 'PROCESSED') {
        throw new AppError('Return request has already been accepted and refunded.', 400);
      }
      if (returnRequest.refundStatus === 'UNKNOWN') {
        throw new AppError('Previous refund attempt is in an UNKNOWN state and requires reconciliation before retrying.', 409);
      }
      if (returnRequest.refundStatus === 'PROCESSING' || returnRequest.refundStatus === 'PENDING') {
        throw new AppError('Refund is already in progress for this return.', 409);
      }
    }
    throw new AppError(`Cannot accept return in ${returnRequest.status} state`, 400);
  }

  const order = await Order.findById(returnRequest.orderId);
  if (!order) throw new AppError('Associated order not found', 404);

  const isExchange = returnRequest.requestType === 'EXCHANGE';
  if (isExchange && returnRequest.exchangeOrderId) {
    return res.status(200).json({ success: true, data: returnRequest });
  }

  // Re-verify returnable cap at accept time (a partial cancel may have landed between create and accept)
  const otherActiveReturns = await ReturnRequest.find({
    _id: { $ne: returnRequest._id },
    orderId: order._id,
    status: { $nin: ['CANCELLED', 'REJECTED', 'REJECTED_AFTER_INSPECTION'] },
  });
  const otherReturnedByVariant: Record<string, number> = {};
  for (const r of otherActiveReturns) {
    for (const rItem of r.items) {
      const k = rItem.variantId.toString();
      otherReturnedByVariant[k] = (otherReturnedByVariant[k] || 0) + rItem.quantity;
    }
  }
  const requestedByVariant: Record<string, number> = {};
  for (const rItem of returnRequest.items) {
    const k = rItem.variantId.toString();
    requestedByVariant[k] = (requestedByVariant[k] || 0) + rItem.quantity;
  }
  for (const [vId, reqQty] of Object.entries(requestedByVariant)) {
    const matchingOrderItems = order.items.filter((oi) => oi.variantId.toString() === vId);
    const purchasedQty = matchingOrderItems.reduce((s, oi) => s + oi.quantity, 0);
    const cancelledQty = matchingOrderItems.reduce((s, oi) => s + (oi.cancelledQuantity || 0), 0);
    const prevReturned = otherReturnedByVariant[vId] || 0;
    const cap = Math.max(0, purchasedQty - cancelledQty - prevReturned);
    if (reqQty > cap) {
      throw new AppError(
        `Cannot accept return of ${reqQty} unit(s) for variant ${vId}. Only ${cap} uncancelled/unreturned unit(s) remain.`,
        400
      );
    }
  }

  let calculatedRefund = 0;
  let totalReturnSubtotalPaise = 0;
  let totalReturnDiscountPaise = 0;
  const returnLinePlans: Array<{
    invoiceLineId?: string;
    productId: mongoose.Types.ObjectId;
    productName: string;
    productImage?: string;
    sku?: string;
    selectedSize: string;
    selectedColor: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    refundAmount: number;
  }> = [];
  const replacementOrderItems: any[] = [];
  const replacementAllocations: Array<{
    productId: mongoose.Types.ObjectId;
    variantId: mongoose.Types.ObjectId;
    sku?: string;
    size?: string;
    color?: string;
    totalQuantity: number;
  }> = [];

  if (isExchange) {
    const productIds = Array.from(new Set(returnRequest.items.map((it) => it.productId.toString())));
    const products = await Product.find({ _id: { $in: productIds } }).lean();
    const productMap = new Map<string, any>();
    for (const p of products) {
      productMap.set(p._id.toString(), p);
    }

    const allocMap = new Map<string, {
      productId: mongoose.Types.ObjectId;
      variantId: mongoose.Types.ObjectId;
      sku?: string;
      size?: string;
      color?: string;
      totalQuantity: number;
    }>();

    for (const item of returnRequest.items) {
      const orderItem =
        order.items.find(oi => (item as any).orderItemId && oi._id?.toString() === (item as any).orderItemId.toString()) ||
        order.items.find(oi => oi.variantId.toString() === item.variantId.toString());
      const product = productMap.get(item.productId.toString());
      const targetVariantId = item.exchangeVariantId || item.variantId;
      const targetVariant = product?.variants?.find((v: any) => v._id?.toString() === targetVariantId.toString());

      if (!product || !targetVariant || targetVariant.isAvailable === false) {
        throw new AppError('Replacement variant is no longer available.', 409);
      }

      const key = `${product._id.toString()}:${targetVariant._id.toString()}`;
      const existingAlloc = allocMap.get(key);
      if (existingAlloc) {
        existingAlloc.totalQuantity += item.quantity;
      } else {
        allocMap.set(key, {
          productId: product._id as mongoose.Types.ObjectId,
          variantId: targetVariant._id as mongoose.Types.ObjectId,
          sku: targetVariant.sku,
          size: targetVariant.size || item.exchangeSize,
          color: targetVariant.color || item.exchangeColor,
          totalQuantity: item.quantity,
        });
      }

      replacementOrderItems.push({
        productId: item.productId,
        variantId: targetVariant._id,
        productName: orderItem?.productName || product.name,
        productImage: orderItem?.productImage || targetVariant.images?.[0] || product.images?.[0] || '/placeholder.png',
        sku: targetVariant.sku || item.exchangeSku || orderItem?.sku,
        selectedSize: targetVariant.size || item.exchangeSize || orderItem?.selectedSize || '',
        selectedColor: targetVariant.color || item.exchangeColor || orderItem?.selectedColor || '',
        quantity: item.quantity,
        unitPrice: 0,
        lineTotal: 0,
      });
    }

    replacementAllocations.push(...allocMap.values());
    await InventoryAllocationService.validateAvailability(replacementAllocations);
  } else {
    // Proportional refund computed using invariant initial subtotal and discount,
    // matching cancelOrderItemsWithRefund with exact integer paise math and remainder-paise assignment.
    // This prevents under-refunding or skewing refunds after partial cancellations.
    const initialSubtotal = order.initialSubtotal !== undefined && order.initialSubtotal > 0
      ? order.initialSubtotal
      : order.items.reduce((s, it) => s + (it.lineTotal || 0), 0);
    const initialDiscount = order.initialDiscount !== undefined
      ? order.initialDiscount
      : (order.discount || 0);
    const initialLoyaltyPoints = order.initialLoyaltyPointsUsed !== undefined
      ? order.initialLoyaltyPointsUsed
      : (order.loyaltyPointsUsed || 0);

    const initialSubtotalPaise = Math.round(initialSubtotal * 100);
    const initialDiscountPaise = Math.round(initialDiscount * 100);
    const initialLoyaltyPaise = Math.round(initialLoyaltyPoints * 100);

    let totalReturnRefundPaise = 0;
    for (const item of returnRequest.items) {
      // N-L22: Match by orderItemId if present, or search all items matching the variant
      const orderItem =
        order.items.find(oi => (item as any).orderItemId && oi._id?.toString() === (item as any).orderItemId.toString()) ||
        order.items.find(oi => oi.variantId.toString() === item.variantId.toString());
      if (orderItem) {
        const itemTotalQty = orderItem.quantity || 1;
        const lineTotalPaise = Math.round((orderItem.lineTotal || 0) * 100);
        const thisLineSubtotalPaise = Math.round((lineTotalPaise / itemTotalQty) * item.quantity);
        totalReturnSubtotalPaise += thisLineSubtotalPaise;

        // Proportional coupon discount and loyalty points allocated to this line (in paise)
        const lineDiscountPaise = initialSubtotalPaise > 0
          ? Math.round((lineTotalPaise * initialDiscountPaise) / initialSubtotalPaise)
          : 0;
        const lineLoyaltyPaise = initialSubtotalPaise > 0
          ? Math.round((lineTotalPaise * initialLoyaltyPaise) / initialSubtotalPaise)
          : 0;
        const thisLineDiscountPaise = Math.round((lineDiscountPaise / itemTotalQty) * item.quantity);
        totalReturnDiscountPaise += thisLineDiscountPaise;

        // Net cash payable amount for this entire line (in paise)
        const netLinePayablePaise = Math.max(0, lineTotalPaise - lineDiscountPaise - lineLoyaltyPaise);

        // Base unit refund in integer paise (floored)
        const unitRefundPaise = Math.floor(netLinePayablePaise / itemTotalQty);

        // Remainder paise for this line
        const lineRemainderPaise = netLinePayablePaise - (unitRefundPaise * itemTotalQty);

        // Total quantity of this line that has been cancelled
        const previouslyCancelledQty = orderItem.cancelledQuantity || 0;
        const isFinalUnitsForLine = (previouslyCancelledQty + item.quantity) >= itemTotalQty;

        // Assign the remaining paise to the final units so line totals are exact
        const thisLineRefundPaise = (unitRefundPaise * item.quantity) + (isFinalUnitsForLine ? lineRemainderPaise : 0);
        totalReturnRefundPaise += thisLineRefundPaise;

        returnLinePlans.push({
          invoiceLineId: orderItem._id?.toString(),
          productId: item.productId,
          productName: orderItem.productName || 'Returned Item',
          productImage: orderItem.productImage,
          sku: orderItem.sku,
          selectedSize: orderItem.selectedSize || '',
          selectedColor: orderItem.selectedColor || '',
          quantity: item.quantity,
          unitPrice: Math.round((orderItem.lineTotal / itemTotalQty) * 100) / 100,
          lineTotal: thisLineSubtotalPaise / 100,
          refundAmount: thisLineRefundPaise / 100,
        });
      }
    }

    calculatedRefund = totalReturnRefundPaise / 100;

    if (!Number.isFinite(calculatedRefund) || calculatedRefund < 0 || (calculatedRefund === 0 && initialLoyaltyPoints <= 0)) {
      throw new AppError('Calculated refund amount is zero or negative', 400);
    }
  }

  let claimedReturn: IReturnRequest | null = null;
  if (isInspecting) {
    // Atomic claim: Transition status from INSPECTING to ACCEPTED
    claimedReturn = await ReturnRequest.findOneAndUpdate(
      { _id: returnRequest._id, status: 'INSPECTING' },
      {
        $set: {
          status: 'ACCEPTED',
          inspectedAt: new Date(),
          adminNote: req.body.adminNote || returnRequest.adminNote,
        }
      },
      { returnDocument: 'after' }
    );

    if (!claimedReturn) {
      throw new AppError('Return request is not in INSPECTING state or has already been processed', 400);
    }
  } else {
    claimedReturn = returnRequest;
  }

  // Persist the original-line allocation before the gateway call. Recovery and
  // reconciliation can then issue the same idempotent credit note after a
  // process crash without re-pricing or re-matching a mutable catalog line.
  if (!isExchange) {
    claimedReturn.creditNoteLines = returnLinePlans;
    claimedReturn.creditNoteSubtotalRefunded = totalReturnSubtotalPaise / 100;
    claimedReturn.creditNoteDiscountAdjusted = totalReturnDiscountPaise / 100;
    claimedReturn.creditNoteTotalRefundAmount = calculatedRefund;
    await claimedReturn.save();
  }

  // Step 1: Safely and idempotently restore inventory for the return
  const restoreResult = await InventoryAllocationService.restoreReturnInventory(claimedReturn, order._id);
  if (restoreResult.requiresReconciliation) {
    throw new AppError(
      claimedReturn.inventoryReconciliationReason || 'Historical inventory reconciliation required before accepting return.',
      409,
      'HISTORICAL_INVENTORY_RECONCILIATION_REQUIRED'
    );
  }

  const runReturnLoyaltySettlement = async () => {
    const initialSub = order.initialSubtotal !== undefined && order.initialSubtotal > 0
      ? order.initialSubtotal
      : order.items.reduce((s, it) => s + (it.lineTotal || 0), 0);
    const initialSubPaise = Math.round(initialSub * 100);
    const cancelledSubPaise = order.items.reduce(
      (s, it) => s + Math.round((Math.round((it.lineTotal || 0) * 100) / (it.quantity || 1)) * (it.cancelledQuantity || 0)),
      0
    );
    const effectiveSubPaise = Math.max(0, initialSubPaise - cancelledSubPaise);
    let returnSubPaise = 0;
    for (const item of returnRequest.items) {
      const orderItem =
        order.items.find(oi => (item as any).orderItemId && oi._id?.toString() === (item as any).orderItemId.toString()) ||
        order.items.find(oi => oi.variantId.toString() === item.variantId.toString());
      if (orderItem) {
        returnSubPaise += Math.round((Math.round((orderItem.lineTotal || 0) * 100) / (orderItem.quantity || 1)) * item.quantity);
      }
    }
    const restoreFraction = initialSubPaise > 0 ? Math.min(1, returnSubPaise / initialSubPaise) : 1;
    const clawbackFraction = effectiveSubPaise > 0 ? Math.min(1, returnSubPaise / effectiveSubPaise) : 1;
    const operationKey = `RETURN-${claimedReturn!._id}`;
    const { restoreLoyaltyPointsForOrder, clawbackEarnedLoyaltyForOrder } = await import('../services/loyalty/loyaltyService');
    if (!isExchange && (order.loyaltyPointsUsed || 0) > 0) {
      await restoreLoyaltyPointsForOrder(
        order._id,
        `Return Request ${claimedReturn!._id}`,
        { proportionalFraction: restoreFraction, operationKey }
      );
    }
    await clawbackEarnedLoyaltyForOrder(
      order._id,
      `Return Request ${claimedReturn!._id}`,
      { proportionalFraction: clawbackFraction, operationKey }
    );
  };

  // Step 2 (EXCHANGE): Deduct replacement stock and create ₹0 CONFIRMED/PAID replacement order atomically
  if (isExchange) {
    const exchangeOrderId = new mongoose.Types.ObjectId();
    const exchangeOrderNumber = `EXC-${order.orderNumber}-${claimedReturn._id.toString().slice(-6)}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    let exchangeOrder: any = null;
    if (isTransactionSupported()) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const deductResult = await InventoryAllocationService.deductInventory(
            exchangeOrderId,
            replacementAllocations,
            { session }
          );
          if (!deductResult.success) {
            throw new AppError('Replacement variant went out of stock during processing.', 409);
          }

          const [createdExchange] = await Order.create(
            [
              {
                _id: exchangeOrderId,
                orderNumber: exchangeOrderNumber,
                userId: order.userId,
                items: replacementOrderItems,
                shippingAddress: order.shippingAddress,
                subtotal: 0,
                discount: 0,
                shipping: 0,
                tax: 0,
                total: 0,
                currency: order.currency || 'INR',
                status: 'CONFIRMED',
                paymentStatus: 'PAID',
                paymentMethod: 'EXCHANGE',
                exchangeForReturnId: claimedReturn!._id,
                exchangeSourceOrderNumber: order.orderNumber,
              },
            ],
            { session }
          );
          exchangeOrder = createdExchange;

          claimedReturn!.exchangeOrderId = exchangeOrder._id as mongoose.Types.ObjectId;
          claimedReturn!.exchangeOrderNumber = exchangeOrder.orderNumber;
          claimedReturn!.status = 'COMPLETED';
          claimedReturn!.completedAt = new Date();
          claimedReturn!.refundError = undefined;
          await claimedReturn!.save({ session });
        });
      } catch (txErr: unknown) {
        if (txErr instanceof AppError && txErr.statusCode === 409) {
          throw txErr;
        }
        // Transaction aborted automatically — DO NOT call rollbackDeductions here
        const errMsg = txErr instanceof Error ? txErr.message : String(txErr);
        console.error(`[EXCHANGE] Transaction failed for return ${claimedReturn._id}:`, errMsg);
        claimedReturn.refundError = errMsg;
        await claimedReturn.save();
        return res.status(200).json({
          success: true,
          data: claimedReturn,
          exchangeError: errMsg,
        });
      } finally {
        await session.endSession();
      }
    } else {
      const deductResult = await InventoryAllocationService.deductInventory(exchangeOrderId, replacementAllocations);
      if (!deductResult.success) {
        throw new AppError('Replacement variant went out of stock during processing.', 409);
      }
      const deductedAllocations = deductResult.deductedAllocations || replacementAllocations;

      try {
        exchangeOrder = await Order.create({
          _id: exchangeOrderId,
          orderNumber: exchangeOrderNumber,
          userId: order.userId,
          items: replacementOrderItems,
          shippingAddress: order.shippingAddress,
          subtotal: 0,
          discount: 0,
          shipping: 0,
          tax: 0,
          total: 0,
          currency: order.currency || 'INR',
          status: 'CONFIRMED',
          paymentStatus: 'PAID',
          paymentMethod: 'EXCHANGE',
          exchangeForReturnId: claimedReturn._id,
          exchangeSourceOrderNumber: order.orderNumber,
        });

        claimedReturn.exchangeOrderId = exchangeOrder._id as mongoose.Types.ObjectId;
        claimedReturn.exchangeOrderNumber = exchangeOrder.orderNumber;
        claimedReturn.status = 'COMPLETED';
        claimedReturn.completedAt = new Date();
        claimedReturn.refundError = undefined;
        await claimedReturn.save();
      } catch (standaloneErr: unknown) {
        await InventoryAllocationService.rollbackDeductions(exchangeOrderId, deductedAllocations).catch((rbErr: unknown) => {
          console.error(`[EXCHANGE] Rollback deductions failed for order ${exchangeOrderId}:`, rbErr);
        });
        const errMsg = standaloneErr instanceof Error ? standaloneErr.message : String(standaloneErr);
        console.error(`[EXCHANGE] Failed to create replacement order for return ${claimedReturn._id}:`, errMsg);
        claimedReturn.refundError = errMsg;
        await claimedReturn.save();
        return res.status(200).json({
          success: true,
          data: claimedReturn,
          exchangeError: errMsg,
        });
      }
    }

    await runReturnLoyaltySettlement();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'ADMIN_EXCHANGE_ACCEPTED',
      entityType: 'RETURN',
      entityId: returnRequest._id,
      metadata: {
        exchangeOrderId: exchangeOrder._id,
        exchangeOrderNumber: exchangeOrder.orderNumber,
      },
    });

    return res.status(200).json({ success: true, data: claimedReturn });
  }

  // Step 2 (RETURN): Create internal refund intent and submit to gateway.
  // If the refund encounters an error, DO NOT rollback ReturnRequest status to INSPECTING;
  // the return remains ACCEPTED with refundStatus recording the error state.
  let refund: any = null;
  if (calculatedRefund > 0) {
    try {
      refund = await createInternalRefund({
        orderId: order._id.toString(),
        returnId: claimedReturn._id.toString(),
        amount: calculatedRefund,
        reason: `Return Request ${claimedReturn._id}`,
        actorId: req.user!.id,
        actorRole: req.user!.role,
      });

      claimedReturn.refundId = refund._id as mongoose.Types.ObjectId;
      claimedReturn.refundStatus = refund.status;
      await claimedReturn.save();
    } catch (refundErr: unknown) {
      const errMsg = refundErr instanceof Error ? refundErr.message : String(refundErr);
      console.error(`[RETURN] Refund failed for return ${claimedReturn._id}:`, errMsg);
      claimedReturn.refundStatus = 'FAILED';
      claimedReturn.refundError = errMsg;
      await claimedReturn.save();
      await runReturnLoyaltySettlement();
      return res.status(200).json({
        success: true,
        data: claimedReturn,
        refundError: errMsg,
      });
    }
  }

  // PROCESSED and PENDING refunds are handled by applyProviderRefundSettlement;
  // zero-refund returns settle loyalty directly and complete only if settlement succeeds.
  if (!refund && calculatedRefund === 0) {
    try {
      await runReturnLoyaltySettlement();
    } catch (loyaltyErr: unknown) {
      const errMsg = loyaltyErr instanceof Error ? loyaltyErr.message : String(loyaltyErr);
      claimedReturn.refundStatus = 'FAILED';
      claimedReturn.refundError = `Loyalty settlement failed: ${errMsg}`;
      await claimedReturn.save();
      throw new AppError(
        `Loyalty settlement failed for zero-cash return: ${errMsg}`,
        500,
        'LOYALTY_SETTLEMENT_FAILED'
      );
    }

    // Best-effort credit note for zero-cash return if an invoice exists; surface failure clearly
    try {
      const invoice = await Invoice.findOne({ orderId: order._id });
      if (invoice) {
        const existingCn = await CreditNote.findOne({ operationId: `RETURN-${claimedReturn._id}` });
        if (!existingCn) {
          const { createIdempotentCreditNoteFromInvoice } = await import('../services/gst/creditNoteService');
          await createIdempotentCreditNoteFromInvoice({
            invoice,
            orderId: order._id,
            orderNumber: order.orderNumber,
            userId: order.userId,
            operationId: `RETURN-${claimedReturn._id}`,
            items: returnLinePlans,
            subtotalRefunded: totalReturnSubtotalPaise / 100,
            discountAdjusted: totalReturnDiscountPaise / 100,
            totalRefundAmount: 0,
            reason: `Zero-cash loyalty return #${claimedReturn._id}`,
          });
        }
      }
    } catch (cnErr: unknown) {
      const cnMsg = cnErr instanceof Error ? cnErr.message : String(cnErr);
      claimedReturn.refundError = `Credit note not issued for zero-cash return: ${cnMsg}`;
      await AuditLog.create({
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: 'ZERO_CASH_RETURN_CREDIT_NOTE_SKIPPED',
        entityType: 'RETURN',
        entityId: claimedReturn._id,
        metadata: { reason: cnMsg },
      }).catch(() => {});
    }

    claimedReturn.refundStatus = 'PROCESSED';
    claimedReturn.status = 'COMPLETED';
    claimedReturn.completedAt = new Date();
    await claimedReturn.save();
  }

  // N-M13: Issue tax credit note if invoice exists and refund is processed
  if (refund && refund.status === 'PROCESSED') {
    try {
      const invoice = await Invoice.findOne({ orderId: order._id });
      if (invoice) {
        const existingCn = await CreditNote.findOne({ refundId: refund._id });
        if (!existingCn) {
          const { createIdempotentCreditNoteFromInvoice } = await import('../services/gst/creditNoteService');
          await createIdempotentCreditNoteFromInvoice({
            invoice,
            orderId: order._id,
            orderNumber: order.orderNumber,
            userId: order.userId,
            operationId: `RETURN-${claimedReturn._id}`,
            refundId: refund._id,
            items: returnLinePlans,
            subtotalRefunded: totalReturnSubtotalPaise / 100,
            discountAdjusted: totalReturnDiscountPaise / 100,
            totalRefundAmount: calculatedRefund,
            reason: `Return refund for Return #${claimedReturn._id}`,
          });
        }
      }
    } catch (cnErr) {
      console.error('[RETURN-CREDIT-NOTE] Failed to issue credit note on return accept:', cnErr);
    }
  }

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_ACCEPTED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: { refundId: refund?._id, amount: calculatedRefund }
  });

  res.status(200).json({ success: true, data: claimedReturn });
});

export const rejectReturnAfterInspection = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);
  
  if (!['INSPECTING'].includes(returnRequest.status)) {
    throw new AppError(`Cannot reject return in ${returnRequest.status} state`, 400);
  }

  returnRequest.status = 'REJECTED_AFTER_INSPECTION';
  returnRequest.rejectedAt = new Date();
  if (req.body.adminNote) returnRequest.adminNote = req.body.adminNote;
  
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_REJECTED_AFTER_INSPECTION',
    entityType: 'RETURN',
    entityId: returnRequest._id
  });

  res.status(200).json({ success: true, data: returnRequest });
});

/**
 * POST /api/admin/returns/:id/reopen
 * Reopen a REJECTED, REJECTED_AFTER_INSPECTION, or CANCELLED return/exchange (gated by returns:manage).
 * Never reopens ACCEPTED/COMPLETED returns or returns with processed refunds/exchange orders/restored stock.
 */
export const reopenReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnRequest = await ReturnRequest.findById(req.params.id);
  if (!returnRequest) throw new AppError('Return not found', 404);

  if (!['REJECTED', 'REJECTED_AFTER_INSPECTION', 'CANCELLED'].includes(returnRequest.status)) {
    throw new AppError(
      `Cannot reopen return in ${returnRequest.status} state. Only REJECTED, REJECTED_AFTER_INSPECTION, or CANCELLED workflows can be reopened.`,
      400
    );
  }

  if (
    returnRequest.refundStatus === 'PROCESSED' ||
    Boolean(returnRequest.exchangeOrderId) ||
    Boolean(returnRequest.inventoryRestored)
  ) {
    throw new AppError(
      'Cannot reopen this return because a refund, exchange order, or inventory restoration has already been completed.',
      400
    );
  }

  const previousStatus = returnRequest.status;
  const nextStatus = previousStatus === 'REJECTED_AFTER_INSPECTION' ? 'INSPECTING' : 'REQUESTED';

  returnRequest.status = nextStatus;
  returnRequest.rejectedAt = undefined;
  returnRequest.cancelledAt = undefined;
  if (typeof req.body?.adminNote === 'string' && req.body.adminNote.trim()) {
    returnRequest.adminNote = req.body.adminNote.trim().slice(0, 500);
  }
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_REOPENED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: {
      previousStatus,
      newStatus: nextStatus,
      adminNote: returnRequest.adminNote || undefined,
    },
  });

  res.status(200).json({
    success: true,
    data: returnRequest,
    message: `Workflow reopened from ${previousStatus} to ${nextStatus}.`,
  });
});

/**
 * POST /api/admin/returns/:id/reverse-quotes
 * Fetch live reverse courier quotes (customer location -> Raebareli warehouse) via NimbusPost V2
 */
export const getReverseCourierQuotes = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(returnId)) throw new AppError('Invalid return ID', 400);

  const returnRequest = await ReturnRequest.findById(returnId);
  if (!returnRequest) throw new AppError('Return request not found', 404);

  if (returnRequest.status !== 'APPROVED') {
    throw new AppError(`Reverse courier rates can only be queried for APPROVED returns (current status: ${returnRequest.status}).`, 400);
  }

  const order = await Order.findById(returnRequest.orderId);
  if (!order) throw new AppError('Associated order not found', 404);

  const { pickupAddress, packageDetails } = req.body;
  const customerPin = (pickupAddress?.postalCode || returnRequest.pickupAddress?.postalCode || order.shippingAddress?.postalCode || '').trim();
  if (!/^[1-9][0-9]{5}$/.test(customerPin)) {
    throw new AppError('Valid 6-digit customer pickup PIN code is required.', 400, 'INVALID_CUSTOMER_PIN');
  }

  const w = Number(packageDetails?.weightGrams || returnRequest.packageDetails?.weightGrams);
  const l = Number(packageDetails?.lengthCm || returnRequest.packageDetails?.lengthCm);
  const wi = Number(packageDetails?.widthCm || returnRequest.packageDetails?.widthCm);
  const h = Number(packageDetails?.heightCm || returnRequest.packageDetails?.heightCm);

  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(l) || l <= 0 || !Number.isFinite(wi) || wi <= 0 || !Number.isFinite(h) || h <= 0) {
    throw new AppError('Return parcel weight and dimensions (length, width, height) are required and must be finite positive numbers.', 400, 'INVALID_PACKAGE_DETAILS');
  }

  let returnedValue = 0;
  for (const item of returnRequest.items) {
    const orderItem =
      order.items.find(oi => (item as any).orderItemId && oi._id?.toString() === (item as any).orderItemId.toString()) ||
      order.items.find(oi => oi.variantId.toString() === item.variantId.toString());
    if (orderItem) {
      returnedValue += (orderItem.lineTotal * item.quantity) / (orderItem.quantity || 1);
    }
  }
  const orderValuePaise = Math.max(100, Math.round(returnedValue * 100));
  const warehousePostalCode = (process.env.ORIGIN_POSTAL_CODE || '229402').trim();

  const ratesResult = await nimbusPostLogisticsProvider.getReverseRates({
    customerPostalCode: customerPin,
    warehousePostalCode,
    weightGrams: Math.round(w),
    lengthCm: Math.round(l * 10) / 10,
    widthCm: Math.round(wi * 10) / 10,
    heightCm: Math.round(h * 10) / 10,
    orderValuePaise,
    returnRequestId: returnRequest._id.toString()
  });

  res.status(200).json({ success: true, data: ratesResult });
});

/**
 * POST /api/admin/returns/:id/book-reverse-pickup
 * Explicitly books a real NimbusPost reverse courier pickup from customer's address
 */
export const bookReversePickup = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(returnId)) throw new AppError('Invalid return ID', 400);

  const returnRequest = await ReturnRequest.findById(returnId);
  if (!returnRequest) throw new AppError('Return request not found', 404);

  if (returnRequest.status !== 'APPROVED') {
    throw new AppError(`Cannot book reverse pickup for return in ${returnRequest.status} state. Approve the return first.`, 400);
  }

  // Idempotency: Prevent duplicate reverse shipments for the same return request,
  // while allowing stale PENDING claims (>10m) to be replaced.
  const STALE_REVERSE_CLAIM_MS = 10 * 60 * 1000;
  const existingReverse = await ReverseShipment.findOne({ returnRequestId: returnRequest._id });
  if (existingReverse) {
    if (existingReverse.status !== 'PENDING') {
      if (existingReverse.provider === 'manual') {
        throw new AppError(
          'A manual return shipment is already recorded for this return. Manual reverse shipments cannot be replaced by NimbusPost automatic pickup; update or resolve the manual shipment record instead.',
          409,
          'MANUAL_SHIPMENT_ALREADY_RECORDED'
        );
      }
      return res.status(200).json({
        success: true,
        data: existingReverse,
        message: 'Reverse shipment already booked for this return request.'
      });
    }
    const staleCutoff = new Date(Date.now() - STALE_REVERSE_CLAIM_MS);
    if (existingReverse.createdAt && existingReverse.createdAt <= staleCutoff) {
      await ReverseShipment.deleteOne({
        _id: existingReverse._id,
        status: 'PENDING',
        createdAt: { $lte: staleCutoff },
      });
    } else {
      throw new AppError(
        'Reverse pickup booking is already in progress for this return request. Please retry shortly.',
        409
      );
    }
  }

  const order = await Order.findById(returnRequest.orderId);
  if (!order) throw new AppError('Associated order not found', 404);

  const { pickupAddress, packageDetails, courierId, enableQc, returnReason, returnReasonNote, idempotencyKey } = req.body;

  const addr = pickupAddress || returnRequest.pickupAddress || {
    fullName: order.shippingAddress.fullName,
    phone: order.shippingAddress.phone,
    alternatePhone: order.shippingAddress.alternatePhone,
    addressLine1: order.shippingAddress.addressLine1,
    addressLine2: order.shippingAddress.addressLine2,
    city: order.shippingAddress.city,
    state: order.shippingAddress.state,
    postalCode: order.shippingAddress.postalCode,
    country: order.shippingAddress.country || 'India'
  };

  if (!addr.fullName || !addr.phone || !addr.addressLine1 || !addr.city || !addr.state || !addr.postalCode) {
    throw new AppError('Complete customer pickup address (name, phone, addressLine1, city, state, postalCode) is required.', 400, 'INVALID_PICKUP_ADDRESS');
  }

  const w = Number(packageDetails?.weightGrams);
  const l = Number(packageDetails?.lengthCm);
  const wi = Number(packageDetails?.widthCm);
  const h = Number(packageDetails?.heightCm);

  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(l) || l <= 0 || !Number.isFinite(wi) || wi <= 0 || !Number.isFinite(h) || h <= 0) {
    throw new AppError('Return package weight and dimensions must be explicitly provided and greater than 0.', 400, 'INVALID_PACKAGE_DETAILS');
  }

  const pkg = {
    weightGrams: Math.round(w),
    lengthCm: Math.round(l * 10) / 10,
    widthCm: Math.round(wi * 10) / 10,
    heightCm: Math.round(h * 10) / 10
  };

  if (enableQc && !courierId) {
    throw new AppError(
      'A Reverse QC-capable courier must be selected when QC is enabled.',
      400,
      'COURIER_REQUIRED_FOR_QC'
    );
  }

  if (enableQc && courierId) {
    const rateResult = await nimbusPostLogisticsProvider.getReverseRates({
      customerPostalCode: String(addr.postalCode),
      weightGrams: pkg.weightGrams,
      lengthCm: pkg.lengthCm,
      widthCm: pkg.widthCm,
      heightCm: pkg.heightCm,
      orderValuePaise: Math.round((order.total || 0) * 100),
    });
    const selectedCourier = rateResult.available.find((c) => c.courierId === String(courierId));
    if (!selectedCourier || !selectedCourier.isQcSupported) {
      throw new AppError(
        'Selected courier does not support Reverse QC. Choose a Reverse QC courier or uncheck QC.',
        400,
        'NON_QC_COURIER_FOR_QC'
      );
    }
  }

  const productIds = Array.from(new Set(returnRequest.items.map((i) => i.productId.toString())));
  const productsForImages = await Product.find({ _id: { $in: productIds } })
    .select('images variants._id variants.images')
    .lean();
  const productMap = new Map(productsForImages.map((p: any) => [p._id.toString(), p]));

  const forwardShipment = await Shipment.findOne({ orderId: order._id });
  const parentNimbusOrderId = forwardShipment?.provider === 'nimbuspost' ? forwardShipment.providerShipmentId : undefined;

  const warehousePostalCode = (process.env.ORIGIN_POSTAL_CODE || '229402').trim();
  const warehouseAddress = {
    address: 'Samrat family showroom , Pichhwara chauraha , Bindaganj Road, jagatpur',
    city: 'Rae Bareli',
    state: 'Uttar Pradesh',
    postalCode: warehousePostalCode,
    country: 'India'
  };

  // H-11: Claim-before-book using unique returnRequestId index on ReverseShipment
  let claimedReverse;
  try {
    claimedReverse = await ReverseShipment.create({
      returnRequestId: returnRequest._id,
      orderId: order._id,
      userId: order.userId,
      provider: 'nimbuspost',
      awbNumber: `PENDING_${returnRequest._id}`,
      carrier: 'PENDING',
      pickupAddress: addr,
      warehouseAddress,
      packageDetails: pkg,
      mode: 'NIMBUSPOST',
      status: 'PENDING',
      bookedAt: new Date(),
      idempotencyKey: idempotencyKey || undefined,
      createdBy: req.user!.id as any,
      updatedBy: req.user!.id as any
    });
  } catch (claimErr: unknown) {
    if ((claimErr as { code?: number })?.code === 11000) {
      const concurrent = await ReverseShipment.findOne({ returnRequestId: returnRequest._id });
      if (concurrent && concurrent.status !== 'PENDING') {
        if (concurrent.provider === 'manual') {
          throw new AppError(
            'A manual return shipment is already recorded for this return. Manual reverse shipments cannot be replaced by NimbusPost automatic pickup; update or resolve the manual shipment record instead.',
            409,
            'MANUAL_SHIPMENT_ALREADY_RECORDED'
          );
        }
        return res.status(200).json({
          success: true,
          data: concurrent,
          message: 'Reverse shipment already booked for this return request.'
        });
      }
      throw new AppError('Reverse pickup booking is already in progress for this return request. Please retry shortly.', 409);
    }
    throw claimErr;
  }

  let reverseRes;
  try {
    reverseRes = await nimbusPostLogisticsProvider.createReverseShipment({
      returnRequestId: returnRequest._id.toString(),
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      parentNimbusOrderId,
      courierId: courierId || undefined,
      enableQc: Boolean(enableQc),
      returnReason: returnReason || returnRequest.items[0]?.reason || 'wrong_item',
      returnReasonNote: returnReasonNote || returnRequest.customerNote || 'Customer return',
      pickupAddress: addr,
      items: returnRequest.items.map(item => {
        const orderItem = order.items.find(oi => oi.variantId.toString() === item.variantId.toString());
        const prodDoc = productMap.get(item.productId.toString());
        const variantDoc = prodDoc?.variants?.find((v: any) => v._id?.toString() === item.variantId.toString());
        const combinedImages = Array.from(
          new Set(
            [
              orderItem?.productImage,
              ...(Array.isArray(variantDoc?.images) ? variantDoc.images : []),
              ...(Array.isArray(prodDoc?.images) ? prodDoc.images : []),
            ].filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
          )
        ).slice(0, 4);

        return {
          productName: orderItem?.productName || 'Returned Apparel',
          quantity: item.quantity,
          unitPrice: orderItem?.unitPrice || 0,
          sku: (orderItem as any)?.sku || 'SKU-RETURN',
          productImage: orderItem?.productImage || combinedImages[0],
          productImages: combinedImages,
          brand: 'Virasat Club',
          color: orderItem?.selectedColor || undefined,
          size: orderItem?.selectedSize || undefined,
          serialNo: (orderItem as any)?.serialNo || (orderItem as any)?.serial_no || undefined,
          imei: (orderItem as any)?.imei || undefined,
        };
      }),
      packageDetails: pkg
    });
  } catch (bookErr) {
    await ReverseShipment.deleteOne({ _id: claimedReverse._id, status: 'PENDING' }).catch(() => {});
    throw bookErr;
  }

  const reverseShipment = await ReverseShipment.findOneAndUpdate(
    { _id: claimedReverse._id },
    {
      $set: {
        providerOrderId: reverseRes.providerOrderId,
        awbNumber: reverseRes.awbNumber,
        carrier: reverseRes.carrier,
        courierId: reverseRes.courierId,
        status: 'REVERSE_REQUESTED',
        trackingUrl: reverseRes.trackingUrl,
        labelUrl: reverseRes.labelUrl,
        bookedAt: new Date(),
        trackingHistory: [
          {
            status: 'REVERSE_REQUESTED',
            location: addr.city,
            description: `Reverse courier pickup booked via ${reverseRes.carrier} (AWB: ${reverseRes.awbNumber})`,
            timestamp: new Date(),
            providerEventId: `rev_init_${reverseRes.awbNumber}`
          }
        ],
        updatedBy: req.user!.id as any
      }
    },
    { returnDocument: 'after' }
  ) || claimedReverse;

  returnRequest.reverseShipmentId = reverseShipment._id as any;
  returnRequest.returnShippingMethod = 'NIMBUSPOST_REVERSE';
  returnRequest.returnAwbNumber = reverseRes.awbNumber;
  returnRequest.returnCarrier = reverseRes.carrier;
  returnRequest.pickupAddress = addr;
  returnRequest.packageDetails = { ...pkg, isConfirmed: true, confirmedAt: new Date(), confirmedBy: req.user!.id as any };
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_REVERSE_PICKUP_BOOKED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: {
      reverseShipmentId: reverseShipment._id,
      awbNumber: reverseRes.awbNumber,
      carrier: reverseRes.carrier,
      providerOrderId: reverseRes.providerOrderId
    }
  });

  res.status(201).json({
    success: true,
    data: {
      returnRequest,
      reverseShipment
    },
    message: `Reverse pickup successfully booked via ${reverseRes.carrier}. AWB: ${reverseRes.awbNumber}`
  });
});

/**
 * POST /api/admin/returns/:id/manual-shipping
 * Record offline or customer-arranged return shipping tracking details
 */
export const manualReturnShipping = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(returnId)) throw new AppError('Invalid return ID', 400);

  const returnRequest = await ReturnRequest.findById(returnId);
  if (!returnRequest) throw new AppError('Return request not found', 404);

  if (returnRequest.status !== 'APPROVED') {
    throw new AppError(`Cannot configure manual shipping in ${returnRequest.status} state. Approve the return first.`, 400);
  }

  const { carrier, trackingNumber, adminNote } = req.body;
  if (!carrier || typeof carrier !== 'string' || !carrier.trim()) {
    throw new AppError('Carrier name is required for manual return shipping.', 400);
  }
  if (!trackingNumber || typeof trackingNumber !== 'string' || !trackingNumber.trim()) {
    throw new AppError('Tracking / AWB Number is required for manual return shipping.', 400);
  }

  const trimmedCarrier = carrier.trim();
  const trimmedAwb = trackingNumber.trim();

  const order = await Order.findById(returnRequest.orderId);
  if (!order) throw new AppError('Associated order not found', 404);

  const staleClaimCutoff = new Date(Date.now() - 10 * 60 * 1000);
  let reverseShipment: any;
  try {
    reverseShipment = await ReverseShipment.findOneAndUpdate(
      {
        returnRequestId: returnRequest._id,
        $or: [
          { provider: { $ne: 'nimbuspost' }, status: { $ne: 'PENDING' } },
          { status: { $in: ['CANCELLED', 'DELIVERED_TO_WAREHOUSE', 'FAILED'] } },
          { status: 'PENDING', createdAt: { $lte: staleClaimCutoff } },
        ],
      } as any,
      {
        $unset: {
          providerOrderId: '',
          courierId: '',
          trackingUrl: '',
          labelUrl: '',
        },
        $set: {
          returnRequestId: returnRequest._id,
          orderId: order._id,
          userId: order.userId,
          provider: 'manual',
          awbNumber: trimmedAwb,
          carrier: trimmedCarrier,
          mode: 'MANUAL',
          status: 'IN_TRANSIT',
          pickupAddress: returnRequest.pickupAddress || {
            fullName: order.shippingAddress.fullName,
            phone: order.shippingAddress.phone,
            addressLine1: order.shippingAddress.addressLine1,
            city: order.shippingAddress.city,
            state: order.shippingAddress.state,
            postalCode: order.shippingAddress.postalCode,
            country: 'India'
          },
          warehouseAddress: {
            address: 'Samrat family showroom , Pichhwara chauraha , Bindaganj Road, jagatpur',
            city: 'Rae Bareli',
            state: 'Uttar Pradesh',
            postalCode: '229402',
            country: 'India'
          },
          packageDetails: returnRequest.packageDetails || {
            weightGrams: 500,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 5
          },
          bookedAt: new Date(),
          createdBy: req.user!.id as any,
          updatedBy: req.user!.id as any
        },
        $push: {
          trackingHistory: {
            status: 'IN_TRANSIT',
            location: 'Customer Dispatch',
            description: `Customer shipped parcel via ${trimmedCarrier} (AWB: ${trimmedAwb})`,
            timestamp: new Date()
          }
        }
      },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err: unknown) {
    if ((err as { code?: number })?.code === 11000) {
      throw new AppError(
        'Cannot overwrite an active NimbusPost reverse shipment or in-flight booking with manual shipping. Cancel the NimbusPost shipment first.',
        409,
        'ACTIVE_PROVIDER_SHIPMENT_EXISTS'
      );
    }
    throw err;
  }

  returnRequest.reverseShipmentId = reverseShipment._id as any;
  returnRequest.returnShippingMethod = 'CUSTOMER_SHIPS';
  returnRequest.returnAwbNumber = trimmedAwb;
  returnRequest.returnCarrier = trimmedCarrier;
  if (adminNote) returnRequest.adminNote = adminNote;
  await returnRequest.save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_MANUAL_SHIPPING_RECORDED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: { awbNumber: trimmedAwb, carrier: trimmedCarrier }
  });

  res.status(200).json({
    success: true,
    data: {
      returnRequest,
      reverseShipment
    },
    message: 'Manual customer shipping details saved.'
  });
});

/**
 * GET /api/admin/returns/:id/reverse-shipment
 * Fetch active reverse shipment details for a return request
 */
export const getReturnReverseShipment = catchAsync(async (req: AuthRequest, res: Response) => {
  const returnId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(returnId)) throw new AppError('Invalid return ID', 400);

  const reverseShipment = await ReverseShipment.findOne({ returnRequestId: returnId });
  res.status(200).json({ success: true, data: reverseShipment });
});

/**
 * POST /api/admin/orders/:id/returns
 * Admin-initiated return or exchange on behalf of a customer for a DELIVERED order.
 */
export const adminCreateReturn = catchAsync(async (req: AuthRequest, res: Response) => {
  const orderId = req.params.id as string;
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new AppError('Invalid order ID', 400);
  }

  const { items, adminNote, customerNote, requestType: rawRequestType } = req.body;
  const requestType: 'RETURN' | 'EXCHANGE' = rawRequestType === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN';

  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('At least one return item with variantId, quantity, and reason is required.', 400);
  }

  const order = await Order.findById(orderId);
  if (!order) throw new AppError('Order not found', 404);

  if (order.status !== 'DELIVERED') {
    throw new AppError('Returns can only be initiated for DELIVERED orders.', 400);
  }

  const existingReturns = await ReturnRequest.find({
    orderId: order._id,
    status: { $nin: ['CANCELLED', 'REJECTED', 'REJECTED_AFTER_INSPECTION'] },
  });

  const returnedQuantities: Record<string, number> = {};
  for (const r of existingReturns) {
    for (const rItem of r.items) {
      const key = rItem.variantId.toString();
      returnedQuantities[key] = (returnedQuantities[key] || 0) + rItem.quantity;
    }
  }

  const ALLOWED_REASONS = ['DAMAGED', 'DEFECTIVE', 'NOT_AS_DESCRIBED', 'OTHER', 'WRONG_PRODUCT', 'WRONG_SIZE'] as const;
  type ReturnReasonType = (typeof ALLOWED_REASONS)[number];

  const processedItems = [];
  for (const item of items) {
    const { variantId, quantity, reason } = item;
    if (!variantId || !Number.isInteger(quantity) || quantity <= 0 || !reason) {
      throw new AppError('Each return item must include variantId, positive integer quantity, and reason.', 400);
    }

    const rawReason = String(reason).trim().toUpperCase();
    const mappedReason: ReturnReasonType = ALLOWED_REASONS.includes(rawReason as ReturnReasonType)
      ? (rawReason as ReturnReasonType)
      : rawReason === 'QUALITY_ISSUE'
      ? 'DEFECTIVE'
      : 'OTHER';

    const orderItems = order.items.filter((oi) => oi.variantId.toString() === variantId.toString());
    if (orderItems.length === 0) {
      throw new AppError(`Variant ${variantId} is not part of this order.`, 400);
    }

    const purchasedQty = orderItems.reduce((sum, oi) => sum + oi.quantity, 0);
    const cancelledQty = orderItems.reduce((sum, oi) => sum + (oi.cancelledQuantity || 0), 0);
    const netPurchasedQty = Math.max(0, purchasedQty - cancelledQty);
    const alreadyReturned = returnedQuantities[variantId.toString()] || 0;

    if (alreadyReturned + quantity > netPurchasedQty) {
      throw new AppError(
        `Cannot return ${quantity} unit(s) of ${orderItems[0].productName}. Remaining returnable quantity: ${Math.max(0, netPurchasedQty - alreadyReturned)}.`,
        400
      );
    }

    returnedQuantities[variantId.toString()] = alreadyReturned + quantity;
    processedItems.push({
      productId: orderItems[0].productId,
      variantId,
      quantity,
      reason: mappedReason,
    });
  }

  const now = new Date();
  const returnRequest = await new ReturnRequest({
    orderId: order._id,
    userId: order.userId,
    requestType,
    items: processedItems,
    customerNote: typeof customerNote === 'string' ? customerNote.trim() : undefined,
    adminNote: typeof adminNote === 'string' && adminNote.trim() ? adminNote.trim() : 'Initiated by admin on behalf of customer',
    pickupAddress: order.shippingAddress
      ? {
          fullName: order.shippingAddress.fullName || '',
          phone: order.shippingAddress.phone || '',
          alternatePhone: order.shippingAddress.alternatePhone || '',
          addressLine1: order.shippingAddress.addressLine1 || '',
          addressLine2: order.shippingAddress.addressLine2 || '',
          city: order.shippingAddress.city || '',
          state: order.shippingAddress.state || '',
          postalCode: order.shippingAddress.postalCode || '',
          country: order.shippingAddress.country || 'India',
        }
      : undefined,
    status: 'APPROVED',
    approvedAt: now,
    reviewedBy: req.user!.id as any,
  }).save();

  await AuditLog.create({
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'ADMIN_RETURN_CREATED',
    entityType: 'RETURN',
    entityId: returnRequest._id,
    metadata: {
      orderId: order._id,
      orderNumber: order.orderNumber,
      requestType,
      items: processedItems,
    },
  });

  res.status(201).json({ success: true, data: returnRequest });
});
