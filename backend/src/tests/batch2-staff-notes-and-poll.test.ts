/**
 * Batch 2 Verification Suite:
 * - Internal Staff Notes (POST /api/admin/orders/:id/staff-notes, GET /api/admin/orders/:id)
 * - Customer Leak Protection (GET /api/orders/:id, GET /api/orders, sanitizeCustomerOrder)
 * - Admin Poll Unread Items & Mark Seen (GET /api/admin/orders/poll, POST /api/admin/seen)
 */

import http from 'http';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { connectSafeTestDb } from './testHelpers';
import { User, UserRole, UserStatus } from '../models/User';
import { Role } from '../models/Role';
import { Order } from '../models/Order';
import { AuditLog } from '../models/AuditLog';
import { getJwtAccessSecret } from '../config/env';
import { sanitizeCustomerOrder } from '../controllers/orderController';

process.env.NODE_ENV = 'test';
const { app } = require('../index') as typeof import('../index');

let passed = 0;
let failed = 0;

function check(condition: boolean, description: string, detail?: string): void {
  if (condition) {
    console.log(`  ✅ PASS: ${description}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${description}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

async function request(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; json: any; raw: string }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: payload,
  });
  const raw = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // non-json
  }
  return { status: res.status, json, raw };
}

function signToken(user: { _id: mongoose.Types.ObjectId; role: string }): string {
  return jwt.sign(
    { sub: user._id.toString(), role: user.role, tokenVersion: 0 },
    getJwtAccessSecret(),
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

async function runTests(): Promise<void> {
  await connectSafeTestDb();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const createdUserIds: mongoose.Types.ObjectId[] = [];
  const createdRoleIds: mongoose.Types.ObjectId[] = [];
  const createdOrderIds: mongoose.Types.ObjectId[] = [];

  try {
    const hash = await bcrypt.hash('TestPass123!', 10);

    const adminUser = await User.create({
      name: 'Ritesh Admin',
      email: `admin-notes-${Date.now()}@test.local`,
      passwordHash: hash,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    createdUserIds.push(adminUser._id);

    const viewOnlyRole = await Role.create({
      name: `ViewOrdersOnly_${Date.now()}`,
      description: 'View orders only',
      permissions: { orders: 'view', returns: 'none' },
      createdBy: adminUser._id,
    });
    createdRoleIds.push(viewOnlyRole._id);

    const viewOnlyStaff = await User.create({
      name: 'View Only Staff',
      email: `staff-view-${Date.now()}@test.local`,
      passwordHash: hash,
      role: UserRole.ADMIN,
      customRoleId: viewOnlyRole._id,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    createdUserIds.push(viewOnlyStaff._id);

    const customerUser = await User.create({
      name: 'Customer Priya',
      email: `customer-notes-${Date.now()}@test.local`,
      passwordHash: hash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    createdUserIds.push(customerUser._id);

    const order = await Order.create({
      orderNumber: `SF-TEST-${Date.now()}`,
      userId: customerUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Classic Nehru Jacket',
          productImage: 'https://example.com/img.jpg',
          selectedSize: 'L',
          selectedColor: 'Black',
          quantity: 1,
          unitPrice: 1499,
          lineTotal: 1499,
        },
      ],
      shippingAddress: {
        fullName: 'Customer Priya',
        phone: '9876543210',
        addressLine1: '12 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560038',
        country: 'India',
        addressType: 'HOME',
      },
      subtotal: 1499,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1499,
      currency: 'INR',
      status: 'PROCESSING',
      paymentStatus: 'PAID',
    });
    createdOrderIds.push(order._id);

    const adminToken = signToken(adminUser);
    const staffViewToken = signToken(viewOnlyStaff);
    const customerToken = signToken(customerUser);

    console.log('\n[1] Staff Notes RBAC & Persistence');
    const unauthRes = await request(baseUrl, `/api/admin/orders/${order._id}/staff-notes`, {
      method: 'POST',
      body: { text: 'Unauthorized note' },
    });
    check(unauthRes.status === 401, 'Unauthenticated POST /staff-notes returns 401');

    const custPostRes = await request(baseUrl, `/api/admin/orders/${order._id}/staff-notes`, {
      method: 'POST',
      token: customerToken,
      body: { text: 'Customer note attempt' },
    });
    check(custPostRes.status === 403, 'Customer POST /staff-notes returns 403');

    const staffViewRes = await request(baseUrl, `/api/admin/orders/${order._id}/staff-notes`, {
      method: 'POST',
      token: staffViewToken,
      body: { text: 'View-only staff attempt' },
    });
    check(staffViewRes.status === 403, 'Staff with orders:view only gets 403 on POST /staff-notes');

    const emptyRes = await request(baseUrl, `/api/admin/orders/${order._id}/staff-notes`, {
      method: 'POST',
      token: adminToken,
      body: { text: '   ' },
    });
    check(emptyRes.status === 400, 'Blank staff note text rejected with 400');

    const secretNoteText = 'Customer called, deliver after 5 PM';
    const addRes1 = await request(baseUrl, `/api/admin/orders/${order._id}/staff-notes`, {
      method: 'POST',
      token: adminToken,
      body: { text: secretNoteText },
    });
    check(addRes1.status === 201 && addRes1.json?.success === true, 'Admin POST /staff-notes returns 201');
    check(
      addRes1.json?.data?.note?.text === secretNoteText &&
        addRes1.json?.data?.note?.createdBy?.name === 'Ritesh Admin' &&
        Boolean(addRes1.json?.data?.note?.createdAt),
      'Saved staff note stores text, author name, and createdAt'
    );

    const addRes2 = await request(baseUrl, `/api/admin/orders/${order._id}/staff-notes`, {
      method: 'POST',
      token: adminToken,
      body: { text: 'Second note (newer)' },
    });
    check(
      addRes2.status === 201 &&
        addRes2.json?.data?.staffNotes?.[0]?.text === 'Second note (newer)' &&
        addRes2.json?.data?.staffNotes?.[1]?.text === secretNoteText,
      'POST /staff-notes returns staffNotes sorted newest-first'
    );

    const adminDetailRes = await request(baseUrl, `/api/admin/orders/${order._id}`, {
      token: adminToken,
    });
    check(
      adminDetailRes.status === 200 &&
        adminDetailRes.json?.data?.order?.staffNotes?.length === 2 &&
        adminDetailRes.json?.data?.order?.staffNotes?.[0]?.text === 'Second note (newer)',
      'GET /api/admin/orders/:id returns persisted staffNotes newest-first'
    );

    console.log('\n[2] Customer Order Leak Protection');
    const custOrderRes = await request(baseUrl, `/api/orders/${order._id}`, {
      token: customerToken,
    });
    check(custOrderRes.status === 200, 'Customer GET /api/orders/:id returns 200');
    check(
      custOrderRes.json?.data?.staffNotes === undefined &&
        custOrderRes.json?.data?.notes === undefined &&
        !custOrderRes.raw.includes('staffNotes') &&
        !custOrderRes.raw.includes(secretNoteText),
      'Customer GET /api/orders/:id response contains zero trace of staffNotes or note text'
    );

    const custListRes = await request(baseUrl, '/api/orders', { token: customerToken });
    check(
      custListRes.status === 200 &&
        !custListRes.raw.includes('staffNotes') &&
        !custListRes.raw.includes(secretNoteText),
      'Customer GET /api/orders list contains zero trace of staffNotes or note text'
    );

    const sanitizedDirect = sanitizeCustomerOrder({
      ...order.toObject(),
      staffNotes: [{ text: secretNoteText, createdBy: { name: 'Admin' }, createdAt: new Date() }],
    });
    check(
      !('staffNotes' in sanitizedDirect) && sanitizedDirect.notes === undefined,
      'sanitizeCustomerOrder directly strips staffNotes and does not expose notes'
    );

    console.log('\n[3] Admin Poll Unread Items & Seen');
    const pollRes = await request(baseUrl, '/api/admin/orders/poll', { token: adminToken });
    check(
      pollRes.status === 200 &&
        typeof pollRes.json?.data?.unreadOrders === 'number' &&
        pollRes.json.data.unreadOrders >= 1 &&
        Array.isArray(pollRes.json?.data?.unreadItems?.orders) &&
        pollRes.json.data.unreadItems.orders.some((o: any) => o._id === order._id.toString()),
      'GET /api/admin/orders/poll returns unreadOrders count and unreadItems.orders with test order'
    );

    const seenRes = await request(baseUrl, '/api/admin/seen', {
      method: 'POST',
      token: adminToken,
      body: { section: 'all' },
    });
    check(
      seenRes.status === 200 && seenRes.json?.data?.unreadOrders === 0,
      'POST /api/admin/seen { section: "all" } resets unreadOrders to 0'
    );
  } finally {
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await AuditLog.deleteMany({ entityId: { $in: createdOrderIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    await Role.deleteMany({ _id: { $in: createdRoleIds } });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.disconnect();
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Test runner error:', err);
  process.exit(1);
});
