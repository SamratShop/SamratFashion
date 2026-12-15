# Virasat Club (Samrat Fashion) — Operational Runbook

---

## 1. Daily Admin Operational Workflow

### Morning Order & Payment Review (09:00 IST)
1. Log into `/admin/login` using authenticated Admin credentials.
2. Review Dashboard KPIs at `/admin/dashboard` (Total Sales, Today's Orders, Action Needed, Returns).
3. Filter Orders by status `CONFIRMED` and `PAID` at `/admin/orders`.
4. Verify payment capture status and Razorpay payment ID for all newly confirmed orders.

### Warehouse Fulfillment Workflow (10:00 IST)
1. Open Warehouse Fulfillment Queue at `/admin/fulfillment` (or order fulfillment tab).
2. Transition orders from `ALLOCATED` → `PICKED` after item retrieval from warehouse bins.
3. Perform Quality Check (QC) and pack items into standard branded mailers.
4. Transition order status from `PICKED` → `PACKED` → `READY_TO_SHIP`.

### Courier Shipment & Handoff (14:00 IST)
1. Select orders in `READY_TO_SHIP` status at `/admin/orders`.
2. Fetch NimbusPost courier quotes and book shipment (or record manual dispatch with carrier + AWB).
3. Generate shipping label and handoff sealed packages to courier pickup partner.
4. Track shipment progress via NimbusPost webhooks (`SHIPPED` → `IN_TRANSIT` → `OUT_FOR_DELIVERY` → `DELIVERED`).

### Returns & Refund Handling (16:00 IST)
1. Review pending return/exchange requests at `/admin/returns`.
2. Validate return eligibility within the return window (`WRONG_SIZE`, `DAMAGED`, `DEFECTIVE`, etc.).
3. Process incoming returned packages: `APPROVED` → `RECEIVED` → `INSPECTING` → `ACCEPTED` (or `REJECTED`).
4. Initiate Razorpay / offline refund for accepted returns. Stock is automatically restocked via `InventoryTransaction` (`RETURN`) and a GST Credit Note is issued.

---

## 2. Inventory Reconciliation & Exception Handling

- **Stock Adjustments**: Perform manual stock restocks or adjustments at `/admin/inventory`. Every adjustment requires a mandatory audit reason.
- **Negative Stock Prevention**: Inventory transactions enforce compound unique indexes to guarantee idempotency.
- **Damaged Goods Handling**: Record damaged inventory as `ADJUSTMENT` with reason `DAMAGED_IN_TRANSIT` to ensure stock accuracy.
