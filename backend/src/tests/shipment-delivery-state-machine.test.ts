process.env.ALLOW_LOGISTICS_MOCK = 'true';
process.env.LOGISTICS_PROVIDER = 'mock';

import dotenv from 'dotenv';
dotenv.config();

import crypto from 'crypto';
import mongoose from 'mongoose';
import { connectSafeTestDb } from './testHelpers';
import { IOrder, Order } from '../models/Order';
import { Shipment } from '../models/Shipment';
import { Fulfillment, FulfillmentStatus } from '../models/Fulfillment';
import { AuditLog } from '../models/AuditLog';
import { LogisticsEventLog } from '../models/LogisticsEventLog';
import { LoyaltyTransaction } from '../models/LoyaltyTransaction';
import { createShipment, refreshTracking, updateShipment } from '../controllers/shipmentController';
import { handleLogisticsWebhook } from '../controllers/logisticsWebhookController';
import { mapNimbusTrackingStatus } from '../services/logistics/NimbusPostLogisticsProvider';
import { logisticsService } from '../services/logistics/logisticsService';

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
    (logisticsService as any).getProvider = () => ({
      name: 'nimbuspost',
      getTracking: async () => ({
        status: mockTrackingStatus,
        history: [],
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
      const resUndeliv = createMockRes();
      await runController(
        refreshTracking,
        { params: { id: shippedOrder._id.toString() }, user: { id: adminId.toString(), role: 'ADMIN' } },
        resUndeliv
      );
      const afterUndelivOrder = await Order.findById(shippedOrder._id);
      const afterUndelivShip = await Shipment.findById(shippedShipment._id);
      check(afterUndelivOrder?.status === 'SHIPPED' && afterUndelivShip?.status === 'NDR', '4.7 refreshTracking with "undelivered" sets shipment NDR and keeps order SHIPPED');

      mockTrackingStatus = mapNimbusTrackingStatus('delivered');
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
  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
    failures.push(String(err));
  } finally {
    if (cleanupShipmentIds.length > 0) await Shipment.deleteMany({ _id: { $in: cleanupShipmentIds } });
    if (cleanupFulfillmentIds.length > 0) await Fulfillment.deleteMany({ _id: { $in: cleanupFulfillmentIds } });
    if (cleanupOrderIds.length > 0) {
      await AuditLog.deleteMany({ entityId: { $in: cleanupOrderIds } });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
    }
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
