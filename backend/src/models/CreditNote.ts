import mongoose, { Document, Schema } from 'mongoose';
import { incrementCounter } from './Counter';
import { getIndianFinancialYear } from '../utils/gstStateCodes';

export type CreditNoteDocumentType = 'CREDIT_NOTE' | 'DEBIT_NOTE' | 'COMMERCIAL_ADJUSTMENT';

export interface ICreditNoteItemSnapshot {
  /** Original immutable Invoice.itemsSnapshot.invoiceLineId. */
  invoiceLineId: string;
  productId: mongoose.Types.ObjectId;
  productName: string;
  productImage?: string;
  sku?: string;
  selectedSize: string;
  selectedColor: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  refundAmount: number;
  hsnCode?: string;
  uqc?: string;
  gstRate?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  utgstAmount?: number;
  igstAmount?: number;
  cessAmount?: number;
}

export interface ICreditNoteTaxBreakup {
  taxableRefunded: number;
  cgstRefunded: number;
  sgstRefunded: number;
  utgstRefunded: number;
  igstRefunded: number;
  cessRefunded: number;
}

export interface ICreditNote extends Document {
  creditNoteNumber: string; // Format: SFCN/2627/000001 or legacy SF-CN-YYYY-XXXXXX
  documentType?: CreditNoteDocumentType;
  financialYear?: string;
  originalDocumentType?: string;
  gstAdjustmentEligible?: boolean;
  ineligibilityReason?: string;
  invoiceId: mongoose.Types.ObjectId;
  invoiceNumber: string;
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  userId: mongoose.Types.ObjectId;
  operationId: string;
  refundId?: mongoose.Types.ObjectId;
  status: 'ISSUED' | 'VOID';
  issuedAt: Date;
  items: ICreditNoteItemSnapshot[];
  subtotalRefunded: number;
  discountAdjusted: number;
  taxRefunded: number;
  taxBreakup?: ICreditNoteTaxBreakup;
  shippingRefundAmount?: number;
  shippingTaxRefunded?: number;
  totalRefundAmount: number;
  currency: string;
  reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CreditNoteItemSnapshotSchema = new Schema<ICreditNoteItemSnapshot>(
  {
    invoiceLineId: { type: String, required: true, trim: true },
    productId: { type: Schema.Types.ObjectId, required: true },
    productName: { type: String, required: true },
    productImage: { type: String },
    sku: { type: String, trim: true, uppercase: true },
    selectedSize: { type: String, required: true },
    selectedColor: { type: String, required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
    refundAmount: { type: Number, required: true, min: 0 },
    hsnCode: { type: String, trim: true },
    uqc: { type: String, trim: true, uppercase: true },
    gstRate: { type: Number, default: 0 },
    taxableAmount: { type: Number, default: 0 },
    cgstAmount: { type: Number, default: 0 },
    sgstAmount: { type: Number, default: 0 },
    utgstAmount: { type: Number, default: 0 },
    igstAmount: { type: Number, default: 0 },
    cessAmount: { type: Number, default: 0 },
  },
  { _id: false }
);

const CreditNoteSchema = new Schema<ICreditNote>(
  {
    creditNoteNumber: { type: String, required: true, unique: true },
    documentType: {
      type: String,
      enum: ['CREDIT_NOTE', 'DEBIT_NOTE', 'COMMERCIAL_ADJUSTMENT'],
      default: 'CREDIT_NOTE',
    },
    financialYear: { type: String, index: true },
    originalDocumentType: { type: String },
    gstAdjustmentEligible: { type: Boolean, default: false },
    ineligibilityReason: { type: String, trim: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true, index: true },
    invoiceNumber: { type: String, required: true, index: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    operationId: { type: String, required: true },
    refundId: { type: Schema.Types.ObjectId, ref: 'Refund' },
    status: { type: String, enum: ['ISSUED', 'VOID'], default: 'ISSUED' },
    issuedAt: { type: Date, default: Date.now },
    items: [CreditNoteItemSnapshotSchema],
    subtotalRefunded: { type: Number, required: true, min: 0 },
    discountAdjusted: { type: Number, default: 0, min: 0 },
    taxRefunded: { type: Number, default: 0, min: 0 },
    taxBreakup: { type: Schema.Types.Mixed, default: undefined },
    shippingRefundAmount: { type: Number, default: 0, min: 0 },
    shippingTaxRefunded: { type: Number, default: 0, min: 0 },
    totalRefundAmount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR' },
    reason: { type: String, trim: true },
  },
  { timestamps: true }
);

CreditNoteSchema.index({ operationId: 1 }, { unique: true });
CreditNoteSchema.index({ invoiceId: 1, status: 1 });

export const CreditNote = mongoose.model<ICreditNote>('CreditNote', CreditNoteSchema);

export async function generateCreditNoteNumber(
  docType: CreditNoteDocumentType = 'CREDIT_NOTE',
  issueDate: Date = new Date(),
  customPrefix?: string,
  session?: mongoose.ClientSession
): Promise<string> {
  const fy = getIndianFinancialYear(issueDate);
  const defaultPrefix =
    docType === 'DEBIT_NOTE' ? 'SFD' : docType === 'COMMERCIAL_ADJUSTMENT' ? 'SFA' : 'SFC';
  const prefix = (customPrefix || defaultPrefix).replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 3);
  const counterKey = `${docType}_FY_${fy.shortCode}`;
  const existing = await CreditNote.countDocuments({
    creditNoteNumber: new RegExp(`^${prefix}-${fy.fyLabel}-`),
  }).session(session || null);
  const seq = await incrementCounter(counterKey, existing, session);
  // Format: SFC-26-27-000001 (16 chars max per CGST Rule 53)
  return `${prefix}-${fy.fyLabel}-${String(seq).padStart(6, '0')}`;
}
