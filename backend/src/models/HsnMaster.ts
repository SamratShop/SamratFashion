import mongoose, { Document, Schema } from 'mongoose';

export type GstRateType = 'FIXED' | 'VALUE_BASED_SLAB' | 'EXEMPT';
export type GstValuationBasis = 'TRANSACTION_VALUE_PER_UNIT' | 'MRP_PER_UNIT';

export interface IGstRateSlab {
  minUnitValue: number;
  maxUnitValue: number | null;
  ratePercent: number;
}

export interface IHsnRateRule {
  ruleCode: string;
  rateType: GstRateType;
  fixedRatePercent?: number;
  slabs?: IGstRateSlab[];
  valuationBasis: GstValuationBasis;
  effectiveFrom: Date;
  effectiveTo?: Date | null;
  notificationReference: string;
  conditions?: string;
}

export interface IHsnMaster extends Document {
  code: string;
  chapter: string;
  description: string;
  officialNotes?: string;
  keywords: string[];
  commonNames: string[];
  defaultUqc: string;
  classificationSource: string;
  datasetVersion: string;
  rateRules: IHsnRateRule[];
  isActive: boolean;
  isCustom: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const gstRateSlabSchema = new Schema<IGstRateSlab>(
  {
    minUnitValue: { type: Number, required: true, min: 0 },
    maxUnitValue: { type: Number, default: null },
    ratePercent: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false }
);

const hsnRateRuleSchema = new Schema<IHsnRateRule>(
  {
    ruleCode: { type: String, required: true, trim: true },
    rateType: { type: String, enum: ['FIXED', 'VALUE_BASED_SLAB', 'EXEMPT'], required: true },
    fixedRatePercent: { type: Number, min: 0, max: 100 },
    slabs: { type: [gstRateSlabSchema], default: undefined },
    valuationBasis: {
      type: String,
      enum: ['TRANSACTION_VALUE_PER_UNIT', 'MRP_PER_UNIT'],
      default: 'TRANSACTION_VALUE_PER_UNIT',
    },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null },
    notificationReference: { type: String, required: true, trim: true },
    conditions: { type: String, trim: true },
  },
  { _id: false }
);

const hsnMasterSchema = new Schema<IHsnMaster>(
  {
    code: { type: String, required: true, unique: true, trim: true },
    chapter: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    officialNotes: { type: String, trim: true },
    keywords: { type: [String], default: [] },
    commonNames: { type: [String], default: [] },
    defaultUqc: { type: String, required: true, trim: true, uppercase: true, default: 'PCS' },
    classificationSource: {
      type: String,
      required: true,
      trim: true,
      default: 'CBIC Customs Tariff / GST HSN Directory',
    },
    datasetVersion: { type: String, required: true, trim: true, default: 'CBIC-HSN-2025.09' },
    rateRules: { type: [hsnRateRuleSchema], default: [] },
    isActive: { type: Boolean, default: true },
    isCustom: { type: Boolean, default: false },
  },
  { timestamps: true }
);

hsnMasterSchema.index({ chapter: 1, isActive: 1 });
hsnMasterSchema.index({ code: 'text', description: 'text', keywords: 'text', commonNames: 'text' });

export const HsnMaster = mongoose.model<IHsnMaster>('HsnMaster', hsnMasterSchema);
