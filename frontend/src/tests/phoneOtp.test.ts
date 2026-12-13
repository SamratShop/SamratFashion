import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeIndianPhone, extractApiError } from "../lib/phone.ts";

test("normalizeIndianPhone normalizes 10-digit, +91, 91, 0-prefixed, and spaced numbers", () => {
  assert.equal(normalizeIndianPhone("9876543210"), "9876543210");
  assert.equal(normalizeIndianPhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizeIndianPhone("919876543210"), "9876543210");
  assert.equal(normalizeIndianPhone("09876543210"), "9876543210");
  assert.equal(normalizeIndianPhone("5123456789"), null);
  assert.equal(normalizeIndianPhone("12345"), null);
});

test("extractApiError reads nested axios error message or falls back cleanly", () => {
  assert.equal(
    extractApiError({ response: { data: { message: "OTP expired" } } }),
    "OTP expired"
  );
  assert.equal(extractApiError(new Error("Network down")), "Network down");
  assert.equal(extractApiError(null, "Fallback"), "Fallback");
});

test("Auth pages and SetPasswordCard gate OTP UI behind useAuthFeatures()", () => {
  const files = [
    path.resolve(process.cwd(), "src/app/(auth)/login/page.tsx"),
    path.resolve(process.cwd(), "src/app/(auth)/register/page.tsx"),
    path.resolve(process.cwd(), "src/app/(auth)/forgot-password/page.tsx"),
    path.resolve(process.cwd(), "src/components/account/SetPasswordCard.tsx"),
  ];
  for (const file of files) {
    const content = fs.readFileSync(file, "utf-8");
    assert.ok(content.includes("useAuthFeatures"), `${file} must gate OTP UI via useAuthFeatures`);
    assert.ok(content.includes("whatsappOtpEnabled"), `${file} must check whatsappOtpEnabled`);
  }
});

test("Password complexity policy requires lowercase and digit without forcing uppercase", () => {
  const regContent = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(auth)/register/page.tsx"),
    "utf-8"
  );
  const resetContent = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(auth)/reset-password/page.tsx"),
    "utf-8"
  );
  assert.ok(!regContent.includes("/[A-Z]/"), "register/page.tsx must not require uppercase");
  assert.ok(!resetContent.includes("/[A-Z]/"), "reset-password/page.tsx must not require uppercase");
  assert.ok(regContent.includes("/[a-z]/") && regContent.includes("/[0-9]/"));
  assert.ok(resetContent.includes("/[a-z]/") && resetContent.includes("/[0-9]/"));
});
