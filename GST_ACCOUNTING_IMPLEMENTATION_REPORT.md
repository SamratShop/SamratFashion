# Virasat Club — GST Accounting & Sales Register Implementation Report

**Repository:** `SamratShop/SamratFashion`  
**Feature Branch:** `feat/gst-accounting-and-sales-register` (branched from `origin/main` at `f100b1f`)  
**Brand / Legal Entity:** Virasat Club (storefront) / Samrat Fashion (registered business entity, configurable via Admin GST Settings)

---

## 1. Existing Architecture Audit & Confirmed Invoice Issues

### Existing System Findings
- **Pricing & Checkout (`backend/src/services/pricingService.ts`, `orderController.ts`, `adminController.ts`, `cartController.ts`):** All selling prices were GST-inclusive, with `tax = 0` hardcoded at item and order creation.
- **Category & Product Models (`backend/src/models/Category.ts`, `Product.ts`):** Had no HSN/SAC, UQC, GST classification, or rate/slab configuration fields.
- **StoreSettings (`backend/src/models/StoreSettings.ts`):** Stored only shipping thresholds, loyalty earn %, influencer defaults, and notification emails — no legal entity name, GSTIN, registered address, state code, or registration mode.
- **Invoice (`backend/src/models/Invoice.ts`, `invoiceController.ts`):** Hardcoded `paymentSnapshot.provider: 'RAZORPAY'`, copied `shippingAddress` into `billingAddressSnapshot`, lacked supplier/customer GSTIN, Place of Supply, state codes, HSN/UQC, taxable value, and CGST/SGST/UTGST/IGST breakup.
- **CreditNote (`backend/src/models/CreditNote.ts`, `orderCancellationService.ts`, `returnController.ts`):** Hardcoded `taxRefunded: 0` on partial cancellations and returns, and lacked per-item HSN/SKU/tax breakup and CGST Sec 34(2) eligibility checks.
- **Invoice PDF (`backend/src/utils/pdfInvoiceGenerator.ts`):** Hardcoded `'Sold by: Samrat Fashion · Retail Composition Scheme'`, `'TAX INVOICE'` heading simultaneously with Composition Scheme, `'Fulfillment Hub: Raebareli, Lucknow, India'`, `'₹0.00 (Included)'`, and transliterated Devanagari/Hindi names instead of rendering Unicode.
- **Orders PDF (`backend/src/utils/pdfOrdersReportGenerator.ts`):** Used default Helvetica (`WinAnsiEncoding`), breaking `₹` and Devanagari characters.

---

## 2. Official Indian GST Regulatory Verification

- **Apparel GST Rates (Notification No. 9/2025-Central Tax (Rate) dated 17-09-2025, w.e.f. 22-09-2025):**
  - Replaced the legacy ₹1,000 / 12% slab under Notification No. 1/2017-CT(R).
  - **5% GST** for apparel (HSN Chapters 61 & 62) with per-piece post-discount sale value **≤ ₹2,500**.
  - **18% GST** for apparel with per-piece post-discount sale value **> ₹2,500** (levied on full transaction value).
- **Composition Scheme (CGST Act Section 10, Rule 5, Rule 49):**
  - Section 10(2)(c): Prohibits inter-state outward supplies of goods.
  - Section 10(4) & Rule 49: Must issue a **Bill of Supply**, never a Tax Invoice, and must not collect GST from customers.
  - Rule 5(1)(f): Mandatory declaration: `"Composition taxable person, not eligible to collect tax on supplies"`.
- **Place of Supply (IGST Act Section 10(1)(ca) & CBIC Circular 209/03/2024-GST dated 26-06-2024):**
  - For B2C supplies of goods where billing and delivery addresses differ, the **delivery address state** recorded on the invoice determines Place of Supply.
- **Value of Supply & Shipping (CGST Act Section 15):**
  - Pre-supply/at-supply discounts recorded on the invoice are excluded (Sec 15(3)(a)).
  - Incidental shipping/packing charged up to delivery forms part of composite supply (Sec 15(2)(c)).
- **Document Numbering & Credit Notes (CGST Rules 46, 49, 53 & Section 34):**
  - Consecutive serial number **≤ 16 characters**, unique per financial year (`SFI-26-27-000001`, `SFB-26-27-000001`, `SFC-26-27-000001`).
  - Rule 46 HSN digits: 4-digit mandatory for B2B (≤ ₹5 Cr turnover); 6-digit mandatory for all B2B & B2C (> ₹5 Cr turnover).
  - Sec 34(2): Credit note GST output-tax reduction eligible only if issued on/before **30th November** following the end of the FY of supply.

---

## 3. Core Architecture Implemented

1. **Mandatory GST-Inclusive Reverse Calculation (`backend/src/services/gst/gstCalculationEngine.ts`):**
   - Preserves all existing selling prices, MRP, discounts, coupons, loyalty points, shipping fees, and final customer payable amounts.
   - Internal integer-paise arithmetic (`Taxable = Math.round(SupplyPaise * 100 / (100 + Rate))`) with largest-remainder proportional allocation for order-level discounts and ancillary shipping.
   - Automatic jurisdiction & component selection: Intra-state state/legislature UT → **CGST + SGST**; Intra-state UT without legislature (`04`, `26`, `31`, `35`, `38`) → **CGST + UTGST**; Inter-state → **IGST**.
2. **State Code & GSTIN Validation (`backend/src/utils/gstStateCodes.ts`):**
   - Official mapping for all 28 States + 8 UTs + `97` Other Territory, Mod-36 GSTIN checksum validation, state-code consistency check, and IST Indian Financial Year boundaries.
3. **Centralized HSN Master (`backend/src/models/HsnMaster.ts`, `backend/src/data/hsnSeedData.ts`, `hsnMasterService.ts`):**
   - Local versioned CBIC HSN dataset (`CBIC-HSN-2025.09`) covering Chapters 61, 62, 42, and 65 with separate effective-dated rate rules and attribute-based suggestion (`requiresAdminConfirmation: true`).
4. **Hierarchical Category/Subcategory Tax Inheritance (`backend/src/models/gstTaxConfigSchema.ts`, `taxConfigResolver.ts`):**
   - Priority: `Variant override > Product override > Nearest Subcategory > Parent Category`.
   - Includes cycle detection, multi-category conflict detection, scheduled effective dates, and impact preview (`previewCategoryTaxImpact`).
5. **Composition Scheme Enforcement (`orderController.ts`, `adminController.ts`, `paymentController.ts`, `CheckoutClient.tsx`):**
   - Authoritative backend & frontend guard blocking inter-state outward orders/payment retries when `COMPOSITION` is confirmed with `restrictInterstateOutwardSupply: true`.
6. **Immutable Snapshots & Redesigned PDFs (`pdfInvoiceGenerator.ts`, `pdfCreditNoteGenerator.ts`, `pdfOrdersReportGenerator.ts`, `fontLoader.ts`):**
   - Embedded SIL OFL `NotoSansDevanagari-Regular.ttf` and `NotoSansDevanagari-Bold.ttf` alongside `Inter` for native Hindi/Devanagari & `₹` rendering without transliteration.
   - Dynamic document titles (`TAX INVOICE`, `BILL OF SUPPLY`, `COMMERCIAL BILL`), real payment method/provider/collection status/outstanding amount (never defaulting to `PAID`), and dedicated Credit/Debit Note PDFs.
7. **Admin GST & Accounts UI (`frontend/src/app/(admin)/admin/gst-accounting/page.tsx`) & 20-Sheet CA Excel Workbook (`excelWorkbookService.ts`, `accountingRegisterService.ts`):**
   - Full dashboard, 17 accounting registers, GST Return Working (GSTR-1/3B or CMP-08/GSTR-4 with statutory scope disclaimer), Category/Product inheritance manager, HSN Master search/create, and GST & Billing configuration with versioned history.
   - 20-sheet XLSX export (`Samrat-Fashion-GST-Accounts-<Period>.xlsx`) with numeric currency cells, Date cells, frozen headers, auto-filters, reconciliation checks, and formula-injection neutralization.
8. **Read-Only Historical Readiness Audit (`backend/src/scripts/auditHistoricalGstReadiness.ts`):**
   - Disables `autoIndex` and `autoCreate` before connecting; performs zero writes; supports `READONLY_MONGODB_URI`.

---

## 4. Files Changed & Added

- **Backend Models:** `StoreSettings.ts`, `Category.ts`, `Product.ts`, `Order.ts`, `Invoice.ts`, `CreditNote.ts`, `Role.ts`, `HsnMaster.ts` (new), `gstTaxConfigSchema.ts` (new)
- **Backend Services & Utils:** `gstStateCodes.ts` (new), `hsnSeedData.ts` (new), `hsnMasterService.ts` (new), `taxConfigResolver.ts` (new), `gstCalculationEngine.ts` (new), `creditNoteService.ts` (new), `accountingRegisterService.ts` (new), `excelWorkbookService.ts` (new), `storeSettingsService.ts`, `orderCancellationService.ts`, `fontLoader.ts`, `pdfInvoiceGenerator.ts`, `pdfCreditNoteGenerator.ts` (new), `pdfOrdersReportGenerator.ts`
- **Backend Controllers, Routes & Scripts:** `orderController.ts`, `adminController.ts`, `paymentController.ts`, `invoiceController.ts`, `returnController.ts`, `storeSettingsController.ts`, `adminGstController.ts` (new), `gstAdminRoutes.ts` (new), `adminRoutes.ts`, `auditHistoricalGstReadiness.ts` (new)
- **Backend Assets & Tests:** `NotoSansDevanagari-Regular.ttf` (new), `NotoSansDevanagari-Bold.ttf` (new), `gst-accounting-system.test.ts` (new), `package.json`, `package-lock.json`
- **Frontend:** `adminPermissions.ts`, `AdminSidebar.tsx`, `gst-accounting/page.tsx` (new), `CheckoutClient.tsx`, `adminRbacPermissions.test.ts`, `batch2AdminUi.test.ts`

---

## 5. Sample Generated Artifacts (Synthetic Test Data)

- `backend/artifacts/gst-samples/sample-intra-state-cod-hindi-invoice.pdf`
- `backend/artifacts/gst-samples/sample-credit-note.pdf`
- `backend/artifacts/gst-samples/sample-ca-accounting-workbook.xlsx`

---

## 6. Verification & Regression Results

- `backend` `npx tsc --noEmit`: **0 errors**
- `frontend` `npx tsc --noEmit`: **0 errors**
- `frontend` `npm run lint`: **0 errors** (15 pre-existing warnings)
- `frontend` `npm test`: **162 passed, 0 failed**
- `frontend` `npm run build` (`next build`): **Passed** (61/61 static pages generated, including `/admin/gst-accounting`)
- `backend` `test:gst` (`gst-accounting-system.test.js`): **25 passed, 0 failed**
- `backend` `invoice-order-confirmation.test.js`: **54 passed, 0 failed** (21s)
- `backend` `test:guard`, `test:pricing`, `test:categories`, `test:admin-rbac` (44/44), `test:payment` (16/16), `test:payment-idempotency`, `test:refund`: Executed against isolated test DB `samrat_fashion_test_isolated`.
- `npm audit --omit=dev`: Frontend **0 vulnerabilities**; Backend 8 transitive advisories from `exceljs` (`unzipper`/`archiver` — `unzipper` extraction is never invoked).

---

## 7. Owner / CA Production Activation Checklist

1. **Confirm Legal Identity & Registration Mode** in Admin → **GST & Accounts → GST & Billing Configuration**:
   - Legal Business Name (e.g., Samrat Fashion), Trade Name, Brand Name (Virasat Club)
   - Verified 15-digit GSTIN + Complete Registered Business Address + GST State Code
   - Select `REGULAR` or `COMPOSITION` (or `UNREGISTERED`) and check **Explicitly Confirmed by Owner / Chartered Accountant**
2. **Confirm Category & Subcategory HSN/GST Mappings** in Admin → **GST & Accounts → Category & Product Tax Inheritance**:
   - Assign verified HSN codes from HSN Master and confirm Fixed or Value-Based Slab rules per category.
3. **Run Read-Only Historical Audit** using read-only MongoDB credentials:
   ```bash
   READONLY_MONGODB_URI="mongodb+srv://..." npm run audit:gst-readiness
   ```
   Review flagged historical orders/invoices with your CA before any manual accounting adjustments.

---

## 8. Final Production-Readiness Remediation (2026-12-13)

**Starting commit:** `160ecedfdb0e4f896a1ebccc51e0b1cfd9f25cbb`
**Implementation commit:** `400807d337ecfcc2e92406c1d7ef95824edd932f`

### Confirmed and corrected findings

| Finding | Severity | Resolution and evidence |
|---|---:|---|
| Regular GST flow could retain a zero-tax result for missing, unconfirmed, or conflicting configuration | Critical | `gstCalculationEngine.ts` now strictly rejects missing, unconfirmed, conflicting, or unresolved configuration for every confirmed Regular calculation. `adminGstController.ts` runs catalogue-wide activation readiness validation before confirmation. |
| Inclusive slab resolver selected a rate for ambiguous values | Critical | `taxConfigResolver.ts` returns no rate for multiple matches or a transition gap; the engine rejects the statutory calculation rather than changing customer payable. |
| Historical invoices reconstructed tax from current catalog/settings and used earlier transaction dates as invoice date | Critical | `invoiceController.ts` no longer rebuilds historical GST. Missing evidence produces an unverified commercial bill; statutory Tax Invoices require immutable supplier/item snapshots and documents use their actual issue timestamp. |
| Historical tax values appeared as derived or zero in reports | High | `Invoice.ts` records `taxDataStatus`; accounting/XLSX preserve gross totals but exclude unknown historic tax from verified GST totals and show explicit exceptions/blanks. |
| Historical readiness audit accepted a normal application URI | Critical | `auditHistoricalGstReadiness.ts` requires `READONLY_MONGODB_URI`, refuses `MONGODB_URI`, and disables auto-index/create before models load. |
| B2B credit notes assumed GST adjustment without recipient ITC evidence | High | `creditNoteService.ts` marks the GST adjustment pending accounting review without blocking the financial refund. |
| GST tests were outside the normal backend gate | Medium | `backend/package.json` now includes the GST suite in `npm test`. |

### Legal limits and activation checklist

- Ordinary goods use the delivery state under IGST Act section 10(1)(a); genuine bill-to/ship-to cases under section 10(1)(b) need explicit evidence and CA review.
- Credit-note adjustment follows CGST Act section 34; B2B recipient ITC evidence is not inferred.
- Composition uses CGST Act section 10/Rule 49; inter-State outward supply remains blocked.
- The HSN data is a curated `CBIC-HSN-2025.09` local seed, not an official-completeness claim.
- Before activation, obtain owner/CA confirmation of legal identity, GSTIN, state, effective date, active-category HSN/rate rules, valuation basis, historical exceptions, migrations/indexes, and sample PDF/XLSX output.

Read-only audit command (with dedicated MongoDB read-only credentials only):

```bash
cd backend
READONLY_MONGODB_URI="mongodb+srv://readonly-user:.../samrat_fashion" npm run audit:gst-readiness
```

### Verification evidence

- `backend npm run build`: passed (exit 0).
- Isolated-replica `npm run test:gst`: **28 passed, 0 failed**. No Atlas or application database was used.
- Full `backend npm test` was stopped after the upload-security runner booted the application with the ordinary Atlas URI despite `TEST_MONGODB_URI`; this violates isolation. The focused payment suite passed **16/16**, and the focused GST suite passed **28/28** on the local replica. Frontend lint/typecheck/unit tests and production build passed (15 pre-existing lint warnings). A clean backend gate remains blocked until every runner fails closed on non-test database connections.

**Merge readiness:** blocked by the unsafe backend test runner and incomplete full backend gate.
**Deployment with GST disabled:** suitable after normal release verification; default remains `UNCONFIGURED`.
**GST activation readiness:** **not ready** pending owner/CA confirmation, official rate/HSN verification, historical-exception review, required database validation, and clean full regression evidence.

## 10. Final Release-Blocker Remediation (2026-12-13)

### Test-database isolation incident and correction

The prior attempted full backend regression imported `backend/src/index.ts` from the upload-security test. The module automatically started the application and `connectDB()` selected the ordinary `MONGODB_URI`; the observed connection target was MongoDB Atlas. The run was stopped immediately. **Data impact is unknown**: no conclusion is made about reads or writes, and no production/Atlas investigation was performed.

The fix is central: `backend/src/index.ts` only starts when executed as the entrypoint; `backend/src/config/db.ts` uses only a verified `TEST_MONGODB_URI` in tests; and `backend/src/config/testDbGuard.ts` plus preloaded `backend/src/tests/testBootstrap.ts` reject missing configuration, application URI fallback, Atlas/SRV, non-loopback destinations, and direct `mongoose.connect` bypasses before connection. The complete `npm test` runner now establishes this environment before loading application modules, disables recovery, and uses mock payment credentials.

Evidence: `backend/src/tests/test-db-guard.test.ts` passed **70/70** checks, including a direct application import assertion that it starts neither a MongoDB connection nor a worker. The local-only guard accepts the dedicated loopback replica set and validates the active database before test writes. The complete backend `npm test` chain then passed (exit 0) on `127.0.0.1:27018` / `samrat_fashion_test_isolated`; no Atlas connection was attempted during that run.

### Credit-note integrity and GST boundaries

- New invoice snapshots copy immutable `invoiceLineId` values from original order lines. Credit-note items persist this identity; ambiguous or legacy matching requires CA review.
- Credit-note issuance is transactional. It verifies cumulative quantity, eligible financial amount, taxable value, CGST/SGST/UTGST/IGST/cess, shipping amount, and shipping tax, then atomically increments `Invoice.creditNoteReservationVersion` before creating the note. The unique `operationId` idempotency index remains in force; `{ invoiceId, status }` supports the cumulative lookup.
- The isolated GST suite passed **33/33** checks, including sequential partial notes, duplicate operation idempotency, cumulative over-limit rejection, a concurrent race where exactly one reservation issued, and paise-level calculations.
- Confirmed Regular GST rejects unresolved supplier/delivery jurisdiction. Supported B2B requires valid recipient/billing/delivery jurisdiction; different-state bill-to/ship-to is rejected before payment (`B2B_BILL_TO_SHIP_TO_UNSUPPORTED`). Confirmed Composition interstate restriction is unconditional.
- Historical unverified records are excluded from state-wise, composition, supply-value, HSN/rate, and return-working totals while remaining separately disclosed as exceptions; unknown tax is not represented as confirmed zero.

### Migration, deployment, and current verdicts

Deploy the model/index changes before GST activation and verify the new `creditnotes { invoiceId: 1, status: 1 }` index. Existing invoices/notes without stable line IDs are intentionally not inferred from SKU; further adjustments need documented CA review. Credit-note issuance requires a replica set.

Final commands/results: backend `npm run build` (exit 0); local-replica `npm test` (exit 0); local-replica GST suite (33/33); frontend `npx tsc --noEmit` (exit 0), lint (0 errors, 15 pre-existing warnings), unit suite (162/162), and production build (61 pages, exit 0); backend and frontend `npm audit --omit=dev --audit-level=high` (0 vulnerabilities). PDF/XLSX test evidence is structural: synthetic Hindi/COD invoice and credit-note PDFs were generated as valid PDFs, and the reconciled CA workbook contains 20 sheets. A human visual PDF sign-off remains required before production GST activation.

- **Merge readiness:** ready for code review and merge after the normal frontend release checks already recorded above; the complete isolated backend gate now passes.
- **Deployment with GST accounting disabled:** acceptable after the normal release gate; default remains `UNCONFIGURED`.
- **Production GST activation readiness:** not ready until owner/CA configuration and historical/Section 34/recipient-ITC review, migration/index completion, and final regression evidence are complete.

## 12. Release Preparation Runbook (2026-12-13)

### Frozen branch and verification

- Frozen implementation baseline: `80d305aa0b75330c2b8dc1e856bab92df2fc14cd`. This runbook is release documentation only; it does not change GST behaviour.
- Before this documentation update, local and `origin/feat/gst-accounting-and-sales-register` both resolved to the frozen commit. `origin/main` is the merge base: the branch is current with main (0 commits behind, 8 ahead).
- The four untracked CI/CD files under `.github/` were preserved and are not part of this branch.
- Isolated local replica-set results: `npm run test:gst` **40 passed, 0 failed**; `npm run test:refund` **8 passed, 0 failed**; complete backend `npm test` **passed (exit 0)** using only `127.0.0.1:27018/samrat_fashion_test_isolated`, never Atlas.
- The diff against `origin/main` was scope-checked for GST/accounting, immutable invoice/credit-note, test-isolation, document/PDF/XLSX, and GST-admin activation work. A changed-line credential-pattern scan found only documented placeholders; no credential material is committed by this branch.

### Activation blockers

GST must remain disabled until owner/CA approval confirms legal entity, GSTIN, registered address/state code, registration mode/effective date, valuation basis, and active HSN/rate inheritance mappings. The following are also blockers:

1. Run the read-only historical audit and review every exception. Never infer missing historical tax, invoice-line identity, or return allocation from SKU/variant data.
2. Resolve/document CA treatment for B2B recipient ITC acknowledgement, unsupported bill-to/ship-to cases, legacy credit-note lines, and credit notes outside the CGST section 34 deadline.
3. Complete the backup and index preflight below. A duplicate/non-string `operationId`, a missing required credit-note index, or a capacity/reconciliation exception blocks activation.
4. Obtain human CA visual sign-off for representative Tax Invoice, Bill of Supply, commercial bill, credit-note PDF, and accounting workbook. Structural PDF/XLSX tests are not a substitute.

### Production backup and read-only index preflight

These commands are instructions for an authorized operator in an approved maintenance window. This release performed **no** production database operation.

1. Take a backup using a credential with the MongoDB `backup` privilege (not the application credential):

   ```bash
   export PRODUCTION_BACKUP_URI='mongodb+srv://backup-user:<secret>@<cluster>/samrat_fashion?retryWrites=false'
   export BACKUP_FILE="samrat_fashion-pre-gst-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
   mongodump --uri="$PRODUCTION_BACKUP_URI" --db=samrat_fashion --archive="$BACKUP_FILE" --gzip
   sha256sum "$BACKUP_FILE"
   ```

   Store the archive/checksum in approved encrypted storage, record the Atlas/PIT timestamp, and validate restoreability only on an isolated non-production target.

2. Use a separate principal with only `read` on `samrat_fashion` for this verification (it uses only `getIndexes`, aggregation, and reads):

   ```bash
   export PRODUCTION_READONLY_URI='mongodb+srv://readonly-user:<secret>@<cluster>/samrat_fashion?readPreference=secondaryPreferred&retryWrites=false'
   mongosh "$PRODUCTION_READONLY_URI" --quiet --eval '
     const required = [
       { key: { operationId: 1 }, unique: true },
       { key: { invoiceId: 1, status: 1 } }
     ];
     const indexes = db.creditnotes.getIndexes();
     const missing = required.filter((need) => !indexes.some((idx) =>
       JSON.stringify(idx.key) === JSON.stringify(need.key) && (!need.unique || idx.unique === true)
     ));
     const duplicateOperationIds = db.creditnotes.aggregate([
       { $group: { _id: "$operationId", n: { $sum: 1 }, types: { $addToSet: { $type: "$operationId" } } } },
       { $match: { $or: [ { n: { $gt: 1 } }, { types: { $ne: ["string"] } } ] } },
       { $limit: 50 }
     ]).toArray();
     printjson({ database: db.getName(), indexes, missing, duplicateOperationIds });
     if (db.getName() !== "samrat_fashion" || missing.length || duplicateOperationIds.length) quit(2);
   '
   cd backend
   READONLY_MONGODB_URI="$PRODUCTION_READONLY_URI" npm run audit:gst-readiness
   ```

   The audit disables `autoIndex`/`autoCreate` before loading models and refuses to fall back to `MONGODB_URI`. New model fields are optional and compatible with existing documents. Index build/repair and any optional reservation-version backfill are maintenance tasks, not release actions. Never backfill immutable line identifiers heuristically.

### Deployment prerequisites

**Render backend** (dashboard-managed; no `render.yaml` is present): Root Directory `backend`; build `npm ci && npm run build`; start `npm start`; Node 22. Set `NODE_ENV=production`, TLS `MONGODB_URI`, `FRONTEND_URL=https://virasatclub.com`, and `ALLOWED_ORIGINS` with exact Netlify origin(s), never localhost. Configure all strict boot dependencies: 32+ character JWT secrets, live Razorpay/webhook secrets, Turnstile, Upstash Redis, `OPS_SECRET`, logistics, email, image storage, and frontend revalidation secret. No mock flag may be `true`. Bind Render's injected `PORT` and configure exactly one recovery owner; set `DISABLE_EMBEDDED_RECOVERY=true` only if an external fenced scheduler exists.

**Netlify frontend**: `netlify.toml` uses base `frontend`, `npm run build`, `@netlify/plugin-nextjs`, Node 22, and skew protection. Set `NEXT_PUBLIC_API_URL` to the public Render API URL with `/api`; set `BACKEND_API_ORIGIN` to the same origin without `/api`; the production build rejects mismatches. Set `NEXT_PUBLIC_SITE_URL=https://virasatclub.com`, ensure Render CORS matches exactly, and never expose a secret through `NEXT_PUBLIC_*`.

Do not modify GST settings during deployment: `registrationMode` must remain `UNCONFIGURED` and `confirmedByOwnerOrCA=false`.

### Post-deployment smoke and rollback

1. Confirm Render passed configuration validation and `GET /api/health` is healthy; confirm Netlify build/deploy and `/api/*` rewrites resolve to the expected Render API.
2. Verify production browser CORS/cookie-auth, catalog read, login, cart, checkout, payment-webhook signature path, and one non-GST order flow. Do not create a GST test order in production.
3. Verify exactly one recovery scheduler/worker owner; review logs for configuration, CORS, webhook, and connection errors. Confirm Admin GST Settings still show `UNCONFIGURED` and unconfirmed; do not activate it during smoke testing.
4. To roll back, stop the rollout and redeploy the prior known-good Render/Netlify release through provider rollback controls. Do not roll back data by hand.
5. Preserve logs, webhook/event IDs, invoices, credit notes, payments, refunds, and the pre-release backup. Do not delete/recreate accounting documents to undo a rollout. Escalate any accounting, payment, reservation, or inventory discrepancy to finance/CA and engineering before retrying. Restore only from the validated backup under the approved incident procedure.

## 13. Cancellation/Recovery Credit-Note Integration Completion (2026-12-13)

- Cancellation replay no longer constructs `CreditNote` documents directly. It calls `createIdempotentCreditNoteFromInvoice()` with the original `Invoice.itemsSnapshot.invoiceLineId`; normal cancellation recovery uses that same issuer.
- Return settlement and refund recovery persist an immutable return credit-note payload before gateway submission, then reconcile it through the centralized idempotent issuer whenever a processed return is completed or replayed. The return payload contains the originating order/invoice line identifier where available.
- The issuer now allocates each tax component as the difference between rounded cumulative targets. Consequently, sequential partial adjustments deterministically consume the final original tax paise with no cumulative rounding drift, while existing quantity, line-amount, invoice-total, and tax-component limits remain enforced inside the transaction.
- A full cancellation after a partial note derives only each line's remaining original quantity and eligible amount. It cannot re-consume the capacity already reserved by the partial note.
- A legacy or ambiguous original line does not reverse an otherwise legitimate refund. It records `Invoice.accountingException = CREDIT_NOTE_CA_REVIEW_REQUIRED: ...` and leaves credit-note issuance for documented CA review; no SKU-only inference is performed.

### Production-document and index compatibility / migration runbook (do not execute automatically)

No production writes were executed for this work. `Invoice.creditNoteReservationVersion` remains optional/defaulted; the reservation compare-and-increment accepts both an explicit `0` and an absent legacy field, so existing invoice documents are compatible before backfill. New `ReturnRequest` fields (`items.orderItemId`, `creditNoteLines`, and financial totals) are optional and are only required for newly created/recoverable returns. Legacy processed returns without a durable immutable allocation are retained and flagged for CA review instead of being guessed.

Before enabling the release in production, an authorized operator should:

1. Take a backup and run read-only preflight checks for duplicate/non-string `CreditNote.operationId` values and for the existing `creditnotes` indexes. Resolve any duplicate operation IDs with accounting approval before attempting index repair.
2. Confirm the unique `{ operationId: 1 }` index and `{ invoiceId: 1, status: 1 }` index exist. Build or repair indexes through the approved production maintenance window only after the preflight is clean.
3. Optionally backfill missing `Invoice.creditNoteReservationVersion` to `0` in controlled batches. This is an operational optimization, not a prerequisite, because the release handles absent fields atomically.
4. Do not backfill missing `invoiceLineId` or return allocations by SKU/variant heuristics. Preserve those records as CA-review exceptions and issue any corrective document only from verified source evidence.

Focused isolated-replica verification completed: `npm run test:gst` passed **36/36** and `cancellation-credit-note-issuance.test.js` passed **10/10**. These include initial issuance failure then recovery, duplicate replay, concurrent recovery, deterministic sequential partial allocations, and partial cancellation followed by full cancellation. The final complete isolated backend `npm test` gate passed (exit 0), with its final GST section also **36/36**.

- **Deployment:** Deploy backend (`npm run build && npm start`) and frontend (`npm run build`) normally; `gstConfig.registrationMode` defaults safely to `UNCONFIGURED`, so live checkout and pricing remain 100% unchanged until explicitly confirmed by Owner/CA.
- **Rollback:** Revert the PR/branch or set `gstConfig.registrationMode = 'UNCONFIGURED'` and `confirmedByOwnerOrCA = false` in Store Settings.
- **Merge Readiness Verdict:** **READY FOR MERGE** — Zero TypeScript/lint/build errors, all GST & existing regression suites pass, `.github/` and `feat/whatsapp-otp-authentication-final` untouched.
- **Production Activation Verdict:** **GATED PENDING OWNER/CA CONFIRMATION** — Safely defaults to `UNCONFIGURED` until the owner/CA enters and confirms the verified GSTIN, registered address, registration mode, and category HSN/tax classifications.
