import mongoose, { Document, Schema, Types } from 'mongoose';

export type GstRegistrationMode = 'UNCONFIGURED' | 'UNREGISTERED' | 'COMPOSITION' | 'REGULAR';

export interface IGstRegisteredAddress {
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  stateCode: string;
  postalCode: string;
  country: string;
}

export interface IGstRegistrationHistoryEntry {
  version: number;
  registrationMode: GstRegistrationMode;
  legalBusinessName?: string;
  tradeName?: string;
  brandName?: string;
  gstin?: string;
  stateCode?: string;
  registeredAddress?: IGstRegisteredAddress;
  effectiveFrom?: Date;
  effectiveTo?: Date | null;
  confirmedByOwnerOrCA: boolean;
  changedBy?: Types.ObjectId;
  changedAt: Date;
  changeReason?: string;
}

export interface IGstConfiguration {
  registrationMode: GstRegistrationMode;
  confirmedByOwnerOrCA: boolean;
  confirmedAt?: Date;
  confirmedBy?: Types.ObjectId;
  confirmationNotes?: string;
  legalBusinessName: string;
  tradeName: string;
  brandName: string;
  gstin: string;
  pan?: string;
  registeredAddress: IGstRegisteredAddress;
  contactPhone: string;
  supportEmail: string;
  website: string;
  logoUrl?: string;
  registrationEffectiveDate?: Date;
  turnoverAboveFiveCrore: boolean;
  compositionScheme: {
    compositionRatePercent: number;
    restrictInterstateOutwardSupply: boolean;
    mandatoryDeclaration: string;
  };
  documentNumbering: {
    invoicePrefix: string;
    billOfSupplyPrefix: string;
    creditNotePrefix: string;
    debitNotePrefix: string;
    commercialNotePrefix: string;
    useFinancialYearSeries: boolean;
  };
  configVersion: number;
  registrationHistory: IGstRegistrationHistoryEntry[];
}

/**
 * Singleton document holding storefront-wide configuration.
 * Values are stored in whole rupees, matching Order/Cart shipping amounts.
 */
export interface IStoreSettings extends Document {
  key: string;
  freeShippingThreshold: number;
  standardShippingFee: number;
  customerLoyaltyEarnPercent: number;
  defaultInfluencerRewardType: 'PERCENTAGE' | 'FIXED';
  defaultInfluencerRewardValue: number;
  orderNotificationEmails: string[];
  gstConfig: IGstConfiguration;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const gstRegisteredAddressSchema = new Schema<IGstRegisteredAddress>(
  {
    addressLine1: { type: String, trim: true, default: '' },
    addressLine2: { type: String, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    state: { type: String, trim: true, default: '' },
    stateCode: { type: String, trim: true, default: '' },
    postalCode: { type: String, trim: true, default: '' },
    country: { type: String, trim: true, default: 'India' },
  },
  { _id: false }
);

const gstRegistrationHistorySchema = new Schema<IGstRegistrationHistoryEntry>(
  {
    version: { type: Number, required: true },
    registrationMode: {
      type: String,
      enum: ['UNCONFIGURED', 'UNREGISTERED', 'COMPOSITION', 'REGULAR'],
      required: true,
    },
    legalBusinessName: { type: String, trim: true },
    tradeName: { type: String, trim: true },
    brandName: { type: String, trim: true },
    gstin: { type: String, trim: true, uppercase: true },
    stateCode: { type: String, trim: true },
    registeredAddress: { type: gstRegisteredAddressSchema },
    effectiveFrom: { type: Date },
    effectiveTo: { type: Date, default: null },
    confirmedByOwnerOrCA: { type: Boolean, default: false },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    changedAt: { type: Date, default: Date.now },
    changeReason: { type: String, trim: true },
  },
  { _id: false }
);

const gstConfigurationSchema = new Schema<IGstConfiguration>(
  {
    registrationMode: {
      type: String,
      enum: ['UNCONFIGURED', 'UNREGISTERED', 'COMPOSITION', 'REGULAR'],
      default: 'UNCONFIGURED',
    },
    confirmedByOwnerOrCA: { type: Boolean, default: false },
    confirmedAt: { type: Date },
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmationNotes: { type: String, trim: true },
    legalBusinessName: { type: String, trim: true, default: '' },
    tradeName: { type: String, trim: true, default: '' },
    brandName: { type: String, trim: true, default: 'Virasat Club' },
    gstin: { type: String, trim: true, uppercase: true, default: '' },
    pan: { type: String, trim: true, uppercase: true, default: '' },
    registeredAddress: { type: gstRegisteredAddressSchema, default: () => ({ country: 'India' }) },
    contactPhone: { type: String, trim: true, default: '' },
    supportEmail: { type: String, trim: true, default: 'support@virasatclub.com' },
    website: { type: String, trim: true, default: 'https://virasatclub.com' },
    logoUrl: { type: String, trim: true, default: '' },
    registrationEffectiveDate: { type: Date },
    turnoverAboveFiveCrore: { type: Boolean, default: false },
    compositionScheme: {
      compositionRatePercent: { type: Number, min: 0, max: 10, default: 1 },
      restrictInterstateOutwardSupply: { type: Boolean, default: true },
      mandatoryDeclaration: {
        type: String,
        trim: true,
        default: 'Composition taxable person, not eligible to collect tax on supplies',
      },
    },
    documentNumbering: {
      invoicePrefix: { type: String, trim: true, uppercase: true, default: 'SFINV' },
      billOfSupplyPrefix: { type: String, trim: true, uppercase: true, default: 'SFBOS' },
      creditNotePrefix: { type: String, trim: true, uppercase: true, default: 'SFCN' },
      debitNotePrefix: { type: String, trim: true, uppercase: true, default: 'SFDN' },
      commercialNotePrefix: { type: String, trim: true, uppercase: true, default: 'SFCA' },
      useFinancialYearSeries: { type: Boolean, default: true },
    },
    configVersion: { type: Number, min: 1, default: 1 },
    registrationHistory: { type: [gstRegistrationHistorySchema], default: [] },
  },
  { _id: false }
);

const storeSettingsSchema = new Schema<IStoreSettings>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'default',
      immutable: true,
    },
    freeShippingThreshold: {
      type: Number,
      required: true,
      min: 0,
      default: 999,
    },
    standardShippingFee: {
      type: Number,
      required: true,
      min: 0,
      default: 100,
    },
    customerLoyaltyEarnPercent: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 5,
    },
    defaultInfluencerRewardType: {
      type: String,
      enum: ['PERCENTAGE', 'FIXED'],
      required: true,
      default: 'PERCENTAGE',
    },
    defaultInfluencerRewardValue: {
      type: Number,
      required: true,
      min: 0,
      default: 5,
      validate: {
        validator: function (this: any, value: number) {
          if (this?.defaultInfluencerRewardType === 'PERCENTAGE') {
            return value <= 100;
          }
          return true;
        },
        message: 'Influencer percentage reward cannot exceed 100%',
      },
    },
    orderNotificationEmails: {
      type: [String],
      default: [],
    },
    gstConfig: {
      type: gstConfigurationSchema as any,
      default: () => ({
        registrationMode: 'UNCONFIGURED',
        confirmedByOwnerOrCA: false,
        brandName: 'Virasat Club',
        supportEmail: 'support@virasatclub.com',
        website: 'https://virasatclub.com',
        registeredAddress: { country: 'India' },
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
      }),
    },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const StoreSettings = mongoose.model<IStoreSettings>('StoreSettings', storeSettingsSchema);
