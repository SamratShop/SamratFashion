import test from "node:test";
import assert from "node:assert/strict";
import { selectReverseCouriers, type ReverseCourierOption } from "../lib/reverseCourierSelection.ts";

const nonQcCourier: ReverseCourierOption = {
  courierId: "10",
  courierCode: "DTDC",
  courierName: "DTDC Surface",
  totalRateRupees: 75,
  totalRatePaise: 7500,
};

const qcCourier: ReverseCourierOption = {
  courierId: "22",
  courierCode: "DELHIVERY_RQC",
  courierName: "Nimbuspost - Delhivery Reverse QC 500 g",
  totalRateRupees: 95,
  totalRatePaise: 9500,
  isQcSupported: true,
};

test("H1 admin selection: with QC on, selects first QC courier and filters out non-QC", () => {
  const res = selectReverseCouriers([nonQcCourier, qcCourier], true);
  assert.strictEqual(res.noQcCourierAvailable, false);
  assert.strictEqual(res.autoSelectedId, "22");
  assert.strictEqual(res.visibleCouriers.length, 1);
  assert.strictEqual(res.visibleCouriers[0].courierId, "22");
});

test("H1 admin selection: with QC on and no QC courier available, warns and does not select a non-QC courier", () => {
  const res = selectReverseCouriers([nonQcCourier], true);
  assert.strictEqual(res.noQcCourierAvailable, true);
  assert.strictEqual(res.autoSelectedId, null);
  assert.strictEqual(res.visibleCouriers.length, 0);
});

test("H1 admin selection: with QC off, selects first available courier", () => {
  const res = selectReverseCouriers([nonQcCourier, qcCourier], false);
  assert.strictEqual(res.noQcCourierAvailable, false);
  assert.strictEqual(res.autoSelectedId, "10");
  assert.strictEqual(res.visibleCouriers.length, 2);
});
