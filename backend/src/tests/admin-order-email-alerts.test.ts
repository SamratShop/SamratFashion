import assert from 'node:assert/strict';
import {
  MAX_ORDER_NOTIFICATION_EMAILS,
  normalizeOrderNotificationEmails,
} from '../services/storeSettingsService';
import { getAdminNewOrderEmailTemplate } from '../services/notifications/templates/emailTemplates';

function run() {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  test('normalizeOrderNotificationEmails trims, lowercases, deduplicates, and filters invalid emails', () => {
    const result = normalizeOrderNotificationEmails([
      '  Orders@VirasatClub.com ',
      'orders@virasatclub.com',
      'not-an-email',
      '',
      'OWNER@Example.COM',
    ]);
    assert.deepEqual(result, ['orders@virasatclub.com', 'owner@example.com']);
  });

  test(`normalizeOrderNotificationEmails enforces max ${MAX_ORDER_NOTIFICATION_EMAILS} emails`, () => {
    const inputs = Array.from({ length: 15 }, (_, i) => `admin${i}@virasatclub.com`);
    const result = normalizeOrderNotificationEmails(inputs);
    assert.equal(result.length, MAX_ORDER_NOTIFICATION_EMAILS);
  });

  test('getAdminNewOrderEmailTemplate renders order details, escaped values, and admin order link', () => {
    const tpl = getAdminNewOrderEmailTemplate({
      orderId: '65f000000000000000000123',
      orderNumber: 'VC-2026-101',
      customerName: 'Aarav <script>alert(1)</script>',
      customerEmail: 'aarav@example.com',
      customerPhone: '+91 9876543210',
      paymentStatus: 'PAID',
      items: [
        {
          productName: 'Classic 4-Pocket Nehru Jacket',
          selectedSize: 'L',
          selectedColor: 'Sage Green',
          sku: 'VC-NJ-L-SG',
          quantity: 2,
          unitPrice: 1200,
          lineTotal: 2400,
        },
      ],
      subtotal: 2400,
      discount: 200,
      shipping: 0,
      total: 2200,
      shippingAddress: {
        fullName: 'Aarav Sharma',
        addressLine1: '42 Connaught Place',
        city: 'New Delhi',
        state: 'Delhi',
        postalCode: '110001',
        phone: '+91 9876543210',
      },
    });

    assert.match(tpl.subject, /New Order Received - #VC-2026-101/);
    assert.match(tpl.subject, /2,200/);
    assert.ok(!tpl.html.includes('<script>alert(1)</script>'), 'escapes HTML tags');
    assert.ok(tpl.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(tpl.html.includes('Classic 4-Pocket Nehru Jacket'));
    assert.ok(tpl.html.includes('VC-NJ-L-SG'));
    assert.ok(tpl.html.includes('42 Connaught Place'));
    assert.ok(tpl.html.includes('/admin/orders/65f000000000000000000123'));
    assert.ok(tpl.text.includes('VC-2026-101'));
    assert.ok(tpl.text.includes('aarav@example.com'));
  });

  console.log(`\nAll ${passed} assertions passed.`);
}

run();
