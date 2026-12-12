import { StoreSettings, IGstConfiguration } from '../models/StoreSettings';

export const DEFAULT_GST_CONFIG: IGstConfiguration = {
  registrationMode: 'UNCONFIGURED',
  confirmedByOwnerOrCA: false,
  legalBusinessName: '',
  tradeName: '',
  brandName: 'Virasat Club',
  gstin: '',
  pan: '',
  registeredAddress: {
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    stateCode: '',
    postalCode: '',
    country: 'India',
  },
  contactPhone: '',
  supportEmail: 'support@virasatclub.com',
  website: 'https://virasatclub.com',
  logoUrl: '',
  turnoverAboveFiveCrore: false,
  compositionScheme: {
    compositionRatePercent: 1,
    restrictInterstateOutwardSupply: true,
    mandatoryDeclaration: 'Composition taxable person, not eligible to collect tax on supplies',
  },
  documentNumbering: {
    invoicePrefix: 'SFINV',
    billOfSupplyPrefix: 'SFBOS',
    creditNotePrefix: 'SFCN',
    debitNotePrefix: 'SFDN',
    commercialNotePrefix: 'SFCA',
    useFinancialYearSeries: true,
  },
  configVersion: 1,
  registrationHistory: [],
};

export interface StoreShippingSettings {
  freeShippingThreshold: number;
  standardShippingFee: number;
  customerLoyaltyEarnPercent?: number;
  defaultInfluencerRewardType?: 'PERCENTAGE' | 'FIXED';
  defaultInfluencerRewardValue?: number;
  gstConfig?: IGstConfiguration;
}

export interface AdminStoreSettings extends StoreShippingSettings {
  orderNotificationEmails: string[];
  gstConfig: IGstConfiguration;
}

export const MAX_ORDER_NOTIFICATION_EMAILS = 10;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeOrderNotificationEmails(emails?: unknown): string[] {
  if (!Array.isArray(emails)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of emails) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim().toLowerCase();
    if (!clean || !EMAIL_PATTERN.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    normalized.push(clean);
    if (normalized.length >= MAX_ORDER_NOTIFICATION_EMAILS) break;
  }
  return normalized;
}

/**
 * Defaults preserve the historical behaviour of the storefront so that a
 * missing settings document never changes what customers are charged.
 */
export const STORE_SETTINGS_DEFAULTS: StoreShippingSettings = {
  freeShippingThreshold: 999,
  standardShippingFee: 100,
  customerLoyaltyEarnPercent: 5,
  defaultInfluencerRewardType: 'PERCENTAGE',
  defaultInfluencerRewardValue: 5,
};

const SINGLETON_KEY = 'default';

/**
 * Reads the singleton settings document. Falls back to defaults when the
 * document has never been saved from the admin panel.
 */
export async function getStoreSettings(): Promise<StoreShippingSettings> {
  const doc = await StoreSettings.findOne({ key: SINGLETON_KEY }).lean();
  if (!doc) {
    return { ...STORE_SETTINGS_DEFAULTS, gstConfig: { ...DEFAULT_GST_CONFIG } };
  }

  return {
    freeShippingThreshold: doc.freeShippingThreshold,
    standardShippingFee: doc.standardShippingFee,
    customerLoyaltyEarnPercent:
      typeof doc.customerLoyaltyEarnPercent === 'number'
        ? doc.customerLoyaltyEarnPercent
        : STORE_SETTINGS_DEFAULTS.customerLoyaltyEarnPercent,
    defaultInfluencerRewardType:
      doc.defaultInfluencerRewardType === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
    defaultInfluencerRewardValue:
      typeof doc.defaultInfluencerRewardValue === 'number'
        ? doc.defaultInfluencerRewardValue
        : STORE_SETTINGS_DEFAULTS.defaultInfluencerRewardValue,
    gstConfig: doc.gstConfig || { ...DEFAULT_GST_CONFIG },
  };
}

/**
 * Reads full store settings including admin-only order alert email recipients.
 */
export async function getAdminStoreSettingsData(): Promise<AdminStoreSettings> {
  const doc = await StoreSettings.findOne({ key: SINGLETON_KEY }).lean();
  if (!doc) {
    return {
      ...STORE_SETTINGS_DEFAULTS,
      orderNotificationEmails: [],
      gstConfig: { ...DEFAULT_GST_CONFIG },
    };
  }

  return {
    freeShippingThreshold: doc.freeShippingThreshold,
    standardShippingFee: doc.standardShippingFee,
    customerLoyaltyEarnPercent:
      typeof doc.customerLoyaltyEarnPercent === 'number'
        ? doc.customerLoyaltyEarnPercent
        : STORE_SETTINGS_DEFAULTS.customerLoyaltyEarnPercent,
    defaultInfluencerRewardType:
      doc.defaultInfluencerRewardType === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
    defaultInfluencerRewardValue:
      typeof doc.defaultInfluencerRewardValue === 'number'
        ? doc.defaultInfluencerRewardValue
        : STORE_SETTINGS_DEFAULTS.defaultInfluencerRewardValue,
    orderNotificationEmails: normalizeOrderNotificationEmails(doc.orderNotificationEmails),
    gstConfig: doc.gstConfig || { ...DEFAULT_GST_CONFIG },
  };
}

/**
 * Returns configured recipient email addresses for new order admin alerts.
 */
export async function getOrderNotificationEmails(): Promise<string[]> {
  const doc = await StoreSettings.findOne({ key: SINGLETON_KEY })
    .select('orderNotificationEmails')
    .lean();
  return normalizeOrderNotificationEmails(doc?.orderNotificationEmails);
}

export async function saveStoreSettings(
  settings: Partial<StoreShippingSettings> & {
    freeShippingThreshold: number;
    standardShippingFee: number;
    orderNotificationEmails?: string[];
  },
  actorId?: string
): Promise<AdminStoreSettings> {
  const updateFields: Record<string, unknown> = {
    freeShippingThreshold: settings.freeShippingThreshold,
    standardShippingFee: settings.standardShippingFee,
  };
  if (settings.customerLoyaltyEarnPercent !== undefined) {
    updateFields.customerLoyaltyEarnPercent = settings.customerLoyaltyEarnPercent;
  }
  if (settings.defaultInfluencerRewardType !== undefined) {
    updateFields.defaultInfluencerRewardType = settings.defaultInfluencerRewardType;
  }
  if (settings.defaultInfluencerRewardValue !== undefined) {
    updateFields.defaultInfluencerRewardValue = settings.defaultInfluencerRewardValue;
  }
  if (settings.orderNotificationEmails !== undefined) {
    updateFields.orderNotificationEmails = normalizeOrderNotificationEmails(
      settings.orderNotificationEmails
    );
  }
  if (actorId) {
    updateFields.updatedBy = actorId;
  }

  const doc = await StoreSettings.findOneAndUpdate(
    { key: SINGLETON_KEY },
    { $set: updateFields },
    {
      upsert: true,
      returnDocument: 'after',
      runValidators: true,
      setDefaultsOnInsert: true,
    }
  );

  return {
    freeShippingThreshold: doc.freeShippingThreshold,
    standardShippingFee: doc.standardShippingFee,
    customerLoyaltyEarnPercent:
      typeof doc.customerLoyaltyEarnPercent === 'number'
        ? doc.customerLoyaltyEarnPercent
        : STORE_SETTINGS_DEFAULTS.customerLoyaltyEarnPercent,
    defaultInfluencerRewardType:
      doc.defaultInfluencerRewardType === 'FIXED' ? 'FIXED' : 'PERCENTAGE',
    defaultInfluencerRewardValue:
      typeof doc.defaultInfluencerRewardValue === 'number'
        ? doc.defaultInfluencerRewardValue
        : STORE_SETTINGS_DEFAULTS.defaultInfluencerRewardValue,
    orderNotificationEmails: normalizeOrderNotificationEmails(doc.orderNotificationEmails),
    gstConfig: doc.gstConfig || { ...DEFAULT_GST_CONFIG },
  };
}

export interface ShippingCalculationOptions {
  /**
   * True only when every available item in the cart is marked as free delivery.
   * A mixed cart falls back to the normal order-value threshold rule so a
   * single cheap free-delivery item cannot waive shipping on a large order.
   */
  allItemsFreeDelivery?: boolean;
}

/**
 * Authoritative shipping calculation used by both the cart summary and the
 * checkout order creation. Keeping this in one place prevents the classic
 * "cart says free but checkout charges" drift.
 *
 * Rules:
 * - Empty cart: no shipping.
 * - Every item marked free delivery: free shipping.
 * - Order value >= configured threshold: free shipping.
 * - Threshold of 0 means free shipping for every order.
 * - Fee of 0 means delivery is never charged.
 */
export function calculateShipping(
  subtotal: number,
  discount: number,
  settings: StoreShippingSettings,
  options: ShippingCalculationOptions = {}
): number {
  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    return 0;
  }

  if (options.allItemsFreeDelivery) {
    return 0;
  }

  const eligibleSubtotal = subtotal - discount;

  const fee = Number(settings.standardShippingFee);
  if (!Number.isFinite(fee) || fee <= 0) {
    return 0;
  }

  const threshold = Number(settings.freeShippingThreshold);
  if (!Number.isFinite(threshold) || eligibleSubtotal >= threshold) {
    return 0;
  }

  return fee;
}
