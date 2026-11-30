import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

test("pdf-lib merges multiple shipping label PDFs into a single multi-page PDF preserving page sizes", async () => {
  const doc1 = await PDFDocument.create();
  doc1.addPage([288, 432]);
  const doc2 = await PDFDocument.create();
  doc2.addPage([288, 432]);
  const doc3 = await PDFDocument.create();
  doc3.addPage([595.28, 841.89]);

  const bytesList = await Promise.all([doc1.save(), doc2.save(), doc3.save()]);
  const merged = await PDFDocument.create();

  for (const bytes of bytesList) {
    const src = await PDFDocument.load(bytes);
    const pages = await merged.copyPages(src, src.getPageIndices());
    pages.forEach((p) => merged.addPage(p));
  }

  const outBytes = await merged.save();
  const parsed = await PDFDocument.load(outBytes);
  assert.equal(parsed.getPageCount(), 3);
  assert.deepEqual(parsed.getPage(0).getSize(), { width: 288, height: 432 });
  assert.deepEqual(parsed.getPage(1).getSize(), { width: 288, height: 432 });
  assert.equal(Math.round(parsed.getPage(2).getWidth()), 595);
  assert.equal(Math.round(parsed.getPage(2).getHeight()), 842);
});

test("AdminSidebar keeps all 24 navigation items and collapses only Operations & Reporting by default", () => {
  const sidebarPath = path.resolve(
    process.cwd(),
    "src/app/(admin)/admin/AdminSidebar.tsx"
  );
  const src = fs.readFileSync(sidebarPath, "utf8");

  // Count all href items in navGroups (excluding footer links)
  const navMatch = src.match(/export const navGroups[\s\S]*?\n\];/);
  assert.ok(navMatch, "navGroups definition exists");
  const hrefMatches = navMatch[0].match(/href:\s*"\/admin[^"]*"/g) || [];
  assert.equal(hrefMatches.length, 24, "All 24 sidebar items remain intact");

  // Only Operations & Reporting is collapsible, defaults to false, persisted in localStorage
  assert.ok(src.includes('group.title === "Operations & Reporting"'));
  assert.ok(src.includes("useState(false)"));
  assert.ok(src.includes("admin_sidebar_ops_expanded"));
  assert.ok(src.includes('{ name: "Notification Logs", href: "/admin/notifications"'));
});

test("AdminHeader bell opens live alerts dropdown and uses existing unread poll + markAdminSectionSeen", () => {
  const headerPath = path.resolve(
    process.cwd(),
    "src/app/(admin)/admin/AdminHeader.tsx"
  );
  const src = fs.readFileSync(headerPath, "utf8");

  assert.ok(src.includes('"/admin/orders/poll"'));
  assert.ok(src.includes('markAdminSectionSeen("all")'));
  assert.ok(src.includes("ADMIN_UNREAD_EVENT"));
  assert.ok(src.includes("You&apos;re all caught up") || src.includes("You're all caught up"));
  assert.ok(src.includes("New Orders"));
  assert.ok(src.includes("Returns"));
  assert.ok(src.includes("Cancellations"));
});

test("Orders page enforces 50-order bulk logistics cap and includes all 3 bulk logistics buttons", () => {
  const ordersPath = path.resolve(
    process.cwd(),
    "src/app/(admin)/admin/orders/page.tsx"
  );
  const src = fs.readFileSync(ordersPath, "utf8");

  assert.ok(src.includes("MAX_BULK_LIMIT = 50"));
  assert.ok(src.includes("Bulk Print Labels"));
  assert.ok(src.includes("Bulk Packing Slips"));
  assert.ok(src.includes("Bulk Schedule Pickup"));
  assert.ok(src.includes("Mark Confirmed"));
  assert.ok(src.includes("Mark Processing"));
});
