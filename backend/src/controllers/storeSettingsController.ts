import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AuditLog } from '../models/AuditLog';
import { StoreSettings } from '../models/StoreSettings';
import { AppError } from '../utils/AppError';
import {
  getAdminStoreSettingsData,
  getStoreSettings,
  MAX_ORDER_NOTIFICATION_EMAILS,
  normalizeOrderNotificationEmails,
  saveStoreSettings,
} from '../services/storeSettingsService';
import { invalidateCatalogCache } from './catalogController';

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

const storeSettingsSchema = z
  .object({
    freeShippingThreshold: z
      .number()
      .min(0, 'Free delivery threshold cannot be negative')
      .max(1_000_000, 'Free delivery threshold is too large')
      .optional(),
    standardShippingFee: z
      .number()
      .min(0, 'Delivery fee cannot be negative')
      .max(100_000, 'Delivery fee is too large')
      .optional(),
    customerLoyaltyEarnPercent: z
      .number()
      .min(0, 'Customer loyalty earn percentage cannot be negative')
      .max(100, 'Customer loyalty earn percentage cannot exceed 100%')
      .optional(),
    defaultInfluencerRewardType: z.enum(['PERCENTAGE', 'FIXED']).optional(),
    defaultInfluencerRewardValue: z
      .number()
      .min(0, 'Default influencer reward value cannot be negative')
      .max(100_000, 'Default influencer reward value is too large')
      .optional(),
    orderNotificationEmails: z
      .array(z.string().trim().email('Please enter valid email addresses'))
      .max(
        MAX_ORDER_NOTIFICATION_EMAILS,
        `Maximum ${MAX_ORDER_NOTIFICATION_EMAILS} order notification emails are allowed`
      )
      .optional(),
  })
  .refine(
    (data) =>
      data.freeShippingThreshold !== undefined ||
      data.standardShippingFee !== undefined ||
      data.customerLoyaltyEarnPercent !== undefined ||
      data.defaultInfluencerRewardType !== undefined ||
      data.defaultInfluencerRewardValue !== undefined ||
      data.orderNotificationEmails !== undefined,
    { message: 'At least one setting field must be provided' }
  )
  .refine(
    (data) => {
      if (
        data.defaultInfluencerRewardType === 'PERCENTAGE' &&
        typeof data.defaultInfluencerRewardValue === 'number' &&
        data.defaultInfluencerRewardValue > 100
      ) {
        return false;
      }
      return true;
    },
    { message: 'Influencer percentage reward cannot exceed 100%' }
  );

/**
 * GET /api/store-settings
 * Public read-only payload used by storefront marketing copy and cart nudges.
 */
export const getPublicStoreSettings = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const settings = await getStoreSettings();
    const { gstConfig, ...publicRest } = settings;
    res.status(200).json({
      success: true,
      data: {
        ...publicRest,
        currency: 'INR',
        gstPublicSummary: {
          registrationMode: gstConfig?.registrationMode || 'UNCONFIGURED',
          confirmedByOwnerOrCA: Boolean(gstConfig?.confirmedByOwnerOrCA),
          restrictInterstateOutwardSupply:
            gstConfig?.registrationMode === 'COMPOSITION' &&
            Boolean(gstConfig?.confirmedByOwnerOrCA) &&
            (gstConfig?.compositionScheme?.restrictInterstateOutwardSupply ?? true),
          supplierState: gstConfig?.registeredAddress?.state || '',
          supplierStateCode: gstConfig?.registeredAddress?.stateCode || '',
          brandName: gstConfig?.brandName || 'Virasat Club',
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/admin/settings
 */
export const getAdminStoreSettings = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const settings = await getAdminStoreSettingsData();
    res.status(200).json({
      success: true,
      data: {
        ...settings,
        currency: 'INR',
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/admin/settings
 * Updates the singleton settings document and records an audit trail.
 */
export const updateAdminStoreSettings = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const parsed = storeSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(
        parsed.error.issues[0]?.message || 'Invalid store settings payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const previous = await getAdminStoreSettingsData();
    const effectiveRewardType =
      parsed.data.defaultInfluencerRewardType ?? previous.defaultInfluencerRewardType;
    const effectiveRewardValue =
      parsed.data.defaultInfluencerRewardValue !== undefined
        ? Math.round(parsed.data.defaultInfluencerRewardValue * 100) / 100
        : previous.defaultInfluencerRewardValue;

    if (effectiveRewardType === 'PERCENTAGE' && typeof effectiveRewardValue === 'number' && effectiveRewardValue > 100) {
      throw new AppError(
        'Influencer percentage reward cannot exceed 100%',
        400,
        'VALIDATION_ERROR'
      );
    }
    const thresholdValue =
      parsed.data.freeShippingThreshold !== undefined
        ? Math.round(parsed.data.freeShippingThreshold * 100) / 100
        : previous.freeShippingThreshold;
    const feeValue =
      parsed.data.standardShippingFee !== undefined
        ? Math.round(parsed.data.standardShippingFee * 100) / 100
        : previous.standardShippingFee;

    const settings = {
      freeShippingThreshold: thresholdValue,
      standardShippingFee: feeValue,
      customerLoyaltyEarnPercent:
        parsed.data.customerLoyaltyEarnPercent !== undefined
          ? Math.round(parsed.data.customerLoyaltyEarnPercent * 100) / 100
          : previous.customerLoyaltyEarnPercent,
      defaultInfluencerRewardType:
        parsed.data.defaultInfluencerRewardType ?? previous.defaultInfluencerRewardType,
      defaultInfluencerRewardValue:
        parsed.data.defaultInfluencerRewardValue !== undefined
          ? Math.round(parsed.data.defaultInfluencerRewardValue * 100) / 100
          : previous.defaultInfluencerRewardValue,
      ...(parsed.data.orderNotificationEmails !== undefined
        ? {
            orderNotificationEmails: normalizeOrderNotificationEmails(
              parsed.data.orderNotificationEmails
            ),
          }
        : {}),
    };

    const saved = await saveStoreSettings(settings, req.user?.id);
    invalidateCatalogCache();
    const doc = await StoreSettings.findOne({ key: 'default' });

    const normalizeForAudit = (s: Record<string, any>) =>
      JSON.stringify({
        freeShippingThreshold: s.freeShippingThreshold,
        standardShippingFee: s.standardShippingFee,
        customerLoyaltyEarnPercent: s.customerLoyaltyEarnPercent,
        defaultInfluencerRewardType: s.defaultInfluencerRewardType,
        defaultInfluencerRewardValue: s.defaultInfluencerRewardValue,
        orderNotificationEmails: s.orderNotificationEmails || [],
      });

    if (doc && normalizeForAudit(previous) !== normalizeForAudit(saved)) {
      await AuditLog.create({
        actorId: req.user?.id,
        actorRole: req.user?.role || 'ADMIN',
        action: 'ADMIN_STORE_SETTINGS_UPDATED',
        entityType: 'StoreSettings',
        entityId: doc._id,
        metadata: {
          previous,
          updated: saved,
        },
      });
    }

    res.status(200).json({
      success: true,
      message: 'Store settings saved successfully.',
      data: {
        ...saved,
        currency: 'INR',
      },
    });
  } catch (error) {
    next(error);
  }
};
