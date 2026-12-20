import mongoose, { Document, Schema } from 'mongoose';

export enum InvoiceStatus {
  ISSUED = 'ISSUED',
  VOID = 'VOID',
  REFUNDED = 'REFUNDED',
}

export type InvoiceDocumentType = 'TAX_INVOICE' | 'BILL_OF_SUPPLY' | 'COMMERCIAL_BILL';

export interface IInvoiceCustomerSnapshot {
  name: string;
  email: string;
  phone?: string;
  gstin?: string;
}

export interface IInvoiceAddressSnapshot {
  fullName: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  stateCode?: string;
  postalCode: string;
  country: string;
  landmark?: string;
}

export interface IInvoiceItemSnapshot {
  /** Immutable identifier copied from the original order line for adjustments. */
  invoiceLineId?: string;
  productId: mongoose.Types.ObjectId;
  productName: string;
  productImage?: string;
  /** Variant SKU / product code printed on the invoice for identification. */
  sku?: string;
  selectedSize: string;
  selectedColor: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  cancelledQuantity?: number;
  hsnCode?: string;
  uqc?: string;
  productDiscount?: number;
  allocatedOrderDiscount?: number;
  supplyValue?: number;
  taxableValue?: number;
  gstRate?: number;
  cgstRate?: number;
  cgstAmount?: number;
  sgstRate?: number;
  sgstAmount?: number;
  utgstRate?: number;
  utgstAmount?: number;
  igstRate?: number;
  igstAmount?: number;
  cessAmount?: number;
  totalGst?: number;
  taxConfigSource?: string;
  taxConfigVersion?: number;
  customDesignId?: mongoose.Types.ObjectId;
  customizationSnapshot?: {
    name?: string;
    previewImage?: string;
    printLocations?: string[];
    customFee?: number;
  };
}

export interface IInvoicePaymentSnapshot {
  provider: string; // e.g. "RAZORPAY", "COD", "OFFLINE_CASH"
  method?: string; // e.g. "UPI", "CARD", "NETBANKING", "CASH_ON_DELIVERY", "OFFLINE_CASH", "ONLINE_PREPAID"
  status: string; // "PAID", "PENDING", "FAILED", "REFUNDED"
  collectionStatus?: 'COLLECTED' | 'PENDING' | 'FAILED' | 'REFUNDED' | 'PARTIAL';
  amount: number;
  amountReceived?: number;
  amountOutstanding?: number;
  refundedAmount?: number;
  netAmountReceived?: number;
  referenceId?: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  bankReferenceId?: string;
  collectedAt?: Date;
  currency: string;
  refundDetails?: Array<{
    refundId?: string;
    razorpayRefundId?: string;
    amount: number;
    status: string;
    processedAt?: Date;
    creditNoteNumber?: string;
  }>;
}

export interface IInvoiceSupplierSnapshot {
  legalBusinessName: string;
  tradeName?: string;
  brandName: string;
  gstin?: string;
  registrationMode: 'UNCONFIGURED' | 'UNREGISTERED' | 'COMPOSITION' | 'REGULAR';
  registeredAddress?: {
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    state?: string;
    stateCode?: string;
    postalCode?: string;
    country?: string;
  };
  contactPhone?: string;
  supportEmail?: string;
  website?: string;
  logoUrl?: string;
  configVersion?: number;
}

export interface IInvoiceTaxBreakup {
  taxableValue: number;
  cgst: number;
  sgst: number;
  utgst: number;
  igst: number;
  cess: number;
  totalGst: number;
  shippingTaxable: number;
  shippingGst: number;
  roundOff: number;
}

export interface IInvoice extends Document {
  invoiceNumber: string; // Format: SFINV/2627/000001 or legacy SF-INV-YYYY-XXXXXX
  documentType?: InvoiceDocumentType;
  financialYear?: string;
  orderId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  orderNumber: string;
  status: InvoiceStatus;
  issuedAt: Date;
  supplierSnapshot?: IInvoiceSupplierSnapshot;
  customerSnapshot: IInvoiceCustomerSnapshot;
  billingAddressSnapshot: IInvoiceAddressSnapshot;
  shippingAddressSnapshot: IInvoiceAddressSnapshot;
  placeOfSupply?: string;
  placeOfSupplyStateCode?: string;
  isB2B?: boolean;
  isInterState?: boolean;
  isUtgst?: boolean;
  mandatoryDeclaration?: string;
  /** VERIFIED only when immutable order-time GST evidence exists. */
  taxDataStatus?: 'VERIFIED' | 'HISTORICAL_UNVERIFIED';
  accountingException?: string;
  itemsSnapshot: IInvoiceItemSnapshot[];
  taxBreakup?: IInvoiceTaxBreakup;
  compositionLiabilityWorking?: number;
  /** Optimistic-concurrency fence touched with every issued credit note. */
  creditNoteReservationVersion?: number;
  subtotal: number;
  discount: number;
  loyaltyDiscount?: number;
  shipping: number;
  tax: number;
  total: number;
  currency: string;
  paymentSnapshot: IInvoicePaymentSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const InvoiceCustomerSnapshotSchema = new Schema<IInvoiceCustomerSnapshot>({
  name: { type: String, required: true },
  email: { type: String, required: true },
  phone: { type: String },
  gstin: { type: String, trim: true, uppercase: true },
}, { _id: false });

const InvoiceAddressSnapshotSchema = new Schema<IInvoiceAddressSnapshot>({
  fullName: { type: String, required: true },
  phone: { type: String, required: true },
  addressLine1: { type: String, required: true },
  addressLine2: { type: String },
  city: { type: String, required: true },
  state: { type: String, required: true },
  stateCode: { type: String, trim: true },
  postalCode: { type: String, required: true },
  country: { type: String, required: true, default: 'India' },
  landmark: { type: String },
}, { _id: false });

const InvoiceItemSnapshotSchema = new Schema<IInvoiceItemSnapshot>({
  invoiceLineId: { type: String, trim: true },
  productId: { type: Schema.Types.ObjectId, required: true },
  productName: { type: String, required: true },
  productImage: { type: String },
  sku: { type: String, trim: true, uppercase: true },
  selectedSize: { type: String, required: true },
  selectedColor: { type: String, required: true },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  lineTotal: { type: Number, required: true, min: 0 },
  cancelledQuantity: { type: Number, default: 0, min: 0 },
  hsnCode: { type: String, trim: true },
  uqc: { type: String, trim: true, uppercase: true },
  productDiscount: { type: Number, default: 0 },
  allocatedOrderDiscount: { type: Number, default: 0 },
  supplyValue: { type: Number },
  taxableValue: { type: Number },
  gstRate: { type: Number, default: 0 },
  cgstRate: { type: Number, default: 0 },
  cgstAmount: { type: Number, default: 0 },
  sgstRate: { type: Number, default: 0 },
  sgstAmount: { type: Number, default: 0 },
  utgstRate: { type: Number, default: 0 },
  utgstAmount: { type: Number, default: 0 },
  igstRate: { type: Number, default: 0 },
  igstAmount: { type: Number, default: 0 },
  cessAmount: { type: Number, default: 0 },
  totalGst: { type: Number, default: 0 },
  taxConfigSource: { type: String },
  taxConfigVersion: { type: Number },
  customDesignId: { type: Schema.Types.ObjectId },
  customizationSnapshot: {
    name: { type: String },
    previewImage: { type: String },
    printLocations: [{ type: String }],
    customFee: { type: Number, default: 0 }
  }
}, { _id: false });

const InvoicePaymentSnapshotSchema = new Schema<IInvoicePaymentSnapshot>({
  provider: { type: String, required: true, default: 'UNKNOWN' },
  method: { type: String },
  status: { type: String, required: true },
  collectionStatus: { type: String, enum: ['COLLECTED', 'PENDING', 'FAILED', 'REFUNDED', 'PARTIAL'] },
  amount: { type: Number, required: true },
  amountReceived: { type: Number },
  amountOutstanding: { type: Number },
  refundedAmount: { type: Number },
  netAmountReceived: { type: Number },
  referenceId: { type: String },
  razorpayOrderId: { type: String },
  razorpayPaymentId: { type: String },
  bankReferenceId: { type: String },
  collectedAt: { type: Date },
  currency: { type: String, required: true, default: 'INR' },
  refundDetails: { type: [Schema.Types.Mixed], default: undefined },
}, { _id: false });

const InvoiceSchema = new Schema<IInvoice>(
  {
    invoiceNumber: { type: String, required: true, unique: true, index: true },
    documentType: { type: String, enum: ['TAX_INVOICE', 'BILL_OF_SUPPLY', 'COMMERCIAL_BILL'] },
    financialYear: { type: String, index: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, unique: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    orderNumber: { type: String, required: true },
    status: {
      type: String,
      enum: Object.values(InvoiceStatus),
      default: InvoiceStatus.ISSUED,
      required: true
    },
    issuedAt: { type: Date, required: true, default: Date.now },
    supplierSnapshot: { type: Schema.Types.Mixed, default: undefined },
    customerSnapshot: { type: InvoiceCustomerSnapshotSchema, required: true },
    billingAddressSnapshot: { type: InvoiceAddressSnapshotSchema, required: true },
    shippingAddressSnapshot: { type: InvoiceAddressSnapshotSchema, required: true },
    placeOfSupply: { type: String, trim: true },
    placeOfSupplyStateCode: { type: String, trim: true },
    isB2B: { type: Boolean, default: false },
    isInterState: { type: Boolean, default: false },
    isUtgst: { type: Boolean, default: false },
    mandatoryDeclaration: { type: String, trim: true },
    taxDataStatus: { type: String, enum: ['VERIFIED', 'HISTORICAL_UNVERIFIED'], default: 'VERIFIED' },
    accountingException: { type: String, trim: true },
    itemsSnapshot: { type: [InvoiceItemSnapshotSchema], required: true },
    taxBreakup: { type: Schema.Types.Mixed, default: undefined },
    compositionLiabilityWorking: { type: Number, default: 0 },
    creditNoteReservationVersion: { type: Number, default: 0, min: 0 },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, required: true, min: 0, default: 0 },
    loyaltyDiscount: { type: Number, min: 0, default: 0 },
    shipping: { type: Number, required: true, min: 0, default: 0 },
    tax: { type: Number, required: true, min: 0, default: 0 },
    total: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: 'INR' },
    paymentSnapshot: { type: InvoicePaymentSnapshotSchema, required: true }
  },
  { timestamps: true }
);

export const Invoice = mongoose.model<IInvoice>('Invoice', InvoiceSchema);
