/**
 * Node preload for the complete regression runner.
 *
 * It runs before any test module (and therefore before any application import)
 * and blocks direct mongoose.connect calls that bypass testHelpers.
 */
import mongoose from "mongoose";
import { getVerifiedTestMongoUri } from "../config/testDbGuard";

process.env.NODE_ENV = "test";
process.env.DISABLE_EMBEDDED_RECOVERY = "true";
process.env.REQUIRE_LOCAL_TEST_MONGO = "true";
process.env.RAZORPAY_KEY_ID = "rzp_test_mock";
process.env.RAZORPAY_KEY_SECRET = "mock_secret_test";
process.env.TURNSTILE_ENABLED = "false";

const verifiedUri = getVerifiedTestMongoUri();
const originalConnect = mongoose.connect.bind(mongoose);

mongoose.connect = (async (uri: string, ...args: any[]) => {
  if (uri !== verifiedUri) {
    throw new Error(
      "CRITICAL SAFETY ERROR: Regression tests must connect only through TEST_MONGODB_URI; application and ad-hoc MongoDB URIs are prohibited."
    );
  }
  return originalConnect(verifiedUri, ...args);
}) as typeof mongoose.connect;
