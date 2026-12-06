import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReverseShipmentPayload } from '../services/logistics/NimbusPostLogisticsProvider';

const baseParams = {
  returnRequestId: '6b0e4a539a36a70f9b3beae6',
  orderId: '6b0956a37a47307920dbc45d',
  orderNumber: 'SF-2026-520159',
  courierId: '42',
  returnReason: 'WRONG_SIZE',
  returnReasonNote: 'Size issue',
  pickupAddress: {
    fullName: 'Ritesh Maurya',
    phone: '9876543210',
    addressLine1: 'Jagatpur',
    city: 'Raebareli',
    state: 'Uttar Pradesh',
    postalCode: '229402',
    country: 'India',
  },
  items: [
    {
      productName: 'Classic 4-Pocket Nehru Jacket',
      quantity: 1,
      unitPrice: 1049,
      sku: 'NEHRU-SG-M',
      brand: 'Virasat Club',
      color: 'Sage Green',
      size: 'M',
      productImage: 'https://res.cloudinary.com/demo/image/upload/v1/front.jpg',
      productImages: [
        'https://res.cloudinary.com/demo/image/upload/v1/front.jpg',
        'https://res.cloudinary.com/demo/image/upload/v1/side.jpg',
        'https://res.cloudinary.com/demo/image/upload/v1/back.jpg',
        'https://res.cloudinary.com/demo/image/upload/v1/detail.jpg',
        'https://res.cloudinary.com/demo/image/upload/v1/extra5.jpg',
      ],
    },
  ],
  packageDetails: {
    weightGrams: 500,
    lengthCm: 30,
    widthCm: 25,
    heightCm: 5,
  },
};

test('H1: reverse payload with QC ON includes qc_status, qc_data attributes, max 4 images, and no forbidden keys', () => {
  const payload = buildReverseShipmentPayload({ ...baseParams, enableQc: true }, { warehouseId: 'WH-1' }) as any;

  assert.strictEqual(payload.order_type, 'reverse');
  assert.strictEqual(payload.qc_status, true);
  assert.ok(Array.isArray(payload.qc_data));
  assert.strictEqual(payload.qc_data.length, 1);

  const line = payload.qc_data[0];
  assert.strictEqual(line.brand, 'Virasat Club');
  assert.strictEqual(line.color, 'Sage Green');
  assert.strictEqual(line.size, 'M');
  assert.strictEqual(line.sku, 'NEHRU-SG-M');
  assert.strictEqual(line.qty, 1);
  assert.strictEqual(line.images.length, 4);
  assert.strictEqual(line.images[0].category, 'front');
  assert.strictEqual(line.images[1].category, 'product');
  assert.strictEqual('is_used' in line, false);
  assert.strictEqual('is_damaged' in line, false);

  // Forbidden legacy fields must never exist
  assert.strictEqual('qc_enable' in payload, false);
  assert.strictEqual('qc_product_image' in payload, false);
  assert.strictEqual('image' in payload.items[0], false);
  assert.strictEqual('qc_enable' in payload.items[0], false);
  assert.strictEqual('qc_product_image' in payload.items[0], false);
});

test('H1: reverse payload with QC OFF omits qc_status and qc_data completely', () => {
  const payload = buildReverseShipmentPayload({ ...baseParams, enableQc: false }, { warehouseId: 'WH-1' }) as any;

  assert.strictEqual(payload.order_type, 'reverse');
  assert.strictEqual('qc_status' in payload, false);
  assert.strictEqual('qc_data' in payload, false);
  assert.strictEqual('qc_enable' in payload, false);
  assert.strictEqual('qc_product_image' in payload, false);
  assert.strictEqual('image' in payload.items[0], false);
});

test('H1: reverse payload with QC ON and no public image URL still sets qc_status and attributes without broken images', () => {
  const payload = buildReverseShipmentPayload(
    {
      ...baseParams,
      enableQc: true,
      items: [
        {
          productName: 'Nehru Jacket',
          quantity: 1,
          unitPrice: 999,
          sku: 'NEHRU-BLK-L',
          brand: 'Virasat Club',
          color: 'Black',
          size: 'L',
        },
      ],
    },
    { warehouseId: 'WH-1' }
  ) as any;

  assert.strictEqual(payload.qc_status, true);
  assert.strictEqual(payload.qc_data[0].color, 'Black');
  assert.strictEqual(payload.qc_data[0].size, 'L');
  assert.strictEqual('images' in payload.qc_data[0], false);
});

test('H1: reverse payload maps internal ReturnReason enums to valid NimbusPost v2 return_reason values', () => {
  const cases: Array<[string, string]> = [
    ['WRONG_SIZE', 'wrong_item'],
    ['WRONG_PRODUCT', 'wrong_item'],
    ['DAMAGED', 'damaged_item'],
    ['DEFECTIVE', 'quality_issue'],
    ['NOT_AS_DESCRIBED', 'quality_issue'],
    ['OTHER', 'other'],
    ['buyer_changed_mind', 'buyer_changed_mind'],
    ['UNKNOWN_REASON', 'other'],
  ];
  for (const [input, expected] of cases) {
    const payload = buildReverseShipmentPayload(
      { ...baseParams, returnReason: input },
      { warehouseId: 'WH-1' }
    ) as any;
    assert.strictEqual(payload.return_reason, expected, `Expected ${input} -> ${expected}`);
  }
});
