/**
 * Batch 3 Verification Suite:
 * - getOrders summary facets: paidOrders, cancelledOrders, expiredOrders (global/unfiltered)
 * - getOrders ?status=EXPIRED returns EXPIRED orders; ?status=RETURN_REQUESTED / RETURNED match 0
 * - exportOrdersPDF with ?paymentStatus=PAID and ?status=EXPIRED filters PDF rows & header
 */

import http from 'http';
import zlib from 'zlib';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { connectSafeTestDb } from './testHelpers';
import { User, UserRole, UserStatus } from '../models/User';
import { Order } from '../models/Order';
import { getJwtAccessSecret } from '../config/env';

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

function extractPdfText(buf: Buffer): string {
  const rawStr = buf.toString('binary');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  let extracted = '';

  while ((match = streamRegex.exec(rawStr)) !== null) {
    try {
      const streamBuf = Buffer.from(match[1], 'binary');
      extracted += zlib.inflateSync(streamBuf).toString('utf-8') + '\n';
    } catch {
      // ignore non-deflate streams
    }
  }

  const tjRegex = /\[(.*?)\]\s*TJ/g;
  let tjMatch: RegExpExecArray | null;
  const chunks: string[] = [];

  while ((tjMatch = tjRegex.exec(extracted)) !== null) {
    const inner = tjMatch[1];
    const textPieces: string[] = [];
    const hexRegex = /<([0-9a-fA-F]+)>/g;
    let hexMatch: RegExpExecArray | null;
    while ((hexMatch = hexRegex.exec(inner)) !== null) {
      textPieces.push(Buffer.from(hexMatch[1], 'hex').toString('utf-8'));
    }
    chunks.push(textPieces.join(''));
  }

  return chunks.join('\n');
}

async function request(
  baseUrl: string,
  path: string,
  token: string
): Promise<{ status: number; json: any; buffer: Buffer }> {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const arr = await res.arrayBuffer();
  const buffer = Buffer.from(arr);
  let json: any = null;
  try {
    json = JSON.parse(buffer.toString('utf8'));
  } catch {
    // binary PDF
  }
  return { status: res.status, json, buffer };
}

async function runTests(): Promise<void> {
  await connectSafeTestDb();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const createdUserIds: mongoose.Types.ObjectId[] = [];
  const createdOrderIds: mongoose.Types.ObjectId[] = [];

  try {
    const hash = await bcrypt.hash('TestPass123!', 10);
    const adminUser = await User.create({
      name: 'Batch3 Admin',
      email: `batch3-admin-${Date.now()}@test.local`,
      passwordHash: hash,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });
    createdUserIds.push(adminUser._id);

    const token = jwt.sign(
      { sub: adminUser._id.toString(), role: adminUser.role, tokenVersion: 0 },
      getJwtAccessSecret(),
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const baseListRes = await request(baseUrl, '/api/admin/orders?limit=1', token);
    const baseSummary = baseListRes.json?.data?.summary;

    const tag = String(Date.now()).slice(-5);
    const mkOrder = (suffix: string, status: string, paymentStatus: string) => ({
      orderNumber: `SF-${tag}-${suffix}`,
      userId: adminUser._id,
      items: [
        {
          productId: new mongoose.Types.ObjectId(),
          variantId: new mongoose.Types.ObjectId(),
          productName: 'Batch 3 Kurta',
          productImage: 'https://example.com/kurta.jpg',
          selectedSize: 'M',
          selectedColor: 'White',
          quantity: 1,
          unitPrice: 999,
          lineTotal: 999,
        },
      ],
      shippingAddress: {
        fullName: 'Test Customer',
        phone: '9876543210',
        addressLine1: '10 Park Road',
        city: 'Lucknow',
        state: 'Uttar Pradesh',
        postalCode: '226001',
        country: 'India',
        addressType: 'HOME' as const,
      },
      subtotal: 999,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 999,
      currency: 'INR',
      status,
      paymentStatus,
    });

    const seeded = await Order.insertMany([
      mkOrder('P1', 'PROCESSING', 'PAID'),
      mkOrder('P2', 'SHIPPED', 'PAID'),
      mkOrder('CA', 'CANCELLED', 'FAILED'),
      mkOrder('EX', 'EXPIRED', 'FAILED'),
      mkOrder('PE', 'PENDING', 'PENDING'),
    ]);
    seeded.forEach((o) => createdOrderIds.push(o._id as mongoose.Types.ObjectId));

    console.log('\n[1] getOrders Summary Facets (Unfiltered Global Counts)');
    const listAllRes = await request(baseUrl, `/api/admin/orders?search=SF-${tag}&limit=20`, token);
    const sAll = listAllRes.json?.data?.summary;
    check(listAllRes.status === 200, 'GET /api/admin/orders returns 200');
    check(
      sAll?.totalOrders === (baseSummary?.totalOrders || 0) + 5 &&
        sAll?.paidOrders === (baseSummary?.paidOrders || 0) + 2 &&
        sAll?.cancelledOrders === (baseSummary?.cancelledOrders || 0) + 1 &&
        sAll?.expiredOrders === (baseSummary?.expiredOrders || 0) + 1,
      'Summary returns exact global totalOrders (+5), paidOrders (+2), cancelledOrders (+1), expiredOrders (+1)',
      JSON.stringify({ baseSummary, sAll })
    );
    check(
      listAllRes.json?.data?.total === 5,
      'Pagination total remains filter-aware (5 matching seeded search)',
      `got total=${listAllRes.json?.data?.total}`
    );

    const listPaidRes = await request(
      baseUrl,
      `/api/admin/orders?search=SF-${tag}&paymentStatus=PAID&limit=20`,
      token
    );
    check(
      listPaidRes.json?.data?.total === 2 &&
        listPaidRes.json?.data?.summary?.totalOrders === sAll?.totalOrders &&
        listPaidRes.json?.data?.summary?.paidOrders === sAll?.paidOrders,
      'Summary counts stay global/unfiltered when ?paymentStatus=PAID filter is applied'
    );

    console.log('\n[2] EXPIRED Status Filter & RETURN_REQUESTED/RETURNED Verification');
    const expRes = await request(
      baseUrl,
      `/api/admin/orders?search=SF-${tag}&status=EXPIRED&limit=20`,
      token
    );
    check(
      expRes.status === 200 &&
        expRes.json?.data?.items?.length === 1 &&
        expRes.json.data.items[0].orderNumber === `SF-${tag}-EX`,
      'GET /api/admin/orders?status=EXPIRED returns only EXPIRED order'
    );

    const retReqRes = await request(
      baseUrl,
      `/api/admin/orders?search=SF-${tag}&status=RETURN_REQUESTED&limit=20`,
      token
    );
    const retDoneRes = await request(
      baseUrl,
      `/api/admin/orders?search=SF-${tag}&status=RETURNED&limit=20`,
      token
    );
    check(
      retReqRes.status === 200 &&
        retReqRes.json?.data?.total === 0 &&
        retDoneRes.status === 200 &&
        retDoneRes.json?.data?.total === 0,
      'Confirmed RETURN_REQUESTED and RETURNED match 0 orders in getOrders (verbatim query.status)'
    );

    console.log('\n[3] Export PDF Filtering with ?paymentStatus=PAID and ?status=EXPIRED');
    const pdfPaidRes = await request(
      baseUrl,
      `/api/admin/orders/export/pdf?range=all&search=SF-${tag}&paymentStatus=PAID`,
      token
    );
    const pdfPaidText = extractPdfText(pdfPaidRes.buffer);
    check(
      pdfPaidRes.status === 200 && pdfPaidRes.buffer.subarray(0, 4).toString() === '%PDF',
      'Export PDF with paymentStatus=PAID returns valid PDF'
    );
    check(
      pdfPaidText.includes(`SF-${tag}-P1`) &&
        pdfPaidText.includes(`SF-${tag}-P2`) &&
        !pdfPaidText.includes(`SF-${tag}-EX`) &&
        !pdfPaidText.includes(`SF-${tag}-CA`) &&
        pdfPaidText.includes('Payment: PAID'),
      'Export PDF with paymentStatus=PAID includes only PAID orders and prints Payment: PAID in header'
    );

    const pdfExpRes = await request(
      baseUrl,
      `/api/admin/orders/export/pdf?range=all&search=SF-${tag}&status=EXPIRED`,
      token
    );
    const pdfExpText = extractPdfText(pdfExpRes.buffer);
    check(
      pdfExpRes.status === 200 &&
        pdfExpText.includes(`SF-${tag}-EX`) &&
        !pdfExpText.includes(`SF-${tag}-P1`) &&
        pdfExpText.includes('Status: EXPIRED'),
      'Export PDF with status=EXPIRED includes only EXPIRED order and prints Status: EXPIRED in header'
    );
  } finally {
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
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
