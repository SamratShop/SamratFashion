import test from "node:test";
import assert from "node:assert/strict";
import { sortTrackingHistoryNewestFirst } from "../lib/trackingHistory.ts";

interface FixtureEvent {
  status: string;
  description: string;
  location: string;
  timestamp: string;
  providerEventId?: string;
}

const NOV_29_LABEL: FixtureEvent = {
  status: "LABEL_CREATED",
  description: "Shipment created and AWB assigned",
  location: "Fulfillment Warehouse",
  timestamp: "2026-11-29T15:20:00+05:30",
  providerEventId: "evt-1",
};

const NOV_29_PENDING_PICKUP: FixtureEvent = {
  status: "PENDING_PICKUP",
  description: "Pickup scheduled",
  location: "Unchahar_Khojanpur_D (Uttar Pradesh)",
  timestamp: "2026-11-29T15:20:00+05:30",
  providerEventId: "evt-2",
};

const NOV_29_PICKUP_REQUESTED: FixtureEvent = {
  status: "PICKUP_REQUESTED",
  description:
    "Courier pickup requested for 2026-11-29 (Pickup ID: PKP-1795945920298)",
  location: "Warehouse Dispatch",
  timestamp: "2026-11-29T15:22:00+05:30",
  providerEventId: "evt-3",
};

const NOV_30_PICKUP_FAILED: FixtureEvent = {
  status: "PICKUP_FAILED",
  description: "Shipment not ready for pickup",
  location: "Unchahar_Khojanpur_D",
  timestamp: "2026-11-30T20:50:00+05:30",
  providerEventId: "evt-4",
};

const DEC_01_OUT_FOR_PICKUP: FixtureEvent = {
  status: "PENDING_PICKUP",
  description: "Out for Pickup",
  location: "Unchahar_Khojanpur_D",
  timestamp: "2026-12-01T12:22:00+05:30",
  providerEventId: "evt-5",
};

const DEC_01_PICKUP_FAILED: FixtureEvent = {
  status: "PICKUP_FAILED",
  description: "Pickup not attempted",
  location: "Unchahar_Khojanpur_D",
  timestamp: "2026-12-01T23:55:00+05:30",
  providerEventId: "evt-6",
};

const DEC_02_PICKED: FixtureEvent = {
  status: "PICKED_UP",
  description: "Shipment Picked Up at Origin Center",
  location: "Unchahar_Khojanpur_D",
  timestamp: "2026-12-02T19:13:00+05:30",
  providerEventId: "evt-7",
};

const DEC_02_IN_TRANSIT: FixtureEvent = {
  status: "IN_TRANSIT",
  description: "Shipment Recieved at Origin Center",
  location: "Unchahar_Khojanpur_D",
  timestamp: "2026-12-02T19:13:00+05:30",
  providerEventId: "evt-8",
};

test("sortTrackingHistoryNewestFirst sorts #SF-2026-520159 scrambled events newest-first without mutating input", () => {
  // Scrambled stored order (neither chronological nor reverse chronological)
  const storedOrder: FixtureEvent[] = [
    NOV_29_LABEL,
    NOV_29_PENDING_PICKUP,
    DEC_02_PICKED,
    DEC_02_IN_TRANSIT,
    DEC_01_PICKUP_FAILED,
    DEC_01_OUT_FOR_PICKUP,
    NOV_30_PICKUP_FAILED,
    NOV_29_PICKUP_REQUESTED,
  ];
  const snapshotBefore = storedOrder.map((e) => e.providerEventId);

  const sorted = sortTrackingHistoryNewestFirst(storedOrder);

  // (e) Input array is not mutated
  assert.deepEqual(
    storedOrder.map((e) => e.providerEventId),
    snapshotBefore
  );
  assert.notStrictEqual(sorted, storedOrder);
  assert.strictEqual(sorted.length, 8);

  // (a) Output timestamps are non-increasing from first to last
  for (let i = 1; i < sorted.length; i++) {
    const prevMs = new Date(sorted[i - 1].timestamp).getTime();
    const currMs = new Date(sorted[i].timestamp).getTime();
    assert.ok(
      prevMs >= currMs,
      `Expected index ${i - 1} (${sorted[i - 1].timestamp}) >= index ${i} (${sorted[i].timestamp})`
    );
  }

  // (b) Top two are the 2 Dec 7:13 pm events; bottom two are the 29 Nov 3:20 pm events
  assert.deepEqual(
    sorted.slice(0, 2).map((e) => e.timestamp),
    ["2026-12-02T19:13:00+05:30", "2026-12-02T19:13:00+05:30"]
  );
  assert.deepEqual(
    sorted.slice(-2).map((e) => e.timestamp),
    ["2026-11-29T15:20:00+05:30", "2026-11-29T15:20:00+05:30"]
  );

  // Middle events are in newest-first chronological order
  assert.deepEqual(
    sorted.slice(2, 6).map((e) => e.providerEventId),
    ["evt-6", "evt-5", "evt-4", "evt-3"]
  );

  // (c) Tied events keep their input relative order
  assert.deepEqual(
    sorted.slice(0, 2).map((e) => e.providerEventId),
    ["evt-7", "evt-8"]
  );
  assert.deepEqual(
    sorted.slice(-2).map((e) => e.providerEventId),
    ["evt-1", "evt-2"]
  );
});

test("sortTrackingHistoryNewestFirst preserves reversed relative order for tied timestamps", () => {
  const input: FixtureEvent[] = [
    NOV_29_PENDING_PICKUP,
    NOV_29_LABEL,
    DEC_02_IN_TRANSIT,
    DEC_02_PICKED,
  ];

  const sorted = sortTrackingHistoryNewestFirst(input);
  assert.deepEqual(
    sorted.map((e) => e.providerEventId),
    ["evt-8", "evt-7", "evt-2", "evt-1"]
  );
});

test("sortTrackingHistoryNewestFirst places missing or invalid timestamps last without throwing", () => {
  const missingTs = { status: "UNKNOWN", description: "Missing timestamp" };
  const nullTs = { status: "UNKNOWN", description: "Null timestamp", timestamp: null };
  const invalidTs = { status: "UNKNOWN", description: "Bad timestamp", timestamp: "not-a-date" };
  const emptyTs = { status: "UNKNOWN", description: "Empty timestamp", timestamp: "" };

  const sorted = sortTrackingHistoryNewestFirst([
    missingTs,
    NOV_29_PICKUP_REQUESTED,
    nullTs,
    DEC_02_IN_TRANSIT,
    invalidTs,
    emptyTs,
  ]);

  assert.deepEqual(sorted, [
    DEC_02_IN_TRANSIT,
    NOV_29_PICKUP_REQUESTED,
    missingTs,
    nullTs,
    invalidTs,
    emptyTs,
  ]);
});

test("sortTrackingHistoryNewestFirst handles empty/nullish inputs and Date objects", () => {
  assert.deepEqual(sortTrackingHistoryNewestFirst(undefined), []);
  assert.deepEqual(sortTrackingHistoryNewestFirst(null), []);
  assert.deepEqual(sortTrackingHistoryNewestFirst([]), []);

  const older = { id: "old", timestamp: new Date("2026-11-29T10:00:00Z") };
  const newer = { id: "new", timestamp: new Date("2026-12-02T10:00:00Z") };
  assert.deepEqual(sortTrackingHistoryNewestFirst([older, newer]), [newer, older]);
});
