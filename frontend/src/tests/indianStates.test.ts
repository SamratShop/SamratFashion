import test from "node:test";
import assert from "node:assert/strict";
import {
  INDIAN_STATES_AND_UTS,
  normalizeIndianStateName,
  inferStateFromPincodePrefix,
} from "../lib/indianStates.ts";

test("INDIAN_STATES_AND_UTS contains canonical Indian states and UTs without duplicates", () => {
  assert.ok(INDIAN_STATES_AND_UTS.includes("Uttar Pradesh"));
  assert.ok(INDIAN_STATES_AND_UTS.includes("Delhi"));
  assert.ok(INDIAN_STATES_AND_UTS.includes("Dadra and Nagar Haveli and Daman and Diu"));
  assert.strictEqual(new Set(INDIAN_STATES_AND_UTS).size, INDIAN_STATES_AND_UTS.length);
});

test("normalizeIndianStateName maps aliases and casing to canonical GST state names", () => {
  assert.strictEqual(normalizeIndianStateName("up"), "Uttar Pradesh");
  assert.strictEqual(normalizeIndianStateName("New Delhi"), "Delhi");
  assert.strictEqual(normalizeIndianStateName("orissa"), "Odisha");
  assert.strictEqual(normalizeIndianStateName("Pondicherry"), "Puducherry");
  assert.strictEqual(normalizeIndianStateName("j&k"), "Jammu and Kashmir");
  assert.strictEqual(normalizeIndianStateName("invalid-state-xyz"), "");
});

test("inferStateFromPincodePrefix maps 6-digit PIN prefixes deterministically", () => {
  assert.strictEqual(inferStateFromPincodePrefix("229402"), "Uttar Pradesh");
  assert.strictEqual(inferStateFromPincodePrefix("560001"), "Karnataka");
  assert.strictEqual(inferStateFromPincodePrefix("302006"), "Rajasthan");
  assert.strictEqual(inferStateFromPincodePrefix("110001"), "Delhi");
  assert.strictEqual(inferStateFromPincodePrefix("400001"), "Maharashtra");
  assert.strictEqual(inferStateFromPincodePrefix("12345"), "");
});
