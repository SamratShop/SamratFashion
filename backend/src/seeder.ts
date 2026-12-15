import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import { Product, ProductStatus } from "./models/Product";
import { Category } from "./models/Category";
import { runTaxonomyMigration } from "./scripts/migrateTaxonomy";

async function seed() {
  if (process.env.NODE_ENV === "production") {
    console.error("Refusing to run seeder in production (NODE_ENV=production).");
    process.exit(1);
  }

  console.log("Running VirasatClub Database Seeder...");

  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/samrat_fashion";
  await mongoose.connect(mongoUri);
  console.log("Connected to MongoDB");

  await runTaxonomyMigration({ dryRun: false });
  const defaultCategory = await Category.findOne({}).select("_id");
  const activeCount = await Product.countDocuments({ status: ProductStatus.ACTIVE });
  console.log(`Verified taxonomy (defaultCategory=${Boolean(defaultCategory)}, activeProducts=${activeCount})`);

  await mongoose.disconnect();
  console.log("Seeding completed.");
}

seed().catch((err) => {
  console.error("Seeder error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
