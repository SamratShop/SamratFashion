process.env.ALLOW_LOGISTICS_MOCK = 'true';
process.env.LOGISTICS_PROVIDER = 'mock';

import dotenv from 'dotenv';
dotenv.config();

import crypto from 'crypto';
import mongoose from 'mongoose';
import axios from 'axios';
import { connectSafeTestDb, createTestProduct } from './testHelpers';
import { IOrder, Order } from '../models/Order';
import { Shipment } from '../models/Shipment';
import { CourierQuote } from '../models/CourierQuote';
import { Fulfillment, FulfillmentStatus } from '../models/Fulfillment';
import { AuditLog } from '../models/AuditLog';
import { LogisticsEventLog } from '../models/LogisticsEventLog';
import {
  LoyaltyTransaction,
  LoyaltyTransactionSource,
  LoyaltyTransactionStatus,
  LoyaltyTransactionType,
} from '../models/LoyaltyTransaction';
import { User, UserRole, UserStatus } from '../models/User';
import { Product } from '../models/Product';
import { InventoryTransaction } from '../models/InventoryTransaction';
import { Coupon, CouponStatus, DiscountType } from '../models/Coupon';
import { CouponUsage, CouponUsageStatus } from '../models/CouponUsage';
import { Payment } from '../models/Payment';
import { PaymentAttempt } from '../models/PaymentAttempt';
import { Refund } from '../models/Refund';
import { Invoice, InvoiceStatus } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { createShipment, cancelShipment, refreshTracking, updateShipment } from '../controllers/shipmentController';
import { AppError } from '../utils/AppError';
import { markReadyToShip } from '../controllers/fulfillmentController';
import { handleLogisticsWebhook } from '../controllers/logisticsWebhookController';
import {
  mapNimbusTrackingStatus,
  NimbusPostLogisticsProvider,
} from '../services/logistics/NimbusPostLogisticsProvider';
import { DelhiveryLogisticsProvider } from '../services/logistics/DelhiveryLogisticsProvider';
import { nimbusPostClient } from '../services/logistics/NimbusPostClient';
import { logisticsService } from '../services/logistics/logisticsService';
import { razorpayProvider } from '../services/payment/RazorpayProvider';
import { getPaymentHealthReport } from '../services/payment/paymentHealthService';
import { notificationService } from '../services/notifications/notificationService';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(condition: boolean, desc: string, details?: string): void {
  if (condition) {
    console.log(`  ✅ PASS: ${desc}`);
    passed++;
  } else {
    const msg = details ? `${desc} — ${details}` : desc;
    failures.push(msg);
    console.error(`  ❌ FAIL: ${msg}`);
    failed++;
  }
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    data: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.data = payload;
      return this;
    },
    send(payload: any) {
      this.data = payload;
      return this;
    },
  };
  return res;
}

function runController(fn: any, req: any, res: any): Promise<any> {
  return new Promise((resolve) => {
    let settled = false;
    const origJson = res.json.bind(res);
    res.json = (payload: any) => {
      origJson(payload);
      if (!settled) {
        settled = true;
        resolve(null);
      }
      return res;
    };
    fn(req, res, (err: any) => {
      if (!settled) {
        settled = true;
        resolve(err || null);
      }
    });
  });
}

function buildOrderPayload(
  userId: mongoose.Types.ObjectId,
  suffix: string,
  overrides: Partial<IOrder> = {}
) {
  return {
    orderNumber: `ORD-SM-${Date.now()}-${suffix}`,
    userId,
    items: [
      {
        productId: new mongoose.Types.ObjectId(),
        variantId: new mongoose.Types.ObjectId(),
        productName: 'Test Tee',
        productImage: '/placeholder.png',
        quantity: 1,
        unitPrice: 999,
        lineTotal: 999,
        selectedSize: 'M',
        selectedColor: 'Black',
      },
    ],
    shippingAddress: {
      fullName: 'Test Customer',
      phone: '9876543210',
      addressLine1: '123 Main St',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
      addressType: 'HOME' as const,
    },
    subtotal: 999,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 999,
    currency: 'INR',
    status: 'CONFIRMED' as const,
    paymentStatus: 'PAID' as const,
    ...overrides,
  };
}

async function runTests() {
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║  Shipment & Delivery State Machine Verification Suite          ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  const cleanupOrderIds: mongoose.Types.ObjectId[] = [];
  const cleanupShipmentIds: mongoose.Types.ObjectId[] = [];
  const cleanupFulfillmentIds: mongoose.Types.ObjectId[] = [];
  const cleanupProductIds: mongoose.Types.ObjectId[] = [];
  const cleanupUserIds: mongoose.Types.ObjectId[] = [];
  const cleanupCouponIds: mongoose.Types.ObjectId[] = [];
  const cleanupEventLogs: string[] = [];

  const origDelhiverySecret = process.env.DELHIVERY_WEBHOOK_SECRET;
  const origLogisticsSecret = process.env.LOGISTICS_WEBHOOK_SECRET;
  const origNimbusSecret = process.env.NIMBUSPOST_WEBHOOK_SECRET;
  const webhookSecret = 'test_sm_webhook_secret_123';
  process.env.DELHIVERY_WEBHOOK_SECRET = webhookSecret;
  process.env.LOGISTICS_WEBHOOK_SECRET = webhookSecret;
  process.env.NIMBUSPOST_WEBHOOK_SECRET = webhookSecret;

  const adminId = new mongoose.Types.ObjectId();

  try {
    await connectSafeTestDb();
    console.log(`Connected to isolated test DB: ${mongoose.connection.name}\n`);

    // ─────────────────────────────────────────────────────────────────────────────
    // ITEM 1: createShipment PAID + READY_TO_SHIP gate
    // ─────────────────────────────────────────────────────────────────────────────
    console.log('[ITEM 1: createShipment PAID + READY_TO_SHIP GATE]');

    const unpaidOrder = await Order.create(
      buildOrderPayload(adminId, 'UNPAID', { status: 'CONFIRMED', paymentStatus: 'PENDING' })
    );
    cleanupOrderIds.push(unpaidOrder._id as mongoose.Types.ObjectId);

    const resUnpaid = createMockRes();
    const errUnpaid = await runController(
      createShipment,
      { params: { id: unpaidOrder._id.toString() }, body: { mode: 'PROVIDER' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      resUnpaid
    );
    check(errUnpaid?.statusCode === 400 && errUnpaid?.code === 'ORDER_UNPAID', '1.1 Unpaid CONFIRMED order rejected with 400 ORDER_UNPAID');
    const unpaidShipment = await Shipment.findOne({ orderId: unpaidOrder._id });
    check(unpaidShipment === null, '1.2 No shipment row created for unpaid order');

    const paidNoFulfillOrder = await Order.create(
      buildOrderPayload(adminId, 'NOFUL', { status: 'CONFIRMED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(paidNoFulfillOrder._id as mongoose.Types.ObjectId);
    const resNoFul = createMockRes();
    const errNoFul = await runController(
      createShipment,
      { params: { id: paidNoFulfillOrder._id.toString() }, body: { mode: 'PROVIDER' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      resNoFul
    );
    check(errNoFul?.statusCode === 400 && errNoFul?.code === 'FULFILLMENT_NOT_FOUND', '1.3 PAID order without fulfillment rejected with 400 FULFILLMENT_NOT_FOUND');

    const paidNotReadyOrder = await Order.create(
      buildOrderPayload(adminId, 'NOTREADY', { status: 'PROCESSING', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(paidNotReadyOrder._id as mongoose.Types.ObjectId);
    const notReadyFul = await Fulfillment.create({
      orderId: paidNotReadyOrder._id,
      userId: adminId,
      status: FulfillmentStatus.PACKED,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Test Tee',
          selectedSize: 'M',
          selectedColor: 'Black',
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
      qc: { status: 'PASSED' },
      createdBy: adminId,
      updatedBy: adminId,
    });
    cleanupFulfillmentIds.push(notReadyFul._id as mongoose.Types.ObjectId);

    const resNotReady = createMockRes();
    const errNotReady = await runController(
      createShipment,
      { params: { id: paidNotReadyOrder._id.toString() }, body: { mode: 'PROVIDER' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      resNotReady
    );
    check(errNotReady?.statusCode === 400 && errNotReady?.code === 'FULFILLMENT_NOT_READY_TO_SHIP', '1.4 PAID order not READY_TO_SHIP rejected with 400 FULFILLMENT_NOT_READY_TO_SHIP');

    const paidReadyOrder = await Order.create(
      buildOrderPayload(adminId, 'READY', { status: 'PROCESSING', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(paidReadyOrder._id as mongoose.Types.ObjectId);
    const readyFul = await Fulfillment.create({
      orderId: paidReadyOrder._id,
      userId: adminId,
      status: FulfillmentStatus.READY_TO_SHIP,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Test Tee',
          selectedSize: 'M',
          selectedColor: 'Black',
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
      qc: { status: 'PASSED' },
      createdBy: adminId,
      updatedBy: adminId,
    });
    cleanupFulfillmentIds.push(readyFul._id as mongoose.Types.ObjectId);

    const resReady = createMockRes();
    const errReady = await runController(
      createShipment,
      { params: { id: paidReadyOrder._id.toString() }, body: { mode: 'PROVIDER' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      resReady
    );
    check(errReady === null && resReady.statusCode === 201, '1.5 PAID + READY_TO_SHIP order ships normally with 201');
    const createdReadyShipment = await Shipment.findOne({ orderId: paidReadyOrder._id });
    if (createdReadyShipment) cleanupShipmentIds.push(createdReadyShipment._id as mongoose.Types.ObjectId);
    check(createdReadyShipment !== null, '1.6 Shipment row created for PAID + READY_TO_SHIP order');

    // ─────────────────────────────────────────────────────────────────────────────
    // ITEM 2 & 4: No DELIVERED from terminal/CANCELLED state + NimbusPost status mapping
    // ─────────────────────────────────────────────────────────────────────────────
    console.log('\n[ITEM 2 & 4: TERMINAL ORDER GUARD & NIMBUSPOST STATUS MAPPING]');

    check(mapNimbusTrackingStatus('undelivered') === 'NDR', '4.1 "undelivered" maps to NDR (not DELIVERED)');
    check(mapNimbusTrackingStatus('not delivered') === 'NDR', '4.2 "not delivered" maps to NDR (not DELIVERED)');
    check(mapNimbusTrackingStatus('delivery failed') === 'NDR', '4.3 "delivery failed" maps to NDR (not DELIVERED)');
    check(mapNimbusTrackingStatus('rto') === 'RTO', '4.4 "rto" maps to RTO (not DELIVERED)');
    check(mapNimbusTrackingStatus('rto delivered') === 'RTO', '4.5 "rto delivered" maps to RTO (not DELIVERED)');
    check(mapNimbusTrackingStatus('delivered') === 'DELIVERED', '4.6 "delivered" maps to DELIVERED');
    check(mapNimbusTrackingStatus('shipped') === 'SHIPPED', '4.9 "shipped" maps to SHIPPED in provider mapper');

    const cancelledOrder = await Order.create(
      buildOrderPayload(adminId, 'CANC-REF', { status: 'CANCELLED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(cancelledOrder._id as mongoose.Types.ObjectId);
    const cancelledShipment = await Shipment.create({
      orderId: cancelledOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: `AWB-CANC-${Date.now()}`,
      awbNumber: `AWB-CANC-${Date.now()}`,
      provider: 'nimbuspost',
      status: 'IN_TRANSIT',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(cancelledShipment._id as mongoose.Types.ObjectId);

    const origGetProvider = logisticsService.getProvider.bind(logisticsService);
    let mockTrackingStatus = 'DELIVERED';
    let mockTrackingHistory: any[] = [
      {
        status: 'DELIVERED',
        location: 'Doorstep',
        description: 'Fake delivered scan',
        timestamp: new Date(),
        providerEventId: `evt_fake_deliv_${Date.now()}`,
      },
    ];
    (logisticsService as any).getProvider = () => ({
      name: 'nimbuspost',
      getTracking: async () => ({
        status: mockTrackingStatus,
        history: mockTrackingHistory,
      }),
    });

    try {
      const resRefreshCanc = createMockRes();
      await runController(
        refreshTracking,
        { params: { id: cancelledOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        resRefreshCanc
      );
      const reloadedCancOrder = await Order.findById(cancelledOrder._id);
      const reloadedCancShip = await Shipment.findById(cancelledShipment._id);
      const loyaltyForCanc = await LoyaltyTransaction.find({ orderId: cancelledOrder._id });
      check(reloadedCancOrder?.status === 'CANCELLED', '2.1 CANCELLED order stays CANCELLED after "delivered" refreshTracking');
      check(reloadedCancShip?.status === 'IN_TRANSIT', '2.2 Shipment on CANCELLED order does NOT flip to DELIVERED on refreshTracking');
      check(loyaltyForCanc.length === 0, '2.3 No loyalty credited for CANCELLED order');
      check((reloadedCancShip?.trackingHistory.length || 0) === 0, '2.5 Rejected "delivered" scan for CANCELLED order appends NO history row');

      const resManualCanc = createMockRes();
      const errManualCanc = await runController(
        updateShipment,
        { params: { id: cancelledOrder._id.toString() }, body: { status: 'DELIVERED' }, user: { id: adminId.toString(), role: 'ADMIN' } },
        resManualCanc
      );
      check(errManualCanc?.statusCode === 400 && errManualCanc?.code === 'INVALID_ORDER_STATE', '2.4 updateShipment refuses DELIVERED on CANCELLED order with 400 INVALID_ORDER_STATE');

      // Test refreshTracking with "undelivered" -> NDR on a PAID SHIPPED order
      const shippedOrder = await Order.create(
        buildOrderPayload(adminId, 'SHIP-REF', { status: 'SHIPPED', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(shippedOrder._id as mongoose.Types.ObjectId);
      const shippedShipment = await Shipment.create({
        orderId: shippedOrder._id,
        userId: adminId,
        carrier: 'NimbusPost',
        trackingNumber: `AWB-SHIP-${Date.now()}`,
        awbNumber: `AWB-SHIP-${Date.now()}`,
        provider: 'nimbuspost',
        status: 'OUT_FOR_DELIVERY',
        createdBy: adminId,
        updatedBy: adminId,
        trackingHistory: [],
      });
      cleanupShipmentIds.push(shippedShipment._id as mongoose.Types.ObjectId);

      mockTrackingStatus = mapNimbusTrackingStatus('undelivered');
      mockTrackingHistory = [
        {
          status: 'NDR',
          location: 'Hub',
          description: 'Customer unavailable',
          timestamp: new Date(),
          providerEventId: `evt_ndr_${Date.now()}`,
        },
      ];
      const resUndeliv = createMockRes();
      await runController(
        refreshTracking,
        { params: { id: shippedOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        resUndeliv
      );
      const afterUndelivOrder = await Order.findById(shippedOrder._id);
      const afterUndelivShip = await Shipment.findById(shippedShipment._id);
      check(afterUndelivOrder?.status === 'SHIPPED' && afterUndelivShip?.status === 'NDR', '4.7 refreshTracking with "undelivered" sets shipment NDR and keeps order SHIPPED');
      check((afterUndelivShip?.trackingHistory.length || 0) === 1, '2.6 Accepted refreshTracking transition appends exactly one history row');

      mockTrackingStatus = mapNimbusTrackingStatus('delivered');
      mockTrackingHistory = [];
      const resDeliv = createMockRes();
      await runController(
        refreshTracking,
        { params: { id: shippedOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        resDeliv
      );
      const afterDelivOrder = await Order.findById(shippedOrder._id);
      const afterDelivShip = await Shipment.findById(shippedShipment._id);
      check(afterDelivOrder?.status === 'DELIVERED' && afterDelivShip?.status === 'DELIVERED', '4.8 refreshTracking with "delivered" on PAID SHIPPED order marks both DELIVERED');
    } finally {
      (logisticsService as any).getProvider = origGetProvider;
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // ITEM 3: Webhook terminal states & RTO/CANCELLED handling
    // ─────────────────────────────────────────────────────────────────────────────
    console.log('\n[ITEM 3: WEBHOOK TERMINAL STATES & RTO/CANCELLED]');

    const signPayload = (payload: object) =>
      crypto.createHmac('sha256', webhookSecret).update(JSON.stringify(payload)).digest('hex');

    // 3.1 Webhook DELIVERED on CANCELLED order changes nothing
    const whCancPayload = {
      awbNumber: cancelledShipment.awbNumber,
      status: 'DELIVERED',
      timestamp: Date.now(),
      providerEventId: `evt_wh_canc_${Date.now()}`,
    };
    cleanupEventLogs.push(whCancPayload.providerEventId);
    const resWhCanc = createMockRes();
    await runController(
      handleLogisticsWebhook,
      { headers: { 'x-logistics-signature': signPayload(whCancPayload) }, body: whCancPayload },
      resWhCanc
    );
    const orderAfterWhCanc = await Order.findById(cancelledOrder._id);
    const shipAfterWhCanc = await Shipment.findById(cancelledShipment._id);
    check(orderAfterWhCanc?.status === 'CANCELLED' && shipAfterWhCanc?.status === 'IN_TRANSIT', '3.1 Webhook DELIVERED for CANCELLED order changes nothing');

    // 3.2 Webhook RTO moves SHIPPED order out of SHIPPED
    const rtoOrder = await Order.create(
      buildOrderPayload(adminId, 'RTO', { status: 'SHIPPED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(rtoOrder._id as mongoose.Types.ObjectId);
    const rtoAwb = `AWB-RTO-${Date.now()}`;
    const rtoShipment = await Shipment.create({
      orderId: rtoOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: rtoAwb,
      awbNumber: rtoAwb,
      provider: 'nimbuspost',
      status: 'IN_TRANSIT',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(rtoShipment._id as mongoose.Types.ObjectId);

    const whRtoPayload = {
      awbNumber: rtoAwb,
      status: 'RTO',
      timestamp: Date.now(),
      providerEventId: `evt_wh_rto_${Date.now()}`,
    };
    cleanupEventLogs.push(whRtoPayload.providerEventId);
    const resWhRto = createMockRes();
    await runController(
      handleLogisticsWebhook,
      { headers: { 'x-logistics-signature': signPayload(whRtoPayload) }, body: whRtoPayload },
      resWhRto
    );
    const orderAfterRto = await Order.findById(rtoOrder._id);
    const shipAfterRto = await Shipment.findById(rtoShipment._id);
    check(shipAfterRto?.status === 'RTO' && orderAfterRto?.status === 'CANCELLED', '3.2 Webhook RTO sets shipment RTO and moves order out of SHIPPED to CANCELLED');

    // 3.3 Webhook DELIVERED after RTO is ignored
    const whDelivAfterRtoPayload = {
      awbNumber: rtoAwb,
      status: 'DELIVERED',
      timestamp: Date.now() + 1000,
      providerEventId: `evt_wh_deliv_rto_${Date.now()}`,
    };
    cleanupEventLogs.push(whDelivAfterRtoPayload.providerEventId);
    const resWhDelivAfterRto = createMockRes();
    await runController(
      handleLogisticsWebhook,
      { headers: { 'x-logistics-signature': signPayload(whDelivAfterRtoPayload) }, body: whDelivAfterRtoPayload },
      resWhDelivAfterRto
    );
    const shipAfterDelivRto = await Shipment.findById(rtoShipment._id);
    const orderAfterDelivRto = await Order.findById(rtoOrder._id);
    check(shipAfterDelivRto?.status === 'RTO' && orderAfterDelivRto?.status === 'CANCELLED', '3.3 Webhook DELIVERED after RTO is ignored');

    // ─────────────────────────────────────────────────────────────────────────────
    // ITEM 5: Unpaid order cannot end up with DELIVERED shipment on any path
    // ─────────────────────────────────────────────────────────────────────────────
    console.log('\n[ITEM 5: UNPAID ORDER CANNOT GET DELIVERED SHIPMENT]');

    const unpaidShipOrder = await Order.create(
      buildOrderPayload(adminId, 'UNPAID-DELIV', { status: 'SHIPPED', paymentStatus: 'PENDING' })
    );
    cleanupOrderIds.push(unpaidShipOrder._id as mongoose.Types.ObjectId);
    const unpaidShipAwb = `AWB-UNP-${Date.now()}`;
    const unpaidShipDoc = await Shipment.create({
      orderId: unpaidShipOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: unpaidShipAwb,
      awbNumber: unpaidShipAwb,
      provider: 'nimbuspost',
      status: 'OUT_FOR_DELIVERY',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(unpaidShipDoc._id as mongoose.Types.ObjectId);

    // Path A: updateShipment
    const errUpdUnpaid = await runController(
      updateShipment,
      { params: { id: unpaidShipOrder._id.toString() }, body: { status: 'DELIVERED' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      createMockRes()
    );
    const shipAfterUpdUnpaid = await Shipment.findById(unpaidShipDoc._id);
    check(errUpdUnpaid?.statusCode === 400 && errUpdUnpaid?.code === 'ORDER_NOT_PAID' && shipAfterUpdUnpaid?.status === 'OUT_FOR_DELIVERY', '5.1 updateShipment refuses DELIVERED on unpaid order and leaves shipment untouched');

    // Path B: handleLogisticsWebhook
    const whUnpaidDelivPayload = {
      awbNumber: unpaidShipAwb,
      status: 'DELIVERED',
      timestamp: Date.now(),
      providerEventId: `evt_wh_unpaid_${Date.now()}`,
    };
    cleanupEventLogs.push(whUnpaidDelivPayload.providerEventId);
    await runController(
      handleLogisticsWebhook,
      { headers: { 'x-logistics-signature': signPayload(whUnpaidDelivPayload) }, body: whUnpaidDelivPayload },
      createMockRes()
    );
    const shipAfterWhUnpaid = await Shipment.findById(unpaidShipDoc._id);
    check(shipAfterWhUnpaid?.status === 'OUT_FOR_DELIVERY', '5.2 Webhook DELIVERED on unpaid order leaves shipment status untouched');

    // Path C: refreshTracking
    (logisticsService as any).getProvider = () => ({
      name: 'nimbuspost',
      getTracking: async () => ({ status: 'DELIVERED', history: [] }),
    });
    try {
      await runController(
        refreshTracking,
        { params: { id: unpaidShipOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        createMockRes()
      );
      const shipAfterRefUnpaid = await Shipment.findById(unpaidShipDoc._id);
      check(shipAfterRefUnpaid?.status === 'OUT_FOR_DELIVERY', '5.3 refreshTracking DELIVERED on unpaid order leaves shipment status untouched');
    } finally {
      (logisticsService as any).getProvider = origGetProvider;
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // ITEM 2, 3, 5, 6: WEBHOOK NDR, updateShipment GATES, markReadyToShip, PREPAID PROVIDERS
    // ─────────────────────────────────────────────────────────────────────────────
    console.log('\n[ITEMS 2, 3, 5, 6: WEBHOOK NDR, updateShipment GATES, markReadyToShip, PREPAID]');

    // Webhook "not delivered" -> NDR
    const ndrAwb = `AWB-NDR-${Date.now()}`;
    const ndrOrder = await Order.create(
      buildOrderPayload(adminId, 'NDR-WH', { status: 'SHIPPED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(ndrOrder._id as mongoose.Types.ObjectId);
    const ndrShipment = await Shipment.create({
      orderId: ndrOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: ndrAwb,
      awbNumber: ndrAwb,
      provider: 'nimbuspost',
      status: 'OUT_FOR_DELIVERY',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(ndrShipment._id as mongoose.Types.ObjectId);

    const whNdrPayload = {
      awbNumber: ndrAwb,
      status: 'not delivered',
      timestamp: Date.now(),
      providerEventId: `evt_wh_ndr_${Date.now()}`,
    };
    cleanupEventLogs.push(whNdrPayload.providerEventId);
    await runController(
      handleLogisticsWebhook,
      { headers: { 'x-logistics-signature': signPayload(whNdrPayload) }, body: whNdrPayload },
      createMockRes()
    );
    const shipAfterNdr = await Shipment.findById(ndrShipment._id);
    check(shipAfterNdr?.status === 'NDR', '2.7 Webhook "not delivered" maps to NDR');

    // updateShipment transition gates: DELIVERED -> SHIPPED and CANCELLED -> PENDING rejected; valid forward works
    const delivShipOrder = await Order.create(
      buildOrderPayload(adminId, 'UPD-DELIV', { status: 'DELIVERED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(delivShipOrder._id as mongoose.Types.ObjectId);
    const delivShip = await Shipment.create({
      orderId: delivShipOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: `AWB-UD-${Date.now()}`,
      awbNumber: `AWB-UD-${Date.now()}`,
      provider: 'nimbuspost',
      status: 'DELIVERED',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(delivShip._id as mongoose.Types.ObjectId);

    const errDelivToShipped = await runController(
      updateShipment,
      { params: { id: delivShipOrder._id.toString() }, body: { status: 'SHIPPED' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      createMockRes()
    );
    check(errDelivToShipped?.statusCode === 400 && errDelivToShipped?.code === 'INVALID_SHIPMENT_TRANSITION', '3.4 updateShipment rejects DELIVERED -> SHIPPED');

    const cancPendOrder = await Order.create(
      buildOrderPayload(adminId, 'UPD-CANC', { status: 'CANCELLED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(cancPendOrder._id as mongoose.Types.ObjectId);
    const cancPendShip = await Shipment.create({
      orderId: cancPendOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: `AWB-UC-${Date.now()}`,
      awbNumber: `AWB-UC-${Date.now()}`,
      provider: 'nimbuspost',
      status: 'CANCELLED',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(cancPendShip._id as mongoose.Types.ObjectId);

    const errCancToPending = await runController(
      updateShipment,
      { params: { id: cancPendOrder._id.toString() }, body: { status: 'PENDING' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      createMockRes()
    );
    check(errCancToPending?.statusCode === 400 && errCancToPending?.code === 'INVALID_SHIPMENT_TRANSITION', '3.5 updateShipment rejects CANCELLED -> PENDING');

    const resForwardUpd = createMockRes();
    const errForwardUpd = await runController(
      updateShipment,
      { params: { id: ndrOrder._id.toString() }, body: { status: 'DELIVERED' }, user: { id: adminId.toString(), role: 'ADMIN' } },
      resForwardUpd
    );
    const ndrShipAfterDeliv = await Shipment.findById(ndrShipment._id);
    check(errForwardUpd === null && resForwardUpd.statusCode === 200 && ndrShipAfterDeliv?.status === 'DELIVERED', '3.6 updateShipment valid forward transition NDR -> DELIVERED succeeds');

    // Item 5: markReadyToShip PAID check before getOrCreateFulfillment
    const unpaidRtsOrder = await Order.create(
      buildOrderPayload(adminId, 'RTS-UNP', { status: 'CONFIRMED', paymentStatus: 'PENDING' })
    );
    cleanupOrderIds.push(unpaidRtsOrder._id as mongoose.Types.ObjectId);
    const resUnpaidRts = createMockRes();
    await markReadyToShip(
      { params: { id: unpaidRtsOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } } as any,
      resUnpaidRts
    );
    const unpaidRtsFulfillment = await Fulfillment.findOne({ orderId: unpaidRtsOrder._id });
    check(resUnpaidRts.statusCode === 400 && unpaidRtsFulfillment === null, '5.4 Unpaid markReadyToShip returns 400 and creates NO fulfillment row');

    const paidRtsOrder = await Order.create(
      buildOrderPayload(adminId, 'RTS-PAID', { status: 'PROCESSING', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(paidRtsOrder._id as mongoose.Types.ObjectId);
    const paidRtsFul = await Fulfillment.create({
      orderId: paidRtsOrder._id,
      userId: adminId,
      status: FulfillmentStatus.QC_PASSED,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Test Tee',
          selectedSize: 'M',
          selectedColor: 'Black',
          quantityOrdered: 1,
          quantityPicked: 1,
          quantityPacked: 1,
        },
      ],
      qc: { status: 'PASSED' },
      createdBy: adminId,
      updatedBy: adminId,
    });
    cleanupFulfillmentIds.push(paidRtsFul._id as mongoose.Types.ObjectId);
    const resPaidRts = createMockRes();
    await markReadyToShip(
      { params: { id: paidRtsOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } } as any,
      resPaidRts
    );
    check(resPaidRts.statusCode === 200 && resPaidRts.data?.data?.status === FulfillmentStatus.READY_TO_SHIP, '5.5 PAID + QC-passed markReadyToShip succeeds with 200');

    // Item 6: Dead COD mapping always sends Prepaid even with nonzero codAmount
    const origNimbusWh = nimbusPostClient.getPrimaryWarehouseId;
    const origNimbusCreate = nimbusPostClient.createShipment;
    const origAxiosPost = axios.post;
    const origDelhiveryToken = process.env.DELHIVERY_API_TOKEN;
    process.env.DELHIVERY_API_TOKEN = 'test_delhivery_token';
    let capturedNimbusPaymentMode: string | undefined;
    let capturedDelhiveryPayload: any;
    (nimbusPostClient as any).getPrimaryWarehouseId = async () => 1;
    (nimbusPostClient as any).createShipment = async (payload: any) => {
      capturedNimbusPaymentMode = payload.payment_mode;
      return { data: { booking: { awb: 'AWB-NP-PRE', order_id: 1, courier_name: 'MockNP' } } };
    };
    (axios as any).post = async (_url: string, data: string) => {
      const parsed = new URLSearchParams(data);
      capturedDelhiveryPayload = JSON.parse(parsed.get('data') || '{}');
      return { data: { packages: [{ waybill: 'AWB-DL-PRE' }] } };
    };
    try {
      const np = new NimbusPostLogisticsProvider();
      await np.createShipment({
        orderId: 'o1',
        orderNumber: 'ORD-NP',
        recipient: { fullName: 'A', phone: '9876543210', addressLine1: '1', city: 'C', state: 'S', postalCode: '560001', country: 'India' },
        items: [{ productName: 'T', quantity: 1, unitPrice: 100 }],
        codAmount: 500,
      });
      const dl = new DelhiveryLogisticsProvider();
      await dl.createShipment({
        orderId: 'o2',
        orderNumber: 'ORD-DL',
        recipient: { fullName: 'A', phone: '9876543210', addressLine1: '1', city: 'C', state: 'S', postalCode: '560001', country: 'India' },
        items: [{ productName: 'T', quantity: 1, unitPrice: 100 }],
        codAmount: 500,
      });
      check(capturedNimbusPaymentMode === 'prepaid', '7.1 NimbusPost always sends payment_mode: prepaid even with nonzero codAmount');
      check(
        capturedDelhiveryPayload?.shipments?.[0]?.payment_mode === 'Prepaid' &&
          capturedDelhiveryPayload?.shipments?.[0]?.cod_amount === 0,
        '7.2 Delhivery always sends payment_mode: Prepaid and cod_amount: 0'
      );
    } finally {
      (nimbusPostClient as any).getPrimaryWarehouseId = origNimbusWh;
      (nimbusPostClient as any).createShipment = origNimbusCreate;
      (axios as any).post = origAxiosPost;
      process.env.DELHIVERY_API_TOKEN = origDelhiveryToken;
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // ITEM 1 FOLLOW-UP: FULL RTO SETTLEMENT (§6.x)
    // ─────────────────────────────────────────────────────────────────────────────
    console.log('\n[ITEM 1 FOLLOW-UP: FULL RTO SETTLEMENT (§6.x)]');

    const rtoCustomer = await User.create({
      name: 'RTO Customer',
      email: `rto_customer_${Date.now()}@example.com`,
      passwordHash: 'hash123',
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
    });
    cleanupUserIds.push(rtoCustomer._id as mongoose.Types.ObjectId);

    const createdProd = await createTestProduct({
      name: `RTO Tee ${Date.now()}`,
      variants: [{ size: 'M', color: 'Black', stock: 5 }],
    });
    const testProd = createdProd.product;
    cleanupProductIds.push(testProd._id as mongoose.Types.ObjectId);
    const prodVariantId = testProd.variants[0]._id as mongoose.Types.ObjectId;

    const rtoCoupon = await Coupon.create({
      code: `RTOCPN${Date.now()}`.slice(0, 16),
      discountType: DiscountType.FIXED,
      discountValue: 100,
      usedCount: 1,
      reservedCount: 0,
      status: CouponStatus.ACTIVE,
    });
    cleanupCouponIds.push(rtoCoupon._id as mongoose.Types.ObjectId);

    const settleOrder = await Order.create({
      orderNumber: `ORD-RTO-SETTLE-${Date.now()}`,
      userId: rtoCustomer._id,
      items: [
        {
          productId: testProd._id,
          variantId: prodVariantId,
          productName: testProd.name,
          productImage: '/placeholder.png',
          quantity: 2,
          unitPrice: 500,
          lineTotal: 1000,
          selectedSize: testProd.variants[0].size,
          selectedColor: testProd.variants[0].color,
        },
      ],
      shippingAddress: {
        fullName: 'RTO Customer',
        phone: '9876543210',
        addressLine1: '123 Main St',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1000,
      discount: 100,
      shipping: 0,
      tax: 0,
      total: 900,
      loyaltyPointsUsed: 50,
      currency: 'INR',
      status: 'SHIPPED',
      paymentStatus: 'PAID',
      couponCode: rtoCoupon.code,
      couponId: rtoCoupon._id,
    });
    cleanupOrderIds.push(settleOrder._id as mongoose.Types.ObjectId);

    await InventoryTransaction.create({
      productId: testProd._id,
      variantId: prodVariantId,
      type: 'SALE',
      quantity: 2,
      reason: 'Order payment captured',
      orderId: settleOrder._id,
    });

    await CouponUsage.create({
      couponId: rtoCoupon._id,
      userId: rtoCustomer._id,
      orderId: settleOrder._id,
      discountAmount: 100,
      status: CouponUsageStatus.CONFIRMED,
      confirmedAt: new Date(),
    });

    await LoyaltyTransaction.create({
      userId: rtoCustomer._id,
      orderId: settleOrder._id,
      type: LoyaltyTransactionType.REDEEM,
      source: LoyaltyTransactionSource.CHECKOUT_REDEMPTION,
      points: -50,
      balanceAfter: 0,
      status: LoyaltyTransactionStatus.CREDITED,
      reason: 'Redeemed at checkout',
    });

    const settlePayment = await Payment.create({
      orderId: settleOrder._id,
      userId: rtoCustomer._id,
      amount: 900,
      currency: 'INR',
      status: 'CAPTURED',
      provider: 'RAZORPAY',
    });
    await PaymentAttempt.create({
      orderId: settleOrder._id,
      paymentId: settlePayment._id,
      amount: 900,
      status: 'CAPTURED',
      razorpayOrderId: `order_rzp_${Date.now()}`,
      razorpayPaymentId: `pay_rzp_${Date.now()}`,
    });

    await Invoice.create({
      invoiceNumber: `INV-RTO-${Date.now()}`,
      orderId: settleOrder._id,
      orderNumber: settleOrder.orderNumber,
      userId: rtoCustomer._id,
      status: InvoiceStatus.ISSUED,
      issuedAt: new Date(),
      itemsSnapshot: [
        {
          invoiceLineId: `line_rto_${Date.now()}`,
          productId: testProd._id,
          productName: testProd.name,
          productImage: '/placeholder.png',
          selectedSize: testProd.variants[0].size,
          selectedColor: testProd.variants[0].color,
          quantity: 2,
          unitPrice: 500,
          lineTotal: 1000,
        },
      ],
      subtotal: 1000,
      discount: 100,
      shipping: 0,
      tax: 0,
      total: 900,
      currency: 'INR',
      customerSnapshot: { name: 'RTO Customer', email: rtoCustomer.email },
      billingAddressSnapshot: settleOrder.shippingAddress,
      shippingAddressSnapshot: settleOrder.shippingAddress,
      paymentSnapshot: { provider: 'RAZORPAY', status: 'PAID', amount: 900, currency: 'INR' },
    });

    const settleAwb = `AWB-RTO-SET-${Date.now()}`;
    const settleShip = await Shipment.create({
      orderId: settleOrder._id,
      userId: rtoCustomer._id,
      carrier: 'NimbusPost',
      trackingNumber: settleAwb,
      awbNumber: settleAwb,
      provider: 'nimbuspost',
      status: 'IN_TRANSIT',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(settleShip._id as mongoose.Types.ObjectId);

    const origCreateRefund = (razorpayProvider as any).createRefund;
    const origNotify = notificationService.notify.bind(notificationService);
    const notifiedEvents: string[] = [];
    (razorpayProvider as any).createRefund = async () => ({
      id: `rfnd_mock_${Date.now()}`,
      status: 'processed',
    });
    (notificationService as any).notify = (params: any) => {
      notifiedEvents.push(params.eventType);
      return origNotify(params);
    };

    try {
      const whSettlePayload = {
        awbNumber: settleAwb,
        status: 'RTO',
        timestamp: Date.now(),
        providerEventId: `evt_rto_settle_${Date.now()}`,
      };
      cleanupEventLogs.push(whSettlePayload.providerEventId);
      await runController(
        handleLogisticsWebhook,
        { headers: { 'x-logistics-signature': signPayload(whSettlePayload) }, body: whSettlePayload },
        createMockRes()
      );

      const finalOrder = await Order.findById(settleOrder._id);
      const refunds = await Refund.find({ orderId: settleOrder._id });
      const reloadedProd = await Product.findById(testProd._id);
      const restoreLoyalty = await LoyaltyTransaction.findOne({ orderId: settleOrder._id, type: LoyaltyTransactionType.REVERSAL });
      const reloadedCouponUsage = await CouponUsage.findOne({ orderId: settleOrder._id });
      const reloadedCoupon = await Coupon.findById(rtoCoupon._id);
      const creditNote = await CreditNote.findOne({ orderId: settleOrder._id });

      check(finalOrder?.status === 'CANCELLED', '6.1 PAID RTO webhook transitions order to CANCELLED');
      check(refunds.length === 1 && refunds[0].amount === 900 && refunds[0].status === 'PROCESSED', '6.2 Refund row created for full paid amount (900)');
      check(reloadedProd?.variants[0].stock === 7, '6.3 Inventory restored (+2 back to 7)');
      check(restoreLoyalty !== null && restoreLoyalty.points === 50, '6.4 Redeemed loyalty points (50) restored');
      check(reloadedCouponUsage?.status === CouponUsageStatus.RELEASED && reloadedCoupon?.usedCount === 0, '6.5 Confirmed coupon usage RELEASED and usedCount decremented');
      check(creditNote !== null && creditNote.totalRefundAmount === 900, '6.6 CreditNote issued for existing Invoice');
      check(
        Boolean(finalOrder?.cancellationOperations?.some((op) => op.operationId === `full_cancel_${settleOrder._id}` && op.status === 'COMPLETED')),
        '6.7 cancellationOperations entry recorded as COMPLETED'
      );
      check(notifiedEvents.includes('ORDER_CANCELLED'), '6.8 ORDER_CANCELLED notification dispatched');

      // Second RTO event via webhook (different providerEventId) must create NO second refund
      const whSettleDupPayload = {
        awbNumber: settleAwb,
        status: 'RTO',
        timestamp: Date.now() + 1000,
        providerEventId: `evt_rto_settle_dup_${Date.now()}`,
      };
      cleanupEventLogs.push(whSettleDupPayload.providerEventId);
      await runController(
        handleLogisticsWebhook,
        { headers: { 'x-logistics-signature': signPayload(whSettleDupPayload) }, body: whSettleDupPayload },
        createMockRes()
      );
      const refundsAfterDup = await Refund.find({ orderId: settleOrder._id });
      check(refundsAfterDup.length === 1, '6.9 Second RTO event creates NO second refund');

      // ─────────────────────────────────────────────────────────────────────────────
      // SECTION 8: R1 (FAILED NO-CAPTURE + HEALTH), R2 (full_cancel_ KEY), ITEM 3 (TERMINAL TRACKING)
      // ─────────────────────────────────────────────────────────────────────────────
      console.log('\n[SECTION 8: R1, R2, AND TERMINAL SHIPMENT TRACKING GUARD]');

      // 8.6-8.7 (R2): Refund gatewayIdempotencyKey matches sweeper's full_cancel_ lookup key
      const expectedOpHash = crypto
        .createHash('sha256')
        .update(`${settleOrder._id}_full_cancel_${settleOrder._id}`)
        .digest('hex')
        .slice(0, 24);
      const expectedRefundKey = `rfnd_op_${expectedOpHash}`;
      check(
        refundsAfterDup[0].gatewayIdempotencyKey === expectedRefundKey,
        '8.6 Refund gatewayIdempotencyKey uses full_cancel_<orderId> (not rto_settlement_)'
      );
      const sweeperFoundRefund = await Refund.findOne({
        orderId: settleOrder._id,
        $or: [
          { gatewayIdempotencyKey: expectedRefundKey },
          { idempotencyKey: new RegExp(`^${expectedRefundKey}`) },
        ],
      });
      check(
        sweeperFoundRefund !== null && sweeperFoundRefund._id.toString() === refundsAfterDup[0]._id.toString(),
        '8.7 Sweeper-style lookup by full_cancel_ finds the exact RTO refund'
      );
    } finally {
      (razorpayProvider as any).createRefund = origCreateRefund;
      (notificationService as any).notify = origNotify;
    }

    // 8.1-8.4 (R1): PAID RTO order with NO CAPTURED payment -> FAILED, refundAmount preserved, health surfaced, isRefundPending: true
    const noCapOrder = await Order.create({
      orderNumber: `ORD-RTO-NOCAP-${Date.now()}`,
      userId: rtoCustomer._id,
      items: [
        {
          productId: testProd._id,
          variantId: prodVariantId,
          productName: testProd.name,
          productImage: '/placeholder.png',
          quantity: 1,
          unitPrice: 750,
          lineTotal: 750,
          selectedSize: testProd.variants[0].size,
          selectedColor: testProd.variants[0].color,
        },
      ],
      shippingAddress: settleOrder.shippingAddress,
      subtotal: 750,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 750,
      currency: 'INR',
      status: 'SHIPPED',
      paymentStatus: 'PAID',
    });
    cleanupOrderIds.push(noCapOrder._id as mongoose.Types.ObjectId);
    const noCapAwb = `AWB-NOCAP-${Date.now()}`;
    const noCapShip = await Shipment.create({
      orderId: noCapOrder._id,
      userId: rtoCustomer._id,
      carrier: 'NimbusPost',
      trackingNumber: noCapAwb,
      awbNumber: noCapAwb,
      provider: 'nimbuspost',
      status: 'IN_TRANSIT',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(noCapShip._id as mongoose.Types.ObjectId);

    const capturedNotifs: any[] = [];
    const origNotifyR1 = notificationService.notify.bind(notificationService);
    (notificationService as any).notify = (params: any) => {
      capturedNotifs.push(params);
      return origNotifyR1(params);
    };
    try {
      const whNoCapPayload = {
        awbNumber: noCapAwb,
        status: 'RTO',
        timestamp: Date.now(),
        providerEventId: `evt_rto_nocap_${Date.now()}`,
      };
      cleanupEventLogs.push(whNoCapPayload.providerEventId);
      await runController(
        handleLogisticsWebhook,
        { headers: { 'x-logistics-signature': signPayload(whNoCapPayload) }, body: whNoCapPayload },
        createMockRes()
      );
    } finally {
      (notificationService as any).notify = origNotifyR1;
    }

    const noCapOrderAfter = await Order.findById(noCapOrder._id);
    const noCapOp = noCapOrderAfter?.cancellationOperations?.find(
      (op) => op.operationId === `full_cancel_${noCapOrder._id}`
    );
    check(noCapOp?.status === 'FAILED', '8.1 PAID RTO with no CAPTURED payment marks op FAILED (not COMPLETED or PENDING)');
    check(noCapOp?.refundAmount === 750, '8.2 PAID RTO no-capture op preserves refundAmount === order.total (750)');

    const healthReport = await getPaymentHealthReport();
    check(
      healthReport.recovery.failedCancellations >= 1 &&
        healthReport.alerts.some((a) => a.includes('FAILED state') && a.includes('cancellation operation')),
      '8.3 getPaymentHealthReport counts failedCancellations and emits critical alert'
    );

    const noCapCancelNotif = capturedNotifs.find(
      (n) => n.eventType === 'ORDER_CANCELLED' && n.entityId?.toString() === noCapOrder._id.toString()
    );
    check(
      noCapCancelNotif?.data?.isRefundPending === true,
      '8.4 Customer ORDER_CANCELLED notification sets isRefundPending: true for PAID no-capture RTO'
    );

    // 8.5 (R1 regression guard): Unpaid RTO order -> op still COMPLETED
    const unpaidRtoOrder = await Order.create(
      buildOrderPayload(adminId, 'RTO-UNP-OK', { status: 'SHIPPED', paymentStatus: 'PENDING' })
    );
    cleanupOrderIds.push(unpaidRtoOrder._id as mongoose.Types.ObjectId);
    const unpaidRtoAwb = `AWB-RTO-UNP-${Date.now()}`;
    const unpaidRtoShip = await Shipment.create({
      orderId: unpaidRtoOrder._id,
      userId: adminId,
      carrier: 'NimbusPost',
      trackingNumber: unpaidRtoAwb,
      awbNumber: unpaidRtoAwb,
      provider: 'nimbuspost',
      status: 'IN_TRANSIT',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(unpaidRtoShip._id as mongoose.Types.ObjectId);

    const whUnpaidRtoPayload = {
      awbNumber: unpaidRtoAwb,
      status: 'RTO',
      timestamp: Date.now(),
      providerEventId: `evt_rto_unp_ok_${Date.now()}`,
    };
    cleanupEventLogs.push(whUnpaidRtoPayload.providerEventId);
    await runController(
      handleLogisticsWebhook,
      { headers: { 'x-logistics-signature': signPayload(whUnpaidRtoPayload) }, body: whUnpaidRtoPayload },
      createMockRes()
    );
    const unpaidRtoOrderAfter = await Order.findById(unpaidRtoOrder._id);
    const unpaidRtoOp = unpaidRtoOrderAfter?.cancellationOperations?.find(
      (op) => op.operationId === `full_cancel_${unpaidRtoOrder._id}`
    );
    check(unpaidRtoOp?.status === 'COMPLETED', '8.5 Unpaid RTO order still settles as COMPLETED');

    // 8.8-8.9 (Item 3): Terminal manual shipments immutable to tracking-only edits; non-terminal manual allows AWB correction; provider shipments block manual tracking edits
    const cancManualOrder = await Order.create(
      buildOrderPayload(adminId, 'TERM-MAN-AWB', { status: 'CANCELLED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(cancManualOrder._id as mongoose.Types.ObjectId);
    const origCancAwb = `AWB-CANC-MAN-${Date.now()}`;
    const cancManualShip = await Shipment.create({
      orderId: cancManualOrder._id,
      userId: adminId,
      carrier: 'Delhivery',
      trackingNumber: origCancAwb,
      awbNumber: origCancAwb,
      provider: 'manual',
      status: 'CANCELLED',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(cancManualShip._id as mongoose.Types.ObjectId);
    const errTermTrackEdit = await runController(
      updateShipment,
      {
        params: { id: cancManualOrder._id.toString() },
        body: { carrier: 'TamperedCarrier', trackingNumber: 'AWB-TAMPERED' },
        user: { id: adminId.toString(), role: 'ADMIN' },
      },
      createMockRes()
    );
    const cancShipAfterTrackEdit = await Shipment.findById(cancManualShip._id);
    check(
      errTermTrackEdit?.statusCode === 400 &&
        errTermTrackEdit?.code === 'INVALID_SHIPMENT_TRANSITION' &&
        cancShipAfterTrackEdit?.awbNumber === origCancAwb,
      '8.8 Tracking-only edit on CANCELLED manual shipment rejected with 400 and AWB unchanged'
    );

    const errProvTrackEdit = await runController(
      updateShipment,
      {
        params: { id: cancPendOrder._id.toString() },
        body: { carrier: 'TamperedCarrier', trackingNumber: 'AWB-TAMPERED' },
        user: { id: adminId.toString(), role: 'ADMIN' },
      },
      createMockRes()
    );
    check(
      errProvTrackEdit?.statusCode === 400 && errProvTrackEdit?.code === 'PROVIDER_SHIPMENT_TRACKING_IMMUTABLE',
      '8.8b Tracking-only edit on provider-managed nimbuspost shipment rejected with PROVIDER_SHIPMENT_TRACKING_IMMUTABLE'
    );

    const nonTermOrder = await Order.create(
      buildOrderPayload(adminId, 'NONTERM-AWB', { status: 'SHIPPED', paymentStatus: 'PAID' })
    );
    cleanupOrderIds.push(nonTermOrder._id as mongoose.Types.ObjectId);
    const nonTermShip = await Shipment.create({
      orderId: nonTermOrder._id,
      userId: adminId,
      carrier: 'Delhivery',
      trackingNumber: `AWB-ORIG-${Date.now()}`,
      awbNumber: `AWB-ORIG-${Date.now()}`,
      provider: 'manual',
      status: 'IN_TRANSIT',
      createdBy: adminId,
      updatedBy: adminId,
      trackingHistory: [],
    });
    cleanupShipmentIds.push(nonTermShip._id as mongoose.Types.ObjectId);

    const resNonTermTrackEdit = createMockRes();
    const errNonTermTrackEdit = await runController(
      updateShipment,
      {
        params: { id: nonTermOrder._id.toString() },
        body: { carrier: 'CorrectedCarrier', trackingNumber: 'AWB-CORRECTED-123' },
        user: { id: adminId.toString(), role: 'ADMIN' },
      },
      resNonTermTrackEdit
    );
    const nonTermShipAfter = await Shipment.findById(nonTermShip._id);
    check(
      errNonTermTrackEdit === null &&
        resNonTermTrackEdit.statusCode === 200 &&
        nonTermShipAfter?.awbNumber === 'AWB-CORRECTED-123' &&
        nonTermShipAfter?.carrier === 'CorrectedCarrier',
      '8.9 Tracking-only edit on IN_TRANSIT shipment succeeds with 200 and updates AWB/carrier'
    );

    // ───────────────────────────────────────────────────────────────────────────
    // SECTION 9: E5 SHIPMENT CLAIM-BEFORE-BOOK & CANCEL DEDUPE + D2 WIPE AUDIT
    // ───────────────────────────────────────────────────────────────────────────
    console.log('\n[SECTION 9: E5 SHIPMENT CLAIM-BEFORE-BOOK, CANCEL DEDUPE & D2 AUDIT]');
    const e5Order = await Order.create({
      orderNumber: `ORD-E5-${Date.now()}`,
      userId: rtoCustomer._id,
      items: [
        {
          productId: testProd._id,
          variantId: testProd.variants[0]._id,
          productName: testProd.name,
          productImage: '/p.png',
          quantity: 1,
          unitPrice: 500,
          lineTotal: 500,
          selectedSize: testProd.variants[0].size,
          selectedColor: testProd.variants[0].color,
        },
      ],
      shippingAddress: settleOrder.shippingAddress,
      subtotal: 500,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 500,
      currency: 'INR',
      status: 'PROCESSING',
      paymentStatus: 'PAID',
    });
    cleanupOrderIds.push(e5Order._id as mongoose.Types.ObjectId);
    const e5Ful = await Fulfillment.create({
      orderId: e5Order._id,
      userId: adminId,
      status: FulfillmentStatus.READY_TO_SHIP,
      qc: { status: 'PASSED' },
      createdBy: adminId,
      updatedBy: adminId,
      items: [],
    });
    cleanupFulfillmentIds.push(e5Ful._id as mongoose.Types.ObjectId);

    let providerCreateCount = 0;
    let providerCancelCount = 0;
    const origGetProviderE5 = logisticsService.getProvider.bind(logisticsService);
    (logisticsService as any).getProvider = () => ({
      name: 'nimbuspost',
      createShipment: async () => {
        providerCreateCount++;
        await new Promise((r) => setTimeout(r, 40));
        return {
          carrier: 'NimbusPost',
          awbNumber: `AWB-E5-${Date.now()}`,
          providerShipmentId: `PS-E5-${Date.now()}`,
          trackingUrl: 'https://virasatclub.com/track/e5',
        };
      },
      cancelShipment: async () => {
        providerCancelCount++;
      },
    });

    await Shipment.init();
    const { expireStaleShipmentClaims } = await import('../controllers/shipmentController');

    const createValidProviderQuote = async (ord: IOrder) =>
      CourierQuote.create({
        orderId: ord._id,
        orderNumber: ord.orderNumber,
        provider: 'nimbuspost',
        originPostalCode: '229402',
        destinationPostalCode: '560001',
        orderValuePaise: 50000,
        paymentMode: 'prepaid',
        packageDetails: { weightGrams: 500, lengthCm: 30, widthCm: 25, heightCm: 5 },
        packageFingerprint: `fp_sm_${ord._id}`,
        availableCouriers: [
          {
            courierId: '14',
            courierCode: 'DELHIVERY',
            courierName: 'Delhivery Air',
            chargeableWeightGrams: 500,
            forwardRatePaise: 6500,
            codChargesPaise: 0,
            surchargesPaise: 0,
            totalRatePaise: 6500,
            totalRateRupees: 65,
          },
        ],
        excludedCouriers: [],
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        createdBy: adminId,
      });

    const e5Quote = await createValidProviderQuote(e5Order);

    try {
      const r1 = createMockRes();
      const r2 = createMockRes();
      const [errR1, errR2] = await Promise.all([
        runController(
          createShipment as any,
          {
            params: { id: e5Order._id.toString() },
            headers: { 'idempotency-key': `ship-key-1-${Date.now()}` },
            body: {
              mode: 'PROVIDER',
              provider: 'nimbuspost',
              quoteId: e5Quote._id.toString(),
              courierId: '14',
              quotedRatePaise: 6500,
              weightGrams: 500,
              lengthCm: 30,
              widthCm: 25,
              heightCm: 5,
            },
            user: { id: adminId.toString(), role: 'ADMIN' },
          },
          r1
        ),
        runController(
          createShipment as any,
          {
            params: { id: e5Order._id.toString() },
            headers: { 'idempotency-key': `ship-key-2-${Date.now()}` },
            body: {
              mode: 'PROVIDER',
              provider: 'nimbuspost',
              quoteId: e5Quote._id.toString(),
              courierId: '14',
              quotedRatePaise: 6500,
              weightGrams: 500,
              lengthCm: 30,
              widthCm: 25,
              heightCm: 5,
            },
            user: { id: adminId.toString(), role: 'ADMIN' },
          },
          r2
        ),
      ]);
      const e5Ship = await Shipment.findOne({ orderId: e5Order._id });
      if (e5Ship) cleanupShipmentIds.push(e5Ship._id as mongoose.Types.ObjectId);
      const r1Code = errR1 ? errR1.statusCode : r1.statusCode;
      const r2Code = errR2 ? errR2.statusCode : r2.statusCode;
      const codesSorted = [r1Code, r2Code].sort();
      check(
        providerCreateCount === 1 &&
          Boolean(e5Ship && e5Ship.status === 'LABEL_CREATED') &&
          codesSorted.includes(201) &&
          (codesSorted.includes(409) || codesSorted.includes(200)),
        '9.1 Concurrent createShipment claims row before booking (201 + 409/200) and invokes provider once'
      );

      const cancelKey = `cancel-ship-${Date.now()}`;
      const c1 = createMockRes();
      const c2 = createMockRes();
      const [errC1, errC2] = await Promise.all([
        runController(
          cancelShipment as any,
          {
            params: { id: e5Order._id.toString() },
            headers: { 'idempotency-key': cancelKey },
            user: { id: adminId.toString(), role: 'ADMIN' },
          },
          c1
        ),
        runController(
          cancelShipment as any,
          {
            params: { id: e5Order._id.toString() },
            headers: { 'idempotency-key': cancelKey },
            user: { id: adminId.toString(), role: 'ADMIN' },
          },
          c2
        ),
      ]);
      const c1Code = errC1 ? errC1.statusCode : c1.statusCode;
      const c2Code = errC2 ? errC2.statusCode : c2.statusCode;
      check(
        providerCancelCount === 1 &&
          [c1Code, c2Code].includes(200) &&
          [200, 409].includes(c1Code) &&
          [200, 409].includes(c2Code),
        '9.2 Concurrent cancelShipment dedupes atomically and cancels with provider exactly once'
      );

      // 9.4 Stale PENDING claim (>15m) does not block retry, and sweeper leaves LABEL_CREATED untouched
      const staleOrder = await Order.create(
        buildOrderPayload(adminId, 'STALE_CLAIM', { status: 'PROCESSING', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(staleOrder._id as mongoose.Types.ObjectId);
      const staleFul = await Fulfillment.create({
        orderId: staleOrder._id,
        userId: adminId,
        status: FulfillmentStatus.READY_TO_SHIP,
        qc: { status: 'PASSED' },
        createdBy: adminId,
        updatedBy: adminId,
        items: [],
      });
      cleanupFulfillmentIds.push(staleFul._id as mongoose.Types.ObjectId);
      await Shipment.create({
        orderId: staleOrder._id,
        userId: rtoCustomer._id,
        carrier: 'PENDING',
        trackingNumber: `PENDING_${staleOrder._id}`,
        awbNumber: `PENDING_${staleOrder._id}`,
        provider: 'nimbuspost',
        status: 'PENDING',
        claimedAt: new Date(Date.now() - 20 * 60_000),
        createdBy: adminId,
        updatedBy: adminId,
      });
      const staleQuote = await createValidProviderQuote(staleOrder);
      const rStale = createMockRes();
      const errStale = await runController(
        createShipment as any,
        {
          params: { id: staleOrder._id.toString() },
          headers: { 'idempotency-key': `stale-retry-1-${Date.now()}` },
          body: {
            mode: 'PROVIDER',
            provider: 'nimbuspost',
            quoteId: staleQuote._id.toString(),
            courierId: '14',
            quotedRatePaise: 6500,
            weightGrams: 500,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 5,
          },
          user: { id: adminId.toString(), role: 'ADMIN' },
        },
        rStale
      );
      const staleShipAfter = await Shipment.findOne({ orderId: staleOrder._id });
      if (staleShipAfter) cleanupShipmentIds.push(staleShipAfter._id as mongoose.Types.ObjectId);
      const unconsumedStaleOrder = await Order.create(
        buildOrderPayload(adminId, 'STALE_SWEEP', { status: 'PROCESSING', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(unconsumedStaleOrder._id as mongoose.Types.ObjectId);
      const sweptClaim = await Shipment.create({
        orderId: unconsumedStaleOrder._id,
        userId: rtoCustomer._id,
        carrier: 'PENDING',
        trackingNumber: `PENDING_SWEEP_${unconsumedStaleOrder._id}`,
        awbNumber: `PENDING_SWEEP_${unconsumedStaleOrder._id}`,
        provider: 'nimbuspost',
        status: 'PENDING',
        claimedAt: new Date(Date.now() - 20 * 60_000),
        createdBy: adminId,
        updatedBy: adminId,
      });
      cleanupShipmentIds.push(sweptClaim._id as mongoose.Types.ObjectId);
      const reconOrder = await Order.create(
        buildOrderPayload(adminId, 'STALE_RECON_KEEP', { status: 'PROCESSING', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(reconOrder._id as mongoose.Types.ObjectId);
      const reconClaim = await Shipment.create({
        orderId: reconOrder._id,
        userId: rtoCustomer._id,
        carrier: 'PENDING',
        trackingNumber: `PENDING_RECON_${reconOrder._id}`,
        awbNumber: `PENDING_RECON_${reconOrder._id}`,
        provider: 'nimbuspost',
        status: 'PENDING',
        needsReconciliation: true,
        claimedAt: new Date(Date.now() - 20 * 60_000),
        createdBy: adminId,
        updatedBy: adminId,
      });
      cleanupShipmentIds.push(reconClaim._id as mongoose.Types.ObjectId);

      const sweepResult = await expireStaleShipmentClaims();
      const sweptAfter = await Shipment.findById(sweptClaim._id);
      const reconAfter = await Shipment.findById(reconClaim._id);
      const stillLabelCreated = await Shipment.findById(staleShipAfter?._id);
      check(
        errStale === null &&
          rStale.statusCode === 201 &&
          staleShipAfter?.status === 'LABEL_CREATED' &&
          sweepResult.deletedCount >= 1 &&
          sweptAfter === null &&
          reconAfter?.status === 'PENDING' &&
          stillLabelCreated?.status === 'LABEL_CREATED',
        '9.4 Stale PENDING claim does not block retry, sweeper deletes expired PENDING claims, and preserves needsReconciliation + LABEL_CREATED'
      );

      // 9.5 Ambiguous provider timeout preserves PENDING claim with needsReconciliation: true
      const ambigOrder = await Order.create(
        buildOrderPayload(adminId, 'AMBIG_FAIL', { status: 'PROCESSING', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(ambigOrder._id as mongoose.Types.ObjectId);
      const ambigFul = await Fulfillment.create({
        orderId: ambigOrder._id,
        userId: adminId,
        status: FulfillmentStatus.READY_TO_SHIP,
        qc: { status: 'PASSED' },
        createdBy: adminId,
        updatedBy: adminId,
        items: [],
      });
      cleanupFulfillmentIds.push(ambigFul._id as mongoose.Types.ObjectId);
      (logisticsService as any).getProvider = () => ({
        name: 'nimbuspost',
        createShipment: async () => {
          throw new AppError('NimbusPost API request timed out. Please try again.', 504, 'GATEWAY_TIMEOUT');
        },
      });
      const ambigQuote = await createValidProviderQuote(ambigOrder);
      const rAmbig = createMockRes();
      const errAmbig = await runController(
        createShipment as any,
        {
          params: { id: ambigOrder._id.toString() },
          headers: { 'idempotency-key': `ambig-1-${Date.now()}` },
          body: {
            mode: 'PROVIDER',
            provider: 'nimbuspost',
            quoteId: ambigQuote._id.toString(),
            courierId: '14',
            quotedRatePaise: 6500,
            weightGrams: 500,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 5,
          },
          user: { id: adminId.toString(), role: 'ADMIN' },
        },
        rAmbig
      );
      const ambigShip = await Shipment.findOne({ orderId: ambigOrder._id });
      if (ambigShip) cleanupShipmentIds.push(ambigShip._id as mongoose.Types.ObjectId);
      check(
        errAmbig !== null && ambigShip?.status === 'PENDING' && ambigShip?.needsReconciliation === true,
        '9.5 Ambiguous provider timeout keeps PENDING claim with needsReconciliation: true'
      );

      // 9.6 Concurrent MANUAL dispatch returns graceful 201 + 409/200 (never 500)
      const manOrder = await Order.create(
        buildOrderPayload(adminId, 'MANUAL_RACE', { status: 'PROCESSING', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(manOrder._id as mongoose.Types.ObjectId);
      const manFul = await Fulfillment.create({
        orderId: manOrder._id,
        userId: adminId,
        status: FulfillmentStatus.READY_TO_SHIP,
        qc: { status: 'PASSED' },
        createdBy: adminId,
        updatedBy: adminId,
        items: [],
      });
      cleanupFulfillmentIds.push(manFul._id as mongoose.Types.ObjectId);
      const m1 = createMockRes();
      const m2 = createMockRes();
      const [errM1, errM2] = await Promise.all([
        runController(
          createShipment as any,
          {
            params: { id: manOrder._id.toString() },
            headers: { 'idempotency-key': 'man-1' },
            body: { mode: 'MANUAL', carrier: 'Delhivery', trackingNumber: `AWB-M1-${Date.now()}` },
            user: { id: adminId.toString(), role: 'ADMIN' },
          },
          m1
        ),
        runController(
          createShipment as any,
          {
            params: { id: manOrder._id.toString() },
            headers: { 'idempotency-key': 'man-2' },
            body: { mode: 'MANUAL', carrier: 'Delhivery', trackingNumber: `AWB-M2-${Date.now()}` },
            user: { id: adminId.toString(), role: 'ADMIN' },
          },
          m2
        ),
      ]);
      const manShip = await Shipment.findOne({ orderId: manOrder._id });
      if (manShip) cleanupShipmentIds.push(manShip._id as mongoose.Types.ObjectId);
      const m1Code = errM1 ? errM1.statusCode || 500 : m1.statusCode;
      const m2Code = errM2 ? errM2.statusCode || 500 : m2.statusCode;
      check(
        [m1Code, m2Code].includes(201) &&
          !([m1Code, m2Code].includes(500)) &&
          ([m1Code, m2Code].includes(409) || m1Code === 200 || m2Code === 200),
        '9.6 Concurrent MANUAL dispatch returns graceful 201 + 409/200 (no 500)'
      );

      // 9.7 Same-status refreshTracking merges new scans and deduplicates by providerEventId or scan content within 60s
      const dedupeOrder = await Order.create(
        buildOrderPayload(adminId, 'TRACK_DEDUPE', { status: 'SHIPPED', paymentStatus: 'PAID' })
      );
      cleanupOrderIds.push(dedupeOrder._id as mongoose.Types.ObjectId);
      const dedupeShip = await Shipment.create({
        orderId: dedupeOrder._id,
        userId: rtoCustomer._id,
        carrier: 'Delhivery Surface',
        trackingNumber: `AWB-DEDUPE-${Date.now()}`,
        awbNumber: `AWB-DEDUPE-${Date.now()}`,
        provider: 'nimbuspost',
        status: 'IN_TRANSIT',
        createdBy: adminId,
        updatedBy: adminId,
      });
      cleanupShipmentIds.push(dedupeShip._id as mongoose.Types.ObjectId);

      const scan1Ts = new Date('2026-12-03T10:18:00.000Z');
      const scan2Ts = new Date('2026-12-03T14:30:00.000Z');
      let trackCall = 0;
      (logisticsService as any).getProvider = () => ({
        name: 'nimbuspost',
        getTracking: async () => {
          trackCall += 1;
          if (trackCall === 1) {
            return {
              status: 'IN_TRANSIT',
              history: [
                {
                  status: 'IN_TRANSIT',
                  location: 'Allahabad_Rasulabad_H',
                  description: 'Bag Received at Facility',
                  timestamp: scan1Ts,
                  providerEventId: 'nimbus_awb_scan_1',
                },
              ],
            };
          }
          return {
            status: 'IN_TRANSIT',
            history: [
              {
                status: 'IN_TRANSIT',
                location: '  allahabad_rasulabad_h  ',
                description: 'Bag Received at Facility',
                timestamp: new Date(scan1Ts.getTime() + 15_000),
                providerEventId: 'nimbus_awb_scan_1_rekeyed',
              },
              {
                status: 'IN_TRANSIT',
                location: 'Lucknow Hub',
                description: 'Trip Arrived',
                timestamp: scan2Ts,
                providerEventId: 'nimbus_awb_scan_2',
              },
            ],
          };
        },
      });

      const rTrack1 = createMockRes();
      const errTrack1 = await runController(
        refreshTracking as any,
        { params: { id: dedupeOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        rTrack1
      );
      const shipAfterTrack1 = await Shipment.findById(dedupeShip._id);

      const rTrack2 = createMockRes();
      const errTrack2 = await runController(
        refreshTracking as any,
        { params: { id: dedupeOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        rTrack2
      );
      const shipAfterTrack2 = await Shipment.findById(dedupeShip._id);

      check(
        errTrack1 === null &&
          errTrack2 === null &&
          (shipAfterTrack1?.trackingHistory.length || 0) === 1 &&
          (shipAfterTrack2?.trackingHistory.length || 0) === 2 &&
          shipAfterTrack2?.trackingHistory[1]?.description === 'Trip Arrived',
        '9.7 Same-status refreshTracking appends new scans and deduplicates matching scans within 60s'
      );
    } finally {
      (logisticsService as any).getProvider = origGetProviderE5;
    }

    // D2: Verify DATABASE_WIPE_EXECUTED AuditLog.create succeeds with entityId
    const wipeEntityId = new mongoose.Types.ObjectId();
    cleanupOrderIds.push(wipeEntityId);
    const wipeAudit = await AuditLog.create({
      actorId: new mongoose.Types.ObjectId(),
      actorRole: 'SYSTEM',
      action: 'DATABASE_WIPE_EXECUTED',
      entityType: 'SYSTEM',
      entityId: wipeEntityId,
      metadata: { databaseName: 'samrat_fashion_test_isolated', keptCollections: 8, deletedCollections: 43, totalDeletedDocuments: 0 },
    });
    check(Boolean(wipeAudit?._id && wipeAudit.entityId), '9.3 D2 DATABASE_WIPE_EXECUTED AuditLog row writes with required entityId');
  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
    failures.push(String(err));
  } finally {
    if (cleanupShipmentIds.length > 0) await Shipment.deleteMany({ _id: { $in: cleanupShipmentIds } });
    if (cleanupFulfillmentIds.length > 0) await Fulfillment.deleteMany({ _id: { $in: cleanupFulfillmentIds } });
    if (cleanupOrderIds.length > 0) {
      await AuditLog.deleteMany({ entityId: { $in: cleanupOrderIds } });
      await InventoryTransaction.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await LoyaltyTransaction.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await CouponUsage.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await PaymentAttempt.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Payment.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Refund.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await CreditNote.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Invoice.deleteMany({ orderId: { $in: cleanupOrderIds } });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
    }
    if (cleanupProductIds.length > 0) await Product.deleteMany({ _id: { $in: cleanupProductIds } });
    if (cleanupCouponIds.length > 0) await Coupon.deleteMany({ _id: { $in: cleanupCouponIds } });
    if (cleanupUserIds.length > 0) await User.deleteMany({ _id: { $in: cleanupUserIds } });
    if (cleanupEventLogs.length > 0) await LogisticsEventLog.deleteMany({ providerEventId: { $in: cleanupEventLogs } });

    process.env.DELHIVERY_WEBHOOK_SECRET = origDelhiverySecret;
    process.env.LOGISTICS_WEBHOOK_SECRET = origLogisticsSecret;
    process.env.NIMBUSPOST_WEBHOOK_SECRET = origNimbusSecret;

    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:', failures);
  }
  console.log('════════════════════════════════════════════════════════════════\n');

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
