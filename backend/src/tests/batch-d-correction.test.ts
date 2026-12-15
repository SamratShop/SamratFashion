import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Order } from "../models/Order";
import { ReturnRequest } from "../models/ReturnRequest";
import { ReverseShipment } from "../models/ReverseShipment";
import { Payment } from "../models/Payment";
import { Coupon, CouponStatus, DiscountType } from "../models/Coupon";
import { LoyaltyTransaction, LoyaltyTransactionSource, LoyaltyTransactionStatus, LoyaltyTransactionType } from "../models/LoyaltyTransaction";
import { creditLoyaltyForOrder, getLedgerBalance, reserveLoyaltyPointsForOrder, restoreLoyaltyPointsForOrder } from "../services/loyalty/loyaltyService";
import { createInternalRefund, settleOfflineRefund } from "../services/payment/refundService";
import { bookReversePickup, manualReturnShipping } from "../controllers/returnController";
import { nimbusPostLogisticsProvider } from "../services/logistics/NimbusPostLogisticsProvider";

async function runBatchDTests() {
  await connectSafeTestDb();
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_batch_d_secret_123456";
  process.env.RETURN_WINDOW_DAYS = "7";

  const db = mongoose.connection.db!;
  await db.dropDatabase();

  try {
    // 1. M-20: Partial completed return subtracted from earnBase (customer + influencer)
    const customer = await User.create({
      name: "BatchD Customer",
      email: "batchd-cust@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const influencer = await User.create({
      name: "BatchD Influencer",
      email: "batchd-inf@example.com",
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    const coupon = await Coupon.create({
      code: "BATCHD5",
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      status: CouponStatus.ACTIVE,
      influencerUserId: influencer._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });

    const prodId = new mongoose.Types.ObjectId();
    const var1 = new mongoose.Types.ObjectId();
    const var2 = new mongoose.Types.ObjectId();
    const pastDelivery = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);

    const ordPartialRet = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-001",
      items: [
        { productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 600, lineTotal: 600, sku: "SKU-A" },
        { productId: prodId, variantId: var2, productName: "Item B", productImage: "/b.jpg", selectedColor: "Navy", selectedSize: "L", quantity: 1, unitPrice: 400, lineTotal: 400, sku: "SKU-B" },
      ],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      initialDiscount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      initialTotal: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
      couponId: coupon._id,
      couponCode: coupon.code,
      influencerUserId: influencer._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });

    await ReturnRequest.create({
      orderId: ordPartialRet._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var2, quantity: 1, reason: "WRONG_SIZE" }],
    });

    const resPartial = await creditLoyaltyForOrder(ordPartialRet._id);
    // 5% (Batch D branch StoreSettings default) of 600 = 30 customer pts; 5% of 600 = 30 influencer pts
    assert.strictEqual(resPartial.customerCredited, 30, `Expected 30 customer pts (5% of ₹600), got ${resPartial.customerCredited}`);
    assert.strictEqual(resPartial.influencerCredited, 30, `Expected 30 influencer pts (5% of ₹600), got ${resPartial.influencerCredited}`);

    // Full return -> 0 earn
    const ordFullRet = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-002",
      items: [{ productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "SKU-A2" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      initialTotal: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
    });
    await ReturnRequest.create({
      orderId: ordFullRet._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var1, quantity: 1, reason: "WRONG_SIZE" }],
    });
    const resFull = await creditLoyaltyForOrder(ordFullRet._id);
    assert.strictEqual(resFull.customerCredited, 0, "Full return must credit 0 pts");

    // 1b. M-20 net-of-discount earn base: ₹1000 order, ₹100 coupon, ₹400 completed return -> base ₹540 (27 pts each at 5%)
    const ordNet = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-NET",
      items: [
        { productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 600, lineTotal: 600, sku: "SKU-AN" },
        { productId: prodId, variantId: var2, productName: "Item B", productImage: "/b.jpg", selectedColor: "Navy", selectedSize: "L", quantity: 1, unitPrice: 400, lineTotal: 400, sku: "SKU-BN" },
      ],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 100,
      initialDiscount: 100,
      shipping: 0,
      tax: 0,
      total: 900,
      initialTotal: 900,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
      couponId: coupon._id,
      couponCode: coupon.code,
      influencerUserId: influencer._id,
      influencerRewardType: DiscountType.PERCENTAGE,
      influencerRewardValue: 5,
    });
    await ReturnRequest.create({
      orderId: ordNet._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var2, quantity: 1, reason: "WRONG_SIZE" }],
    });
    const resNet = await creditLoyaltyForOrder(ordNet._id);
    assert.strictEqual(resNet.customerCredited, 27, `Expected 27 pts (5% of net ₹540), got ${resNet.customerCredited}`);
    assert.strictEqual(resNet.influencerCredited, 27, `Expected 27 influencer pts (5% of net ₹540), got ${resNet.influencerCredited}`);

    // 1c. M-20 points-redeemed earn base: ₹1000, ₹100 coupon, 100 pts, ₹400 return -> netOrderPaid ₹800, earnBase ₹480 -> 24 pts
    const ordPts = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-PTS",
      items: [
        { productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 600, lineTotal: 600, sku: "SKU-AP" },
        { productId: prodId, variantId: var2, productName: "Item B", productImage: "/b.jpg", selectedColor: "Navy", selectedSize: "L", quantity: 1, unitPrice: 400, lineTotal: 400, sku: "SKU-BP" },
      ],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 100,
      initialDiscount: 100,
      loyaltyPointsUsed: 100,
      initialLoyaltyPointsUsed: 100,
      shipping: 0,
      tax: 0,
      total: 800,
      initialTotal: 800,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
    });
    await ReturnRequest.create({
      orderId: ordPts._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var2, quantity: 1, reason: "WRONG_SIZE" }],
    });
    const resPts = await creditLoyaltyForOrder(ordPts._id);
    assert.strictEqual(resPts.customerCredited, 24, `Expected 24 pts (5% of net ₹480), got ${resPts.customerCredited}`);

    // 1d. M-20 cancelledVal earn base: ₹1000, ₹100 coupon, ₹400 item cancelled (net cancelledValue ₹360), no return -> earnBase ₹540 -> 27 pts
    const ordCancel = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-CANCEL",
      items: [
        { productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 600, lineTotal: 600, sku: "SKU-AC" },
        { productId: prodId, variantId: var2, productName: "Item B", productImage: "/b.jpg", selectedColor: "Navy", selectedSize: "L", quantity: 1, unitPrice: 400, lineTotal: 400, sku: "SKU-BC", cancelledQuantity: 1, cancelledValue: 360 },
      ],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 100,
      initialDiscount: 100,
      shipping: 0,
      tax: 0,
      total: 540,
      initialTotal: 900,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
    });
    const resCancel = await creditLoyaltyForOrder(ordCancel._id);
    assert.strictEqual(resCancel.customerCredited, 27, `Expected 27 pts (5% of ₹540, not ₹576), got ${resCancel.customerCredited}`);

    // Full return with FIXED influencer reward -> 0 pts
    const ordFixedFull = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-FIXED-FULL",
      items: [{ productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "SKU-AFF" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      initialDiscount: 0,
      shipping: 0,
      tax: 0,
      total: 1000,
      initialTotal: 1000,
      status: "DELIVERED",
      paymentStatus: "PAID",
      deliveredAt: pastDelivery,
      couponId: coupon._id,
      couponCode: coupon.code,
      influencerUserId: influencer._id,
      influencerRewardType: DiscountType.FIXED,
      influencerRewardValue: 100,
    });
    await ReturnRequest.create({
      orderId: ordFixedFull._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "COMPLETED",
      items: [{ productId: prodId, variantId: var1, quantity: 1, reason: "WRONG_SIZE" }],
    });
    const resFixedFull = await creditLoyaltyForOrder(ordFixedFull._id);
    assert.strictEqual(resFixedFull.influencerCredited, 0, "Full return must zero out fixed influencer reward");

    // 2. Offline refund restores redeemed loyalty points once (and idempotent on retry)
    const ordOffline = await Order.create({
      userId: customer._id,
      orderNumber: "ORD-BD-003",
      items: [{ productId: prodId, variantId: var1, productName: "Item A", productImage: "/a.jpg", selectedColor: "Black", selectedSize: "M", quantity: 1, unitPrice: 1000, lineTotal: 1000, sku: "SKU-A3" }],
      shippingAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
      subtotal: 1000,
      initialSubtotal: 1000,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 900,
      initialTotal: 900,
      loyaltyPointsUsed: 100,
      initialLoyaltyPointsUsed: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      paymentMethod: "UPI",
    });
    // Grant 100 pts then redeem 100 pts on ordOffline
    await LoyaltyTransaction.create({
      userId: customer._id,
      type: LoyaltyTransactionType.EARN,
      source: LoyaltyTransactionSource.ORDER_PURCHASE,
      points: 100,
      balanceAfter: 130,
      status: LoyaltyTransactionStatus.CREDITED,
      reason: "Seed balance",
    });
    await User.updateOne({ _id: customer._id }, { $inc: { loyaltyPointsBalance: 100 } });
    await reserveLoyaltyPointsForOrder({ userId: customer._id, orderId: ordOffline._id, points: 100 });
    assert.strictEqual(await getLedgerBalance(customer._id), 108);

    await Payment.create({
      orderId: ordOffline._id,
      userId: customer._id,
      amount: 900,
      currency: "INR",
      status: "CAPTURED",
      provider: "UPI",
      isOffline: true,
      manualPaymentMode: "UPI",
      manualReferenceId: "UTR12345678",
    });

    const offRef = await createInternalRefund({
      orderId: ordOffline._id.toString(),
      operationId: "OP-OFFLINE-1",
      amount: 450,
      reason: "Offline partial refund test",
      actorId: customer._id.toString(),
      actorRole: "SUPER_ADMIN",
      offlineRefundDetails: { alreadyPaid: true, mode: "UPI", referenceId: "REFUTR123456" },
    });
    assert.strictEqual(offRef.status, "PROCESSED");
    assert.strictEqual(await getLedgerBalance(customer._id), 158, "Proportional 50 pts must be restored on 450/900 offline refund");

    // Replay with same operationKey directly -> must NOT double-restore
    const opKeyReplay = await restoreLoyaltyPointsForOrder(
      ordOffline._id,
      "Replay check",
      { proportionalFraction: 0.5, operationKey: `REFUND-${offRef._id}` }
    );
    assert.strictEqual(opKeyReplay.restored, 0, "Operation-key replay must restore 0 pts");
    assert.strictEqual(await getLedgerBalance(customer._id), 158, "Replay must not double-restore points");

    // 2b. settleOfflineRefund path restores remaining redeemed points
    const pendingOffRef = await createInternalRefund({
      orderId: ordOffline._id.toString(),
      operationId: "OP-OFFLINE-PENDING-1",
      amount: 450,
      reason: "Pending offline refund",
      actorId: customer._id.toString(),
      actorRole: "SUPER_ADMIN",
      offlineRefundDetails: { alreadyPaid: false },
    });
    await settleOfflineRefund({
      orderId: ordOffline._id.toString(),
      refundId: pendingOffRef._id.toString(),
      paymentMode: "UPI",
      referenceId: "SETTLEUTR9991",
      actorId: customer._id.toString(),
      actorRole: "SUPER_ADMIN",
    });
    assert.strictEqual(await getLedgerBalance(customer._id), 208, "settleOfflineRefund must restore remaining 50 pts");
    // Replay settleOfflineRefund restore key -> must NOT double-restore
    const settleOpReplay = await restoreLoyaltyPointsForOrder(
      ordOffline._id,
      "Settle replay check",
      { proportionalFraction: 0.5, operationKey: `REFUND-${pendingOffRef._id}` }
    );
    assert.strictEqual(settleOpReplay.restored, 0, "settleOfflineRefund operationKey replay must restore 0 pts");
    assert.strictEqual(await getLedgerBalance(customer._id), 208, "settleOfflineRefund replay must not double-restore");

    // 3. H-11: Fresh PENDING blocks retry with 409; stale PENDING (>10m) is replaced; H-10 blocks manual over active nimbuspost
    const retForShip = await ReturnRequest.create({
      orderId: ordOffline._id,
      userId: customer._id,
      requestType: "RETURN",
      status: "APPROVED",
      items: [{ productId: prodId, variantId: var1, quantity: 1, reason: "WRONG_SIZE" }],
    });
    await ReverseShipment.create({
      returnRequestId: retForShip._id,
      orderId: ordOffline._id,
      userId: customer._id,
      provider: "nimbuspost",
      awbNumber: `PENDING_${retForShip._id}`,
      carrier: "PENDING",
      pickupAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001", country: "India" },
      warehouseAddress: { address: "WH", city: "RBL", state: "UP", postalCode: "229402", country: "India" },
      packageDetails: { weightGrams: 500, lengthCm: 30, widthCm: 25, heightCm: 5 },
      mode: "NIMBUSPOST",
      status: "PENDING",
      bookedAt: new Date(),
      createdBy: customer._id,
      updatedBy: customer._id,
    });

    let freshBlocked = false;
    await new Promise<void>((resolve) => {
      bookReversePickup(
        { params: { id: retForShip._id.toString() }, body: {}, user: { id: customer._id.toString(), role: "SUPER_ADMIN" } } as any,
        { status: () => ({ json: () => resolve() }) } as any,
        (err: any) => {
          freshBlocked = err?.statusCode === 409;
          resolve();
        }
      );
    });
    assert.strictEqual(freshBlocked, true, "Fresh PENDING ReverseShipment must return 409, never 200 already booked");
    assert.strictEqual(await ReverseShipment.countDocuments({ returnRequestId: retForShip._id }), 1, "Fresh PENDING retry must not create a second ReverseShipment");
    const freshCheckDoc = await ReverseShipment.findOne({ returnRequestId: retForShip._id }).lean();
    assert.strictEqual(freshCheckDoc?.status, "PENDING");

    // H-10: Active nimbuspost ReverseShipment blocks manualReturnShipping atomically with 409
    await ReverseShipment.updateOne(
      { returnRequestId: retForShip._id },
      { $set: { status: "REVERSE_REQUESTED", awbNumber: "AWB-LIVE-123" } }
    );
    let manualBlocked = false;
    await new Promise<void>((resolve) => {
      manualReturnShipping(
        {
          params: { id: retForShip._id.toString() },
          body: { carrier: "BlueDart", trackingNumber: "BD123" },
          user: { id: customer._id.toString(), role: "SUPER_ADMIN" },
        } as any,
        { status: () => ({ json: () => resolve() }) } as any,
        (err: any) => {
          manualBlocked = err?.statusCode === 409 && err?.code === "ACTIVE_PROVIDER_SHIPMENT_EXISTS";
          resolve();
        }
      );
    });
    assert.strictEqual(manualBlocked, true, "Active NimbusPost reverse shipment must block manual override with 409");

    // H-11b: Stale PENDING (>10m) is replaced by bookReversePickup with real AWB
    const staleDate = new Date(Date.now() - 15 * 60 * 1000);
    await ReverseShipment.collection.updateOne(
      { returnRequestId: retForShip._id },
      { $set: { status: "PENDING", awbNumber: `PENDING_${retForShip._id}`, createdAt: staleDate } }
    );
    const origRevCreate = nimbusPostLogisticsProvider.createReverseShipment.bind(nimbusPostLogisticsProvider);
    (nimbusPostLogisticsProvider as any).createReverseShipment = async () => ({
      providerOrderId: "NP-REV-1",
      awbNumber: "AWB-REPLACED-999",
      carrier: "Delhivery Reverse",
      courierId: "123",
      trackingUrl: "https://track.nimbuspost.com/AWB-REPLACED-999",
      status: "REVERSE_REQUESTED",
    });
    let replacedAwb = "";
    try {
      await new Promise<void>((resolve, reject) => {
        bookReversePickup(
          {
            params: { id: retForShip._id.toString() },
            body: {
              packageDetails: { weightGrams: 500, lengthCm: 30, widthCm: 25, heightCm: 5 },
              pickupAddress: { fullName: "Test", phone: "9876543210", addressLine1: "123 St", city: "Lucknow", state: "UP", postalCode: "226001" },
            },
            user: { id: customer._id.toString(), role: "SUPER_ADMIN" },
          } as any,
          { status: () => ({ json: (b: any) => { replacedAwb = b?.data?.reverseShipment?.awbNumber || b?.data?.awbNumber; resolve(); } }) } as any,
          (err: any) => { if (err) reject(err); }
        );
      });
    } finally {
      (nimbusPostLogisticsProvider as any).createReverseShipment = origRevCreate;
    }
    assert.strictEqual(replacedAwb, "AWB-REPLACED-999", "Stale PENDING must be replaced with real AWB");

    // Manual -> NimbusPost switch must return 409 MANUAL_SHIPMENT_ALREADY_RECORDED (not silent 200)
    await ReverseShipment.updateOne(
      { returnRequestId: retForShip._id },
      { $set: { provider: "manual", mode: "MANUAL", status: "IN_TRANSIT", awbNumber: "MAN-123" } }
    );
    let manualToNimbusCode = "";
    await new Promise<void>((resolve) => {
      bookReversePickup(
        { params: { id: retForShip._id.toString() }, body: {}, user: { id: customer._id.toString(), role: "SUPER_ADMIN" } } as any,
        { status: () => ({ json: () => resolve() }) } as any,
        (err: any) => { manualToNimbusCode = err?.code || ""; resolve(); }
      );
    });
    assert.strictEqual(manualToNimbusCode, "MANUAL_SHIPMENT_ALREADY_RECORDED", "Manual -> NimbusPost must reject with 409");

    console.log("BATCH_D_RUNTIME_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runBatchDTests().catch((err) => {
  console.error("BATCH_D_RUNTIME_TESTS_FAILED:", err);
  process.exit(1);
});
