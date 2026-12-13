import { Schema, Types } from 'mongoose';

export type TaxInheritanceMode = 'INHERIT' | 'OVERRIDE';
export type GstClassificationType = 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
export type GstCalculationType = 'FIXED' | 'VALUE_BASED_SLAB';
export type TaxConfirmationStatus = 'UNCONFIRMED' | 'CONFIRMED';

export interface IGstSlabConfig {
  minUnitValue: number;
  maxUnitValue: number | null;
  gstRate: number;
}

export interface IGstTaxConfig {
  inheritanceMode: TaxInheritanceMode;
  hsnCode?: string;
  hsnDescription?: string;
  gstClassification?: GstClassificationType;
  calculationType?: GstCalculationType;
  fixedGstRate?: number;
  slabRules?: IGstSlabConfig[];
  uqc?: string;
  effectiveFrom?: Date;
  effectiveTo?: Date | null;
  confirmationStatus: TaxConfirmationStatus;
  confirmedBy?: Types.ObjectId;
  confirmedAt?: Date;
  configVersion: number;
  sourceReference?: string;
  notes?: string;
  scheduledChanges?: Array<{
    effectiveFrom: Date;
    hsnCode?: string;
    hsnDescription?: string;
    gstClassification?: GstClassificationType;
    calculationType?: GstCalculationType;
    fixedGstRate?: number;
    slabRules?: IGstSlabConfig[];
    uqc?: string;
    sourceReference?: string;
    notes?: string;
    scheduledBy?: Types.ObjectId;
    scheduledAt?: Date;
  }>;
}

const gstSlabConfigSchema = new Schema<IGstSlabConfig>(
  {
    minUnitValue: { type: Number, required: true, min: 0 },
    maxUnitValue: { type: Number, default: null },
    gstRate: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false }
);

const scheduledTaxChangeSchema = new Schema(
  {
    effectiveFrom: { type: Date, required: true },
    hsnCode: { type: String, trim: true },
    hsnDescription: { type: String, trim: true },
    gstClassification: { type: String, enum: ['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST'] },
    calculationType: { type: String, enum: ['FIXED', 'VALUE_BASED_SLAB'] },
    fixedGstRate: { type: Number, min: 0, max: 100 },
    slabRules: { type: [gstSlabConfigSchema], default: undefined },
    uqc: { type: String, trim: true, uppercase: true },
    sourceReference: { type: String, trim: true },
    notes: { type: String, trim: true },
    scheduledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    scheduledAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

export const gstTaxConfigSchema = new Schema<IGstTaxConfig>(
  {
    inheritanceMode: {
      type: String,
      enum: ['INHERIT', 'OVERRIDE'],
      default: 'INHERIT',
    },
    hsnCode: { type: String, trim: true },
    hsnDescription: { type: String, trim: true },
    gstClassification: {
      type: String,
      enum: ['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST'],
      default: 'TAXABLE',
    },
    calculationType: {
      type: String,
      enum: ['FIXED', 'VALUE_BASED_SLAB'],
      default: 'FIXED',
    },
    fixedGstRate: { type: Number, min: 0, max: 100 },
    slabRules: { type: [gstSlabConfigSchema], default: undefined },
    uqc: { type: String, trim: true, uppercase: true, default: 'PCS' },
    effectiveFrom: { type: Date },
    effectiveTo: { type: Date, default: null },
    confirmationStatus: {
      type: String,
      enum: ['UNCONFIRMED', 'CONFIRMED'],
      default: 'UNCONFIRMED',
    },
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedAt: { type: Date },
    configVersion: { type: Number, min: 1, default: 1 },
    sourceReference: { type: String, trim: true },
    notes: { type: String, trim: true },
    scheduledChanges: { type: [scheduledTaxChangeSchema], default: [] },
  },
  { _id: false }
);
