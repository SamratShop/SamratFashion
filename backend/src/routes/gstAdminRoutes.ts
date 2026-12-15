import express from 'express';
import { requirePermission } from '../middleware/rbac';
import {
  getGstStates,
  getAdminGstSettings,
  updateAdminGstSettings,
  searchHsn,
  createCustomHsn,
  suggestHsn,
  getCategoryTaxSummary,
  previewCategoryTaxChange,
  updateCategoryTaxConfig,
  bulkResetCategoryProductsToInherited,
  getProductResolvedTax,
  updateProductTaxConfig,
  getAccountingDashboard,
  downloadCaWorkbookXlsx,
  downloadFocusedXlsx,
  downloadAccountingCsv,
  downloadAccountingSummaryPdf,
  downloadBulkInvoicesZip,
  downloadCreditNotePdf,
} from '../controllers/adminGstController';

const router = express.Router();

// States & GST Registration Settings
router.get('/states', requirePermission('gstAccounting', 'view'), getGstStates);
router.get('/settings', requirePermission('gstAccounting', 'view'), getAdminGstSettings);
router.put(
  '/settings',
  requirePermission('settings', 'manage', 'canManageSettings'),
  updateAdminGstSettings
);

// HSN Master
router.get('/hsn', requirePermission('gstAccounting', 'view'), searchHsn);
router.post('/hsn', requirePermission('categories', 'manage', 'canManageSettings'), createCustomHsn);
router.post('/hsn/suggest', requirePermission('categories', 'view'), suggestHsn);

// Category & Product Tax Configuration + Inheritance
router.get('/categories/summary', requirePermission('categories', 'view'), getCategoryTaxSummary);
router.post(
  '/categories/:id/preview',
  requirePermission('categories', 'view'),
  previewCategoryTaxChange
);
router.put(
  '/categories/:id/tax-config',
  requirePermission('categories', 'manage', 'canManageSettings'),
  updateCategoryTaxConfig
);
router.post(
  '/categories/:id/bulk-reset',
  requirePermission('categories', 'manage', 'canManageSettings'),
  bulkResetCategoryProductsToInherited
);

router.get('/products/:id/resolved-tax', requirePermission('products', 'view'), getProductResolvedTax);
router.put(
  '/products/:id/tax-config',
  requirePermission('products', 'manage', 'canManageSettings'),
  updateProductTaxConfig
);

// Accounting Dashboard, Registers & Exports
router.get('/dashboard', requirePermission('gstAccounting', 'view'), getAccountingDashboard);
router.get(
  '/exports/ca-workbook.xlsx',
  requirePermission('gstAccounting', 'manage', 'canManageSettings'),
  downloadCaWorkbookXlsx
);
router.get(
  '/exports/focused/:kind.xlsx',
  requirePermission('gstAccounting', 'manage', 'canManageSettings'),
  downloadFocusedXlsx
);
router.get(
  '/exports/sales-register.csv',
  requirePermission('gstAccounting', 'manage', 'canManageSettings'),
  downloadAccountingCsv
);
router.get(
  '/exports/accounting-summary.pdf',
  requirePermission('gstAccounting', 'manage', 'canManageSettings'),
  downloadAccountingSummaryPdf
);
router.get(
  '/exports/bulk-invoices.zip',
  requirePermission('gstAccounting', 'manage', 'canManageSettings'),
  downloadBulkInvoicesZip
);
router.get('/credit-notes/:id/pdf', requirePermission('invoices', 'view'), downloadCreditNotePdf);

export default router;
