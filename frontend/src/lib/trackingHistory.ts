function parseTimestampMs(timestamp: unknown): number {
  if (timestamp == null || timestamp === "") {
    return Number.NEGATIVE_INFINITY;
  }
  if (timestamp instanceof Date) {
    const ms = timestamp.getTime();
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  }
  if (typeof timestamp === "string" || typeof timestamp === "number") {
    const ms = new Date(timestamp).getTime();
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  }
  return Number.NEGATIVE_INFINITY;
}

/**
 * Returns a new array of tracking events sorted newest-first by timestamp.
 * Preserves relative input order on ties and places invalid/missing timestamps last.
 */
export function sortTrackingHistoryNewestFirst<T>(
  events: readonly T[] | null | undefined
): T[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  return events
    .map((event, index) => ({
      event,
      index,
      timeMs: parseTimestampMs(
        (event as { timestamp?: unknown } | null | undefined)?.timestamp
      ),
    }))
    .sort((a, b) => {
      if (a.timeMs !== b.timeMs) {
        return b.timeMs > a.timeMs ? 1 : -1;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.event);
}

export type TrackingStatusTone = "green" | "red" | "amber" | "default";

export interface TrackingStatusVisual {
  tone: TrackingStatusTone;
  dotClass: string;
  textClass: string;
  icon: "local_shipping" | "check_circle" | "error" | "schedule" | null;
}

/**
 * Maps a raw tracking event status string to its visual tone, Tailwind classes,
 * and Material Symbols icon name. Derived strictly from status (never description).
 */
export function getTrackingEventStatusVisual(
  status?: string | null
): TrackingStatusVisual {
  const normalized = (status ?? "")
    .trim()
    .toUpperCase()
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ");

  if (normalized.includes("FAIL")) {
    return {
      tone: "red",
      dotClass: "bg-error",
      textClass: "text-error",
      icon: "error",
    };
  }

  if (normalized === "IN TRANSIT" || normalized.includes("IN TRANSIT")) {
    return {
      tone: "green",
      dotClass: "bg-emerald-700 dark:bg-emerald-400",
      textClass: "text-emerald-700 dark:text-emerald-400",
      icon: "local_shipping",
    };
  }

  if (
    normalized === "PICKED" ||
    normalized === "PICKED UP" ||
    normalized === "DELIVERED"
  ) {
    return {
      tone: "green",
      dotClass: "bg-emerald-700 dark:bg-emerald-400",
      textClass: "text-emerald-700 dark:text-emerald-400",
      icon: "check_circle",
    };
  }

  if (
    normalized === "PENDING PICKUP" ||
    normalized === "PICKUP REQUESTED" ||
    normalized === "LABEL CREATED" ||
    normalized.includes("PENDING") ||
    normalized.includes("SCHEDULE")
  ) {
    return {
      tone: "amber",
      dotClass: "bg-amber-700 dark:bg-amber-400",
      textClass: "text-amber-700 dark:text-amber-400",
      icon: "schedule",
    };
  }

  return {
    tone: "default",
    dotClass: "bg-primary",
    textClass: "text-primary",
    icon: null,
  };
}

export interface TrackingDateGroup<T> {
  dateLabel: string;
  items: Array<{ event: T; index: number }>;
}

/**
 * Formats a timestamp into an IST calendar date label matching `formatIstDateTime`'s
 * medium date format (e.g. "2 Dec 2026"), or "Unknown Date" when invalid/missing.
 */
export function formatTrackingIstDateLabel(value: unknown): string {
  if (value == null || value === "") return "Unknown Date";
  const date =
    value instanceof Date ? value : new Date(value as string | number);
  if (Number.isNaN(date.getTime())) return "Unknown Date";
  return date.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
  });
}

/**
 * Formats a timestamp in IST (e.g. "2 Dec 2026, 7:24 pm") or returns "" when invalid.
 */
export function formatTrackingIstDateTime(value: unknown): string {
  if (value == null || value === "") return "";
  const date =
    value instanceof Date ? value : new Date(value as string | number);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * Groups an already-sorted slice of tracking events by IST calendar date while
 * preserving exact input order (newest-first overall and within each group).
 */
export function groupTrackingEventsByIstDate<
  T extends { timestamp?: unknown }
>(events: readonly T[]): TrackingDateGroup<T>[] {
  const groups: TrackingDateGroup<T>[] = [];
  const byDate = new Map<string, TrackingDateGroup<T>>();

  events.forEach((event, index) => {
    const dateLabel = formatTrackingIstDateLabel(event?.timestamp);
    let group = byDate.get(dateLabel);
    if (!group) {
      group = { dateLabel, items: [] };
      byDate.set(dateLabel, group);
      groups.push(group);
    }
    group.items.push({ event, index });
  });

  return groups;
}
