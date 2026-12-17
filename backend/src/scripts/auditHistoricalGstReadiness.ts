/**
 * Phase 20 — Strictly Read-Only Historical Accounting & GST Readiness Audit Script.
 *
 * Usage:
 *   READONLY_MONGODB_URI="mongodb+srv://readonly_user:..." npx ts-node src/scripts/auditHistoricalGstReadiness.ts
 *
 * SAFETY:
 * - Disables Mongoose `autoIndex` and `autoCreate` before connecting or loading models.
 * - Performs ZERO write, update, delete, or migration operations.
 */

import dotenv from 'dotenv';
import path from 'path';
import mongoose from 'mongoose';

// Never let a developer or production .env supply the audit connection. The caller
// must deliberately export READONLY_MONGODB_URI with database read-only credentials.
dotenv.config({ path: path.resolve(__dirname, '../../.env'), override: false });

// Explicitly disable automatic index and collection creation BEFORE importing models
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

import { Order } from '../models/Order';
import { Invoice } from '../models/Invoice';
import { CreditNote } from '../models/CreditNote';
import { Payment } from '../models/Payment';
import { Refund } from '../models/Refund';
import { StoreSettings } from '../models/StoreSettings';

async function runReadOnlyAudit() {
  const uri = process.env.READONLY_MONGODB_URI;
  if (!uri) {
    console.error('Missing READONLY_MONGODB_URI. This audit refuses to use MONGODB_URI.');
    process.exit(1);
  }
  const hasReadOnlyFlag =
    process.argv.includes('--read-only') || process.env.ALLOW_READONLY_AUDIT === 'true';
  const looksLikeProd = /mongodb\+srv:|prod|atlas|samrat_fashion(?!_test)/i.test(uri);
  if (looksLikeProd && !hasReadOnlyFlag) {
    console.error(
      'Refusing to run against a production-looking database URI without explicit --read-only flag or ALLOW_READONLY_AUDIT=true.'
    );
    process.exit(1);
  }

  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });

  try {
    const [settings, orders, invoices, creditNotes, payments, refunds] = await Promise.all([
      StoreSettings.findOne({ key: 'default' }).lean(),
      Order.find({}).sort({ createdAt: -1 }).lean(),
      Invoice.find({}).sort({ issuedAt: -1 }).lean(),
      CreditNote.find({}).sort({ issuedAt: -1 }).lean(),
      Payment.find({}).lean(),
      Refund.find({}).lean(),
    ]);

    const invoiceByOrderId = new Map<string, any>();
    const invoiceNumCounts = new Map<string, number>();
    for (const inv of invoices as any[]) {
      invoiceByOrderId.set(inv.orderId?.toString(), inv);
      invoiceNumCounts.set(inv.invoiceNumber, (invoiceNumCounts.get(inv.invoiceNumber) || 0) + 1);
    }

    const paymentByOrderId = new Map<string, any>();
    for (const p of payments as any[]) {
      paymentByOrderId.set(p.orderId?.toString(), p);
    }

    const refundsByOrderId = new Map<string, any[]>();
    for (const r of refunds as any[]) {
      const k = r.orderId?.toString();
      if (!refundsByOrderId.has(k)) refundsByOrderId.set(k, []);
      refundsByOrderId.get(k)!.push(r);
    }

    const findings: Record<string, any[]> = {
      missingInvoicesForPaidOrDeliveredOrders: [],
      missingSupplierGstinOnInvoices: [],
      missingRegistrationSnapshot: [],
      missingHsnOnInvoiceItems: [],
      missingTaxBreakup: [],
      missingPlaceOfSupply: [],
      duplicateInvoiceNumbers: [],
      missingPaymentRecords: [],
      hardcodedOrUnknownPaymentMethod: [],
      refundAndCancellationMismatches: [],
      processedRefundsWithoutCreditNote: [],
      refundReservationMismatches: [],
      observedReconciliationCases: [],
    };

    const cnByRefundId = new Set<string>();
    const cnByOrderId = new Set<string>();
    for (const cn of creditNotes as any[]) {
      if (cn.status === 'VOID') continue;
      if (cn.refundId) cnByRefundId.add(cn.refundId.toString());
      if (cn.orderId) cnByOrderId.add(cn.orderId.toString());
    }

    for (const rf of refunds as any[]) {
      if (rf.status === 'PROCESSED') {
        const hasCn =
          cnByRefundId.has(rf._id.toString()) ||
          (rf.orderId && cnByOrderId.has(rf.orderId.toString()));
        if (!hasCn) {
          findings.processedRefundsWithoutCreditNote.push({
            refundId: rf._id.toString(),
            orderId: rf.orderId?.toString() || null,
            amount: rf.amount,
            refundMode: rf.refundMode || 'RAZORPAY',
            manualPaymentMode: rf.manualPaymentMode || null,
            accountingSettlementStatus: rf.accountingSettlementStatus || 'PENDING',
            processedAt: rf.processedAt || rf.createdAt,
          });
        }
      }
    }

    for (const pay of payments as any[]) {
      const pendingAmt = Number(pay.pendingRefundAmount || 0);
      const pendingReservationsSum = (pay.refundReservations || [])
        .filter((r: any) => r.status === 'PENDING')
        .reduce((s: number, r: any) => s + Number(r.amount || 0), 0);
      if (Math.abs(pendingAmt - pendingReservationsSum) > 0.01) {
        findings.refundReservationMismatches.push({
          paymentId: pay._id.toString(),
          orderId: pay.orderId?.toString() || null,
          provider: pay.provider,
          pendingRefundAmount: pendingAmt,
          pendingReservationsSum,
          reconciliationRequired: Boolean(pay.reconciliationRequired),
        });
      }
    }

    for (const [num, count] of invoiceNumCounts.entries()) {
      if (count > 1) findings.duplicateInvoiceNumbers.push({ invoiceNumber: num, count });
    }

    for (const inv of invoices as any[]) {
      if (!inv.supplierSnapshot?.gstin) {
        findings.missingSupplierGstinOnInvoices.push(inv.invoiceNumber);
      }
      if (!inv.supplierSnapshot?.registrationMode) {
        findings.missingRegistrationSnapshot.push(inv.invoiceNumber);
      }
      if (!inv.placeOfSupplyStateCode) {
        findings.missingPlaceOfSupply.push(inv.invoiceNumber);
      }
      if (!inv.taxBreakup) {
        findings.missingTaxBreakup.push(inv.invoiceNumber);
      }
      if ((inv.itemsSnapshot || []).some((it: any) => !it.hsnCode)) {
        findings.missingHsnOnInvoiceItems.push(inv.invoiceNumber);
      }
      if (!inv.paymentSnapshot?.method || inv.paymentSnapshot?.method === 'METHOD_NOT_RECORDED') {
        findings.hardcodedOrUnknownPaymentMethod.push({
          invoiceNumber: inv.invoiceNumber,
          provider: inv.paymentSnapshot?.provider,
          status: inv.paymentSnapshot?.status,
        });
      }
    }

    for (const ord of orders as any[]) {
      const oid = ord._id.toString();
      const inv = invoiceByOrderId.get(oid);
      const pay = paymentByOrderId.get(oid);
      const ordRefunds = refundsByOrderId.get(oid) || [];

      if (
        (ord.paymentStatus === 'PAID' || ord.paymentStatus === 'REFUNDED' || ord.status === 'DELIVERED') &&
        !inv
      ) {
        findings.missingInvoicesForPaidOrDeliveredOrders.push({
          orderNumber: ord.orderNumber,
          status: ord.status,
          paymentStatus: ord.paymentStatus,
          total: ord.total,
        });
      }

      if (ord.paymentStatus === 'PAID' && !pay) {
        findings.missingPaymentRecords.push({ orderNumber: ord.orderNumber, total: ord.total });
      }

      const processedRefundSum = ordRefunds
        .filter((r) => r.status === 'PROCESSED')
        .reduce((s, r) => s + (r.amount || 0), 0);
      const pendingRefundSum = ordRefunds
        .filter((r) => ['PENDING', 'PROCESSING', 'UNKNOWN'].includes(r.status))
        .reduce((s, r) => s + (r.amount || 0), 0);

      if (pendingRefundSum > 0 || (ord.paymentStatus === 'REFUNDED' && processedRefundSum === 0)) {
        findings.refundAndCancellationMismatches.push({
          orderNumber: ord.orderNumber,
          total: ord.total,
          status: ord.status,
          paymentStatus: ord.paymentStatus,
          processedRefundSum,
          pendingRefundSum,
        });
      }

      // Flag specific observed historical case amounts (₹990, ₹1, ₹400, ₹500, ₹10) for CA review
      if ([990, 1, 400, 500, 10].includes(ord.total)) {
        findings.observedReconciliationCases.push({
          orderNumber: ord.orderNumber,
          total: ord.total,
          status: ord.status,
          paymentStatus: ord.paymentStatus,
          paymentMethod: ord.paymentMethod,
          hasInvoice: Boolean(inv),
          invoiceNumber: inv?.invoiceNumber || null,
          processedRefundSum,
          pendingRefundSum,
        });
      }
    }

    const report = {
      auditedAt: new Date().toISOString(),
      readOnlyMode: true,
      gstConfigStatus: {
        registrationMode: settings?.gstConfig?.registrationMode || 'UNCONFIGURED',
        confirmedByOwnerOrCA: Boolean(settings?.gstConfig?.confirmedByOwnerOrCA),
      },
      counts: {
        orders: orders.length,
        invoices: invoices.length,
        creditNotes: creditNotes.length,
        payments: payments.length,
        refunds: refunds.length,
      },
      summaryCounts: Object.fromEntries(
        Object.entries(findings).map(([k, v]) => [k, v.length])
      ),
      findings,
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

runReadOnlyAudit().catch((err) => {
  console.error('Read-only audit failed:', err);
  process.exit(1);
});
