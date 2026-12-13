import mongoose, { Document, Schema } from "mongoose";
import { gstTaxConfigSchema, IGstTaxConfig } from "./gstTaxConfigSchema";

export enum CategoryStatus {
  ACTIVE = "ACTIVE",
  INACTIVE = "INACTIVE",
}

export interface ICategory extends Document {
  name: string;
  slug: string;
  description?: string;
  image?: string;
  imageFocusX?: number;
  imageFocusY?: number;
  imageZoom?: number;
  parentCategory?: mongoose.Types.ObjectId;
  displayOrder: number;
  status: CategoryStatus;
  seo: {
    title?: string;
    description?: string;
  };
  googleProductCategory?: string;
  defaultGender?: "UNISEX" | "MEN" | "WOMEN";
  defaultAgeGroup?: "adult" | "kids" | "toddler" | "infant" | "newborn";
  gstTaxConfig?: IGstTaxConfig;
  createdAt: Date;
  updatedAt: Date;
}

const categorySchema = new Schema<ICategory>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, trim: true },
    image: { type: String },
    imageFocusX: { type: Number, min: 0, max: 100, default: 50 },
    imageFocusY: { type: Number, min: 0, max: 100, default: 50 },
    imageZoom: { type: Number, min: 0.5, max: 3, default: 1 },
    parentCategory: { type: Schema.Types.ObjectId, ref: "Category", default: null },
    displayOrder: { type: Number, default: 0 },
    status: { type: String, enum: Object.values(CategoryStatus), default: CategoryStatus.ACTIVE },
    seo: {
      title: { type: String, trim: true },
      description: { type: String, trim: true },
    },
    googleProductCategory: { type: String, trim: true },
    defaultGender: { type: String, enum: ["UNISEX", "MEN", "WOMEN"] },
    defaultAgeGroup: { type: String, enum: ["adult", "kids", "toddler", "infant", "newborn"] },
    gstTaxConfig: { type: gstTaxConfigSchema, default: undefined },
  },
  {
    timestamps: true,
  }
);

// Indexes
categorySchema.index({ status: 1 });
categorySchema.index({ parentCategory: 1 });
categorySchema.index({ displayOrder: 1 });

export const Category = mongoose.model<ICategory>("Category", categorySchema);
