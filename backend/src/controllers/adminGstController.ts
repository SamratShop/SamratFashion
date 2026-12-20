import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import { StoreSettings } from '../models/StoreSettings';
import { Category } from '../models/Category';
import { Product } from '../models/Product';
import { CreditNote } from '../models/CreditNote';
import { Invoice } from '../models/Invoice';
import { HsnMaster } from '../models/HsnMaster';
import { AuditLog } from '../models/AuditLog';
import { UserRole } from '../models/User';
import { AppError } from '../utils/AppError';
import {
  INDIAN_GST_STATES,
  getGstStateByCode,
  resolveIndianGstState,
  validateGstin,
} from '../utils/gstStateCodes';
import {
  ensureHsnMasterSeeded,
  searchHsnMaster,
  suggestHsnForAttributes,
  isValidHsnCodeFormat,
  isValidUqc,
} from '../services/gst/hsnMasterService';
import {
  resolveCategoryTaxConfig,
  resolveTaxConfigForProduct,
  previewCategoryTaxImpact,
} from '../services/gst/taxConfigResolver';
import { buildAccountingDataset, AccountingPeriodPreset } from '../services/gst/accountingRegisterService';
import {
  generateCaAccountingWorkbookBuffer,
  generateFocusedXlsxBuffer,
  safeExcelStr,
} from '../services/gst/excelWorkbookService';
import { generateInvoicePDFStream, formatCurrency } from '../utils/pdfInvoiceGenerator';
import { generateCreditNotePDFStream } from '../utils/pdfCreditNoteGenerator';
import { registerInvoiceFonts } from '../utils/fontLoader';
import { getAdminStoreSettingsData } from '../services/storeSettingsService';
import { validateRegularGstActivationReadiness } from '../services/gst/gstCalculationEngine';

interface AuthRequest extends Request {
  user?: { id: string; role: string };
}

const gstSettingsBodySchema = z.object({
  registrationMode: z.enum(['UNCONFIGURED', 'UNREGISTERED', 'COMPOSITION', 'REGULAR']),
  confirmedByOwnerOrCA: z.boolean(),
  confirmationNotes: z.string().max(1000).optional(),
  legalBusinessName: z.string().trim().max(200).optional().default(''),
  tradeName: z.string().trim().max(200).optional().default(''),
  brandName: z.string().trim().max(200).optional().default('Virasat Club'),
  gstin: z.string().trim().max(20).optional().default(''),
  pan: z.string().trim().max(12).optional().default(''),
  registeredAddress: z.object({
    addressLine1: z.string().trim().max(300).optional().default(''),
    addressLine2: z.string().trim().max(300).optional().default(''),
    city: z.string().trim().max(120).optional().default(''),
    state: z.string().trim().max(120).optional().default(''),
    stateCode: z.string().trim().max(4).optional().default(''),
    postalCode: z.string().trim().max(12).optional().default(''),
    country: z.string().trim().max(80).optional().default('India'),
  }),
  contactPhone: z.string().trim().max(30).optional().default(''),
  supportEmail: z.string().trim().max(160).optional().default('support@virasatclub.com'),
  website: z.string().trim().max(200).optional().default('https://virasatclub.com'),
  logoUrl: z.string().trim().max(500).optional().default(''),
  registrationEffectiveDate: z.string().optional(),
  turnoverAboveFiveCrore: z.boolean().optional().default(false),
  compositionScheme: z
    .object({
      compositionRatePercent: z.number().min(0).max(10).default(1),
      restrictInterstateOutwardSupply: z.boolean().default(true),
      mandatoryDeclaration: z
        .string()
        .trim()
        .max(500)
        .default('Composition taxable person, not eligible to collect tax on supplies'),
    })
    .optional(),
  documentNumbering: z
    .object({
      invoicePrefix: z.string().trim().max(3).default('SFI'),
      billOfSupplyPrefix: z.string().trim().max(3).default('SFB'),
      creditNotePrefix: z.string().trim().max(3).default('SFC'),
      debitNotePrefix: z.string().trim().max(3).default('SFD'),
      commercialNotePrefix: z.string().trim().max(3).default('SFA'),
      useFinancialYearSeries: z.boolean().default(true),
    })
    .optional(),
  changeReason: z.string().trim().max(500).optional(),
});

export const getGstStates = async (_req: Request, res: Response) => {
  res.status(200).json({ success: true, data: INDIAN_GST_STATES });
};

export const getAdminGstSettings = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await getAdminStoreSettingsData();
    res.status(200).json({ success: true, data: data.gstConfig });
  } catch (err) {
    next(err);
  }
};

export const updateAdminGstSettings = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = gstSettingsBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues[0]?.message || 'Invalid GST settings payload', 400);
    }
    const payload = parsed.data;

    // Resolve & verify state code
    const stateInfo =
      getGstStateByCode(payload.registeredAddress.stateCode) ||
      resolveIndianGstState(payload.registeredAddress.state);

    if (
      (payload.registrationMode === 'REGULAR' || payload.registrationMode === 'COMPOSITION') &&
      payload.confirmedByOwnerOrCA
    ) {
      if (!payload.legalBusinessName.trim()) {
        throw new AppError('Registered legal business name is required for active GST registration', 400);
      }
      if (!stateInfo) {
        throw new AppError('Valid registered Indian state and GST state code are required', 400);
      }
      if (!payload.registeredAddress.addressLine1.trim() || !payload.registeredAddress.city.trim()) {
        throw new AppError('Complete registered business address (line 1 and city) is required', 400);
      }
      const gstinCheck = validateGstin(payload.gstin, stateInfo.code);
      if (!gstinCheck.valid) {
        throw new AppError(gstinCheck.error || 'Invalid GSTIN', 400);
      }
    } else if (payload.gstin.trim()) {
      const gstinCheck = validateGstin(payload.gstin, stateInfo?.code);
      if (!gstinCheck.valid) {
        throw new AppError(gstinCheck.error || 'Invalid GSTIN', 400);
      }
    }

    if (payload.registrationMode === 'REGULAR' && payload.confirmedByOwnerOrCA) {
      const readiness = await validateRegularGstActivationReadiness({
        ...payload,
        registeredAddress: {
          ...payload.registeredAddress,
          state: stateInfo?.name || payload.registeredAddress.state,
          stateCode: stateInfo?.code || payload.registeredAddress.stateCode,
        },
        registrationEffectiveDate: payload.registrationEffectiveDate ? new Date(payload.registrationEffectiveDate) : undefined,
        compositionScheme: payload.compositionScheme || {
          compositionRatePercent: 1,
          restrictInterstateOutwardSupply: true,
          mandatoryDeclaration: 'Composition taxable person, not eligible to collect tax on supplies',
        },
        documentNumbering: payload.documentNumbering || {
          invoicePrefix: 'SFI', billOfSupplyPrefix: 'SFB', creditNotePrefix: 'SFC', debitNotePrefix: 'SFD', commercialNotePrefix: 'SFA', useFinancialYearSeries: true,
        },
        configVersion: 1,
        registrationHistory: [],
      });
      if (!readiness.ready) {
        throw new AppError(`GST activation is blocked until these configuration issues are resolved: ${readiness.errors.slice(0, 10).join(' ')}`, 422, 'GST_ACTIVATION_NOT_READY');
      }
    }

    const existing = await StoreSettings.findOne({ key: 'default' });
    const prevVersion = existing?.gstConfig?.configVersion || 0;
    const nextVersion = prevVersion + 1;

    const cleanAddress = {
      ...payload.registeredAddress,
      state: stateInfo?.name || payload.registeredAddress.state,
      stateCode: stateInfo?.code || payload.registeredAddress.stateCode,
    };

    const historyEntry = {
      version: nextVersion,
      registrationMode: payload.registrationMode,
      legalBusinessName: payload.legalBusinessName,
      tradeName: payload.tradeName,
      brandName: payload.brandName,
      gstin: payload.gstin.toUpperCase(),
      stateCode: cleanAddress.stateCode,
      registeredAddress: cleanAddress,
      effectiveFrom: payload.registrationEffectiveDate
        ? new Date(payload.registrationEffectiveDate)
        : new Date(),
      effectiveTo: null,
      confirmedByOwnerOrCA: payload.confirmedByOwnerOrCA,
      changedBy: req.user?.id,
      changedAt: new Date(),
      changeReason: payload.changeReason || 'Admin GST configuration update',
    };

    const nextGstConfig = {
      registrationMode: payload.registrationMode,
      confirmedByOwnerOrCA: payload.confirmedByOwnerOrCA,
      confirmedAt: payload.confirmedByOwnerOrCA ? new Date() : undefined,
      confirmedBy: payload.confirmedByOwnerOrCA ? req.user?.id : undefined,
      confirmationNotes: payload.confirmationNotes,
      legalBusinessName: payload.legalBusinessName,
      tradeName: payload.tradeName,
      brandName: payload.brandName || 'Virasat Club',
      gstin: payload.gstin.toUpperCase(),
      pan: payload.pan || (payload.gstin.length === 15 ? payload.gstin.slice(2, 12).toUpperCase() : ''),
      registeredAddress: cleanAddress,
      contactPhone: payload.contactPhone,
      supportEmail: payload.supportEmail,
      website: payload.website,
      logoUrl: payload.logoUrl,
      registrationEffectiveDate: payload.registrationEffectiveDate
        ? new Date(payload.registrationEffectiveDate)
        : undefined,
      turnoverAboveFiveCrore: payload.turnoverAboveFiveCrore,
      compositionScheme: payload.compositionScheme || {
        compositionRatePercent: 1,
        restrictInterstateOutwardSupply: true,
        mandatoryDeclaration: 'Composition taxable person, not eligible to collect tax on supplies',
      },
      documentNumbering: payload.documentNumbering || {
        invoicePrefix: 'SFINV',
        billOfSupplyPrefix: 'SFBOS',
        creditNotePrefix: 'SFCN',
        debitNotePrefix: 'SFDN',
        commercialNotePrefix: 'SFCA',
        useFinancialYearSeries: true,
      },
      configVersion: nextVersion,
      registrationHistory: [...(existing?.gstConfig?.registrationHistory || []), historyEntry],
    };

    const updated = await StoreSettings.findOneAndUpdate(
      { key: 'default' },
      { $set: { gstConfig: nextGstConfig, updatedBy: req.user?.id } },
      { upsert: true, new: true }
    );

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'GST_SETTINGS_UPDATED',
      entityType: 'STORE_SETTINGS',
      entityId: updated._id,
      metadata: {
        version: nextVersion,
        registrationMode: payload.registrationMode,
        confirmedByOwnerOrCA: payload.confirmedByOwnerOrCA,
        stateCode: cleanAddress.stateCode,
      },
    });

    res.status(200).json({ success: true, data: updated.gstConfig });
  } catch (err) {
    next(err);
  }
};

export const searchHsn = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const chapter = typeof req.query.chapter === 'string' ? req.query.chapter : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 30;
    const results = await searchHsnMaster({ q, chapter, limit });
    res.status(200).json({ success: true, data: results });
  } catch (err) {
    next(err);
  }
};

export const createCustomHsn = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await ensureHsnMasterSeeded();
    const { code, description, defaultUqc, keywords, commonNames, officialNotes } = req.body || {};
    if (!isValidHsnCodeFormat(code)) {
      throw new AppError('HSN code must be 4, 6, or 8 digits', 400);
    }
    const uqc = String(defaultUqc || 'PCS').trim().toUpperCase();
    if (!isValidUqc(uqc)) {
      throw new AppError('Invalid UQC code', 400);
    }
    if (!description || typeof description !== 'string' || !description.trim()) {
      throw new AppError('HSN description is required', 400);
    }
    const cleanCode = String(code).trim();
    const doc = await HsnMaster.findOneAndUpdate(
      { code: cleanCode },
      {
        $set: {
          code: cleanCode,
          chapter: cleanCode.slice(0, 2),
          description: description.trim(),
          officialNotes: officialNotes ? String(officialNotes).trim() : undefined,
          defaultUqc: uqc,
          keywords: Array.isArray(keywords) ? keywords : [],
          commonNames: Array.isArray(commonNames) ? commonNames : [],
          classificationSource: 'Admin Custom Entry (CA Verified)',
          datasetVersion: 'CUSTOM',
          isActive: true,
          isCustom: true,
        },
      },
      { upsert: true, new: true }
    );
    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'HSN_MASTER_UPSERTED',
      entityType: 'HSN_MASTER',
      entityId: doc._id,
      metadata: { code: cleanCode, uqc },
    });
    res.status(201).json({ success: true, data: doc });
  } catch (err) {
    next(err);
  }
};

export const suggestHsn = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await suggestHsnForAttributes(req.body || {});
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

export const getCategoryTaxSummary = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const categories = await Category.find({}).sort({ displayOrder: 1, name: 1 }).lean();
    const products = await Product.find({ status: { $ne: 'ARCHIVED' } } as any)
      .select('_id categoryId primaryTaxCategoryId gstTaxConfig')
      .lean();
    const catCache = new Map(categories.map((c: any) => [c._id.toString(), c]));

    const rows = await Promise.all(
      categories.map(async (cat: any) => {
        const resolved = await resolveCategoryTaxConfig(cat._id, new Date(), catCache as any);
        const directProducts = products.filter(
          (p: any) => (p.primaryTaxCategoryId || p.categoryId)?.toString() === cat._id.toString()
        );
        const inheritingCount = directProducts.filter(
          (p: any) => p.gstTaxConfig?.inheritanceMode !== 'OVERRIDE'
        ).length;
        const overrideCount = directProducts.filter(
          (p: any) => p.gstTaxConfig?.inheritanceMode === 'OVERRIDE'
        ).length;

        return {
          _id: cat._id,
          name: cat.name,
          slug: cat.slug,
          parentCategory: cat.parentCategory,
          ownGstTaxConfig: cat.gstTaxConfig || null,
          effectiveTaxConfig: resolved,
          inheritingProductCount: inheritingCount,
          overrideProductCount: overrideCount,
        };
      })
    );

    const unconfiguredProductsCount = products.filter((p: any) => {
      if (p.gstTaxConfig?.inheritanceMode === 'OVERRIDE' && p.gstTaxConfig?.hsnCode) return false;
      const cid = (p.primaryTaxCategoryId || p.categoryId)?.toString();
      const catRow = rows.find((r) => r._id.toString() === cid);
      return !catRow?.effectiveTaxConfig?.isConfigured;
    }).length;

    res.status(200).json({
      success: true,
      data: {
        categories: rows,
        totalProducts: products.length,
        unconfiguredProductsCount,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const previewCategoryTaxChange = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const preview = await previewCategoryTaxImpact(id);
    res.status(200).json({ success: true, data: preview });
  } catch (err) {
    next(err);
  }
};

export const updateCategoryTaxConfig = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const cat = await Category.findById(id);
    if (!cat) throw new AppError('Category not found', 404);

    const body = req.body || {};
    const inheritanceMode = body.inheritanceMode === 'OVERRIDE' ? 'OVERRIDE' : 'INHERIT';

    if (inheritanceMode === 'OVERRIDE') {
      if (body.hsnCode && !isValidHsnCodeFormat(body.hsnCode)) {
        throw new AppError('Invalid HSN code format', 400);
      }
      if (body.uqc && !isValidUqc(body.uqc)) {
        throw new AppError('Invalid UQC code', 400);
      }
    }

    if (body.confirmationStatus === 'CONFIRMED' && req.user?.role !== UserRole.SUPER_ADMIN) {
      throw new AppError('Only Super Admin can confirm GST tax configuration.', 403, 'FORBIDDEN');
    }
    const prevVersion = cat.gstTaxConfig?.configVersion || 0;
    const canConfirm = req.user?.role === UserRole.SUPER_ADMIN && body.confirmationStatus === 'CONFIRMED';
    const nextConfig: any = {
      inheritanceMode,
      hsnCode: body.hsnCode ? String(body.hsnCode).trim() : undefined,
      hsnDescription: body.hsnDescription ? String(body.hsnDescription).trim() : undefined,
      gstClassification: body.gstClassification || 'TAXABLE',
      calculationType: body.calculationType || 'FIXED',
      fixedGstRate: body.fixedGstRate !== undefined ? Number(body.fixedGstRate) : undefined,
      slabRules: Array.isArray(body.slabRules) ? body.slabRules : undefined,
      uqc: body.uqc ? String(body.uqc).trim().toUpperCase() : 'PCS',
      effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : undefined,
      effectiveTo: body.effectiveTo ? new Date(body.effectiveTo) : null,
      confirmationStatus: canConfirm ? 'CONFIRMED' : 'UNCONFIRMED',
      confirmedBy: canConfirm ? req.user?.id : undefined,
      confirmedAt: canConfirm ? new Date() : undefined,
      configVersion: prevVersion + 1,
      sourceReference: body.sourceReference,
      notes: body.notes,
      scheduledChanges: cat.gstTaxConfig?.scheduledChanges || [],
    };

    cat.gstTaxConfig = nextConfig;
    await cat.save();

    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'CATEGORY_GST_CONFIG_UPDATED',
      entityType: 'CATEGORY',
      entityId: cat._id,
      metadata: {
        categoryName: cat.name,
        inheritanceMode,
        hsnCode: nextConfig.hsnCode,
        calculationType: nextConfig.calculationType,
        fixedGstRate: nextConfig.fixedGstRate,
        confirmationStatus: nextConfig.confirmationStatus,
        version: nextConfig.configVersion,
      },
    });

    res.status(200).json({ success: true, data: cat.gstTaxConfig });
  } catch (err) {
    next(err);
  }
};

export const bulkResetCategoryProductsToInherited = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = String(req.params.id);
    const result = await Product.updateMany(
      { $or: [{ categoryId: id }, { primaryTaxCategoryId: id }] },
      { $unset: { gstTaxConfig: '' } }
    );
    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'CATEGORY_PRODUCTS_TAX_RESET_INHERITED',
      entityType: 'CATEGORY',
      entityId: id,
      metadata: { modifiedCount: result.modifiedCount },
    });
    res.status(200).json({ success: true, modifiedCount: result.modifiedCount });
  } catch (err) {
    next(err);
  }
};

export const getProductResolvedTax = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) throw new AppError('Product not found', 404);
    const variantId = typeof req.query.variantId === 'string' ? req.query.variantId : undefined;
    const resolved = await resolveTaxConfigForProduct(product, variantId);
    res.status(200).json({
      success: true,
      data: {
        productId: product._id,
        productOverride: product.gstTaxConfig || null,
        resolved,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const updateProductTaxConfig = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) throw new AppError('Product not found', 404);

    const body = req.body || {};
    if (body.resetToInherited) {
      product.gstTaxConfig = undefined;
      await product.save();
    } else {
      if (body.hsnCode && !isValidHsnCodeFormat(body.hsnCode)) {
        throw new AppError('Invalid HSN code format', 400);
      }
      if (body.confirmationStatus === 'CONFIRMED' && req.user?.role !== UserRole.SUPER_ADMIN) {
        throw new AppError('Only Super Admin can confirm GST tax configuration.', 403, 'FORBIDDEN');
      }
      const canConfirm = req.user?.role === UserRole.SUPER_ADMIN && body.confirmationStatus === 'CONFIRMED';
      const prevVersion = product.gstTaxConfig?.configVersion || 0;
      product.gstTaxConfig = {
        inheritanceMode: body.inheritanceMode === 'OVERRIDE' ? 'OVERRIDE' : 'INHERIT',
        hsnCode: body.hsnCode ? String(body.hsnCode).trim() : undefined,
        hsnDescription: body.hsnDescription ? String(body.hsnDescription).trim() : undefined,
        gstClassification: body.gstClassification || 'TAXABLE',
        calculationType: body.calculationType || 'FIXED',
        fixedGstRate: body.fixedGstRate !== undefined ? Number(body.fixedGstRate) : undefined,
        slabRules: Array.isArray(body.slabRules) ? body.slabRules : undefined,
        uqc: body.uqc ? String(body.uqc).trim().toUpperCase() : 'PCS',
        confirmationStatus: canConfirm ? 'CONFIRMED' : 'UNCONFIRMED',
        confirmedBy: canConfirm ? (req.user?.id as any) : undefined,
        confirmedAt: canConfirm ? new Date() : undefined,
        configVersion: prevVersion + 1,
        sourceReference: body.sourceReference,
        notes: body.notes,
      };
      await product.save();
    }

    const resolved = await resolveTaxConfigForProduct(product);
    await AuditLog.create({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'PRODUCT_GST_CONFIG_UPDATED',
      entityType: 'PRODUCT',
      entityId: product._id,
      metadata: {
        resetToInherited: Boolean(body.resetToInherited),
        resolvedSource: resolved.sourceLevel,
        hsnCode: resolved.hsnCode,
      },
    });
    res.status(200).json({ success: true, data: resolved });
  } catch (err) {
    next(err);
  }
};

function parseFilterQuery(req: Request) {
  return {
    preset: (typeof req.query.preset === 'string' ? req.query.preset : 'current_month') as AccountingPeriodPreset,
    financialYear: typeof req.query.financialYear === 'string' ? req.query.financialYear : undefined,
    startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
    endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
    documentType: typeof req.query.documentType === 'string' && req.query.documentType ? req.query.documentType : undefined,
    registrationMode: typeof req.query.registrationMode === 'string' && req.query.registrationMode ? req.query.registrationMode : undefined,
    hsnCode: typeof req.query.hsnCode === 'string' && req.query.hsnCode ? req.query.hsnCode : undefined,
    stateCode: typeof req.query.stateCode === 'string' && req.query.stateCode ? req.query.stateCode : undefined,
    gstRate: typeof req.query.gstRate === 'string' && req.query.gstRate !== '' ? Number(req.query.gstRate) : undefined,
    isB2B: req.query.isB2B === 'true' ? true : req.query.isB2B === 'false' ? false : undefined,
    paymentMethod: typeof req.query.paymentMethod === 'string' && req.query.paymentMethod ? req.query.paymentMethod : undefined,
    paymentStatus: typeof req.query.paymentStatus === 'string' && req.query.paymentStatus ? req.query.paymentStatus : undefined,
    documentStatus: typeof req.query.documentStatus === 'string' && req.query.documentStatus ? req.query.documentStatus : undefined,
  };
}

export const getAccountingDashboard = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dataset = await buildAccountingDataset(parseFilterQuery(req));
    res.status(200).json({ success: true, data: dataset });
  } catch (err) {
    next(err);
  }
};

export const downloadCaWorkbookXlsx = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dataset = await buildAccountingDataset(parseFilterQuery(req));
    const buffer = await generateCaAccountingWorkbookBuffer(dataset);
    const safeLabel = dataset.summary.periodLabel.replace(/[^A-Za-z0-9_-]/g, '-');
    const filename = `Samrat-Fashion-GST-Accounts-${safeLabel}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    const actor = (req as any).user;
    if (actor?.id) {
      await AuditLog.create({
        actorId: actor.id,
        actorRole: actor.role || 'ADMIN',
        action: 'ADMIN_GST_CA_WORKBOOK_EXPORTED',
        entityType: 'GST_EXPORT',
        entityId: actor.id,
        metadata: { periodLabel: dataset.summary.periodLabel },
      }).catch((err: unknown) => {
        console.error('[AUDIT] export audit write failed: ADMIN_GST_CA_WORKBOOK_EXPORTED', err);
      });
    }
    res.send(buffer);
  } catch (err) {
    next(err);
  }
};

export const downloadFocusedXlsx = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const kind = String(req.params.kind) as
      | 'sales-register'
      | 'invoice-register'
      | 'hsn-summary'
      | 'gst-return-working';
    if (!['sales-register', 'invoice-register', 'hsn-summary', 'gst-return-working'].includes(kind)) {
      throw new AppError('Invalid export type', 400);
    }
    const dataset = await buildAccountingDataset(parseFilterQuery(req));
    const buffer = await generateFocusedXlsxBuffer(dataset, kind);
    const filename = `Samrat-Fashion-${kind}-${dataset.summary.periodLabel.replace(/[^A-Za-z0-9_-]/g, '-')}.xlsx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    const actor = (req as any).user;
    if (actor?.id) {
      await AuditLog.create({
        actorId: actor.id,
        actorRole: actor.role || 'ADMIN',
        action: 'ADMIN_GST_FOCUSED_XLSX_EXPORTED',
        entityType: 'GST_EXPORT',
        entityId: actor.id,
        metadata: { kind, periodLabel: dataset.summary.periodLabel },
      }).catch((err: unknown) => {
        console.error('[AUDIT] export audit write failed: ADMIN_GST_FOCUSED_XLSX_EXPORTED', err);
      });
    }
    res.send(buffer);
  } catch (err) {
    next(err);
  }
};

export const downloadAccountingCsv = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dataset = await buildAccountingDataset(parseFilterQuery(req));
    const headers = [
      'Document Number', 'Document Type', 'Date', 'Order Number', 'Customer',
      'Customer GSTIN', 'Place of Supply', 'State Code', 'Taxable Value',
      'CGST', 'SGST', 'UTGST', 'IGST', 'Total GST', 'Document Total', 'Payment Method', 'Payment Status',
    ];
    const csvEscape = (v: unknown) => {
      const s = safeExcelStr(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [headers.join(',')];
    for (const inv of dataset.invoices) {
      const tb = inv.taxBreakup;
      lines.push(
        [
          inv.invoiceNumber,
          inv.documentType || 'COMMERCIAL_BILL',
          new Date(inv.issuedAt).toISOString().slice(0, 10),
          inv.orderNumber,
          inv.customerSnapshot?.name || '',
          inv.customerSnapshot?.gstin || '',
          inv.placeOfSupply || inv.shippingAddressSnapshot?.state || '',
          inv.placeOfSupplyStateCode || '',
          tb ? tb.taxableValue : inv.total - (inv.tax || 0),
          tb?.cgst || 0,
          tb?.sgst || 0,
          tb?.utgst || 0,
          tb?.igst || 0,
          tb ? tb.totalGst : inv.tax || 0,
          inv.total,
          inv.paymentSnapshot?.method || 'METHOD_NOT_RECORDED',
          inv.paymentSnapshot?.status || 'UNKNOWN',
        ]
          .map(csvEscape)
          .join(',')
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Samrat-Fashion-Sales-Register-${dataset.summary.periodLabel}.csv"`
    );
    const actor = (req as any).user;
    if (actor?.id) {
      await AuditLog.create({
        actorId: actor.id,
        actorRole: actor.role || 'ADMIN',
        action: 'ADMIN_GST_SALES_REGISTER_CSV_EXPORTED',
        entityType: 'GST_EXPORT',
        entityId: actor.id,
        metadata: { periodLabel: dataset.summary.periodLabel },
      }).catch((err: unknown) => {
        console.error('[AUDIT] export audit write failed: ADMIN_GST_SALES_REGISTER_CSV_EXPORTED', err);
      });
    }
    res.send(lines.join('\r\n'));
  } catch (err) {
    next(err);
  }
};

export const downloadAccountingSummaryPdf = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dataset = await buildAccountingDataset(parseFilterQuery(req));
    const s = dataset.summary;
    const doc = new PDFDocument({ margin: 36, size: 'A4' });
    registerInvoiceFonts(doc);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Samrat-Fashion-Accounting-Summary-${s.periodLabel}.pdf"`
    );
    const actor = (req as any).user;
    if (actor?.id) {
      await AuditLog.create({
        actorId: actor.id,
        actorRole: actor.role || 'ADMIN',
        action: 'ADMIN_GST_ACCOUNTING_SUMMARY_PDF_EXPORTED',
        entityType: 'GST_EXPORT',
        entityId: actor.id,
        metadata: { periodLabel: s.periodLabel },
      }).catch((err: unknown) => {
        console.error('[AUDIT] export audit write failed: ADMIN_GST_ACCOUNTING_SUMMARY_PDF_EXPORTED', err);
      });
    }
    doc.pipe(res);

    doc.font('Inter-Bold').fontSize(15).fillColor('#0F172A').text('VIRASAT CLUB — GST ACCOUNTING SUMMARY');
    doc.font('Inter').fontSize(9).fillColor('#475569').text(
      `Legal Entity: ${s.legalBusinessName || 'Not Configured'}  ·  GSTIN: ${s.supplierGstin || 'N/A'}  ·  Mode: ${s.registrationMode}`
    );
    doc.text(`Period: ${s.periodLabel} (FY ${s.financialYear})`);
    doc.moveDown(1);

    const rows: Array<[string, string]> = [
      ['Issued Documents', String(s.issuedDocumentCount)],
      ['Gross Sales (GST-Inclusive)', formatCurrency(s.grossSales)],
      ['Discounts', formatCurrency(s.discounts)],
      ['Shipping', formatCurrency(s.shipping)],
      ['Taxable Sales', formatCurrency(s.taxableSales)],
      ['CGST', formatCurrency(s.cgst)],
      ['SGST', formatCurrency(s.sgst)],
      ['UTGST', formatCurrency(s.utgst)],
      ['IGST', formatCurrency(s.igst)],
      ['Total GST Included', formatCurrency(s.totalGst)],
      ['Issued Document Total', formatCurrency(s.documentTotal)],
      ['Credit Note Adjustments', formatCurrency(s.creditNoteAdjustments)],
      ['Net Accounting Sales', formatCurrency(s.netAccountingSales)],
      ['Online Collections', formatCurrency(s.onlineCollections)],
      ['Offline Cash Collections', formatCurrency(s.offlineCashCollections)],
      ['COD Outstanding', formatCurrency(s.codOutstanding)],
      ['Refunds Settled / Pending', `${formatCurrency(s.refundsSettled)} / ${formatCurrency(s.refundsPending)}`],
    ];
    let y = doc.y;
    for (const [k, v] of rows) {
      doc.font('Inter').fontSize(9.5).fillColor('#334155').text(k, 36, y);
      doc.font('Inter-Bold').fontSize(9.5).fillColor('#0F172A').text(v, 36, y, { width: 523, align: 'right' });
      y += 18;
    }
    doc.moveDown(1);
    doc.font('Inter').fontSize(8).fillColor('#64748B').text(dataset.statutoryDisclaimer, 36, y + 10, { width: 523 });
    doc.end();
  } catch (err) {
    next(err);
  }
};

export const downloadBulkInvoicesZip = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dataset = await buildAccountingDataset(parseFilterQuery(req));
    const maxDocs = 200;
    const docsToZip = dataset.invoices.slice(0, maxDocs);
    const zip = new JSZip();

    for (const inv of docsToZip) {
      const cns = dataset.creditNotes.filter(
        (c) => c.invoiceId?.toString() === inv._id?.toString()
      );
      const pdfBuf = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const stream = generateInvoicePDFStream(inv, cns);
        stream.on('data', (d: Buffer) => chunks.push(d));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
      });
      const safeName = inv.invoiceNumber.replace(/[^A-Za-z0-9_-]/g, '_');
      zip.file(`${safeName}.pdf`, pdfBuf);
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Samrat-Fashion-Invoices-${dataset.summary.periodLabel}.zip"`
    );
    const actor = (req as any).user;
    if (actor?.id) {
      await AuditLog.create({
        actorId: actor.id,
        actorRole: actor.role || 'ADMIN',
        action: 'ADMIN_GST_BULK_INVOICES_ZIP_EXPORTED',
        entityType: 'GST_EXPORT',
        entityId: actor.id,
        metadata: { periodLabel: dataset.summary.periodLabel, count: docsToZip.length },
      }).catch((err: unknown) => {
        console.error('[AUDIT] export audit write failed: ADMIN_GST_BULK_INVOICES_ZIP_EXPORTED', err);
      });
    }
    res.send(zipBuffer);
  } catch (err) {
    next(err);
  }
};

export const downloadCreditNotePdf = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cn = await CreditNote.findById(req.params.id);
    if (!cn) throw new AppError('Credit Note not found', 404);
    const invoice = await Invoice.findById(cn.invoiceId);
    const doc = generateCreditNotePDFStream(cn, invoice);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${cn.creditNoteNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`
    );
    doc.pipe(res);
    doc.end();
  } catch (err) {
    next(err);
  }
};
