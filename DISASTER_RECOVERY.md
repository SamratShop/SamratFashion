# Virasat Club (Samrat Fashion) — Disaster Recovery & Backup Plan

---

## 1. Overview & Architecture

Virasat Club uses **MongoDB Atlas** as its primary database system.

| Parameter | Configuration / Metric |
|---|---|
| **Database Provider** | MongoDB Atlas (Managed Cloud Cluster) |
| **Deployment Model** | Replica Set *(verify tier & node topology in Atlas dashboard)* |
| **Managed Backup System** | Continuous Cloud Backup / Automated Snapshots *(verify enabled status in Atlas dashboard)* |
| **Backup Frequency & PITR** | *Verify in MongoDB Atlas dashboard (Backup → Snapshot Schedule & PITR)* |
| **Snapshot Retention** | *Verify in MongoDB Atlas dashboard (Backup → Retention Policy)* |
| **RPO / RTO** | Depends on active Atlas backup/PITR tier *(verify in Atlas dashboard)* |
| **Secret Management** | **0 Database Secrets in Repo** (credentials reside in Render/local `.env`) |
| **Production Guard** | [`restoreGuard.ts`](./backend/src/utils/restoreGuard.ts) strictly blocks restore operations on `NODE_ENV=production` |
| **Restore Verification** | Local restore guard test: [`backend/src/tests/test-backup-restore-e2e.js`](./backend/src/tests/test-backup-restore-e2e.js) |

---

## 2. Backup Scope & Core Collections

Database backups cover all application collections, including:

- `User`, `Address`, `Session`, `PasswordResetToken`
- `Category`, `Theme`, `Product` (and Variant subdocuments)
- `Cart`, `Order`, `Payment`, `PaymentAttempt`, `Invoice`, `CreditNote`
- `Shipment`, `ReverseShipment`, `Fulfillment`, `CourierQuote`, `LogisticsEventLog`
- `ReturnRequest`, `Refund`, `InventoryTransaction`, `LoyaltyTransaction`
- `BulkOrderRequest`, `BulkQuote`, `Coupon`, `StoreSettings`
- `SupportTicket`, `CustomerReview`, `AuditLog`, `WebhookEvent`, `NotificationLog`

---

## 3. Asset & Media Recovery

1. **Product Images & Banners**: Hosted via Cloudflare R2 / Cloudinary HTTPS URLs stored in `Product.images`, `Category.image`, and `Theme.heroImage`.
2. **Invoices & Credit Notes**: Streamed dynamically via `pdfkit` using stored order & tax snapshots in MongoDB (`Order`, `Invoice`, `CreditNote`).
3. **Asset Recovery**: Restoring MongoDB restores all dynamic media reference URLs.

---

## 4. Production Protection Guard

The application enforces a fail-closed guard in [`restoreGuard.ts`](./backend/src/utils/restoreGuard.ts):

```typescript
import { assertRestoreTargetSafe } from './utils/restoreGuard';

// Throws FATAL RESTORE GUARD ERROR if NODE_ENV=production or RESTORE_TARGET=production
assertRestoreTargetSafe({ targetEnv: process.env.RESTORE_TARGET });
```

---

## 5. Emergency Disaster Recovery & Restore Procedure

In the event of a critical database outage or data corruption:

1. **Do NOT overwrite production directly**.
2. Provision an isolated target database (e.g. `samrat_fashion_staging` or `samrat_fashion_restore_test`).
3. Restore the MongoDB Atlas snapshot or `mongodump` archive to the isolated target.
4. Run validation checks against the isolated target:
   - Verify collection counts and primary keys (`Order._id`, `orderNumber`, `awbNumber`, `razorpayPaymentId`).
   - Confirm reference integrity (`Order -> User`, `Payment -> Order`, `Shipment -> Order`).
5. Update backend connection string `MONGODB_URI` in Render to point to the validated restored database.
6. Verify no duplicate external API calls (Razorpay, NimbusPost, Brevo) are re-triggered on startup (`NotificationLog` and `WebhookEvent` provide idempotency).

---

## 6. Idempotency & Webhook Safety During Recovery

- **Payment Webhooks**: Handled via `WebhookEvent` compound unique index `{ provider, eventId }`. Old webhooks are skipped.
- **Logistics Webhooks**: Handled via `LogisticsEventLog` unique index `providerEventId`. Courier updates are not re-executed.
- **Transactional Emails**: Handled via `NotificationLog` unique `idempotencyKey`. Duplicate emails are skipped.
- **Inventory Deductions**: Handled via `InventoryTransaction` compound unique index `{ orderId, variantId, type }`. No double deductions occur.
