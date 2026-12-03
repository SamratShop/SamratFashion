import test from "node:test";
import assert from "node:assert/strict";
import {
  sortTrackingHistoryNewestFirst,
  getTrackingEventStatusVisual,
  groupTrackingEventsByIstDate,
} from "../lib/trackingHistory.ts";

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

test("getTrackingEventStatusVisual maps status strictly from status string", () => {
  assert.deepEqual(getTrackingEventStatusVisual("IN_TRANSIT"), {
    tone: "green",
    dotClass: "bg-emerald-700 dark:bg-emerald-400",
    textClass: "text-emerald-700 dark:text-emerald-400",
    icon: "local_shipping",
  });
  assert.equal(getTrackingEventStatusVisual("In transit").icon, "local_shipping");
  assert.equal(getTrackingEventStatusVisual("PICKED_UP").tone, "green");
  assert.equal(getTrackingEventStatusVisual("PICKED_UP").icon, "check_circle");
  assert.equal(getTrackingEventStatusVisual("Picked").icon, "check_circle");
  assert.equal(getTrackingEventStatusVisual("DELIVERED").tone, "green");
  assert.equal(getTrackingEventStatusVisual("DELIVERED").icon, "check_circle");

  assert.equal(getTrackingEventStatusVisual("PICKUP_FAILED").tone, "red");
  assert.equal(getTrackingEventStatusVisual("PICKUP_FAILED").textClass, "text-error");
  assert.equal(getTrackingEventStatusVisual("PICKUP_FAILED").icon, "error");
  assert.equal(getTrackingEventStatusVisual("Delivery failed").tone, "red");
  assert.equal(getTrackingEventStatusVisual("QC_FAIL_CHECK").tone, "red");

  assert.equal(getTrackingEventStatusVisual("PENDING_PICKUP").tone, "amber");
  assert.equal(getTrackingEventStatusVisual("PENDING_PICKUP").icon, "schedule");
  assert.equal(getTrackingEventStatusVisual("PICKUP_REQUESTED").tone, "amber");
  assert.equal(getTrackingEventStatusVisual("LABEL_CREATED").tone, "amber");
  assert.equal(getTrackingEventStatusVisual("PICKUP_SCHEDULED").tone, "amber");

  assert.equal(getTrackingEventStatusVisual("CUSTOM_EVENT").tone, "default");
  assert.equal(getTrackingEventStatusVisual("CUSTOM_EVENT").icon, null);
  assert.equal(getTrackingEventStatusVisual(undefined).tone, "default");
});

test("groupTrackingEventsByIstDate groups #SF-2026-520159 events by IST calendar date without reordering", () => {
  const DEC_02_ADDED_TO_BAG: FixtureEvent = {
    status: "IN_TRANSIT",
    description: "Added to Bag",
    location: "Unchahar_Khojanpur_D",
    timestamp: "2026-12-02T19:24:00+05:30",
    providerEventId: "evt-9",
  };

  const sorted = sortTrackingHistoryNewestFirst([
    NOV_29_LABEL,
    NOV_29_PENDING_PICKUP,
    NOV_29_PICKUP_REQUESTED,
    NOV_30_PICKUP_FAILED,
    DEC_01_OUT_FOR_PICKUP,
    DEC_01_PICKUP_FAILED,
    DEC_02_PICKED,
    DEC_02_IN_TRANSIT,
    DEC_02_ADDED_TO_BAG,
  ]);

  const groups = groupTrackingEventsByIstDate(sorted.slice(0, 10));
  assert.deepEqual(
    groups.map((g) => ({
      dateLabel: g.dateLabel,
      count: g.items.length,
      indices: g.items.map((i) => i.index),
    })),
    [
      { dateLabel: "2 Dec 2026", count: 3, indices: [0, 1, 2] },
      { dateLabel: "1 Dec 2026", count: 2, indices: [3, 4] },
      { dateLabel: "30 Nov 2026", count: 1, indices: [5] },
      { dateLabel: "29 Nov 2026", count: 3, indices: [6, 7, 8] },
    ]
  );
  assert.equal(groups[0].items[0].event.providerEventId, "evt-9");
});
