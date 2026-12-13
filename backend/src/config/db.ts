import mongoose from "mongoose";
import { Product } from "../models/Product";
import { Shipment } from "../models/Shipment";
import { Refund } from "../models/Refund";
import { isStrictProductionOrStaging } from "./env";
import { isWhatsAppOtpEnabled } from "./features";
import { verifyOtpRequiredIndexes } from "./otpIndexes";
import { assertSafeTestDatabase, getVerifiedTestMongoUri } from "./testDbGuard";

export const connectDB = async () => {
  const isTest = process.env.NODE_ENV === "test";
  // Test execution is never permitted to inherit the application URI. The
  // test guard validates the destination before mongoose receives it.
  const uri = isTest
    ? getVerifiedTestMongoUri()
    : (process.env.MONGODB_URI || process.env.Mongodb_URI);

  if (!uri) {
    const message = "CRITICAL ERROR: MONGODB_URI is not defined in environment variables.";
    if (isTest) throw new Error(message);
    console.error(message);
    process.exit(1);
  }

  try {
    const conn = await mongoose.connect(uri);
    if (isTest) {
      // Validate the active destination as well as the requested URI before
      // any index initialization or test data writes can occur.
      assertSafeTestDatabase(conn.connection);
    }
    console.log(`MongoDB Connected: ${conn.connection.host}`);

    mongoose.connection.on("error", (err) => {
      console.error(`MongoDB connection error: ${err}`);
    });

    mongoose.connection.on("disconnected", () => {
      console.log("MongoDB disconnected");
    });

    // Build the catalog integrity indexes (notably the catalog-wide unique SKU
    // index) and make a failure loud: an existing duplicate SKU means the
    // guarantee is NOT active until the data is cleaned up.
    Product.init().catch((error: Error) => {
      console.error(
        "CRITICAL: could not enforce unique product SKUs. " +
        "Remove duplicate values in `products.variants.sku` and restart. " +
        error.message
      );
    });

    Shipment.init().catch((error: Error) => {
      console.error(
        "CRITICAL: could not enforce unique Shipment.orderId index. " +
        "Check duplicate shipments in `shipments.orderId` and restart. " +
        error.message
      );
    });

    Refund.init().catch((error: Error) => {
      console.error(
        "CRITICAL: could not enforce unique offline refund reference index (`uniq_offline_manual_refund_ref`). " +
        "Run `npm run check:offline-refund-dups` to inspect duplicate `manualReferenceId` values in `refunds` and restart. " +
        error.message
      );
    });

    const isStrict = isStrictProductionOrStaging();
    if (isStrict) {
      const txSupport = await verifyDatabaseTransactionSupport(conn.connection);
      if (!txSupport.supported) {
        console.error(
          `FATAL DATABASE ERROR: Configured MongoDB deployment does not support transactions (${txSupport.error}). Payment, refund, and stock restoration require a MongoDB Replica Set or MongoDB Atlas cluster.`
        );
        process.exit(1);
      }
      console.log(`MongoDB Transaction Support Verified: [${txSupport.topology}] (setName: ${txSupport.setName || "N/A"})`);

      if (isWhatsAppOtpEnabled()) {
        await verifyOtpRequiredIndexes();
        console.log("WhatsApp OTP Required Indexes Verified.");
      }
    }

  } catch (error) {
    if (isTest) throw error;
    console.error(`Error connecting to MongoDB: ${(error as Error).message}`);
    process.exit(1);
  }
};

export const disconnectDB = async () => {
  try {
    await mongoose.disconnect();
    console.log("MongoDB connection closed.");
  } catch (error) {
    console.error(`Error disconnecting from MongoDB: ${(error as Error).message}`);
  }
};

export interface TransactionSupportResult {
  supported: boolean;
  topology: "replica_set" | "mongos" | "standalone" | "unknown";
  setName?: string;
  error?: string;
}

export const verifyDatabaseTransactionSupport = async (
  conn: mongoose.Connection = mongoose.connection
): Promise<TransactionSupportResult> => {
  if (conn.readyState !== 1 || !conn.db) {
    return {
      supported: false,
      topology: "unknown",
      error: "Database is not connected",
    };
  }

  try {
    const hello = await conn.db
      .command({ hello: 1 })
      .catch(() => conn.db!.admin().command({ hello: 1 }))
      .catch(() => conn.db!.command({ isMaster: 1 }));
    const setName = typeof hello.setName === "string" ? hello.setName : undefined;
    const isMongos = hello.msg === "isdbgrid";
    const topology: TransactionSupportResult["topology"] = setName
      ? "replica_set"
      : isMongos
      ? "mongos"
      : "standalone";

    if (!setName && !isMongos) {
      return {
        supported: false,
        topology: "standalone",
        error: "MongoDB deployment is standalone. Multi-document transactions require a Replica Set or sharded cluster.",
      };
    }

    // Perform empirical non-destructive transaction check executing a real operation
    const session = await conn.startSession();
    try {
      session.startTransaction();
      const probeColl = conn.db.collection("__tx_preflight_probe__");
      // Real database command executed within the session to verify active transaction capability
      await probeColl.findOne({}, { session });
      await session.abortTransaction();
    } finally {
      await session.endSession();
    }
    return {
      supported: true,
      topology,
      setName,
    };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      supported: false,
      topology: "standalone",
      error: errorMsg,
    };
  }
};
