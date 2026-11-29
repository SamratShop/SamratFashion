import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Request, Response, NextFunction } from 'express';
import { connectSafeTestDb } from './testHelpers';
import { Order } from '../models/Order';
import { Product, ProductStatus } from '../models/Product';
import { ReturnRequest } from '../models/ReturnRequest';
import { Refund } from '../models/Refund';
import { AuditLog } from '../models/AuditLog';
import { InventoryTransaction } from '../models/InventoryTransaction';
import {
  getExchangeOptions,
  createReturn,
  approveReturn,
  receiveReturn,
  inspectReturn,
  acceptReturn,
} from '../controllers/returnController';

function mockReq(opts: {
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  user?: { id: string; role: string };
}): Request {
  return {
    params: opts.params || {},
    body: opts.body || {},
    user: opts.user,
  } as unknown as Request;
}

function mockRes() {
  const res: { statusCode: number; body: any; status: (code: number) => any; json: (data: any) => any } = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
  };
  return res;
}

async function callHandler(handler: any, req: Request): Promise<{ status: number; body: any }> {
  const res = mockRes();
  let nextErr: any = null;
  const next: NextFunction = (err?: any) => {
    if (err) nextErr = err;
  };
  await handler(req, res as unknown as Response, next);
  if (nextErr) {
    return { status: nextErr.statusCode || 500, body: { success: false, message: nextErr.message } };
  }
  return { status: res.statusCode, body: res.body };
}

async function runTests(): Promise<void> {
  await connectSafeTestDb();

  const userId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();
  const variantM = new mongoose.Types.ObjectId();
  const variantL = new mongoose.Types.ObjectId();
  const variantOos = new mongoose.Types.ObjectId();
  const variantPriced = new mongoose.Types.ObjectId();

  let productId: mongoose.Types.ObjectId | null = null;
  const orderIds: mongoose.Types.ObjectId[] = [];
  const returnIds: mongoose.Types.ObjectId[] = [];

  try {
    const product = await Product.create({
      name: `Exchange Test Kurta ${Date.now()}`,
      slug: `exchange-test-kurta-${Date.now()}`,
      description: 'Test product for direct exchange',
      status: ProductStatus.ACTIVE,
      categoryId: new mongoose.Types.ObjectId(),
      basePrice: 1200,
      images: ['https://example.com/kurta.jpg'],
      variants: [
        { _id: variantM, size: 'M', color: 'Black', sku: `EXC-M-${Date.now()}`, stock: 5, additionalPrice: 0, images: [], isAvailable: true },
        { _id: variantL, size: 'L', color: 'Black', sku: `EXC-L-${Date.now()}`, stock: 4, additionalPrice: 0, images: [], isAvailable: true },
        { _id: variantOos, size: 'XL', color: 'Black', sku: `EXC-XL-${Date.now()}`, stock: 0, additionalPrice: 0, images: [], isAvailable: true },
        { _id: variantPriced, size: 'XXL', color: 'Gold', sku: `EXC-XXL-${Date.now()}`, stock: 3, additionalPrice: 200, images: [], isAvailable: true },
      ],
    });
    productId = product._id as mongoose.Types.ObjectId;

    const order = await Order.create({
      orderNumber: `EXC-SRC-${Date.now()}`,
      userId,
      items: [
        {
          productId,
          variantId: variantM,
          productName: product.name,
          productImage: 'https://example.com/kurta.jpg',
          sku: product.variants[0].sku,
          selectedSize: 'M',
          selectedColor: 'Black',
          quantity: 1,
          unitPrice: 1200,
          lineTotal: 1200,
        },
      ],
      shippingAddress: {
        fullName: 'Exchange Tester',
        phone: '9876543210',
        addressLine1: '10 MG Road',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1200,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1200,
      currency: 'INR',
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      deliveredAt: new Date(),
    });
    orderIds.push(order._id as mongoose.Types.ObjectId);

    // 1. Exchange options
    const optsRes = await callHandler(
      getExchangeOptions,
      mockReq({ params: { id: order._id.toString() }, user: { id: userId.toString(), role: 'CUSTOMER' } })
    );
    assert.strictEqual(optsRes.status, 200);
    assert.strictEqual(optsRes.body.data[productId.toString()].length, 4);
    console.log('PASS: getExchangeOptions returns all product variants');

    // 2. Reject missing exchangeVariantId
    const missingRes = await callHandler(
      createReturn,
      mockReq({
        params: { id: order._id.toString() },
        user: { id: userId.toString(), role: 'CUSTOMER' },
        body: { requestType: 'EXCHANGE', items: [{ variantId: variantM.toString(), quantity: 1, reason: 'WRONG_SIZE' }] },
      })
    );
    assert.strictEqual(missingRes.status, 400);
    console.log('PASS: createReturn(EXCHANGE) rejects missing exchangeVariantId');

    // 3. Reject out-of-stock target variant
    const oosRes = await callHandler(
      createReturn,
      mockReq({
        params: { id: order._id.toString() },
        user: { id: userId.toString(), role: 'CUSTOMER' },
        body: {
          requestType: 'EXCHANGE',
          items: [{ variantId: variantM.toString(), quantity: 1, reason: 'WRONG_SIZE', exchangeVariantId: variantOos.toString() }],
        },
      })
    );
    assert.strictEqual(oosRes.status, 409);
    console.log('PASS: createReturn(EXCHANGE) rejects out-of-stock variant with 409');

    // 4. Reject price-differing target variant
    const priceDiffRes = await callHandler(
      createReturn,
      mockReq({
        params: { id: order._id.toString() },
        user: { id: userId.toString(), role: 'CUSTOMER' },
        body: {
          requestType: 'EXCHANGE',
          items: [{ variantId: variantM.toString(), quantity: 1, reason: 'WRONG_SIZE', exchangeVariantId: variantPriced.toString() }],
        },
      })
    );
    assert.strictEqual(priceDiffRes.status, 400);
    console.log('PASS: createReturn(EXCHANGE) rejects differing price variant with 400');

    // 5. Submit valid Direct Exchange (M -> L)
    const createRes = await callHandler(
      createReturn,
      mockReq({
        params: { id: order._id.toString() },
        user: { id: userId.toString(), role: 'CUSTOMER' },
        body: {
          requestType: 'EXCHANGE',
          items: [{ variantId: variantM.toString(), quantity: 1, reason: 'WRONG_SIZE', exchangeVariantId: variantL.toString() }],
          customerNote: 'Please send L size',
        },
      })
    );
    assert.strictEqual(createRes.status, 201);
    assert.strictEqual(createRes.body.data.requestType, 'EXCHANGE');
    assert.strictEqual(createRes.body.data.items[0].exchangeSize, 'L');
    const returnId = String(createRes.body.data._id);
    returnIds.push(new mongoose.Types.ObjectId(returnId));
    console.log('PASS: createReturn(EXCHANGE) succeeds with 201 and saves target size L');

    // 6. Admin workflow: approve -> receive -> inspect -> accept
    const adminUser = { id: adminId.toString(), role: 'ADMIN' };
    assert.strictEqual((await callHandler(approveReturn, mockReq({ params: { id: returnId }, user: adminUser }))).status, 200);
    assert.strictEqual((await callHandler(receiveReturn, mockReq({ params: { id: returnId }, user: adminUser }))).status, 200);
    assert.strictEqual((await callHandler(inspectReturn, mockReq({ params: { id: returnId }, user: adminUser }))).status, 200);

    const acceptRes = await callHandler(acceptReturn, mockReq({ params: { id: returnId }, user: adminUser }));
    assert.strictEqual(acceptRes.status, 200);
    assert.strictEqual(acceptRes.body.data.status, 'COMPLETED');
    assert.ok(acceptRes.body.data.exchangeOrderId, 'exchangeOrderId must be set');
    assert.ok(String(acceptRes.body.data.exchangeOrderNumber).startsWith('EXC-'), 'exchangeOrderNumber starts with EXC-');

    const exchangeOrderId = new mongoose.Types.ObjectId(String(acceptRes.body.data.exchangeOrderId));
    orderIds.push(exchangeOrderId);

    const exchangeOrder = await Order.findById(exchangeOrderId).lean();
    assert.ok(exchangeOrder, 'Replacement order must exist in DB');
    assert.strictEqual(exchangeOrder!.status, 'CONFIRMED');
    assert.strictEqual(exchangeOrder!.paymentStatus, 'PAID');
    assert.strictEqual(exchangeOrder!.paymentMethod, 'EXCHANGE');
    assert.strictEqual(exchangeOrder!.total, 0);
    assert.strictEqual(exchangeOrder!.items[0].selectedSize, 'L');

    // Verify zero refunds created for this exchange
    const refundCount = await Refund.countDocuments({ returnId });
    assert.strictEqual(refundCount, 0);

    // Verify stock swapped: M restored (5 -> 6), L deducted (4 -> 3)
    const updatedProduct = await Product.findById(productId).lean();
    const mAfter = updatedProduct!.variants.find((v) => v._id!.toString() === variantM.toString())!;
    const lAfter = updatedProduct!.variants.find((v) => v._id!.toString() === variantL.toString())!;
    assert.strictEqual(mAfter.stock, 6, 'Returned variant M stock restored to 6');
    assert.strictEqual(lAfter.stock, 3, 'Replacement variant L stock deducted to 3');
    console.log('PASS: acceptReturn(EXCHANGE) swapped stock (M: 5->6, L: 4->3), skipped refund, and created ₹0 CONFIRMED replacement order');
  } finally {
    if (returnIds.length) await ReturnRequest.deleteMany({ _id: { $in: returnIds } });
    if (orderIds.length) {
      await Order.deleteMany({ _id: { $in: orderIds } });
      await InventoryTransaction.deleteMany({ orderId: { $in: orderIds } });
      await AuditLog.deleteMany({ entityId: { $in: [...orderIds, ...returnIds] } });
    }
    if (productId) await Product.deleteOne({ _id: productId });
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Direct exchange test failed:', err);
  process.exit(1);
});
