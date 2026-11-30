import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("Orders page implements Batch 3 KPIs, Export selectors, and EXPIRED filter without breaking Today's Orders", () => {
  const ordersPath = path.resolve(
    process.cwd(),
    "src/app/(admin)/admin/orders/page.tsx"
  );
  const src = fs.readFileSync(ordersPath, "utf8");

  // 1. EXPIRED in STATUS_OPTIONS only, not PAYMENT_OPTIONS or STATUS_TABS
  const statusOptionsLine = src.match(/const STATUS_OPTIONS\s*=\s*\[[^\]]+\];/);
  const paymentOptionsLine = src.match(/const PAYMENT_OPTIONS\s*=\s*\[[^\]]+\];/);
  const statusTabsBlock = src.match(/const STATUS_TABS\s*=\s*\[[\s\S]*?\];/);
  assert.ok(statusOptionsLine && statusOptionsLine[0].includes('"EXPIRED"'), "STATUS_OPTIONS includes EXPIRED");
  assert.ok(statusOptionsLine[0].includes('"RETURN_REQUESTED"') && statusOptionsLine[0].includes('"RETURNED"'), "RETURN_REQUESTED and RETURNED preserved");
  assert.ok(paymentOptionsLine && !paymentOptionsLine[0].includes('"EXPIRED"'), "PAYMENT_OPTIONS does not include EXPIRED");
  assert.ok(statusTabsBlock && !statusTabsBlock[0].includes('"EXPIRED"'), "STATUS_TABS unchanged");

  // 2. Paid Orders KPI + Total Orders sub-text + Today's Orders untouched
  assert.ok(src.includes("lg:grid-cols-6"), "KPI row adjusted to 6 cards on desktop");
  assert.ok(src.includes("Paid Orders"), "Paid Orders KPI card present");
  assert.ok(src.includes('setPaymentFilter(prev => prev === "PAID" ? "" : "PAID")'), "Paid Orders toggles PAID filter");
  assert.ok(src.includes("{summary.paidOrders} Paid · {summary.cancelledOrders + summary.expiredOrders} Cancelled/Expired"), "Total Orders sub-text matches formula");
  assert.ok(src.includes('setStatusFilter(prev => prev === "CONFIRMED" ? "" : "CONFIRMED")'), "Today's Orders click behavior preserved untouched");

  // 3. Export PDF Status & Payment selectors use export-only state
  assert.ok(src.includes("const [exportStatus, setExportStatus] = useState"));
  assert.ok(src.includes("const [exportPayment, setExportPayment] = useState"));
  assert.ok(src.includes("Export filters (starting from page filters)"));
  assert.ok(src.includes('PAID: "Paid Only"'));
  assert.ok(src.includes("if (exportStatus) params.status = exportStatus;"));
  assert.ok(src.includes("if (exportPayment) params.paymentStatus = exportPayment;"));
});
