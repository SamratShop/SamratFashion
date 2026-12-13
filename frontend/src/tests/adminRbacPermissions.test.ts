import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ADMIN_MODULES,
  type AdminPermissionsData,
  getModuleForPath,
  isRouteAllowed,
  getFirstAllowedRoute,
  canManage,
  can,
} from "../lib/adminPermissions.ts";

test("adminRbac: ADMIN_MODULES matches exactly the 29 specified modules", () => {
  assert.strictEqual(ADMIN_MODULES.length, 29);
  const expectedModules = [
    // Overview
    "dashboard",
    // Store Management
    "orders", "products", "categories", "inventory", "customers", "returns", "reviews", "support", "settings",
    // Custom Printing & Production
    "printCatalog", "printPricing", "customOrders", "bulkOrders", "production",
    // Marketing & CMS
    "banners", "campaigns", "coupons", "influencers", "themes",
    // Operations & Reporting
    "invoices", "inventoryLedger", "notifications", "paymentReconciliation", "paymentDiagnostics", "auditLogs", "webhooks", "systemHealth"
  ];
  for (const mod of expectedModules) {
    assert.ok(ADMIN_MODULES.includes(mod as any), `Missing module: ${mod}`);
  }
});

test("adminRbac: getModuleForPath correctly maps URL paths to admin modules", () => {
  assert.strictEqual(getModuleForPath("/admin"), "dashboard");
  assert.strictEqual(getModuleForPath("/admin/orders"), "orders");
  assert.strictEqual(getModuleForPath("/admin/orders/12345"), "orders");
  assert.strictEqual(getModuleForPath("/admin/products/new"), "products");
  assert.strictEqual(getModuleForPath("/admin/products/123/edit"), "products");
  assert.strictEqual(getModuleForPath("/admin/coupons"), "coupons");
  assert.strictEqual(getModuleForPath("/admin/team"), "team");
  assert.strictEqual(getModuleForPath("/admin/team/roles"), "team");
  assert.strictEqual(getModuleForPath("/admin/webhooks"), "webhooks");
  assert.strictEqual(getModuleForPath("/admin/system-health"), "systemHealth");
});

test("adminRbac: isRouteAllowed allows SUPER_ADMIN everywhere including team", () => {
  const superAdminPerms: AdminPermissionsData = {
    isSuperAdmin: true,
    roleName: "SUPER_ADMIN",
    permissions: {} as any,
    sensitiveActions: {
      canRefund: true,
      canChangePrices: true,
      canManageCoupons: true,
      canSuspendUsers: true,
      canManageSettings: true,
      canManageWebhooks: true,
      canPlaceAssistedOrders: true,
      canBookCouriers: true,
    },
    features: { customDesign: true, bulkOrders: true },
  };

  assert.strictEqual(isRouteAllowed("/admin", superAdminPerms), true);
  assert.strictEqual(isRouteAllowed("/admin/team", superAdminPerms), true);
  assert.strictEqual(isRouteAllowed("/admin/orders", superAdminPerms), true);
  assert.strictEqual(isRouteAllowed("/admin/settings", superAdminPerms), true);
});

test("adminRbac: isRouteAllowed strictly forbids /admin/team for non-superadmin staff", () => {
  const staffPerms: AdminPermissionsData = {
    isSuperAdmin: false,
    roleName: "Orders Staff",
    permissions: {
      dashboard: "view",
      orders: "manage",
      products: "none",
      categories: "none",
      inventory: "none",
      customers: "none",
      returns: "view",
      reviews: "none",
      support: "none",
      settings: "none",
      printCatalog: "none",
      printPricing: "none",
      customOrders: "none",
      bulkOrders: "none",
      production: "none",
      banners: "none",
      campaigns: "none",
      coupons: "none",
      influencers: "none",
      themes: "none",
      invoices: "none",
      gstAccounting: "none",
      inventoryLedger: "none",
      notifications: "none",
      paymentReconciliation: "none",
      paymentDiagnostics: "none",
      auditLogs: "none",
      webhooks: "none",
      systemHealth: "none",
    },
    sensitiveActions: {
      canRefund: false,
      canChangePrices: false,
      canManageCoupons: false,
      canSuspendUsers: false,
      canManageSettings: false,
      canManageWebhooks: false,
      canPlaceAssistedOrders: false,
      canBookCouriers: false,
    },
    features: { customDesign: false, bulkOrders: false },
  };

  assert.strictEqual(isRouteAllowed("/admin/team", staffPerms), false);
  assert.strictEqual(isRouteAllowed("/admin/orders", staffPerms), true);
  assert.strictEqual(isRouteAllowed("/admin/returns", staffPerms), true);
  assert.strictEqual(isRouteAllowed("/admin/products", staffPerms), false);
  assert.strictEqual(isRouteAllowed("/admin/coupons", staffPerms), false);
});

test("adminRbac: getFirstAllowedRoute finds the first permitted module when dashboard is none", () => {
  const noDashboardPerms: AdminPermissionsData = {
    isSuperAdmin: false,
    roleName: "Support Staff",
    permissions: {
      dashboard: "none",
      orders: "none",
      products: "none",
      categories: "none",
      inventory: "none",
      customers: "none",
      returns: "none",
      reviews: "view",
      support: "manage",
      settings: "none",
      printCatalog: "none",
      printPricing: "none",
      customOrders: "none",
      bulkOrders: "none",
      production: "none",
      banners: "none",
      campaigns: "none",
      coupons: "none",
      influencers: "none",
      themes: "none",
      invoices: "none",
      gstAccounting: "none",
      inventoryLedger: "none",
      notifications: "none",
      paymentReconciliation: "none",
      paymentDiagnostics: "none",
      auditLogs: "none",
      webhooks: "none",
      systemHealth: "none",
    },
    sensitiveActions: {
      canRefund: false,
      canChangePrices: false,
      canManageCoupons: false,
      canSuspendUsers: false,
      canManageSettings: false,
      canManageWebhooks: false,
      canPlaceAssistedOrders: false,
      canBookCouriers: false,
    },
    features: { customDesign: false, bulkOrders: false },
  };

  assert.strictEqual(getFirstAllowedRoute(noDashboardPerms), "/admin/reviews");
});

function buildAdminPerms(
  overrides: Partial<AdminPermissionsData["permissions"]> = {},
  options: { isSuperAdmin?: boolean; roleName?: string | null; bulkOrders?: boolean } = {}
): AdminPermissionsData {
  return {
    isSuperAdmin: options.isSuperAdmin ?? false,
    roleName: options.roleName ?? "Custom Staff",
    permissions: {
      dashboard: "none",
      orders: "none",
      products: "none",
      categories: "none",
      inventory: "none",
      customers: "none",
      returns: "none",
      reviews: "none",
      support: "none",
      settings: "none",
      printCatalog: "none",
      printPricing: "none",
      customOrders: "none",
      bulkOrders: "none",
      production: "none",
      banners: "none",
      campaigns: "none",
      coupons: "none",
      influencers: "none",
      themes: "none",
      invoices: "none",
      gstAccounting: "none",
      inventoryLedger: "none",
      notifications: "none",
      paymentReconciliation: "none",
      paymentDiagnostics: "none",
      auditLogs: "none",
      webhooks: "none",
      systemHealth: "none",
      ...overrides,
    },
    sensitiveActions: {
      canRefund: false,
      canChangePrices: false,
      canManageCoupons: false,
      canSuspendUsers: false,
      canManageSettings: false,
      canManageWebhooks: false,
      canPlaceAssistedOrders: false,
      canBookCouriers: false,
    },
    features: {
      customDesign: false,
      bulkOrders: options.bulkOrders ?? false,
    },
  };
}

test("adminRbac: getFirstAllowedRoute skips retired modules without page files", () => {
  const retiredWithBanners = buildAdminPerms({
    printCatalog: "manage",
    printPricing: "manage",
    customOrders: "view",
    production: "manage",
    banners: "view",
  });
  assert.strictEqual(getFirstAllowedRoute(retiredWithBanners), "/admin/banners");

  const retiredOnly = buildAdminPerms({
    printCatalog: "manage",
    printPricing: "view",
    customOrders: "manage",
    production: "view",
  });
  assert.strictEqual(getFirstAllowedRoute(retiredOnly), null);
});

test("adminRbac: getFirstAllowedRoute respects features.bulkOrders flag", () => {
  const bulkDisabled = buildAdminPerms(
    { bulkOrders: "manage", coupons: "view" },
    { bulkOrders: false }
  );
  assert.strictEqual(getFirstAllowedRoute(bulkDisabled), "/admin/coupons");

  const bulkEnabled = buildAdminPerms(
    { bulkOrders: "manage", coupons: "view" },
    { bulkOrders: true }
  );
  assert.strictEqual(getFirstAllowedRoute(bulkEnabled), "/admin/bulk-orders");
});

test("adminRbac: getFirstAllowedRoute returns /admin for SUPER_ADMIN and null when nothing is allowed", () => {
  const superAdmin = buildAdminPerms({}, { isSuperAdmin: true, roleName: null });
  assert.strictEqual(getFirstAllowedRoute(superAdmin), "/admin");

  const emptyStaff = buildAdminPerms({});
  assert.strictEqual(getFirstAllowedRoute(emptyStaff), null);
});

test("adminRbac: getFirstAllowedRoute resolves Listing Staff to /admin/products", () => {
  const listingStaff = buildAdminPerms(
    { products: "manage", categories: "manage", inventory: "manage" },
    { roleName: "Listing Staff" }
  );
  assert.strictEqual(getFirstAllowedRoute(listingStaff), "/admin/products");
});

test("adminRbac: AdminSidebar source verifies Team Management and permission gating", () => {
  const sidebarPath = path.resolve(
    import.meta.dirname,
    "../app/(admin)/admin/AdminSidebar.tsx"
  );
  const source = fs.readFileSync(sidebarPath, "utf-8");

  // Verify Team Management is configured as superAdminOnly
  assert.match(
    source,
    /name:\s*"Team Management",\s*href:\s*"\/admin\/team",\s*icon:\s*"shield_person",\s*superAdminOnly:\s*true/,
    "AdminSidebar must declare Team Management with superAdminOnly: true"
  );

  // Verify module-based filtering
  assert.match(
    source,
    /permissionsData\.permissions\[item\.module\]/,
    "AdminSidebar must check permissionsData.permissions for module visibility"
  );

  // Verify New Product creation is guarded by products manage permission
  assert.match(
    source,
    /canManageProducts/,
    "AdminSidebar must guard New Product button with canManageProducts"
  );
});

test("adminRbac E4: view-only staff cannot manage orders/refunds and orders pages gate mutation buttons", () => {
  const viewOnlyPerms = buildAdminPerms({ orders: "view" });
  assert.strictEqual(canManage(viewOnlyPerms, "orders"), false);
  assert.strictEqual(can(viewOnlyPerms, "canRefund"), false);
  assert.strictEqual(canManage(null, "orders"), false);
  assert.strictEqual(can(null, "canRefund"), false);

  const ordersListSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(admin)/admin/orders/page.tsx"),
    "utf-8"
  );
  assert.match(ordersListSrc, /canManageOrders && archivedOnly/);
  assert.match(ordersListSrc, /canManageOrders && isOrderArchivable/);

  const orderDetailSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(admin)/admin/orders/[id]/page.tsx"),
    "utf-8"
  );
  for (const handler of [
    "handleToggleArchive",
    "handleStatusChange('PROCESSING')",
    "handlePickFulfillment",
    "handlePackFulfillment",
    "handleQCFulfillment",
    "handleReadyToShipFulfillment",
    "handleRequestPickup",
    "handleRefreshTracking",
    "handleCancelShipment",
    "handleAddStaffNote",
    "handleSyncRefunds",
  ]) {
    assert.ok(orderDetailSrc.includes(handler), `orders/[id] includes ${handler}`);
  }
  assert.match(orderDetailSrc, /canManageOrdersAction && order\.status === 'CONFIRMED'/);
  assert.match(orderDetailSrc, /canManageOrdersAction && canCancelShipment/);
  assert.match(orderDetailSrc, /canManageOrdersAction && canRefundAction/);

  // Consistency nit: Issue Refund requires both canManageOrdersAction && canRefundAction
  assert.match(
    orderDetailSrc,
    /order\.paymentStatus === 'PAID' && order\.status !== 'CANCELLED' && canManageOrdersAction && canRefundAction/
  );

  // (a) Quick Ready to Ship gated by canManageOrdersAction
  assert.match(
    orderDetailSrc,
    /\{canManageOrdersAction && \(\s*<>\s*<button[\s\S]*?onClick=\{handleQuickReadyToShip\}/
  );

  // (b) Per-item Cancel Item button + Cancel Items modal submit gated by canManageOrdersAction && canRefundAction
  assert.match(
    orderDetailSrc,
    /canManageOrdersAction && canRefundAction && \['PENDING', 'CONFIRMED', 'PROCESSING'\]\.includes\(order\.status\) && \(item\.quantity/
  );
  assert.match(
    orderDetailSrc,
    /\{canManageOrdersAction && canRefundAction && \(\s*<button[\s\S]*?onClick=\{handleAdminCancelItems\}/
  );

  // (c) NimbusPostCourierComparison receives canManageOrders and gates Confirm Parcel Measurements + Book & Dispatch
  assert.match(orderDetailSrc, /<NimbusPostCourierComparison[\s\S]*?canManageOrders=\{canManageOrdersAction\}/);
  const nimbusSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/admin/NimbusPostCourierComparison.tsx"),
    "utf-8"
  );
  assert.match(nimbusSrc, /\{canManageOrders && \(\s*<button[\s\S]*?Confirm Parcel Measurements/);
  assert.match(nimbusSrc, /\{canManageOrders && \(\s*<button[\s\S]*?onClick=\{handleBookShipment\}/);
});
